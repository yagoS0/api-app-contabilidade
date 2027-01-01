import crypto from "node:crypto";
import { conferirAutomacaoCicloFiscal, lerAutomacaoCicloFiscal } from '../application/fiscal/AutomacaoCicloFiscalService.js';
import { comAutomacaoCicloFiscal, conferirContextoCicloFiscal } from '../application/fiscal/automacaoCicloFiscalContext.js';
import { prisma } from "../infrastructure/db/prisma.js";
import { describeSchedule, previousCompetencia, localCalendar } from "./routineSchedule.js";
import { resolverAutorizacaoRotinaDas } from '../application/fiscal/serpro/SerproRuntimeSettings.js';

const PREFIX = "fiscal_schedule:";
const LEASE_MS = 5 * 60000;
const MAX_ATTEMPTS = 1;

const jsonValue = (value) => JSON.parse(JSON.stringify(value));

export async function claimScheduledRun({ routine, config, now = new Date(), db = prisma }) {
  const { dueAt } = describeSchedule(config, now);
  if (!dueAt) return null;
  const policy = await conferirAutomacaoCicloFiscal({ db, scheduledAt: dueAt });
  const day = localCalendar(new Date(dueAt));
  const slot = routine === 'coleta_documental_adn' ? `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}` : dueAt;
  const key = `${PREFIX}${routine}:${slot}`;
  const existing = await db.appSetting.findUnique({ where: { key } });
  // A reserved slot may already have incurred provider costs, even after a crash.
  // Do not automatically repeat failed, partial or expired executions.
  if (existing) return null;
  const runtimeDas = routine === 'das' ? await db.appSetting.findUnique({ where: { key: 'serpro_runtime_settings' } }) : null;
  const value = {
    routine, scheduledAt: dueAt, status: "RUNNING", owner: crypto.randomUUID(),
    attempts: 1, startedAt: now.toISOString(),
    leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
    competencia: previousCompetencia(new Date(dueAt)),
    cicloFiscalVersion: policy.version,
    ...(routine === 'das' ? { configuracaoDas: { enabled: runtimeDas?.value?.enabled ?? null,
      agenda: runtimeDas?.value?.rotinas?.das ?? null },
      agendaResolvidaDas: resolverAutorizacaoRotinaDas(runtimeDas?.value || {}) } : {}),
  };
  try { await db.appSetting.create({ data: { key, value } }); }
  catch (err) { if (err?.code === "P2002") return null; throw err; }
  return { key, value };
}

export async function finishScheduledRun(claim, result, error, { db = prisma, now = new Date() } = {}) {
  const current = await db.appSetting.findUnique({ where: { key: claim.key } });
  if (current?.value?.owner !== claim.value.owner) return false;
  const pagamentoParcial = claim.value.routine === "pagamento"
    && (result?.partial === true || result?.truncado === true || result?.divergentes > 0 || result?.pendentes > 0);
  const failed = Boolean(error || pagamentoParcial || result?.skipped || result?.failed || result?.falhas
    || result?.naoConferiveis || result?.extratoErro || result?.parcelasErro || result?.skippedByProcuration || result?.avisosPendentes || result?.solicitacoesWhatsapp?.avisosPendentes
    || (Array.isArray(result?.errors) ? result.errors.length : Number(result?.errors || 0)));
  const value = jsonValue({ ...current.value, owner: null, leaseUntil: null,
    status: failed ? "FAILED" : "SUCCEEDED", finishedAt: now.toISOString(),
    retryAt: null,
    error: error ? String(error.code || error.message || error) : null,
    result: result ?? null,
  });
  const updated = await db.appSetting.updateMany({
    where: { key: claim.key, value: { equals: current.value } }, data: { value },
  });
  return updated.count > 0;
}

export async function runScheduledRoutine(routine, config, run, { db = prisma, now = new Date() } = {}) {
  const claim = await claimScheduledRun({ routine, config, now, db });
  if (!claim) return null;
  let active = true;
  let leaseExpiry = new Date(claim.value.leaseUntil).getTime();
  let pending = Promise.resolve();
  const assertActive = () => { if (!active || leaseExpiry <= Date.now()) throw Object.assign(new Error("Execução interrompida. Confira o resultado antes de consultar novamente."), { code: "SCHEDULE_LEASE_LOST" }); };
  const timer = setInterval(() => {
    pending = pending.then(async () => {
      if (!active || leaseExpiry <= Date.now()) { active = false; return; }
      const current = await db.appSetting.findUnique({ where: { key: claim.key } });
      if (current?.value?.owner !== claim.value.owner) { active = false; return; }
      const nextExpiry = Date.now() + LEASE_MS;
      const r = await db.appSetting.updateMany({
        where: { key: claim.key, value: { equals: current.value } },
        data: { value: { ...current.value, leaseUntil: new Date(nextExpiry).toISOString() } },
      });
      if (!r.count) active = false;
      else leaseExpiry = nextExpiry;
    }).catch(() => { active = false; });
  }, 60000);
  timer.unref?.();
  try {
    const result = await comAutomacaoCicloFiscal({ version: claim.value.cicloFiscalVersion, scheduledAt: claim.value.scheduledAt,
      ...(routine === 'das' ? { execucaoDas: { key: claim.key, owner: claim.value.owner,
        competencia: claim.value.competencia, configuracaoDas: claim.value.configuracaoDas,
        agendaResolvidaDas: claim.value.agendaResolvidaDas } } : {}) }, async () => {
      await conferirContextoCicloFiscal();
      return run({ routines: [routine], competencia: claim.value.competencia,
        scheduledAt: claim.value.scheduledAt, assertActive });
    }, db);
    clearInterval(timer);
    await pending;
    assertActive();
    await finishScheduledRun(claim, result, null, { db });
    return result;
  } catch (error) {
    clearInterval(timer);
    await pending;
    await finishScheduledRun(claim, null, error, { db });
    throw error;
  } finally { active = false; clearInterval(timer); }
}

export async function recordWorkerHeartbeat(worker) {
  const key = `fiscal_worker:${worker}`;
  const value = { worker, observedAt: new Date().toISOString() };
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function getRoutineExecutionStatus(settings, now = new Date()) {
  let policy;
  try { policy = await lerAutomacaoCicloFiscal(); } catch { policy = null; }
  const workers = {
    coleta_documental_adn: "COLETA_DOCUMENTAL_ADN_WORKER_ENABLED",
    simples_envio_guias: "SIMPLES_ENVIO_GUIAS_WORKER_ENABLED",
    simples_coleta_calculo: "SIMPLES_COLETA_CALCULO_WORKER_ENABLED",
    das: "SERPRO_PGDASD_WORKER_ENABLED", extrato: "SERPRO_PGDASD_WORKER_ENABLED",
    presumido: "SERPRO_PGDASD_WORKER_ENABLED", parcelamento: "SERPRO_PGDASD_WORKER_ENABLED",
    inss: "SERPRO_DCTFWEB_WORKER_ENABLED", pagamento: "SERPRO_PAYMENT_CONFIRMATION_WORKER_ENABLED",
    conferencia: "CONFERENCIA_ADN_WORKER_ENABLED",
    avisos_guias_whatsapp: "GUIAS_WHATSAPP_AVISOS",
  };
  const rotinas = { ...settings.rotinas };
  return Promise.all(Object.entries(rotinas).map(async ([routine, config]) => {
    const workerFlag = workers[routine];
    const avisoWhatsapp = routine === 'avisos_guias_whatsapp';
    const workerEnabled = process.env[avisoWhatsapp ? 'INTEGRACAO_WHATSAPP' : workerFlag] === '1';
    const [latest, heartbeat] = await Promise.all([
      prisma.appSetting.findFirst({ where: { key: { startsWith: `${PREFIX}${routine}:` } }, orderBy: { key: "desc" } }),
      prisma.appSetting.findUnique({ where: { key: `fiscal_worker:${workerFlag}` } }),
    ]);
    const schedule = describeSchedule(config, now);
    const integrationEnabled = routine !== "parcelamento" || process.env.INTEGRACAO_SERPRO_PARCELAMENTO === "1";
    const enabled = integrationEnabled && workerEnabled && config.enabled === true
      && (avisoWhatsapp || routine === "coleta_documental_adn" || routine === "conferencia" || routine === "simples_coleta_calculo" || routine === "simples_envio_guias" || settings.enabled);
    const heartbeatAt = heartbeat?.value?.observedAt || null;
    const alive = heartbeatAt && now - new Date(heartbeatAt) < 180000;
    const retryExhausted = latest?.value?.status === "FAILED" && Number(latest.value.attempts) >= MAX_ATTEMPTS;
    const overdue = enabled && schedule.previousAt
      && (!latest || latest.value.scheduledAt < schedule.previousAt);
    const interrupted = latest?.value?.status === "RUNNING" && new Date(latest.value.leaseUntil) <= now;
    const nextEffectiveAt = !policy || policy.paused ? null : schedule.nextAt;
    return { routine, ...(avisoWhatsapp ? { label: 'Lembretes de guias no WhatsApp' } : {}), enabled, integrationEnabled, workerEnabled,
      automationPaused: policy?.paused ?? null, automationPolicyUnavailable: !policy,
      heartbeatAt, alive: Boolean(alive), overdue: Boolean(overdue), interrupted, retryExhausted, maxAttempts: MAX_ATTEMPTS,
      ...schedule, nextEffectiveAt, lastRun: latest ? { ...latest.value, retryAt: null } : null };
  }));
}

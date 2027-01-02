import { exigirAceiteIntegralEmail } from '../modules/communication/public.js';
import { exigirAcessoEnvioManual, conferirEnvioDasAntesEfeito } from '../composition/envioDas.js';
import { exigirCustodiaDasVigente } from '../composition/custodiaSn.js';
import { conferirParcelasParaEnvio, bloqueioEnvioParcela, SELECT_PARCELA_ENVIO } from "../application/guides/GuiaParcelaEnvioGuard.js";
import { pedidoManualEnvioAtual } from '../application/tasks/ManualTaskService.js';
import { log } from "../config.js";
import { conferirAutomacaoCicloFiscal } from '../application/fiscal/AutomacaoCicloFiscalService.js';
import { comAutomacaoCicloFiscal, comAutomacaoEmpresa, conferirContextoCicloFiscal } from '../application/fiscal/automacaoCicloFiscalContext.js';
import { prisma } from "../infrastructure/db/prisma.js";
import { desfazerReservaEmailNegada, documentoValido, reservarSemEntregaExterna } from '../application/guides/EntregaExternaGuiaService.js';
import { getGuidePdfBuffer } from "../application/guides/GuideService.js";
import { EmailService } from "../infrastructure/mail/EmailService.js";
import { releaseGuideLock, tryAcquireGuideLock } from "../application/guides/GuideLockService.js";
import { SEM_DESTINATARIO_DE_GUIA, resolveCompanyNotificationEmails, validarDestinatariosAtuais } from "../application/guides/GuideScheduledEmailService.js";
import { guideTypeEmailLabel } from "../application/guides/guideEmailCopy.js";
import { whereGuiaPendenteDeEnvio } from "../application/guides/guideContract.js";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import fssync from "node:fs";
import { dataCivilBR } from "../utils/dataCivil.js";

const LOCK_ID = "guides_email_lock";
const LOCK_TTL_MS = 5 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const MAX_BATCH_SIZE = 100;
const BASE_BACKOFF_MINUTES = 5;
const MAX_BACKOFF_MINUTES = 24 * 60;
const MAX_ATTEMPTS = 8;

function calcNextRetryAt(attempts) {
  const minutes = Math.min(
    MAX_BACKOFF_MINUTES,
    BASE_BACKOFF_MINUTES * 2 ** Math.max(0, attempts - 1)
  );
  return new Date(Date.now() + minutes * 60 * 1000);
}

async function acquireLock() {
  return tryAcquireGuideLock(LOCK_ID, LOCK_TTL_MS);
}

async function releaseLock() {
  await releaseGuideLock(LOCK_ID);
}

/**
 * ⚠⚠ SÓ QUEM ESTÁ CADASTRADO EM CONFIGURAÇÃO DE ENVIO (05/09/2026) — a cascata saiu do caminho da
 * guia. Sem destinatário, isto devolve vazio e `processOneGuide` RECUSA nomeando; a guia fica
 * `ERROR` com o motivo, que é o estado que a tela pinta de vermelho e que o contador consegue
 * consertar. Ver `resolveCompanyNotificationEmails`.
 *
 * ⚠ TODOS os cadastrados, vírgula no `To:` — "enviar para todos os canais cadastrados" é decisão do
 * dono do mesmo dia, e o envio por empresa já fazia assim.
 */
async function resolveRecipientEmail(guide) {
  if (!guide?.portalClientId) return null;
  const emails = await resolveCompanyNotificationEmails(guide.portalClientId);
  return emails.length ? emails.join(", ") : null;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function processOneGuide({ guide, emailService, operationsGuard = null, pedidoDireto = null }) {
  const manual = pedidoManualEnvioAtual();
  if (!pedidoDireto && manual) pedidoDireto = {autorId:manual.autorId, esperado:guide};
  if (pedidoDireto) {
    const { autorId, esperado } = pedidoDireto;
    await exigirAcessoEnvioManual(prisma, autorId, guide.portalClientId);
    if (!esperado || ['id','portalClientId','competencia','tipo','hash'].some(k => esperado[k] !== guide[k])
        || !documentoValido(guide) || guide.paymentStatus === 'PAID' || guide.clienteConfirmouEm || guide.baixada
        || guide.emailStatus === 'SENDING' || await prisma.envioGuia.findFirst({
          where: { guideId:guide.id, status:{in:['enviando','indeterminado']} },
        })) return {guideId:guide.id, status:'SKIPPED',code:'GUIA_ALTERADA',reason:'Confira o documento e o histórico de envio.',willRetry:false};
  }
  const envioAnterior = guide.emailStatus === 'SENT';
  if (operationsGuard) await operationsGuard.beforeDispatch({ guide, canal: 'EMAIL' });
  await conferirContextoCicloFiscal();
  try { await conferirParcelasParaEnvio([guide]); } catch (err) {
    return { guideId: guide.id, status: "SKIPPED", code: err.code, reason: err.message, willRetry: false };
  }
  // ⚠⚠ O DESTINATÁRIO É RESOLVIDO ANTES DE TOCAR NA GUIA (05/09/2026).
  //
  // > Dono: *"o envio deve ser feito mesmo sem o e-mail, se já tiver o número; se tiver apenas um
  // > tipo de contato ela pode e deve ser enviada"*.
  //
  // Empresa que recebe só por WhatsApp **não tem e-mail para falhar**. Marcar `ERROR` ali seria
  // afirmar que um envio deu errado quando ele nem se aplica — e o estrago é permanente: `ERROR`
  // pinta o chip de VERMELHO e mantém a guia como pendência de envio para sempre, em toda guia de
  // toda competência daquela empresa.
  //
  // Por isso a ausência é `SKIPPED`, e a guia sai daqui **intocada** — nem `SENDING`, nem tentativa
  // contada, nem `emailLastError`. Quem responde "a guia chegou ao cliente?" é `envios_guia`, que
  // registra o canal que DE FATO entregou.
  //
  // ⚠ Isto NÃO afrouxa a regra do destinatário cadastrado: sem cadastro o e-mail continua não
  // saindo. O que mudou é o NOME do desfecho — ausência, não falha.
  const destinatario = await resolveRecipientEmail(guide);
  if (!destinatario) {
    return {
      guideId: guide.id,
      status: "SKIPPED",
      code: SEM_DESTINATARIO_DE_GUIA.codigo,
      reason: SEM_DESTINATARIO_DE_GUIA.motivo,
      naoSeAplica: true,
    };
  }

  const attempts = Number(guide.emailAttempts || 0) + 1;
  let source;
  let operationsStarted = false;
  let operationsReceipt = null;
  if (operationsGuard) await operationsGuard.beforeDispatch({ guide, canal: 'EMAIL', destino: destinatario });
  await conferirContextoCicloFiscal();
  const anterior = { ...guide };
  const reserveGuide = async tx => {
    if (pedidoDireto) await exigirAcessoEnvioManual(tx, pedidoDireto.autorId, guide.portalClientId);
    return tx.guide.update({
    where: { id: guide.id },
    data: {
      emailStatus: "SENDING",
      emailAttempts: attempts,
      emailLastError: null,
      emailNextRetryAt: null,
    },
    });
  };
  try {
    source = operationsGuard
      ? await operationsGuard.reserveEmail({ guide, canal: 'EMAIL', destino: destinatario }, reserveGuide)
      : await reservarSemEntregaExterna(prisma, [guide], reserveGuide);
  } catch (e) {
    if (e.code === 'GUIA_ENTREGA_EXTERNA' || e.code === 'GUIA_ALTERADA') return { guideId: guide.id, status: 'SKIPPED', code: e.code, reason: e.message };
    throw e;
  }
  try {
    const to = destinatario;
    const fileBuffer = await getGuidePdfBuffer(source);
    if (!fileBuffer?.length) {
      const err = new Error("guide_file_not_available");
      err.code = "GUIDE_FILE_NOT_AVAILABLE";
      throw err;
    }

    const typeLabel = guideTypeEmailLabel(source.tipo);
    const competenciaLabel = escapeHtml(source.competencia || "—");
    const typeLabelSafe = escapeHtml(typeLabel);
    // ⚠ `Guide.vencimento` é DATA CIVIL gravada em meia-noite UTC (6 de 6 conferidos em produção),
    // e `toLocaleDateString` sem fuso usava o do processo (`TZ=America/Sao_Paulo`) — o e-mail
    // anunciava ao CLIENTE um vencimento um dia ANTES do real. Ver `utils/dataCivil.js`.
    const vencFmt = source.vencimento ? escapeHtml(dataCivilBR(source.vencimento)) : null;

    const subject = `Sua guia de ${typeLabel} — ${source.competencia || "—"}`;
    // Nome do anexo = nome da guia (label + competência), sem tipo cru / origem SERPRO.
    const nomeGuia = typeLabel === "pagamento" ? "Guia" : typeLabel;
    const fileName = `${nomeGuia} ${source.competencia || "sem-competencia"}.pdf`.replace(/[\\/]+/g, "-");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "guide-pending-email-"));
    const tmpPath = path.join(tmpDir, fileName);
    await fs.writeFile(tmpPath, fileBuffer);
    const vencLine = vencFmt ? `<p>Vencimento: <strong>${vencFmt}</strong>.</p>` : "";
    const html = `
      <!doctype html>
      <html><body style="font-family:system-ui,Segoe UI,Arial,sans-serif;color:#1a1a1a;line-height:1.5;max-width:560px">
      <p>Olá,</p>
      <p>Aqui está sua guia de <strong>${typeLabelSafe}</strong> (competência <strong>${competenciaLabel}</strong>).</p>
      <p>O PDF segue em anexo.</p>
      ${vencLine}
      <p style="margin-top:1.5em">Um abraço,<br><strong>Equipe Altan Contabilidade</strong></p>
      </body></html>
    `;
    try {
      await validarDestinatariosAtuais(source.portalClientId, to);
      await conferirParcelasParaEnvio([source]);
      await conferirEnvioDasAntesEfeito(source, prisma, pedidoDireto);
      await conferirContextoCicloFiscal(prisma, { requireCompany: true, portalClientId: source.portalClientId });
      if (operationsGuard) await operationsGuard.beforeDispatch({ guide: source, canal: 'EMAIL', destino: to, pdfBytes: fileBuffer });
      const receipt = await emailService.send({
        to,
        subject,
        html,
        attachments: [{ path: tmpPath, filename: fileName }],
        beforeDispatch: async () => {
          await validarDestinatariosAtuais(source.portalClientId, to);
          await conferirParcelasParaEnvio([source]);
          await conferirContextoCicloFiscal(prisma, { requireCompany: true, portalClientId: source.portalClientId });
          await conferirEnvioDasAntesEfeito(source, prisma, pedidoDireto);
          if (operationsGuard) await operationsGuard.beginDispatch({ guide: source, canal: 'EMAIL', destino: to, pdfBytes: fileBuffer });
          operationsStarted = true;
        },
      });
      exigirAceiteIntegralEmail(receipt,to);
      if (operationsGuard) {
        if (!operationsStarted) throw Object.assign(new Error('O transporte não confirmou a guarda da prévia.'), { code: 'OPERATIONS_EMAIL_INDETERMINADO' });
        operationsReceipt = receipt;
      }
    } finally {
      if (fssync.existsSync(tmpPath)) {
        await fs.unlink(tmpPath).catch(() => {});
      }
      if (fssync.existsSync(tmpDir)) {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    await prisma.guide.update({
      where: { id: source.id },
      data: {
        emailStatus: "SENT",
        emailSentAt: new Date(),
        emailLastError: null,
        emailNextRetryAt: null,
      },
    });
    if (operationsGuard) await operationsGuard.completeDispatch({ guideId: source.id, receipt: operationsReceipt });
    return { guideId: source.id, status: "SENT", to };
  } catch (err) {
    if (!operationsStarted && (err?.code === 'forbidden' || err?.status === 403)) {
      const restaurada = await desfazerReservaEmailNegada(prisma, anterior, source.updatedAt);
      log.warn({ guideId: guide.id, autorId: pedidoDireto?.autorId, restaurada }, 'Envio recusado antes do transporte');
      return { guideId: guide.id, status: 'ERROR', code: 'forbidden', willRetry: false };
    }
    const uncertain = operationsStarted;
    const message = uncertain ? 'ENVIO_RESULTADO_INCERTO: O envio pode ter sido aceito. Concilie o histórico antes de qualquer nova tentativa.' : err?.message || 'unknown_error';
    const canRetry = !uncertain && !pedidoDireto && !operationsGuard && !err?.code?.startsWith('CICLO_FISCAL_') && !err?.code?.startsWith('AUTOMACAO_EMPRESA_') && attempts < MAX_ATTEMPTS;
    // Não sobrescrever outra revisão após substituição do documento.
    const registrarFalha = pedidoDireto && !uncertain
      ? data => prisma.guide.updateMany({
        where: {id:source.id,portalClientId:source.portalClientId,hash:source.hash,tipo:source.tipo,
          competencia:source.competencia,emailStatus:'SENDING',emailAttempts:attempts}, data,
      })
      : data => prisma.guide.update({where:{id:source.id},data});
    await registrarFalha({
        emailStatus: uncertain ? "SENDING" : pedidoDireto && envioAnterior ? "SENT" : "ERROR",
        emailLastError: message,
        emailNextRetryAt: canRetry ? calcNextRetryAt(attempts) : null,
    });
    return {
      guideId: source.id,
      status: "ERROR",
      reason: message,
      code: uncertain ? 'OPERATIONS_EMAIL_INDETERMINADO' : err?.code || "GUIDE_EMAIL_SEND_ERROR",
      willRetry: canRetry,
      attempts,
    };
  }
}

export async function runGuideEmailWorkerOnce(options = {}) {
  const policy = await conferirContextoCicloFiscal();
  const ignoradas = Array.isArray(options.ignorarGuideIds) ? options.ignorarGuideIds.map(String) : [];
  const batchSize = Math.min(
    MAX_BATCH_SIZE,
    Math.max(1, Number(options.batchSize) || DEFAULT_BATCH_SIZE)
  );
  const locked = await acquireLock();
  if (!locked) return { skipped: true, reason: "lock_active" };
  try {
    const now = new Date();
    // Mesma pergunta do envio em lote, mesma fonte (`guideContract`). A diferença é só o `now`:
    // aqui guia em ERROR espera a janela de retry; no envio manual, não.
    const guides = [];
    const bloqueadas = [];
    const visitadas = new Set(ignoradas);
    while (guides.length < batchSize) {
    const pagina = await prisma.guide.findMany({
      include: { parcelamento: SELECT_PARCELA_ENVIO.parcelamento, parcela: SELECT_PARCELA_ENVIO.parcela },
      where: {
        status: "PROCESSED",
        ...(policy?.resumedAt ? { createdAt: { gt: new Date(policy.resumedAt) } } : {}),
        ...whereGuiaPendenteDeEnvio(now),
        ...(options.pedidoDireto?.empresas ? {portalClientId:{in:options.pedidoDireto.empresas}} : {}),
        ...(visitadas.size ? { id: { notIn: [...visitadas] } } : {}),
      },
      orderBy: { updatedAt: "asc" },
      take: batchSize,
    });
    const novas = pagina.filter(g => !visitadas.has(g.id));
    for (const guide of novas) {
      visitadas.add(guide.id);
      const bloqueio = bloqueioEnvioParcela(guide);
      if (bloqueio) bloqueadas.push({ guideId: guide.id, status: "SKIPPED", code: bloqueio.code, reason: bloqueio.message, willRetry: false });
      else guides.push(guide);
      if (guides.length === batchSize) break;
    }
    if (!novas.length || pagina.length < batchSize) break;
    }

    const emailService = new EmailService();
    const results = [...bloqueadas];
    for (const guide of guides) {
      // processa em série para evitar burst no provedor
      // eslint-disable-next-line no-await-in-loop
      try {
        results.push(await comAutomacaoEmpresa(guide.portalClientId, () => processOneGuide({ guide, emailService,
          pedidoDireto: options.pedidoDireto && { autorId:options.pedidoDireto.autorId, esperado:guide },
        }), prisma, { scheduledAt: guide.createdAt }));
      } catch (err) {
        results.push({ guideId: guide.id, status: 'ERROR', code: err.status === 403 ? 'forbidden' : err.code, reason: err.message, willRetry: false });
      }
    }

    return {
      skipped: false,
      total: results.length,
      sent: results.filter((r) => r.status === "SENT").length,
      errors: results.filter((r) => r.status === "ERROR").length,
      results,
    };
  } finally {
    await releaseLock();
  }
}

export async function runGuideEmailWorkerSelected({ guideIds, operationsGuard = null, pedidoDireto = null }) {
  const esperados = new Map(pedidoDireto?.guias?.map(g => [g.id, { ...g }]));
  const normalizedIds = Array.isArray(guideIds)
    ? [...new Set(guideIds.map((id) => String(id || "").trim()).filter(Boolean))]
    : [];
  if (!normalizedIds.length) {
    return {
      skipped: false,
      total: 0,
      sent: 0,
      errors: 0,
      results: [],
    };
  }
  const locked = await acquireLock();
  if (!locked) return { skipped: true, reason: "lock_active" };
  try {
    const guides = await prisma.guide.findMany({
      where: {
        id: { in: normalizedIds },
        status: "PROCESSED",
      },
      orderBy: { updatedAt: "asc" },
    });
    const guideById = new Map(guides.map((guide) => [guide.id, guide]));
    const emailService = new EmailService();
    const results = [];
    for (const guideId of normalizedIds) {
      const guide = guideById.get(guideId);
      if (!guide) {
        results.push({
          guideId,
          status: "ERROR",
          reason: "guide_not_found_or_not_processed",
          code: "GUIDE_NOT_FOUND_OR_NOT_PROCESSED",
          willRetry: false,
        });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      try {
        results.push(await comAutomacaoEmpresa(guide.portalClientId, () => processOneGuide({
          guide, emailService, operationsGuard,
          pedidoDireto: pedidoDireto && { autorId:pedidoDireto.autorId, esperado:esperados.get(guideId) },
        })));
      } catch (err) {
        results.push({ guideId: guide.id, status: 'ERROR', code: err.status === 403 ? 'forbidden' : err.code, reason: err.message, willRetry: false });
      }
    }
    return {
      skipped: false,
      total: normalizedIds.length,
      sent: results.filter((r) => r.status === "SENT").length,
      errors: results.filter((r) => r.status === "ERROR").length,
      results,
    };
  } finally {
    await releaseLock();
  }
}

export async function runGuideEmailWorkerLoop() {
  // ciclo curto para "drain" sem bloquear
  const intervalMs = 60 * 1000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const policy = await conferirAutomacaoCicloFiscal();
      const result = await comAutomacaoCicloFiscal(policy, () => runGuideEmailWorkerOnce());
      log.info({ result }, "Ciclo do guideEmailWorker concluído");
    } catch (err) {
      log.error({ err: err?.message || err }, "Erro no ciclo do guideEmailWorker");
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

if (process.argv[1] && process.argv[1].endsWith("guideEmailWorker.js")) {
  const isOnce = process.argv.includes("--once");
  if (isOnce) {
    runGuideEmailWorkerOnce()
      .then((result) => {
        log.info({ result }, "guideEmailWorker --once finalizado");
        process.exit(0);
      })
      .catch((err) => {
        log.error({ err: err?.message || err }, "guideEmailWorker --once falhou");
        process.exit(1);
      });
  } else {
    runGuideEmailWorkerLoop().catch((err) => {
      log.error({ err: err?.message || err }, "guideEmailWorker loop fatal");
      process.exit(1);
    });
  }
}

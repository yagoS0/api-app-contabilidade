jest.mock("../../infrastructure/db/prisma.js", () => ({ prisma: {} }));
import { claimScheduledRun, finishScheduledRun, runScheduledRoutine } from "../scheduledRoutineService.js";
import { comAutomacaoEmpresa, conferirAutorizacaoDasAutomatica, execucaoDasAutomaticaAtual } from '../../application/fiscal/automacaoCicloFiscalContext.js';

function memoryDb() {
  const rows = new Map();
  return { rows, appSetting: {
    findUnique: jest.fn(async ({ where }) => rows.has(where.key) ? structuredClone(rows.get(where.key)) : null),
    create: jest.fn(async ({ data }) => {
      if (rows.has(data.key)) throw Object.assign(new Error("unique"), { code: "P2002" });
      rows.set(data.key, structuredClone(data)); return data;
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      const row = rows.get(where.key);
      if (!row || JSON.stringify(row.value) !== JSON.stringify(where.value.equals)) return { count: 0 };
      rows.set(where.key, { ...row, ...structuredClone(data) }); return { count: 1 };
    }),
  } };
}
const config = { enabled: true, day: 9, hour: 7 };
const now = new Date("2026-09-09T10:00:05Z");

test.each(['rotina', 'agenda', 'owner', 'lease', 'empresa', 'competencia', 'suspensao', 'global', 'agenda_desligada'])('DAS revalida autorização existente depois de alterar %s', async alteracao => {
  jest.useFakeTimers().setSystemTime(now);
  const db = memoryDb();
  const runtime = { enabled: true, rotinas: { das: config }, consumerSecret: 'SYNTHETIC_NOT_COPIED' };
  db.rows.set('serpro_runtime_settings', { key: 'serpro_runtime_settings', value: runtime });
  let enabled = true;
  let status = 'ATIVA';
  db.companyRotina = { findUnique: jest.fn(async () => ({ enabled })) };
  db.portalClient = { findUnique: jest.fn(async ({ where }) => ({ id: where.id, companyId: 'legacy', status })) };
  db.company = { findUnique: jest.fn(async () => ({ regimeTributario: 'SIMPLES' })) };
  try {
    await runScheduledRoutine('das', config, async () => comAutomacaoEmpresa('portal', async () => {
      const entrada = { portalClientId: 'portal', competencia: '2026-08' };
      const execucao = await conferirAutorizacaoDasAutomatica(db, entrada);
      expect(execucaoDasAutomaticaAtual().portalClientId).toBe('portal');
      expect(execucao.configuracaoDas).toEqual({ enabled: true, agenda: config });
      expect(JSON.stringify(db.rows.get(execucao.key))).not.toContain('SYNTHETIC_NOT_COPIED');
      if (alteracao === 'rotina') enabled = false;
      if (alteracao === 'agenda') runtime.rotinas.das = { ...config, day: 10 };
      if (alteracao === 'owner') db.rows.get(execucao.key).value.owner = 'outro';
      if (alteracao === 'lease') db.rows.get(execucao.key).value.leaseUntil = now.toISOString();
      if (alteracao === 'empresa') entrada.portalClientId = 'outra';
      if (alteracao === 'competencia') entrada.competencia = '2026-07';
      if (alteracao === 'suspensao') status = 'SUSPENSA';
      if (alteracao === 'global') runtime.enabled = false;
      if (alteracao === 'agenda_desligada') runtime.rotinas.das = { ...config, enabled: false };
      await expect(conferirAutorizacaoDasAutomatica(db, entrada)).rejects.toMatchObject({ code: 'AUTOMACAO_DAS_CONTEXTO_INVALIDO' });
      return {};
    }, db), { now, db });
  } finally { jest.useRealTimers(); }
});

test('ADN diário: disputa, alteração de horário e reinício não repetem o dia reservado', async () => {
  const db = memoryDb(), daily = { enabled: true, frequency: 'DAILY', day: 1, hour: 7 };
  const claims = await Promise.all([1, 2].map(() => claimScheduledRun({ routine: 'coleta_documental_adn', config: daily, now, db })));
  expect(claims.filter(Boolean)).toHaveLength(1);
  await finishScheduledRun(claims.find(Boolean), { failed: 1 }, null, { db, now });
  expect(await claimScheduledRun({ routine: 'coleta_documental_adn', config: { ...daily, hour: 8 }, now: new Date('2026-09-09T11:00:05Z'), db })).toBeNull();
  expect(await claimScheduledRun({ routine: 'coleta_documental_adn', config: daily, now: new Date('2026-09-10T11:00:05Z'), db })).toBeNull();
  expect(await claimScheduledRun({ routine: 'coleta_documental_adn', config: daily, now: new Date('2026-09-10T10:00:05Z'), db })).not.toBeNull();
});
test("duas instâncias disputam o mesmo horário, só uma adquire", async () => {
  const db = memoryDb();
  const claims = await Promise.all([1, 2].map(() => claimScheduledRun({ routine: "das", config, now, db })));
  expect(claims.filter(Boolean)).toHaveLength(1);
});
test("sucesso persistido impede repetição após reinício", async () => {
  const db = memoryDb(); const claim = await claimScheduledRun({ routine: "das", config, now, db });
  await finishScheduledRun(claim, { failed: 0 }, null, { db, now });
  expect(await claimScheduledRun({ routine: "das", config, now: new Date(now.getTime() + 60000), db })).toBeNull();
});
test("falha nunca gera nova consulta no mesmo horário ou nos dias seguintes", async () => {
  const db = memoryDb();
  const claim = await claimScheduledRun({ routine: "das", config, now, db });
  await finishScheduledRun(claim, { failed: 1 }, null, { db, now });
  expect(db.rows.get(claim.key).value.retryAt).toBeNull();
  for (const delta of [1000, 16 * 60000, 24 * 3600000, 48 * 3600000]) {
    expect(await claimScheduledRun({ routine: "das", config, now: new Date(now.getTime() + delta), db })).toBeNull();
  }
  expect(await claimScheduledRun({ routine: "das", config, now: new Date("2026-10-09T10:00:05Z"), db })).not.toBeNull();
});
test("reserva expirada não repete chamada de resultado desconhecido", async () => {
  const db = memoryDb();
  const first = await claimScheduledRun({ routine: "das", config, now, db });
  const next = await claimScheduledRun({ routine: "das", config, now: new Date(now.getTime() + 6 * 60000), db });
  expect(next).toBeNull();
  expect(db.rows.get(first.key).value.attempts).toBe(1);
});

test("registro antigo com retry pendente também não autoriza nova consulta", async () => {
  const db = memoryDb();
  const claim = await claimScheduledRun({ routine: "das", config, now, db });
  db.rows.get(claim.key).value = { ...claim.value, status: "FAILED", retryAt: now.toISOString() };
  expect(await claimScheduledRun({ routine: "das", config, now, db })).toBeNull();
});

test("suspensão do processo além da reserva impede a próxima chamada mesmo antes do timer", async () => {
  jest.useFakeTimers().setSystemTime(now);
  const db = memoryDb();
  try {
    await expect(runScheduledRoutine("das", config, async ({ assertActive }) => {
      jest.setSystemTime(new Date(now.getTime() + 6 * 60000));
      assertActive();
    }, { now, db })).rejects.toMatchObject({ code: "SCHEDULE_LEASE_LOST" });
    expect([...db.rows.values()][0].value.status).toBe("FAILED");
  } finally { jest.useRealTimers(); }
});

test.each([{ parcelasErro: 1 }, { extratoErro: 1 }, { errors: 2 }, { naoConferiveis: 1 }, { avisosPendentes: 1 }, { solicitacoesWhatsapp: {avisosPendentes:1} }])("falha parcial não aparece como conclusão: %j", async (result) => {
  const db = memoryDb();
  const claim = await claimScheduledRun({ routine: "parcelamento", config, now, db });
  await finishScheduledRun(claim, result, null, { db, now });
  expect(db.rows.get(claim.key).value.status).toBe("FAILED");
});

test('envio diário reserva uma vez e pausa/retomada não recuperam slots anteriores',async()=>{
 const db=memoryDb(),daily={enabled:true,frequency:'DAILY',day:1,hour:7};
 const claim=await claimScheduledRun({routine:'simples_envio_guias',config:daily,now,db});expect(claim).toBeTruthy();
 await finishScheduledRun(claim,null,new Error('transporte incerto'),{db,now});
 expect(await claimScheduledRun({routine:'simples_envio_guias',config:daily,now:new Date(now.getTime()+60000),db})).toBeNull();
 expect(await claimScheduledRun({routine:'simples_envio_guias',config:{...daily,enabled:false},now:new Date('2026-09-10T10:00:00Z'),db})).toBeNull();
 expect(await claimScheduledRun({routine:'simples_envio_guias',config:daily,now:new Date('2026-09-10T12:00:00Z'),db})).toBeNull();
});

test.each([
  ["pagamento", { divergentes: 1 }, "FAILED"],
  ["pagamento", { truncado: true }, "FAILED"],
  ["pagamento", { partial: true }, "FAILED"],
  ["pagamento", { pendentes: 1 }, "FAILED"],
  ["pagamento", { naoLocalizado: 1, partial: false }, "SUCCEEDED"],
  ["pagamento", { foraDaAgenda: 2, partial: false }, "SUCCEEDED"],
  ["conferencia", { divergentes: 1 }, "SUCCEEDED"],
])("agenda %s preserva cobertura e não repete o slot %j", async (routine, result, status) => {
  const db = memoryDb();
  const claim = await claimScheduledRun({ routine, config, now, db });
  await finishScheduledRun(claim, result, null, { db, now });
  expect(db.rows.get(claim.key).value).toMatchObject({ status, result, retryAt: null });
  expect(await claimScheduledRun({ routine, config, now, db })).toBeNull();
});

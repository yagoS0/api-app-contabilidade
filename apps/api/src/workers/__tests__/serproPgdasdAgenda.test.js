// Fronteira documental simulada; leitura de conteúdo/identidade tem testes do adaptador real.
jest.mock('../../composition/documentosPgdas.js', () => ({ consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, { declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId }, dasManual: g?.source === 'UPLOAD' && g?.mockProvaManual ? { guiaId: g.id, hash: g.hash, numeroDeclaracao: String(c?.pgdasNumeroDeclaracao || '') } : undefined }) }));
jest.mock("../../config.js", () => ({ log: {}, INTEGRACAO_SERPRO_PARCELAMENTO: true }));
jest.mock("../../infrastructure/db/prisma.js", () => ({ prisma: { serproChamada: { findFirst: jest.fn() }, portalClient: { findMany: jest.fn() }, company: { findMany: jest.fn() }, guide: { findFirst: jest.fn() }, parcelamento: { findMany: jest.fn() }, companyMonthlyCircular: { findUnique: jest.fn() } } }));
jest.mock("../../application/guides/GuideLockService.js", () => ({ acquireGuideLease: jest.fn(async () => ({ assertActive() {}, release: jest.fn() })) }));
jest.mock("../../application/guides/GuideScheduledEmailService.js", () => ({ resolveCompanyNotificationEmail: jest.fn(async () => null) }));
jest.mock("../../application/fiscal/serpro/SerproRuntimeSettings.js", () => ({ getSerproRuntimeSettings: jest.fn(async () => ({ enabled: true, rotinas: { das: { enabled: true }, extrato: { enabled: true }, parcelamento: { enabled: true } } })) }));
jest.mock("../../application/fiscal/serpro/SerproProcurationService.js", () => ({ SerproProcurationService: jest.fn(() => ({ checkCompanyProcuration: jest.fn(async () => ({ status: "ATIVA", systems: ["00146"] })) })) }));
jest.mock("../../application/fiscal/serpro/CaptureSerproGuidesService.js", () => ({ capturePgdasGuideForCompany: jest.fn(async () => ({ guide: { guideId: "das" } })) }));
jest.mock("../../application/fiscal/lp/LucroPresumidoProvisaoService.js", () => ({ capturarLpDaCompetencia: jest.fn() }));
jest.mock("../../application/fiscal/serpro/SerproPgdasDeclaracaoService.js", () => ({ syncPgdasByCompetencia: jest.fn() }));
jest.mock("../../application/fiscal/serpro/CaptureSerproParcelaService.js", () => ({ capturarParcelaGuideForCompany: jest.fn(async () => ({ ok: true, parcelas: [] })) }));
jest.mock("../../application/fiscal/serpro/ParcelamentoDescobertaService.js", () => ({ prepararAcompanhamentoParcelamentosEmpresa: jest.fn(async () => ({ ok: true, resultados: [] })) }));
jest.mock("../../application/fiscal/serpro/SerproExecutionLogService.js", () => ({ createSerproExecutionLog: jest.fn() }));
jest.mock("../../application/fiscal/serpro/CompanyRotinasService.js", () => ({ idsComRotinaAtiva: jest.fn(async () => new Set(["empresa"])) }));
jest.mock("../runRoutineLoop.js", () => ({ runRoutineLoop: jest.fn() }));

import { acquireGuideLease } from "../../application/guides/GuideLockService.js";
import { createHash } from 'node:crypto';
import { prisma } from "../../infrastructure/db/prisma.js";
import { capturePgdasGuideForCompany } from "../../application/fiscal/serpro/CaptureSerproGuidesService.js";
import { syncPgdasByCompetencia } from "../../application/fiscal/serpro/SerproPgdasDeclaracaoService.js";
import { prepararAcompanhamentoParcelamentosEmpresa } from "../../application/fiscal/serpro/ParcelamentoDescobertaService.js";
import { capturarParcelaGuideForCompany } from "../../application/fiscal/serpro/CaptureSerproParcelaService.js";
import { runSerproPgdasdWorkerOnce } from "../serproPgdasdWorker.js";

// Borda documental simulada explicitamente; os testes PG/PDF do lote17 exercitam a prova real.
function documentoCustodiado(competencia = '2026-08', source = 'SERPRO') {
  const pdfBytes = Buffer.from('DAS sintético identificado');
  const hash = createHash('sha256').update(pdfBytes).digest('hex');
  return { id: 'das', portalClientId: 'empresa', competencia, source, tipo: 'SIMPLES', status: 'PROCESSED', parcelamentoId: null, numeroParcela: null, parcela: null, sourceFileId: null, storageKey: null, storageUrl: null, pdfBytes, hash,
    ...(source === 'UPLOAD' ? { mockProvaManual: true } : { extracted: { custodiaDas: { numeroDeclaracao: '123', portalClientId: 'empresa', competencia, hash } } }) };
}
function correspondeWhere(row, where) {
  const valueMatches = (value, filter) => {
    if (Buffer.isBuffer(filter)) return Buffer.isBuffer(value) && value.equals(filter);
    if (filter === null) return value == null;
    if (typeof filter !== 'object') return value === filter;
    if (Array.isArray(filter.path)) {
      const { path, ...conditions } = filter;
      return valueMatches(path.reduce((current, field) => current?.[field], value), conditions);
    }
    return Object.entries(filter).every(([op, expected]) => {
      if (op === 'in') return expected.includes(value);
      if (op === 'notIn') return !expected.includes(value);
      if (op === 'not') return !valueMatches(value, expected);
      if (op === 'startsWith') return typeof value === 'string' && value.startsWith(expected);
      if (op === 'equals') return valueMatches(value, expected);
      throw Error('Unsupported fixture filter: ' + op);
    });
  };
  return Object.entries(where).every(([field, filter]) => {
    if (field === 'AND') return (Array.isArray(filter) ? filter : [filter]).every(f => correspondeWhere(row, f));
    if (field === 'OR') return filter.some(f => correspondeWhere(row, f));
    if (field === 'NOT') return !(Array.isArray(filter) ? filter : [filter]).some(f => correspondeWhere(row, f));
    return valueMatches(row[field], filter);
  });
}
function selecionarDocumento(guia) {
  // Apply where before select: a PROCESSED query must never return a PENDING preparation.
  return async ({ where = {}, select }) => !correspondeWhere(guia, where) ? null
    : select ? Object.fromEntries(Object.keys(select).filter(k => select[k]).map(k => [k, guia[k]])) : guia;
}

const circularCompleta = { portalClientId: 'empresa', competencia: '2026-08', pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'declaracao', pgdasReciboFileId: 'recibo', dasTotal: 100 };
beforeEach(() => {
  jest.clearAllMocks();
  prisma.serproChamada.findFirst.mockResolvedValue(null);
  prisma.portalClient.findMany.mockResolvedValue([{ id: "empresa", cnpj: "12345678000100", companyId: "legacy" }]);
  prisma.company.findMany.mockResolvedValue([{ id: "legacy", regimeTributario: "SIMPLES" }]);
  prisma.guide.findFirst.mockResolvedValue(null);
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(null);
  prisma.parcelamento.findMany.mockResolvedValue([{ id: "acordo", numeroParcelamento: "1", aberturaEntryId: null }]);
  prepararAcompanhamentoParcelamentosEmpresa.mockResolvedValue({ ok: true, resultados: [] });
  capturarParcelaGuideForCompany.mockResolvedValue({ ok: true, parcelas: [] });
});

test("horário DAS não executa outras rotinas e não exige e-mail", async () => {
  const result = await runSerproPgdasdWorkerOnce({ routines: ["das"], competencia: "2026-08" });
  expect(result.captured).toBe(1);
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
  expect(prepararAcompanhamentoParcelamentosEmpresa).not.toHaveBeenCalled();
  expect(prisma.guide.findFirst.mock.calls[0][0].where).toMatchObject({ parcelamentoId: null, OR: [{ sourceFileId: null }, { NOT: { sourceFileId: { startsWith: "PARC-" } } }] });
});

test('DAS mensal local em conferência impede consultas automáticas sem afirmar disponibilidade ou exigir ator novo', async () => {
  prisma.guide.findFirst.mockImplementation(async ({ where, select }) =>
    select?.id && where.status?.notIn ? { id: 'existente-em-conferencia' } : null);
  const result = await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-08' });
  expect(result.results[0].status).toBe('aguardando_conferencia');
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
  expect(SerproProcurationService.mock.results.at(-1).value.checkCompanyProcuration).not.toHaveBeenCalled();
});

test('011 P1 preparação PENDING vinculada à reserva conclui custódia somente local', async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(circularCompleta);
  const guia = documentoCustodiado();
  guia.status = 'PENDING';
  guia.extracted = { pgdasNumeroDeclaracao: '123', preparacaoCustodiaDas: true, rawPayload: { sintetico: true }, operacaoDas: { reservaId: 'reserva-local' } };
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(guia));
  const reserva = { id: 'reserva-local', cnpj: '12345678000100', competencia: '2026-08', idSistema: 'PGDASD', idServico: 'GERARDAS12', status: 'incerta' };
  prisma.serproChamada.findFirst.mockImplementation(async ({ where }) => correspondeWhere(reserva, where) ? reserva : null);
  await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-08' });
  expect(capturePgdasGuideForCompany).toHaveBeenCalledWith({ portalClientId: 'empresa', competencia: '2026-08',
    existingGuideId: 'das', somenteDocumentos: true, somenteRecuperacaoLocal: true });
  expect(SerproProcurationService.mock.results.at(-1).value.checkCompanyProcuration).not.toHaveBeenCalled();
});

test.each(['cancelled', 'other-pa', 'other-reservation'])('011 P1 never resumes an ineligible preparation: %s', async mode => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(circularCompleta);
  const guia = { ...documentoCustodiado(), status: mode === 'cancelled' ? 'CANCELLED' : 'PENDING',
    competencia: mode === 'other-pa' ? '2026-07' : '2026-08',
    extracted: { preparacaoCustodiaDas: true, rawPayload: { sintetico: true }, operacaoDas: { reservaId: 'reserva-local' } } };
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(guia));
  const reserva = { id: mode === 'other-reservation' ? 'outra-reserva' : 'reserva-local', cnpj: '12345678000100',
    competencia: guia.competencia, idSistema: 'PGDASD', idServico: 'GERARDAS12', status: 'incerta' };
  prisma.serproChamada.findFirst.mockImplementation(async ({ where }) => correspondeWhere(reserva, where) ? reserva : null);
  await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-08' });
  expect(capturePgdasGuideForCompany.mock.calls.some(([args]) => args.existingGuideId === guia.id || args.somenteRecuperacaoLocal)).toBe(false);
  if (mode === 'other-reservation') expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  // Cancellation or another PA does not prohibit a distinct new inclusion authorized by43.8.
});

test("contrato antigo acompanha sem abertura contábil e mesmo fora do Simples", async () => {
  prisma.company.findMany.mockResolvedValue([{ id: "legacy", regimeTributario: "LUCRO_PRESUMIDO" }]);
  await runSerproPgdasdWorkerOnce({ routines: ["parcelamento"] });
  expect(capturarParcelaGuideForCompany).toHaveBeenCalledTimes(1);
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  const where = prisma.parcelamento.findMany.mock.calls[0][0].where;
  expect(where.aberturaEntryId).toBeUndefined();
  expect(where.OR).toContainEqual({ fiscalSituacao: null });
});

test("falha de localização persiste no resumo da agenda", async () => {
  prepararAcompanhamentoParcelamentosEmpresa.mockResolvedValue({ ok: false, resultados: [{ ok: false, reason: "Procuração insuficiente" }] });
  const result = await runSerproPgdasdWorkerOnce({ routines: ["parcelamento"] });
  expect(result.parcelasErro).toBe(1);
  expect(result.parcelaResults[0].reason).toBe("Procuração insuficiente");
});

test("captura indisponível não equivale a nenhuma parcela devida", async () => {
  capturarParcelaGuideForCompany.mockResolvedValue({ ok: false, reason: "modalidade_nao_suportada", parcelas: [] });
  const result = await runSerproPgdasdWorkerOnce({ routines: ["parcelamento"] });
  expect(result.parcelasErro).toBe(1);
});


test("documentos do fechamento completos dispensam inclusive consulta de procuração", async () => {
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(documentoCustodiado()));
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ ...circularCompleta });
  const result = await runSerproPgdasdWorkerOnce({ routines: ["das", "extrato"], competencia: "2026-08" });
  expect(result.results[0].status).toBe("documentos_ja_recuperados");
  expect(result.extratoJaSincronizado).toBe(1);
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
  expect(SerproProcurationService.mock.results.at(-1).value.checkCompanyProcuration).not.toHaveBeenCalled();
});

test("SUCCESS sem recibo exige recuperação explícita, sem retry automático", async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ serproSyncStatus: "SUCCESS", pgdasNumeroDeclaracao: "123", pgdasDeclaracaoFileId: "declaracao" });
  const r = await runSerproPgdasdWorkerOnce({ routines: ["extrato"], competencia: "2026-08" });
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
  expect(r.extratoResults[0]).toMatchObject({ status: "documento_local_indisponivel", requerAcao: true });
});

test("procuração ativa para outro serviço não autoriza PGDAS", async () => {
  SerproProcurationService.mockImplementationOnce(() => ({ checkCompanyProcuration: jest.fn(async () => ({ status: "ATIVA", systems: ["00103"] })) }));
  const result = await runSerproPgdasdWorkerOnce({ routines: ["das", "extrato"], competencia: "2026-08" });
  expect(result.skippedByProcuration).toBe(1);
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
});

import { SerproProcurationService } from "../../application/fiscal/serpro/SerproProcurationService.js";


test("consulta negativa aguarda conferência sem repetir chamadas", async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ serproSyncStatus: "NOT_FOUND" });
  const r = await runSerproPgdasdWorkerOnce({ routines: ["das", "extrato"], competencia: "2026-08" });
  expect(r.results[0].status).toBe("aguardando_conferencia");
  expect(r.extratoJaSincronizado).toBe(0);
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
});
test("DAS histórico sem declaração vigente não impede recuperar extrato ausente", async () => {
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(documentoCustodiado()));
  await runSerproPgdasdWorkerOnce({ routines: ["das", "extrato"], competencia: "2026-08" });
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(syncPgdasByCompetencia).toHaveBeenCalledTimes(1);
});


test("DAS por upload encerra rotina sem procuração ou captura", async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ ...circularCompleta, competencia: '2026-09' });
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(documentoCustodiado('2026-09', 'UPLOAD')));
  const result = await runSerproPgdasdWorkerOnce({ routines: ["das"], competencia: "2026-09" });
  expect(result.results[0].status).toBe("documentos_ja_recuperados");
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(SerproProcurationService.mock.results.at(-1).value.checkCompanyProcuration).not.toHaveBeenCalled();
});


test('monitoramento da próxima competência só recupera documentos, sem pedir contabilidade', async () => {
  await runSerproPgdasdWorkerOnce({ routines: ['das', 'extrato'], competencia: '2026-10' });
  expect(capturePgdasGuideForCompany).toHaveBeenCalledWith({ portalClientId: 'empresa', competencia: '2026-10', somenteDocumentos: true });
  expect(syncPgdasByCompetencia).toHaveBeenCalledWith({ portalClientId: 'empresa', competencia: '2026-10', somenteDocumentos: true });
});

test('procuração ausente bloqueia DAS e extrato na competência seguinte', async () => {
  SerproProcurationService.mockImplementationOnce(() => ({ checkCompanyProcuration: jest.fn(async () => ({ status: 'AUSENTE' })) }));
  await runSerproPgdasdWorkerOnce({ routines: ['das', 'extrato'], competencia: '2026-10' });
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
});

// Caracterização 4.4: worker real com capacidades fiscais simuladas.
test('44: reinício relê PDF persistido e não solicita nova captura', async () => {
  capturePgdasGuideForCompany.mockImplementationOnce(async () => {
    prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ ...circularCompleta, competencia: '2026-10' });
    prisma.guide.findFirst.mockImplementation(selecionarDocumento(documentoCustodiado('2026-10')));
    return { guide: { guideId: 'das' } };
  });
  const first = await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-10' });
  const restarted = await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-10' });
  expect(first.captured).toBe(1);
  expect(restarted.results[0].status).toBe('documentos_ja_recuperados');
  expect(capturePgdasGuideForCompany).toHaveBeenCalledTimes(1);
});

test('44: revogação posterior à seleção não é relida pelo worker antes da captura', async () => {
  let active = true, checked = false;
  const check = jest.fn(async () => { checked = true; return { status: active ? 'ATIVA' : 'REVOGADA', systems: ['00146'] }; });
  SerproProcurationService.mockImplementationOnce(() => ({ checkCompanyProcuration: check }));
  acquireGuideLease.mockImplementationOnce(async () => ({ assertActive() { if (checked) active = false; }, release: jest.fn() }));
  await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-10' });
  expect(active).toBe(false);
  expect(check).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledWith({ portalClientId: 'empresa', reutilizar: true });
  expect(capturePgdasGuideForCompany).toHaveBeenCalledTimes(1);
  // Não afirma aceite externo nem validade de procuração revogada: transporte é simulado.
});

test('44: timeout é erro técnico, não ausência documental confirmada', async () => {
  capturePgdasGuideForCompany.mockRejectedValueOnce(Object.assign(new Error('timeout simulado'), { code: 'SERPRO_REQUEST_FAILED', retryable: true }));
  const result = await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-10' });
  expect(result.results[0]).toMatchObject({ status: 'error', error: 'SERPRO_REQUEST_FAILED', retryable: true });
  expect(result.captured).toBe(0);
  expect(capturePgdasGuideForCompany).toHaveBeenCalledTimes(1);
});

test.each([false, true])('DAS com bytes, pendência de custódia/reserva (%s), aguarda contador sem consulta automática', async reservaIncerta => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(circularCompleta);
  const guia = documentoCustodiado();
  if (!reservaIncerta) guia.extracted = {};
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(guia));
  prisma.serproChamada.findFirst.mockResolvedValue(reservaIncerta ? { id: 'reserva', status: 'incerta' } : null);
  const result = await runSerproPgdasdWorkerOnce({ routines: ['das'], competencia: '2026-08' });
  expect(result.results.some(item => item.status === 'documentos_ja_recuperados')).toBe(false);
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(result.results[0].status).toBe('aguardando_conferencia');
  expect(prisma.serproChamada.findFirst).toHaveBeenCalledWith({ where: {
    cnpj: '12345678000100', competencia: '2026-08', idSistema: 'PGDASD',
    idServico: { in: ['GERARDAS12', 'GERARDASCOBRANCA17'] }, status: { in: ['reservada', 'incerta'] },
  } });
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
});

test('LP68 agenda informa ordem indefinida sem registrar emissão', async () => {
  const { getSerproRuntimeSettings } = require('../../application/fiscal/serpro/SerproRuntimeSettings.js');
  const { capturarLpDaCompetencia } = require('../../application/fiscal/lp/LucroPresumidoProvisaoService.js');
  getSerproRuntimeSettings.mockResolvedValueOnce({ enabled:true, rotinas:{ presumido:{enabled:true} } });
  prisma.company.findMany.mockResolvedValue([{ id:'legacy', regimeTributario:'LUCRO_PRESUMIDO' }]);
  const aviso = {code:'LP_ORDEM_DECLARACAO_INDEFINIDA',message:'Não foi possível identificar a declaração vigente.'};
  capturarLpDaCompetencia.mockResolvedValueOnce({ok:true,skipped:'ordem_indefinida',warnings:[aviso],debitos:[]});
  const resultado = await runSerproPgdasdWorkerOnce({ routines:['presumido'], competencia:'2026-08' });
  expect(resultado.results).toEqual([expect.objectContaining({
    status:'error', retryable:false, error:aviso.code, reason:aviso.message, warnings:[aviso],
  })]);
});

test('recusa pendente da guia não se torna sucesso ao reutilizar documentos', async () => {
  prisma.guide.findFirst.mockImplementation(selecionarDocumento(documentoCustodiado()));
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ ...circularCompleta, metadata:{guideFetchError:{code:'GUIA_ALTERADA'}} });
  const out = await runSerproPgdasdWorkerOnce({routines:['das','extrato'], competencia:'2026-08'});
  expect(out.extratoJaSincronizado).toBe(0);
  expect(out.extratoResults[0]).toMatchObject({status:'extrato_incompleto',requerAcao:true,code:'GUIA_ALTERADA'});
  expect(syncPgdasByCompetencia).not.toHaveBeenCalled();
});

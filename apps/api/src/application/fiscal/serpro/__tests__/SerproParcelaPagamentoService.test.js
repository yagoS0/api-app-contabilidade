jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {
  parcela: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  portalClient: { findUnique: jest.fn() }, guide: { findUnique: jest.fn(), updateMany: jest.fn() }, $transaction: jest.fn(), appSetting: { findUnique: jest.fn(), upsert: jest.fn(), create: jest.fn(), update: jest.fn() },
} }));
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { document: "11111111000191" } })) }));
jest.mock("../SerproParcelamentoService.js", () => ({ SerproParcelamentoService: jest.fn() }));
jest.mock("../../../guides/AvisoPagamentoService.js", () => ({ avisarPagamentoNaoConfirmado: jest.fn(async () => ({ status: "JA_ENVIADO" })) }));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { SerproParcelamentoService } from "../SerproParcelamentoService.js";
import { confirmarPagamentoParcela, confirmarPagamentosParcelasEmLote } from "../SerproParcelaPagamentoService.js";
const raw = { status: 200, dados: { numeroParcelamento: 123, paDasGerado: 202609, numeroParcela: 3,
  dataPagamento: 20260920, valorPagoArrecadacao: 100, pagamentoDebitos: [{ discriminacoesDebito: [{ principal: 100, juros: 0, multa: 0, total: 100 }] }] } };
const consultar = jest.fn();
let ledger;
const revisao = new Date("2026-09-20T12:00:00Z");
const item = extra => ({ id: "p", updatedAt: revisao, parcelamentoId: "contrato", portalClientId: "empresa", anoMesParcela: "202609", numeroParcela: 3, valorPrevisto: 100,
  parcelamento: { tipo: "PARCSN", numeroParcelamento: "123" }, ...extra });
beforeEach(() => {
  jest.clearAllMocks();
  ledger = new Map();
  prisma.appSetting.findUnique.mockImplementation(async ({ where }) => ledger.get(where.key) || null);
  prisma.appSetting.create.mockImplementation(async ({ data }) => {
    if (ledger.has(data.key)) throw Object.assign(new Error("Reserva duplicada"), { code: "P2002" });
    ledger.set(data.key, data); return data;
  });
  prisma.appSetting.update.mockImplementation(async ({ where, data }) => {
    if (!ledger.has(where.key)) throw Object.assign(new Error("Reserva inexistente"), { code: "P2025" });
    const row = { ...ledger.get(where.key), ...data }; ledger.set(where.key, row); return row;
  });
  prisma.appSetting.upsert.mockImplementation(async ({ create }) => { ledger.set(create.key, create); return create; });
  jest.useFakeTimers().setSystemTime(new Date("2026-09-24T15:00:00Z"));
  prisma.parcela.findFirst.mockResolvedValue(item({}));
  prisma.parcela.updateMany.mockResolvedValue({ count: 1 });
  prisma.portalClient.findUnique.mockResolvedValue({ cnpj: "22222222000191" });
  prisma.$transaction.mockImplementation(fn => fn(prisma));
  prisma.$queryRaw = jest.fn(async () => [{ id: "contrato", cnpj: "22222222000191" }]);
  consultar.mockResolvedValue({ raw });
  SerproParcelamentoService.mockImplementation(() => ({ consultarPagamentoParcela: consultar }));
});
test("negativa de parcela não é consultada novamente no automático após vínculo/novo PDF", async () => {
  const guiaAtual = { id: "g-estavel", portalClientId: "empresa", parcelamentoId: "contrato", updatedAt: revisao };
  prisma.guide.findUnique.mockResolvedValue(guiaAtual);
  const p = item({ guia: guiaAtual, guiaId: "g-estavel", origem: "GUIA", vencimento: "2026-09-20" });
  prisma.parcela.findFirst.mockResolvedValue(p);
  consultar.mockResolvedValue({ raw: { ...raw, dados: { ...raw.dados, dataPagamento: null, valorPagoArrecadacao: null } } });
  await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p", scheduledAt: "2026-09-24T15:00:00Z" });
  prisma.parcela.findFirst.mockResolvedValue({ ...p, id: "p-vinculada", parcelamento: { tipo: "PARCSN", numeroParcelamento: "456" } });
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p-vinculada", scheduledAt: "2026-09-25T15:00:00Z" })).toMatchObject({ skipped: "conferencia_manual" });
  expect(consultar).toHaveBeenCalledTimes(1);
  const guia = ledger.get("pagamento_auto_tentativa:guia:g-estavel").value;
  const parcela = ledger.get("pagamento_auto_tentativa:parcela:p").value;
  expect(guia).toMatchObject({ status: "REVISAO", resultado: "NAO_LOCALIZADO", companyId: "empresa", guideId: "g-estavel", parcelaId: "p" });
  expect(guia.claim).toMatch(/^[a-f0-9-]{36}$/i); expect(parcela.claim).toBe(guia.claim);
  expect(prisma.appSetting.create).toHaveBeenCalledTimes(2);
});
test("500 negativas encerradas não escondem a próxima parcela elegível", async () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({ updatedAt: revisao, id: `p${i}`, portalClientId: "empresa" }));
  prisma.parcela.findMany.mockImplementation(async ({ where, take }) => rows.filter(p => !where.id?.notIn?.includes(p.id)).slice(0, take));
  prisma.parcela.findFirst.mockImplementation(async ({ where }) => item({ id: where.id, origem: "GUIA", vencimento: "2026-09-20" }));
  // Semear apenas negativas reais: configuração e reservas novas não são negativas legadas.
  for (let i = 0; i < 500; i++) {
    const key = `pagamento_auto_negativo:parcela:p${i}`;
    ledger.set(key, { key, value: { status: "CONFERENCIA_MANUAL" } });
  }
  const r = await confirmarPagamentosParcelasEmLote({ portalClientIds: ["empresa"], scheduledAt: "2026-09-24T15:00:00Z" });
  expect(r.total).toBe(501); expect(r.consultas).toBe(1); expect(consultar).toHaveBeenCalledTimes(1);
  expect(ledger.get("pagamento_auto_tentativa:parcela:p500").value).toMatchObject({ status: "PAGA", resultado: "PAGA", parcelaId: "p500", companyId: "empresa" });
  expect(prisma.appSetting.create).toHaveBeenCalledTimes(1);
});
afterEach(() => jest.useRealTimers());
test("confirma sem guia e sem abertura contábil, sem criar nenhum lançamento", async () => {
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ pago: true, status: "CONFIRMADO" });
  expect(consultar).toHaveBeenCalledWith(expect.objectContaining({ tipo: "PARCSN", numeroParcelamento: 123, anoMesParcela: 202609 }));
  const data = prisma.parcela.updateMany.mock.calls.at(-1)[0].data;
  expect(data).toMatchObject({ pagamentoStatus: "CONFIRMADO", valorPago: 100, pagamentoEm: new Date("2026-09-20Z") });
  expect(data).not.toHaveProperty("origemBaixa");
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});
test("MEI usa sua modalidade e confirmação não requer regime atual da empresa", async () => {
  prisma.parcela.findFirst.mockResolvedValue(item({ parcelamento: { tipo: "PARCMEI", numeroParcelamento: "123" } }));
  await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" });
  expect(consultar.mock.calls[0][0].tipo).toBe("PARCMEI");
});
test.each([{ origemBaixa: "MANUAL" }, { pagamentoStatus: "CONFIRMADO" }, { guia: { paymentStatus: "PAID" } }])("preserva baixa/confirmacao existente sem custo: %j", async extra => {
  prisma.parcela.findFirst.mockResolvedValue(item(extra));
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ skipped: "already_paid" });
  expect(consultar).not.toHaveBeenCalled();
});
test("reserva concorrente perdida não faz consulta", async () => {
  prisma.parcela.updateMany.mockResolvedValue({ count: 0 });
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ skipped: "consulta_em_andamento" });
  expect(consultar).not.toHaveBeenCalled();
});
test("erro de procuração mantém pagamento anterior e registra motivo", async () => {
  consultar.mockRejectedValueOnce(Object.assign(new Error("Sem permissão"), { code: "SEM_PROCURACAO" }));
  await expect(confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).rejects.toMatchObject({ code: "SEM_PROCURACAO" });
  expect(prisma.parcela.updateMany.mock.calls.at(-1)[0].data).toEqual({ pagamentoErro: "SEM_PROCURACAO" });
});
test("lease perdida antes de iniciar não lê nem consulta", async () => {
  await expect(confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p", assertActive: () => { throw Error("lease"); } })).rejects.toThrow("lease");
  expect(prisma.parcela.findFirst).not.toHaveBeenCalled();
});
test("intervalo mínimo persistido impede repetição mesmo em chamada manual", async () => {
  prisma.parcela.findFirst.mockResolvedValue(item({ pagamentoConsultadoEm: new Date("2026-09-24T14:59:00Z") }));
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p", force: true })).toMatchObject({ skipped: "intervalo_minimo" });
  expect(consultar).not.toHaveBeenCalled();
});
test("correção de permissão permite nova tentativa manual após 15min sem liberar o lote diário", async () => {
  prisma.parcela.findFirst.mockResolvedValue(item({ pagamentoConsultadoEm: new Date("2026-09-24T14:44:00Z"), pagamentoErro: "SEM_PROCURACAO" }));
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ skipped: "intervalo_minimo" });
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p", force: true })).toMatchObject({ pago: true });
  expect(consultar).toHaveBeenCalledTimes(1);
});
test("PDF capturado após vencimento com fields.composicao não invalida pagamento original sem juros", async () => {
  prisma.parcela.findFirst.mockResolvedValue(item({ valorPrevisto: 110, guia: { valor: 110, extracted: { fields: {
    composicao: [{ codigo: "1001", principal: 100, juros: 10, multa: 0, total: 110 }],
  } } } }));
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ pago: true });
});
test("composição parcial do PDF não reduz o limiar para quitar pagamento incompleto", async () => {
  prisma.parcela.findFirst.mockResolvedValue(item({ valorPrevisto: 110, guia: { valor: 110, extracted: { fields: {
    composicao: [{ codigo: "1001", principal: 50, juros: 10, multa: 0, total: 60 }],
  } } } }));
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ pago: false, status: "DIVERGENTE" });
});
test("contrato excluído não gera chamada individual", async () => {
  prisma.parcela.findFirst.mockResolvedValue(item({ parcelamento: { tipo: "PARCSN", status: "EXCLUIDO", numeroParcelamento: "123" } }));
  expect(await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" })).toMatchObject({ skipped: "contrato_excluido" });
  expect(consultar).not.toHaveBeenCalled();
});
test("lote inclui anteriores e exclui futuro, prioriza nunca consultadas e passa de 500 com orçamento explícito", async () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({ updatedAt: revisao, id: `p${String(i).padStart(4, "0")}`, portalClientId: "empresa" }));
  prisma.parcela.findMany.mockImplementation(async ({ where, take }) => rows.filter(r => !(where.id?.notIn || []).includes(r.id)).slice(0, take));
  prisma.parcela.findFirst.mockImplementation(async ({ where }) => item({ id: where.id, pagamentoStatus: "CONFIRMADO" }));
  const r = await confirmarPagamentosParcelasEmLote({ portalClientIds: ["empresa"], limite: 600 });
  expect(r.total).toBe(501);
  expect(prisma.parcela.findMany.mock.calls[0][0]).toMatchObject({ where: { anoMesParcela: { not: null, lte: "202609" } },
    orderBy: [{ pagamentoConsultadoEm: { sort: "asc", nulls: "first" } }, { id: "asc" }] });
  expect(consultar).not.toHaveBeenCalled();
  expect(prisma.parcela.findMany.mock.calls[0][0].where.parcelamento.status).toEqual({ not: "EXCLUIDO" });
  expect(prisma.parcela.findMany.mock.calls[0][0].where).toMatchObject({ baixadaEm: null, guia: { isNot: { baixada: true } } });
});

test('mudança na versão da parcela após a consulta não produz confirmação aparente', async () => {
  prisma.parcela.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
  await expect(confirmarPagamentoParcela({ portalClientId: 'empresa', parcelaId: 'p' }))
    .rejects.toMatchObject({ code: 'GUIA_ALTERADA', status: 409 });
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

test('revogação na transação da parcela impede a alteração do pagamento', async () => {
  const assertActive = jest.fn(async tx => {
    if (tx && consultar.mock.calls.length) throw Object.assign(new Error('negado'), { status: 403 });
  });
  await expect(confirmarPagamentoParcela({ portalClientId: 'empresa', parcelaId: 'p', assertActive }))
    .rejects.toMatchObject({ status: 403 });
  expect(prisma.parcela.updateMany).toHaveBeenCalledTimes(1);
  expect(prisma.parcela.updateMany.mock.calls[0][0].data).not.toHaveProperty('pagamentoStatus');
});

test("competência mensal limita a seleção no banco antes da consulta, inclusive para parcelas sem guia", async () => {
  const p = item({ competencia: "2026-09" });
  prisma.parcela.findMany.mockResolvedValueOnce([p]).mockResolvedValueOnce([]);
  prisma.parcela.findFirst.mockResolvedValue(p);
  await confirmarPagamentosParcelasEmLote({ portalClientIds: ["empresa"], competencia: "2026-09" });
  expect(prisma.parcela.findMany.mock.calls[0][0].where).toMatchObject({
    competencia: "2026-09", anoMesParcela: { equals: "202609", lte: "202609" },
  });
  expect(consultar).toHaveBeenCalledTimes(1);
});

test("retificação do mês da guia entre seleção e leitura recusa a consulta paga", async () => {
  const p = item({ competencia: "2026-09", guiaId: "g",
    guia: { id: "g", updatedAt: revisao, portalClientId: "empresa", parcelamentoId: "contrato", competencia: "2026-08" } });
  prisma.parcela.findMany.mockResolvedValueOnce([p]).mockResolvedValueOnce([]);
  prisma.parcela.findFirst.mockResolvedValue(p);
  await expect(confirmarPagamentosParcelasEmLote({ portalClientIds: ["empresa"], porEmpresa: true,
    authorizeCompany: jest.fn(), competencia: "2026-09" })).rejects.toMatchObject({status: 409});
  expect(consultar).not.toHaveBeenCalled();
  expect(prisma.parcela.updateMany).not.toHaveBeenCalled();
});

test("retorno sem pagamento não libera recálculo nem apaga indício de pagamento parcial", async () => {
  const p = item({ pagamentoStatus: "DIVERGENTE", pagamentoErro: "PAGAMENTO_PARCIAL", pagamentoEvidencia: { valorPago: 35 } });
  prisma.parcela.findFirst.mockResolvedValue(p);
  consultar.mockResolvedValue({ raw: { ...raw, dados: { ...raw.dados, dataPagamento: null, valorPagoArrecadacao: null } } });
  const r = await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" });
  expect(r).toMatchObject({ pago: false, motivo: "PAGAMENTO_PARCIAL", status: "DIVERGENTE" });
  for (const [{ data }] of prisma.parcela.updateMany.mock.calls) {
    expect(data.pagamentoErro).toBe("PAGAMENTO_PARCIAL");
    expect(data).not.toHaveProperty("pagamentoEvidencia");
  }
});

test("quitação posterior mantém prova do pagamento parcial", async () => {
  const anterior = { valorPago: 35 };
  prisma.parcela.findFirst.mockResolvedValue(item({ pagamentoStatus: "DIVERGENTE", pagamentoErro: "PAGAMENTO_PARCIAL", pagamentoEvidencia: anterior }));
  await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" });
  expect(prisma.parcela.updateMany.mock.calls.at(-1)[0].data).toMatchObject({
    pagamentoStatus: "CONFIRMADO", pagamentoErro: null, pagamentoEvidencia: { parcialAnterior: anterior },
  });
});

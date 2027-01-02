import {adaptarGuias} from './fixtureCandidatosDas.js';
// Fronteira de leitura documental simulada; conteúdo e identidade são cobertos pelo leitor real.
jest.mock('../../../../composition/documentosPgdas.js', () => ({ ...jest.requireActual('../../../../composition/documentosPgdas.js'), consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, {
    declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId },
  }) }));
// Cache documental e gerador REAL; apenas persistência e integrações são sintéticas.
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {} }));
jest.mock("../SerproHttpClient.js", () => ({ SerproHttpClient: jest.fn(() => { throw new Error("rede_proibida"); }) }));
jest.mock("../CaptureSerproGuidesService.js", () => ({ capturePgdasGuideForCompany: jest.fn(() => { throw new Error("rede_proibida"); }) }));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { syncPgdasByCompetencia } from "../SerproPgdasDeclaracaoService.js";
import { SerproHttpClient } from "../SerproHttpClient.js";

function fixture(extra = {}, semContas = false) {
  const circular = { id: "circ", portalClientId: "c", competencia: "2026-09", serproSyncStatus: "SUCCESS", pgdasNumeroDeclaracao: "123", pgdasDeclaracaoFileId: "pdf", pgdasReciboFileId: "rec", receitaBruta: 100, receitaServicos: 100, dasTotal: 10, ...extra };
  const entries = [];
  Object.assign(prisma, {
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
    appSetting: { findMany: jest.fn(async () => []) },
    portalClient: { findUnique: jest.fn(async () => ({ id: "c", cnpj: "11222333000181" })) },
    guide: { findFirst: jest.fn(async () => null) },
    companyMonthlyCircular: { findUnique: jest.fn(async () => ({ ...circular })), update: jest.fn(async ({ data }) => Object.assign(circular, data)) },
    accountingEntryRule: { findFirst: jest.fn(async () => semContas ? null : ({ id: "regra", debitAccountCode: "D", creditAccountCode: "C", descriptionTemplate: "Teste {{competencia}}", entryDateStrategy: "LAST_DAY_OF_MONTH" })) },
    accountingHistorico: { findMany: jest.fn(async () => []) },
    accountingEntry: {
      findFirst: jest.fn(async ({ where }) => entries.find(e => e.eventType === where.eventType) || null),
      create: jest.fn(async ({ data }) => { const e = { ...data, id: `e${entries.length}`, lines: data.lines.createMany.data }; entries.push(e); return e; }),
      update: jest.fn(async ({ where, data }) => { const e = entries.find(e => e.id === where.id); Object.assign(e, data); const { lines, ...returned } = e; return returned; }),
    },
    accountingEntryLine: {
      deleteMany: jest.fn(async ({ where }) => { entries.find(e => e.id === where.entryId).lines = []; }),
      createMany: jest.fn(async ({ data }) => { for (const line of data) entries.find(e => e.id === line.entryId).lines.push(line); return { count: data.length }; }),
    },
  });
  adaptarGuias(prisma);
  prisma.$queryRaw = jest.fn(async () => []);
  prisma.$transaction = jest.fn(async fn => fn(prisma));
  return { circular, entries, sync: (options = {}) => syncPgdasByCompetencia({ portalClientId: "c", competencia: "2026-09", ...options }) };
}
beforeEach(() => jest.clearAllMocks());
test.each([{ receitaBruta: null }, { dasTotal: null }, { receitaBruta: undefined }, { receitaBruta: "" }])("PDF não supre valores ausentes %j", async patch => {
  const t = fixture(patch); const out = await t.sync();
  expect(out.accounting).toMatchObject({ ok: false, reason: "extrato_incompleto" });
  expect(t.entries).toHaveLength(0); expect(t.circular.hasAccountingDivergence).toBe(true);
  expect(SerproHttpClient).not.toHaveBeenCalled();
});
test("zero explícito é completo, distinto de ausente", async () => {
  const t = fixture({ receitaBruta: 0, receitaServicos: 0, dasTotal: 0 });
  expect((await t.sync()).accounting).toMatchObject({ ok: true, generatedEntries: [], divergences: [] });
  expect(t.circular.hasAccountingDivergence).toBe(false);
});
test("cache somenteDocumentos depois normal e repetição usam gerador sem rede", async () => {
  const t = fixture();
  await t.sync({ somenteDocumentos: true }); expect(t.entries).toHaveLength(0);
  const first = await t.sync(); expect(first.accounting.generatedEntries).toHaveLength(2);
  expect(t.entries).toHaveLength(2);
  const second = await t.sync(); expect(second.accounting.generatedEntries.every(e => e.action === "noop")).toBe(true);
  expect(t.entries).toHaveLength(2); expect(SerproHttpClient).not.toHaveBeenCalled();
});
test("mês fechado mantém cache documental e recusa geração", async () => {
  const t = fixture({ fechadoContabilEm: new Date() });
  expect((await t.sync()).accounting).toMatchObject({ ok: false, reason: "mes_fechado" });
  expect(t.entries).toHaveLength(0);
  expect((await t.sync({ somenteDocumentos: true })).accounting.somenteDocumentos).toBe(true);
});
test("atualização recria partidas sem contas e conserva divergência", async () => {
  const t = fixture({}, true);
  await t.sync();
  t.circular.receitaBruta = 200; t.circular.receitaServicos = 200;
  const out = await t.sync();
  expect(out.accounting.generatedEntries).toContainEqual(expect.objectContaining({ eventType: "RECEITA_SERVICO", action: "updated" }));
  expect(out.accounting.divergences).toContainEqual(expect.objectContaining({ eventType: "RECEITA_SERVICO", message: expect.stringMatching(/contas pendentes/) }));
  expect(t.entries.find(e => e.eventType === "RECEITA_SERVICO").lines.every(l => l.conta === "")).toBe(true);
  expect(t.circular.hasAccountingDivergence).toBe(true);
});
test("falha de persistência nunca retorna contabilização bem sucedida", async () => {
  const t = fixture(); prisma.accountingEntry.create.mockRejectedValueOnce(new Error("banco indisponível"));
  await expect(t.sync()).rejects.toThrow("banco indisponível");
  expect(SerproHttpClient).not.toHaveBeenCalled();
});

test.each([
  { receitaServicos: 0 },
  { receitaServicos: null },
  { receitaServicos: 40 },
  { receitaServicos: 120 },
  { receitaServicos: -100, receitaVendasSemST: 200 },
  { receitaServicos: "ilegível" },
  { receitaServicos: 40, metadata: { parsedPgdas: { receitaOutros: 60, atividades: [{ categoria: "outro", receita: 60 }] } } },
  { metadata: { parsedPgdas: { receitaOutros: 10 } } },
])("segregação incompleta não fabrica receita e mantém DAS válido: %j", async patch => {
  const t = fixture(patch);
  const out = await t.sync();
  expect(out.accounting.divergences).toContainEqual(expect.objectContaining({ reason: "receita_segregacao_incompleta" }));
  expect(t.circular.hasAccountingDivergence).toBe(true);
  expect(t.circular.accountingDivergenceMessage).toMatch(/segregação/);
  expect(t.entries.map(e => e.eventType)).toEqual(["DAS_SIMPLES"]);
  expect(t.entries[0].lines.map(l => Number(l.valor))).toEqual([10, 10]);
  await t.sync();
  expect(t.entries).toHaveLength(1);
  expect(SerproHttpClient).not.toHaveBeenCalled();
});

test.each(["RASCUNHO", "EXPORTADO"])("extração parcial preserva receita %s já existente", async status => {
  const t = fixture();
  await t.sync();
  const receita = t.entries.find(e => e.eventType === "RECEITA_SERVICO");
  receita.status = status;
  const antes = JSON.stringify(receita);
  t.circular.receitaServicos = 40;
  const out = await t.sync();
  expect(JSON.stringify(receita)).toBe(antes);
  expect(t.entries).toHaveLength(2);
  expect(out.accounting.generatedEntries.every(e => e.eventType === "DAS_SIMPLES")).toBe(true);
  expect(out.accounting.divergences).toContainEqual(expect.objectContaining({ reason: "receita_segregacao_incompleta" }));
});

test("correção da segregação permite retomar sem duplicar DAS e resolve pendência", async () => {
  const t = fixture({ receitaServicos: 0 });
  await t.sync();
  t.circular.receitaServicos = 60;
  t.circular.receitaVendasSemST = 30;
  t.circular.receitaVendasComST = 10;
  const out = await t.sync();
  expect(out.accounting.divergences).toEqual([]);
  expect(t.circular.hasAccountingDivergence).toBe(false);
  expect(t.circular.accountingDivergenceMessage).toBeNull();
  expect(t.entries).toHaveLength(4);
  expect(t.entries.filter(e => e.eventType === "DAS_SIMPLES")).toHaveLength(1);
});

test("segregação incompleta em mês fechado não altera partidas nem divergência persistida", async () => {
  const t = fixture();
  await t.sync();
  t.circular.receitaServicos = 0;
  t.circular.fechadoContabilEm = new Date();
  const antes = JSON.stringify({ circular: t.circular, entries: t.entries });
  prisma.companyMonthlyCircular.update.mockClear();
  expect((await t.sync()).accounting.reason).toBe("mes_fechado");
  expect(JSON.stringify({ circular: t.circular, entries: t.entries })).toBe(antes);
  expect(prisma.companyMonthlyCircular.update).not.toHaveBeenCalled();
});

test("zero bruto não aceita receita segregada positiva como mês zerado", async () => {
  const t = fixture({ receitaBruta: 0, receitaServicos: 100, dasTotal: 0 });
  const out = await t.sync();
  expect(out.accounting.divergences).toContainEqual(expect.objectContaining({ reason: "receita_segregacao_incompleta" }));
  expect(t.entries).toHaveLength(0);
});

test.each([0.01, 0.02])("tolerância não transforma receita de %s em ausência ou zero", async valor => {
  for (const patch of [{ receitaBruta: valor, receitaServicos: 0 }, { receitaBruta: 0, receitaServicos: valor }]) {
    const t = fixture({ ...patch, dasTotal: 0 });
    const out = await t.sync();
    expect(out.accounting.divergences).toContainEqual(expect.objectContaining({ reason: "receita_segregacao_incompleta" }));
    expect(t.circular.hasAccountingDivergence).toBe(true);
    expect(t.entries).toHaveLength(0);
  }
});

test.each([99.98, 100.02])("preserva tolerância de arredondamento entre total e segregação positivos: %s", async valor => {
  const t = fixture({ receitaServicos: valor });
  const out = await t.sync();
  expect(out.accounting.divergences).toEqual([]);
  expect(t.entries.map(e => e.eventType)).toEqual(["RECEITA_SERVICO", "DAS_SIMPLES"]);
});

import { createHash } from "node:crypto";
import { markGuidePaidBySerpro, markGuideOpenBySerpro } from "../../../guides/GuidePaymentStatusService.js";
import { capturePgdasGuideForCompany } from "../CaptureSerproGuidesService.js";
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: "12345678000199" } }) }));
jest.mock("../../../guides/GuideStorageService.js", () => ({ GuideStorageService: { create: () => ({ upload: async ({ key }) => ({ key, url: key }) }) } }));
jest.mock("../../../../composition/custodiaSn.js", () => ({ registrarCustodiaPgdas: jest.fn(), registrarCustodiaDasPgdas: jest.fn() }));
jest.mock("../../../guides/GuidePaymentStatusService.js", () => ({ markGuidePaidBySerpro: jest.fn(), markGuideOpenBySerpro: jest.fn() }));
jest.mock("pdf-parse", () => jest.fn(async () => ({ text: "Receita Bruta Informada: R$ 0,00\nValor Total do Documento\n95,00" })));

function sincronizacaoComValores(modo) {
  markGuidePaidBySerpro.mockImplementation(async ({ publicarIndice, guiaEsperada }) => {
    await publicarIndice(prisma, guiaEsperada);
    return guiaEsperada;
  });
  const t = fixture({ pgdasNumeroDeclaracao: "122", dasNumeroDocumento: "654321", dasPago: true, dasStatus: "SUCCESS_PAID" });
  const pdfBytes = Buffer.from("%PDF-DAS");
  const hash = createHash("sha256").update(pdfBytes).digest("hex");
  const guia = {
    id: "g", tipo: "SIMPLES", source: "SERPRO", status: "PROCESSED", portalClientId: "c",
    competencia: "2026-09", cnpj: "11222333000181", hash, pdfBytes, updatedAt: new Date(), valor: 100,
    extracted: { numeroDocumento: "123456", custodiaDas: { portalClientId: "c", competencia: "2026-09", hash, numeroDeclaracao: "123" } },
  };
  if (modo === "documento") guia.extracted.numeroDocumento = "654321";
  if (modo === "versao") guia.extracted.custodiaDas.numeroDeclaracao = "122";
  if (modo === "valor") guia.valor = 95;
  if (modo === "hash") guia.pdfBytes = Buffer.from("alterado");
  if (modo !== "ausente") prisma.guide.findFirst.mockResolvedValue(guia);
  prisma.guide.findUnique = jest.fn(async () => guia);
  if (modo === "duplicada") prisma.guide.findMany.mockResolvedValue([guia, { ...guia, id: "outra" }]);
  if (modo === "preparacao") guia.extracted.preparacaoCustodiaDas = true;
  prisma.serproChamada = { findFirst: jest.fn(async () => modo === "incerta" ? { status: "incerta" } : null) };
  prisma.companyMonthlyCircular.updateMany = jest.fn(async () => ({ count: 0 }));
  prisma.appSetting.upsert = jest.fn(async ({ create }) => create);
  const indiceDas = modo === "vazio" ? undefined : { ...(modo === "contraditorio" ? { pago: false } : {}), numeroDas: "123456", dasPago: true, principal: 95, multa: 2, juros: modo === "soma" ? 4 : 3, total: 100 };
  const post = jest.fn(async (_, body) => ({ dados: JSON.stringify(body.pedidoDados.idServico === "CONSDECLARACAO13"
    ? { numeroDeclaracao: "123", indiceDas }
    : { numeroDeclaracao: "123", declaracao: { pdf: "JVBERi0x" }, recibo: { pdf: "JVBERi0x" } }) }));
  SerproHttpClient.mockImplementation(() => ({ post }));
  return { ...t, post };
}

test.each(["ok", "ausente", "documento", "versao", "valor", "hash", "soma", "duplicada", "preparacao", "incerta"])("116 extrato e provisão independem da quitação (%s)", async modo => {
  const t = sincronizacaoComValores(modo);
  const out = await t.sync({ atualizar: true });
  expect(out.accounting.ok).toBe(true);
  expect(t.circular).toMatchObject({ pgdasNumeroDeclaracao: "123", dasTotal: 95, serproSyncStatus: "SUCCESS" });
  expect(t.entries.map(e => e.eventType)).toEqual(["DAS_SIMPLES"]);
  expect(t.entries[0].lines.map(l => Number(l.valor))).toEqual([95, 95]);
  if (modo === "ok") {
    expect(out.dasIndex).toMatchObject({ numeroDocumento: "123456", dasPago: true });
    expect(t.circular).toMatchObject({ dasNumeroDocumento: "123456", dasPago: true });
    expect(markGuidePaidBySerpro).toHaveBeenCalledTimes(1);
  } else {
    expect(out.dasIndex).toBeNull();
    expect(out.guideFetchError?.code).toBe("DAS_PAGAMENTO_INDISPONIVEL");
    expect(t.circular).toMatchObject({ dasNumeroDocumento: "654321", dasPago: true, metadata: {
      dasFinanceiroPreservado: { numeroDeclaracao: "122", dasPago: true },
    } });
    expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
  }
  expect(markGuideOpenBySerpro).not.toHaveBeenCalled();
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  const repeticao = await t.sync();
  expect(repeticao.guideFetchError?.code).toBe(out.guideFetchError?.code);
  expect(t.entries).toHaveLength(1);
  expect(t.post).toHaveBeenCalledTimes(2);
});

test("116 pagamento inconclusivo não reabre nem lança em mês fechado", async () => {
  const t = sincronizacaoComValores("ausente");
  const fechamento = new Date();
  t.circular.fechadoContabilEm = fechamento;
  const out = await t.sync({ atualizar: true });
  expect(out.accounting).toMatchObject({ ok: false, reason: "mes_fechado" });
  expect(t.circular).toMatchObject({ pgdasNumeroDeclaracao: "123", dasTotal: 95, fechadoContabilEm: fechamento });
  expect(t.entries).toHaveLength(0);
  expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
});

test.each(["arquivo","empresa","retificacao","transmitida"])("118 não reaproveita referência de outra revisão (%s)",async modo=>{
  const t = sincronizacaoComValores("ok");
  if (modo === "retificacao") t.circular.metadata = { dasRetificacao: { estado:"PENDENTE",numeroDeclaracaoAnterior:"123" } };
  if (modo === "transmitida") prisma.apuracaoSnapshot.findUnique.mockResolvedValue({
    estado:"transmitida", numeroDeclaracao:"124", portalClientId:"c", competencia:"2026-09", transmitidoEm:new Date(),
  });
  const update = prisma.companyMonthlyCircular.update.getMockImplementation();
  prisma.companyMonthlyCircular.update.mockImplementation(async args=>{
    const atual = await update(args);
    if (args.data.serproSyncStatus === "SUCCESS") {
      if (modo === "arquivo") prisma.companyMonthlyCircular.findUnique.mockResolvedValue({...atual,pgdasDeclaracaoFileId:"outra-versao"});
      if (modo === "empresa") prisma.portalClient.findUnique.mockResolvedValue({id:"c",cnpj:"22222222000191"});
    }
    return atual;
  });
  await t.sync({ atualizar:true }).catch(e=>{if(!["SN_DAS_CUSTODIA_PENDENTE","GUIA_ALTERADA"].includes(e.code))throw e;});
  expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
  expect(markGuideOpenBySerpro).not.toHaveBeenCalled();
});

test.each(["vazio", "contraditorio"])("120 extrato zerado e índice %s", async modo => {
  const t = sincronizacaoComValores(modo);
  Object.assign(t.circular, { dasPago: false, dasStatus: "SUCCESS_OPEN" });
  require("pdf-parse").mockResolvedValueOnce({ text: "Receita Bruta Informada: R$ 0,00\nValor Total do Documento\n0,00" });
  const out = await t.sync({ atualizar: true });
  expect(t.circular.dasTotal).toBe(0);
  if (modo === "contraditorio") {
    expect(t.circular).toMatchObject({ dasNumeroDocumento: "654321", dasPago: false, dasStatus: "SUCCESS_OPEN" });
    expect(out.guideFetchError?.code).toBe("DAS_PAGAMENTO_INDISPONIVEL");
  } else {
    expect(out.guideFetchError).toBeFalsy();
    expect(t.circular.dasStatus).toBe("NOT_FOUND");
  }
  expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
});

test.each(["forbidden", "GUIA_ALTERADA"])("124 recusa tardia %s conserva pagamento anterior e avisa no cache", async code => {
  const t = sincronizacaoComValores("ok");
  Object.assign(t.circular, { dasPago: false, dasStatus: "SUCCESS_OPEN" });
  prisma.companyMonthlyCircular.updateMany.mockImplementation(async ({ data }) => {
    Object.assign(t.circular, data);
    return { count: 1 };
  });
  let antes;
  markGuidePaidBySerpro.mockImplementationOnce(async () => {
    antes = t.circular.dasStatus;
    throw Object.assign(new Error("recusa"), { code });
  });
  const primeira = await t.sync({ atualizar: true });
  const cache = await t.sync();
  const { resultadoExtrato } = require("../../../../../../web/src/features/fiscal/serpro/lib/consultaResultado.js");
  expect(antes).toBe("SUCCESS_OPEN");
  expect(cache.reutilizado).toBe(true);
  for (const result of [primeira, cache]) {
    expect(result).toMatchObject({
      guide: null, guideFetchError: { code }, dasIndex: null,
      circular: { dasPago: false, dasStatus: "SUCCESS_OPEN", dasNumeroDocumento: "654321" },
      accounting: { ok: true },
    });
    expect(resultadoExtrato({ ok: true, result }).ok).toBe(false);
  }
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(t.entries.map(e => e.eventType)).toEqual(["DAS_SIMPLES"]);
  expect(t.entries[0].lines.map(l => Number(l.valor))).toEqual([95, 95]);
  expect(t.post).toHaveBeenCalledTimes(2);
  expect(markGuidePaidBySerpro).toHaveBeenCalledTimes(1);
});

test("124 troca após sucesso invalida o índice no cache sem nova consulta ou baixa", async () => {
  const t = sincronizacaoComValores("ok");
  const primeira = await t.sync({ atualizar: true });
  expect(primeira.dasIndex).toMatchObject({ dasPago: true, numeroDocumento: "123456" });
  const guia = await prisma.guide.findUnique({ where: { id: "g" } });
  prisma.guide.findFirst.mockResolvedValue({ ...guia, updatedAt: new Date(+guia.updatedAt + 1000) });
  const cache = await t.sync();
  expect(cache).toMatchObject({
    reutilizado: true, guide: null, dasIndex: null,
    guideFetchError: { code: "DAS_PAGAMENTO_INDISPONIVEL" },
  });
  expect(t.post).toHaveBeenCalledTimes(2);
  expect(markGuidePaidBySerpro).toHaveBeenCalledTimes(1);
  expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
  expect(t.entries.map(e => e.eventType)).toEqual(["DAS_SIMPLES"]);
});

test.each(['SUCCESS','NOT_FOUND'])('cache %s mantém pendência de autorização anterior sem negar acesso ao próximo operador',async status=>{
  const {comContextoSerpro}=require('../serproCallContext.js');
  const t=fixture({serproSyncStatus:status,serproLastSyncAt:new Date(), metadata:{
    ultimaConsultaPgdas:{ausenciaConfirmada:true}, guideFetchError:{code:'forbidden',message:'privado'},
  }});
  const out=await comContextoSerpro({userId:'outro'},()=>t.sync());
  expect(out.guideFetchError).toMatchObject({code:'forbidden',anterior:true});
  expect(out.guideFetchError.message).not.toBe('privado');
  expect(out.dasIndex).toBeNull();
  expect(SerproHttpClient).not.toHaveBeenCalled();
});

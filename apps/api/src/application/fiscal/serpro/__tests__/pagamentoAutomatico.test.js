jest.mock('../../../../composition/documentosPgdas.js',()=>({consultarDisponibilidadePgdas:jest.fn(async()=>({das:true,extrato:true}))}));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: { guide: { findUnique: jest.fn(), findMany: jest.fn() }, appSetting: { findUnique: jest.fn(), upsert: jest.fn() } } }));
jest.mock("../SerproPagtoWebService.js", () => ({ confirmarPagamento: jest.fn() }));
jest.mock("../SerproPgdasDeclaracaoService.js", () => ({ consultarDasIndexPorCompetencia: jest.fn() }));
jest.mock("../../../guides/GuideStorageService.js", () => ({ GuideStorageService: { create: jest.fn() } }));
jest.mock("../../../guides/GuidePaymentStatusService.js", () => ({ isGuidePaid: g => g.paymentStatus === "PAID", markGuideOpenBySerpro: jest.fn(), markGuidePaidByComprovante: jest.fn(), CHECK_RESULT_NAO_LOCALIZADO: "NAO_LOCALIZADO" }));
jest.mock("../../../guides/AvisoPagamentoService.js", () => ({ avisarPagamentoNaoConfirmado: jest.fn(async () => ({ status: "ENVIADO" })) }));
jest.mock("../../../accounting/InssPagamentoService.js", () => ({ gerarPagamentoInssFromGuide: jest.fn() }));
jest.mock("../../../accounting/parcelamento/ParcelamentoV2Service.js", () => ({ recalcularEstadosParcelasEmAberto: jest.fn(async () => ({})), gerarPagamentoParcelaFromGuide: jest.fn() }));
jest.mock("../CompanyRotinasService.js", () => ({ idsComRotinaAtiva: jest.fn(async () => new Set(["c"])) }));
jest.mock("../SerproParcelaPagamentoService.js", () => ({ confirmarPagamentoParcela: jest.fn(), confirmarPagamentosParcelasEmLote: jest.fn(async () => ({ total: 0, results: [] })) }));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { confirmarPagamento } from "../SerproPagtoWebService.js";
import { consultarDasIndexPorCompetencia } from "../SerproPgdasDeclaracaoService.js";
import { avisarPagamentoNaoConfirmado } from "../../../guides/AvisoPagamentoService.js";
import { confirmarPagamentoGuia, runPaymentConfirmationOnce } from "../SerproPaymentConfirmationService.js";
import { buscarPagamentoDaGuia } from "../buscarPagamentoDaGuia.js";
import { GuideStorageService } from "../../../guides/GuideStorageService.js";
import { markGuidePaidByComprovante } from "../../../guides/GuidePaymentStatusService.js";
import { gerarPagamentoInssFromGuide } from "../../../accounting/InssPagamentoService.js";
import { confirmarPagamentoParcela } from "../SerproParcelaPagamentoService.js";
const scheduledAt = "2026-09-24T11:00:00Z";
beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date("2026-09-24T15:00:00Z"));
  jest.clearAllMocks(); const ledger = new Map();
  prisma.$transaction = async run => run(prisma);
  prisma.appSetting.create = jest.fn(async ({data}) => {if(ledger.has(data.key))throw Object.assign(Error('duplicate'),{code:'P2002'});ledger.set(data.key,data);return data;});
  prisma.appSetting.update = jest.fn(async ({where,data}) => {ledger.set(where.key,{key:where.key,...data});return data;});
  prisma.appSetting.findUnique.mockImplementation(async ({ where }) => ledger.get(where.key));
  prisma.appSetting.upsert.mockImplementation(async ({ create }) => { ledger.set(create.key, create); return create; });
  prisma.guide.findUnique.mockResolvedValue({ id: "g", tipo: "SIMPLES", competencia: "2026-09", vencimento: "2026-09-20", portalClientId: "c", portalClient: { cnpj: "11111111000191" }, paymentStatus: "OPEN" });
  prisma.guide.findMany.mockResolvedValue([{ id: "g", tipo: "SIMPLES", competencia: "2026-09", portalClientId: "c" }]);
  prisma.companyMonthlyCircular={findUnique:jest.fn(async()=>({id:'circ',pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'file-123'}))};
  prisma.guide.findUnique.mockResolvedValue({id:'g',tipo:'SIMPLES',competencia:'2026-09',vencimento:'2026-09-20',portalClientId:'c',portalClient:{cnpj:'11111111000191'},paymentStatus:'OPEN',status:'PROCESSED',source:'SERPRO',hash:'hash-123',updatedAt:new Date('2026-09-24T14:00:00Z'),extracted:{numeroDocumento:'123',custodiaDas:{numeroDeclaracao:'123'}}});
  consultarDasIndexPorCompetencia.mockResolvedValue({ dasPago: false,numeroDeclaracao:'123',numeroDocumento:'123' });
  avisarPagamentoNaoConfirmado.mockResolvedValue({ status: "ENVIADO" });
});
afterEach(() => jest.useRealTimers());

test('busca da Circular recusa pagamento sem identidade documental', async () => {
  const g=await prisma.guide.findUnique();prisma.guide.findUnique.mockResolvedValue({...g,extracted:{}});
  await expect(buscarPagamentoDaGuia({guideId:'g'})).rejects.toMatchObject({code:'DAS_PAGAMENTO_INDISPONIVEL'});
  expect(consultarDasIndexPorCompetencia).not.toHaveBeenCalled();
  expect(markGuidePaidByComprovante).not.toHaveBeenCalled();
  expect(gerarPagamentoInssFromGuide).not.toHaveBeenCalled();
  expect(avisarPagamentoNaoConfirmado).not.toHaveBeenCalled();
});

test('busca de parcela usa o contrato e nunca o índice do DAS mensal', async () => {
  const g = await prisma.guide.findUnique();
  prisma.guide.findUnique.mockResolvedValue({ ...g, parcelamentoId: 'contrato' });
  prisma.parcela = { findFirst: jest.fn(async () => ({ id: 'parcela' })) };
  confirmarPagamentoParcela.mockResolvedValue({ ok: true, pago: true, origem: 'SERPRO', comprovante: { total: 100, dataArrecadacao: '2026-09-20' } });
  expect(await buscarPagamentoDaGuia({ guideId: 'g' })).toMatchObject({ encontrado: true, comprovante: { total: 100 } });
  expect(confirmarPagamentoParcela).toHaveBeenCalledWith(expect.objectContaining({ parcelaId: 'parcela', portalClientId: 'c' }));
  expect(consultarDasIndexPorCompetencia).not.toHaveBeenCalled();
  expect(confirmarPagamento).not.toHaveBeenCalled();
});

test.each([null, scheduledAt])('INSS salva PDF e confirma sem criar baixa no fluxo %s', async agenda => {
  const g = await prisma.guide.findUnique();
  prisma.guide.findUnique.mockResolvedValue({ ...g, tipo: 'INSS', extracted: { numeroDoc: '123' } });
  const upload = jest.fn(async () => ({ key: 'comprovante.pdf' }));
  GuideStorageService.create.mockReturnValue({ upload });
  confirmarPagamento.mockResolvedValue({ pago: true, comprovantePdfBuffer: Buffer.from('%PDF-test'),
    comprovante: { total: 110, principal: 100, juros: 10, multa: 0, confiavel: true, dataArrecadacaoBR: '20/09/2026' } });
  const r = agenda ? await confirmarPagamentoGuia({ guideId: 'g', scheduledAt: agenda }) : await buscarPagamentoDaGuia({ guideId: 'g' });
  expect(r.comprovantePdfFileId).toBe('comprovante.pdf');
  expect(upload).toHaveBeenCalledTimes(1);
  expect(markGuidePaidByComprovante).toHaveBeenCalledWith(expect.objectContaining({ comprovantePdfFileId: 'comprovante.pdf' }));
  expect(gerarPagamentoInssFromGuide).not.toHaveBeenCalled();
});

test('diagnóstico do lote preserva empresa, competência e HTTP sem copiar resposta sensível', async () => {
  prisma.guide.findMany.mockResolvedValue([{ id: 'g', tipo: 'SIMPLES', competencia: '2026-09', portalClientId: 'c', portalClient: { razao: 'Empresa teste' } }]);
  consultarDasIndexPorCompetencia.mockRejectedValue(Object.assign(Error('conteúdo privado'), { code: 'SERPRO_PAGTOWEB_SEM_AUTORIZACAO', details: { httpStatus: 403 } }));
  const r = await runPaymentConfirmationOnce({ portalClientId: 'c' });
  expect(r.results[0]).toMatchObject({ razao: 'Empresa teste', competencia: '2026-09', diagnostico: { httpStatus: 403, mensagem: expect.stringContaining('procuração') } });
  expect(JSON.stringify(r)).not.toContain('conteúdo privado');
});
test.each(["2026-09-24", "2026-09-25", null])("automático não consulta hoje/futuro/data desconhecida %s", async vencimento => {
  const g = await prisma.guide.findUnique(); prisma.guide.findUnique.mockResolvedValue({ ...g, vencimento });
  const r = await confirmarPagamentoGuia({ guideId: "g", scheduledAt });
  expect(r.skipped).toBe(vencimento ? "ainda_nao_vencida" : "sem_vencimento_confirmado");
  expect(consultarDasIndexPorCompetencia).not.toHaveBeenCalled();
});
test("declaração CLIENTE pode ser conferida manualmente, mas nunca gera consulta automática", async () => {
  const g = await prisma.guide.findUnique(); prisma.guide.findUnique.mockResolvedValue({ ...g, paymentStatus: "PAID", paymentStatusSource: "CLIENTE", clienteConfirmouEm: new Date() });
  expect((await confirmarPagamentoGuia({ guideId: "g", scheduledAt })).skipped).toBe("already_paid");
  await confirmarPagamentoGuia({ guideId: "g" }); expect(consultarDasIndexPorCompetencia).toHaveBeenCalledTimes(1);
});
test("negativa fiscal não envia mensagem; outra agenda não reconsulta e manual pode consultar", async () => {
  const first = await runPaymentConfirmationOnce({ portalClientId: "c", scheduledAt });
  expect(first.avisosEnviados).toBe(0);
  await runPaymentConfirmationOnce({ portalClientId: "c", scheduledAt: "2026-09-25T11:00:00Z" });
  expect(consultarDasIndexPorCompetencia).toHaveBeenCalledTimes(1);
  // A agenda fiscal não produz avisos, mesmo após reinício.
  expect(avisarPagamentoNaoConfirmado).not.toHaveBeenCalled();
  await confirmarPagamentoGuia({ guideId: "g" });
  expect(consultarDasIndexPorCompetencia).toHaveBeenCalledTimes(2);
});
test.each([null, { dasPago: null }])("índice indisponível nunca vira aviso negativo %j", async idx => {
  consultarDasIndexPorCompetencia.mockResolvedValue(idx);
  expect((await runPaymentConfirmationOnce({ portalClientId: "c", scheduledAt })).errors).toBe(1);
  expect(avisarPagamentoNaoConfirmado).not.toHaveBeenCalled(); expect(prisma.appSetting.upsert).not.toHaveBeenCalled();
});
test("falha técnica não notifica e pago automático faz somente a consulta de índice", async () => {
  consultarDasIndexPorCompetencia.mockRejectedValueOnce(Error("timeout"));
  await runPaymentConfirmationOnce({ portalClientId: "c", scheduledAt });
  expect(avisarPagamentoNaoConfirmado).not.toHaveBeenCalled();
  consultarDasIndexPorCompetencia.mockResolvedValue({ dasPago: true, numeroDocumento: "123", numeroDeclaracao: "123" });
  await confirmarPagamentoGuia({ guideId: "g", scheduledAt });
  expect(confirmarPagamento).not.toHaveBeenCalled();
});
test("indisponibilidade do canal de avisos não contamina resultado fiscal", async () => {
  avisarPagamentoNaoConfirmado.mockRejectedValueOnce(Error("banco do aviso indisponível"));
  expect((await runPaymentConfirmationOnce({ portalClientId: "c", scheduledAt })).errors).toBe(0);
  const r = await runPaymentConfirmationOnce({ portalClientId: "c", scheduledAt: "2026-09-25T11:00:00Z" });
  expect(r.avisosEnviados).toBe(0); expect(avisarPagamentoNaoConfirmado).not.toHaveBeenCalled(); expect(consultarDasIndexPorCompetencia).toHaveBeenCalledTimes(1);
});

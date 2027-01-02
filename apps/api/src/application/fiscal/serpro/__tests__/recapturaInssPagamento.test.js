jest.mock('../../../guides/autorizarEscritaUpload.js',()=>({autorizarEscritaUpload:jest.fn(async()=>{})}));
jest.mock('../serproCallContext.js',()=>({...jest.requireActual('../serproCallContext.js'),contextoSerproAtual:()=>({userId:'contador-sintetico',...jest.requireActual('../serproCallContext.js').contextoSerproAtual()})}));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {
  portalClient: { findUnique: jest.fn() }, guide: { findFirst: jest.fn(), deleteMany: jest.fn() },
  companyMonthlyCircular: { findUnique: jest.fn(), upsert: jest.fn() },
} }));
jest.mock("../reutilizarGuia.js", () => ({ reutilizarGuia: jest.fn(async () => null) }));
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: "12345678000199" } }) }));
jest.mock("../SerproHttpClient.js", () => ({ SerproHttpClient: jest.fn() }));
const mockUpload = jest.fn(async () => ({ key: 'mock.pdf' }));
jest.mock("../../../guides/GuideStorageService.js", () => ({ GuideStorageService: { create: () => ({ upload: mockUpload }) } }));
jest.mock("../../../guides/GuideService.js", () => ({ createOrUpdateGuideFromProcessing: jest.fn(async () => ({ id: "g1", status:"PROCESSED" })), hashPdf: () => "hash", toGuideResponse: g => g, PUBLICO: { ESCRITORIO: "ESCRITORIO" } }));
jest.mock("../../circularAcrescimos.js", () => ({ gravarAcrescimoCircular: jest.fn(async () => null) }));
jest.mock("../parseArrecadacao.js", () => ({ parseArrecadacaoComposicao: () => ({ itens: [{ codigo: "1099", principal: 1000, juros: 80, multa: 20, total: 1100 }], totais: { principal: 1000, juros: 80, multa: 20, total: 1100 } }), tributosSeNaoForPrevidenciario: jest.fn(() => null) }));
jest.mock("pdf-parse", () => jest.fn(async () => ({ text: "Valor Total 1.100,00\nVencimento 20/07/2026" })));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { SerproHttpClient } from "../SerproHttpClient.js";
import { syncSerproInssForCompany } from "../SerproDctfwebService.js";
import { gravarAcrescimoCircular } from "../../circularAcrescimos.js";
import { createOrUpdateGuideFromProcessing } from "../../../guides/GuideService.js";
const original = { id: "c1", inssTotal: 1000, acrescimos: { INSS: { principal: 1000, juros: 0, multa: 0 } } };
beforeEach(() => {
  jest.clearAllMocks();
  prisma.$queryRaw=jest.fn(async()=>[{cnpj:'12345678000199'}]);
  require('pdf-parse').mockReset().mockResolvedValue({text:'CNPJ: 12.345.678/0001-99\nPeríodo de Apuração: 06/2026\nValor Total 1.100,00\nVencimento 20/07/2026'});
  require("../../../guides/autorizarEscritaUpload.js").autorizarEscritaUpload.mockReset().mockResolvedValue(undefined);
  prisma.$transaction=async fn=>fn(prisma);prisma.$executeRaw=jest.fn(async()=>1);
  prisma.portalClient.findUnique.mockResolvedValue({ id: "p1", cnpj: "12345678000199" });
  prisma.guide.findFirst.mockResolvedValue({ id: "g1", portalClientId:"p1",cnpj:"12345678000199",competencia:"2026-06",tipo:"INSS",source:"SERPRO",status:"PROCESSED", paymentStatus: "PAID", paymentStatusSource: "MANUAL" });
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(original);
  prisma.companyMonthlyCircular.upsert.mockResolvedValue(original);
  SerproHttpClient.mockImplementation(() => ({ post: jest.fn(async path => path === "/Consultar" ? { recibo: "123" } : { pdf: Buffer.from("%PDF-" + "mock".repeat(80)).toString("base64") }) }));
});
test("nova cobrança preserva composição conferida e guarda composição documental separada", async () => {
  await syncSerproInssForCompany({ portalClientId: "p1", competencia: "2026-06", atualizar: true });
  expect(gravarAcrescimoCircular).toHaveBeenCalledWith(expect.objectContaining({ valores: {} }));
  expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledWith(expect.objectContaining({
    existingGuideId: "g1", parsed: expect.objectContaining({ valor: 1100 }),
    extracted: expect.objectContaining({ composicaoTotais: { principal: 1000, juros: 80, multa: 20, total: 1100 } }),
  }));
});
test("circular fechada não é regravada pela recaptura", async () => {
  const fechada = { ...original, fechadoContabilEm: new Date("2026-08-01") };
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(fechada);
  const r = await syncSerproInssForCompany({ portalClientId: "p1", competencia: "2026-06", atualizar: true });
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  expect(gravarAcrescimoCircular).not.toHaveBeenCalled();
  expect(r.circular).toEqual(fechada);
  expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(1);
});

test('UGI03 revogação após consulta impede armazenamento/Circular/Guide',async()=>{
 const authorize=require('../../../guides/autorizarEscritaUpload.js').autorizarEscritaUpload;
 authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(Error('revogado'),{code:'forbidden',status:403}));
 await expect(syncSerproInssForCompany({portalClientId:'p1',competencia:'2026-06',atualizar:true})).rejects.toMatchObject({code:'forbidden'});
 expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
});
test('UGI14 recaptura não exclui outras referências da competência',async()=>{
 await syncSerproInssForCompany({portalClientId:'p1',competencia:'2026-06',atualizar:true});
 expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});

test('UGI09 PDF ilegível é recusado antes de persistir circular e guia',async()=>{
 SerproHttpClient.mockImplementation(() => ({post:jest.fn(async path=>path==="/Consultar"?{recibo:"123"}:{pdf:Buffer.from("%PDF"+"invalid".repeat(80)).toString("base64")})}));
 await expect(syncSerproInssForCompany({portalClientId:'p1',competencia:'2026-06',atualizar:true})).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO',status:409});
 expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
});

test('UGI09 estado recusado pelo funil não anuncia EMITTED',async()=>{
 createOrUpdateGuideFromProcessing.mockResolvedValueOnce({id:'g1',status:'ERROR'});
 await expect(syncSerproInssForCompany({portalClientId:'p1',competencia:'2026-06',atualizar:true})).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO',status:409});
});

const capturar = (atualizar = false) => syncSerproInssForCompany({portalClientId:'p1',competencia:'2026-06',atualizar});
const recusar = async (atualizar, code = 'GUIA_DOCUMENTO_INVALIDO') => {
  await expect(capturar(atualizar)).rejects.toMatchObject({code, status:409});
  expect(mockUpload).not.toHaveBeenCalled();
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  expect(gravarAcrescimoCircular).not.toHaveBeenCalled();
  expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
};
const id = 'CNPJ 12345678000199';
const periodo = 'Periodo de Apuracao: 06/2026';
test.each([
  [id], [periodo], ['Número do Documento 12345678000199 ' + periodo], ['CNPJ 12345678000198 ' + periodo], [id + ' Periodo de Apuracao 05/2026'],
  [id + ' ' + periodo + ' CNPJ 12345678000198'], [id + ' ' + periodo + ' Periodo de Apuracao 05/2026'],
])('INSS recusa identidade incompleta ou incompatível antes de qualquer gravação: %s',async texto=>{
  require('pdf-parse').mockResolvedValue({text:texto});
  await recusar(false);
  await recusar(true);
});
test('INSS revalida a empresa após consulta e a identidade da guia anterior',async()=>{
  prisma.$queryRaw.mockResolvedValueOnce([{cnpj:'12345678000198'}]);
  await recusar(true, 'GUIA_ALTERADA');
  prisma.guide.findFirst.mockResolvedValueOnce({id:'g1',portalClientId:'outra',cnpj:'12345678000199',competencia:'2026-06',tipo:'INSS',source:'SERPRO',status:'PROCESSED'});
  await recusar(true);
});
test('NOT_INSS só responde após confirmar a identidade fiscal do documento',async()=>{
  require('../parseArrecadacao.js').tributosSeNaoForPrevidenciario.mockReturnValueOnce(['PIS']);
  const resposta = await capturar();
  expect(resposta.inss.status).toBe('NOT_INSS');
  expect(resposta).not.toHaveProperty('guideResponse');
  expect(resposta).not.toHaveProperty('receiptResponse');
  require('pdf-parse').mockResolvedValue({text:'CNPJ 12345678000198 ' + periodo});
  await recusar(true);
});

test('não confunde número do documento com CNPJ e não expõe envelopes ou URLs antigas',async()=>{
  require('pdf-parse').mockResolvedValue({text:'12.345.678/0001-99 Número do Documento 12345678000198 ' + periodo});
  prisma.companyMonthlyCircular.upsert.mockResolvedValueOnce({...original,metadata:{rawPayload:'privado'},inssPdfUrl:'antigo'});
  const resposta = await capturar();
  expect(resposta.inss.status).toBe('EMITTED');
  expect(resposta).not.toHaveProperty('guideResponse');
  expect(resposta).not.toHaveProperty('receiptResponse');
  expect(resposta.circular).toEqual(original);
  const gravado = createOrUpdateGuideFromProcessing.mock.calls[0][0];
  expect(gravado.extracted.identidadeInss).toEqual({portalClientId:'p1',cnpj:'12345678000199',competencia:'2026-06',hash:gravado.hash});
  expect(gravado.hash).toHaveLength(64);
});
test('dois PDFs distintos no mesmo envelope não comprovam a guia',async()=>{
  const arquivo = sufixo => Buffer.from('%PDF-' + sufixo.repeat(200)).toString('base64');
  SerproHttpClient.mockImplementation(() => ({post:jest.fn(async path=>path==='/Consultar'?{recibo:'123'}:
    {pdf:arquivo('a'),dados:JSON.stringify([{anexo:arquivo('b')}])})}));
  await recusar(true);
});
test('NOT_TRANSMITTED revalida o CNPJ sob bloqueio e não devolve recibo bruto',async()=>{
  const post = jest.fn(async()=>({recibo:'não transmitida',pdf:'privado'}));
  SerproHttpClient.mockImplementation(() => ({post}));
  prisma.$queryRaw.mockResolvedValueOnce([{cnpj:'12345678000198'}]);
  await recusar(true,'GUIA_ALTERADA');
  const r = await capturar();
  expect(r.inss.status).toBe('NOT_TRANSMITTED');
  expect(r).not.toHaveProperty('receiptResponse');
  expect(JSON.stringify(prisma.companyMonthlyCircular.upsert.mock.calls)).not.toContain('privado');
  expect(post).toHaveBeenCalledTimes(2);
});

jest.mock('../../../composition/grupoEstabelecimentosPgdas.js', () => ({ contextoInclusaoDasMensal: jest.fn(async ({ portalClientId }) => ({ portalClientIds: [portalClientId] })) }));
jest.mock("../../../infrastructure/db/prisma.js", () => ({ prisma: {
  $queryRaw: jest.fn(async()=>[]), $executeRaw: jest.fn(async()=>1),
  user:{findUnique:jest.fn(async()=>({id:'contador',role:'contador',status:'active',accountType:'FIRM'}))},
  companyFirmAccess:{findUnique:jest.fn(async()=>({role:'ACCOUNTANT',status:'ACTIVE'}))},
  portalClient: { findUnique: jest.fn(async () => ({ id: "empresa", cnpj: "12345678000199", razao: "Empresa teste" })) },
  guide: {
    findFirst: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => ({ id: "guia", ...data })),
    findUnique: jest.fn(),
    updateMany: jest.fn(async () => ({ count: 1 })),
  },
} }));
jest.mock("../GuideRuntimeSettings.js", () => ({ getGuideRuntimeSettings: async () => ({ pdfReaderUrl: "mock" }) }));
jest.mock("../GuideParserClient.js", () => ({ GuideParserClient: { create: jest.fn() } }));
jest.mock("../../accounting/fechamentoContabil.js", () => ({ ...jest.requireActual("../../accounting/fechamentoContabil.js"), isMonthClosed: jest.fn() }));
jest.mock("../../accounting/GuideToProvisionService.js", () => ({ generateProvisionsFromGuide: jest.fn(async () => ({})) }));
jest.mock("../lerLinhaDigitavelDoPdf.js", () => ({ lerLinhaDigitavelDoPdf: jest.fn(async () => ({})), situacaoDaLinhaDigitavel: jest.fn(() => ({})), NAO_TENTADA: {} }));
jest.mock("../../accounting/parcelamento/GuiaAvulsaParcelamentoService.js", () => ({ prepararParcelamentoDaGuia: async () => null }));

import { prisma } from "../../../infrastructure/db/prisma.js";
import { GuideParserClient } from "../GuideParserClient.js";
import { uploadGuideForPortalClient, processUploadedGuides, listUnidentifiedGuides } from "../GuideUploadService.js";
import { createOrUpdateGuideFromProcessing, getFriendlyGuideMessage, MENSAGEM_DAS_EXISTENTE } from "../GuideService.js";
import { isMonthClosed } from "../../accounting/fechamentoContabil.js";
import { generateProvisionsFromGuide } from "../../accounting/GuideToProvisionService.js";
import { contextoInclusaoDasMensal } from '../../../composition/grupoEstabelecimentosPgdas.js';

const pdf = Buffer.from("%PDF-documento-de-teste");
const parsed = { cnpj: "12345678000199", tipo: "DARF", competencia: "2026-09", valor: 217.58, vencimento: "2026-10-23", fields: { composicao: [{ codigo: "2172", total: 217.58 }] } };
const upload = () => uploadGuideForPortalClient({ autorId:"contador", portalClientId: "empresa", fileBuffer: pdf, fileName: "guia.pdf", metadata: { tipo: "DARF", competencia: "2026-09" } });

beforeEach(() => {
  jest.clearAllMocks();
  prisma.$transaction=jest.fn(async fn=>fn(prisma));
  prisma.user.findUnique.mockResolvedValue({id:'contador',role:'contador',status:'active',accountType:'FIRM'});
  prisma.companyFirmAccess.findUnique.mockResolvedValue(null);
  isMonthClosed.mockResolvedValue(true);
  prisma.guide.findFirst.mockResolvedValue(null);
  GuideParserClient.create.mockReturnValue({ parsePdf: async () => parsed });
});

test("upload na empresa salva PDF e composição no mês fechado sem escrever provisões", async () => {
  const result = await upload();
  expect(result).toMatchObject({ needsMetadata: false, guide: { status: "PROCESSED", portalClientId: "empresa", valor: 217.58, competencia: "2026-09", pdfBytes: pdf, extracted: { composicao: parsed.fields.composicao } } });
  expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
  expect(result.guide.extracted.contabilizacaoPendente).toMatchObject({ motivo: "MES_FECHADO" });
});

test("mês aberto continua gerando as provisões da guia", async () => {
  isMonthClosed.mockResolvedValue(false);
  const result = await upload();
  expect(generateProvisionsFromGuide).toHaveBeenCalledWith(expect.objectContaining({ guideId: "guia", tx:prisma }));
  expect(result.guide.extracted).not.toHaveProperty("contabilizacaoPendente");
});

test("reupload em mês fechado preserva confirmação e comprovante sem atualizar contabilidade", async () => {
  const anterior = { id: "guia", portalClientId: "empresa", competencia: parsed.competencia, hash: require("../GuideService.js").hashPdf(pdf), updatedAt: new Date(), paymentStatus: "PAID", extracted: { comprovante: { origem: "teste" } } };
  prisma.guide.findFirst.mockResolvedValue(anterior);
  prisma.guide.findUnique.mockResolvedValue(anterior);
  await upload();
  const data = prisma.guide.updateMany.mock.calls[0][0].data;
  expect(data.pdfBytes).toEqual(pdf);
  expect(data).not.toHaveProperty("paymentStatus");
  expect(data.extracted.comprovante).toEqual(anterior.extracted.comprovante);
  expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
});

test("CNPJ divergente continua recusado antes de salvar", async () => {
  GuideParserClient.create.mockReturnValue({ parsePdf: async () => ({ ...parsed, cnpj: "99999999000199" }) });
  await expect(upload()).rejects.toMatchObject({ code: "GUIDE_CNPJ_MISMATCH" });
  expect(prisma.guide.create).not.toHaveBeenCalled();
});

test('primeiro DAS mensal existente impede nova criação mesmo sem cancelamento anterior', async () => {
  prisma.$transaction = jest.fn(async fn => fn(prisma));
  prisma.guide.findFirst.mockImplementation(async ({ where }) =>
    where.status?.notIn && prisma.$transaction.mock.calls.length ? { id: 'das-existente', status: 'PROCESSED' } : null);
  await expect(createOrUpdateGuideFromProcessing({ portalClientId: 'empresa',
    parsed: { ...parsed, tipo: 'SIMPLES' }, source: 'UPLOAD', pdfBytes: pdf,
    status: 'PROCESSED', extracted: {} })).rejects.toMatchObject({
    code: 'GUIDE_DUPLICATE_OPERATION', status: 409, message: MENSAGEM_DAS_EXISTENTE,
  });
  expect(prisma.guide.create).not.toHaveBeenCalled();
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
});

test.each([true, false])('upload mensal preserva outras guias e não cria pendente por duplicidade: existente=%s', async existente => {
  prisma.$transaction = jest.fn(async fn => fn(prisma));
  prisma.portalClient.findFirst = jest.fn(async () => ({ id: 'empresa', cnpj: parsed.cnpj }));
  prisma.taxDocument = { create: jest.fn(async () => ({ id: 'auditoria' })), update: jest.fn() };
  prisma.taxDocumentProcessingLog = { create: jest.fn() };
  prisma.guide.deleteMany = jest.fn();
  prisma.guide.findFirst.mockImplementation(async ({ where }) =>
    existente && where.status?.notIn ? { id: 'anterior', status: 'PROCESSED' } : null);
  GuideParserClient.create.mockReturnValue({ parsePdf: async () => ({ ...parsed, tipo: 'SIMPLES' }), getParserSource: () => 'SINTETICO' });
  const resultado = await processUploadedGuides({ files: [{ buffer: pdf, originalname: 'mensal.pdf' }], autorId: 'contador' });
  expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  if (existente) {
    expect(prisma.guide.create).not.toHaveBeenCalled();
    expect(JSON.stringify(resultado)).toContain('GUIDE_DUPLICATE_OPERATION');
    expect(JSON.stringify(resultado)).toContain(JSON.stringify(MENSAGEM_DAS_EXISTENTE).slice(1, -1));
  } else expect(prisma.guide.create).toHaveBeenCalledTimes(1);
});

test('nova importação do mesmo PDF mensal informa exclusão prévia sem processar ou alterar a guia', async () => {
  prisma.guide.findFirst.mockImplementation(async ({ where }) => where.status === 'PROCESSED'
    ? { id: 'existente', portalClientId: 'empresa', tipo: 'SIMPLES', parcelamentoId: null, numeroParcela: null, parcela: null } : null);
  const parsePdf = jest.fn();
  GuideParserClient.create.mockReturnValue({ parsePdf });
  const resultado = await processUploadedGuides({ files: [{ buffer: pdf, originalname: 'mensal.pdf' }], autorId: 'contador' });
  expect(JSON.stringify(resultado)).toContain(JSON.stringify(MENSAGEM_DAS_EXISTENTE).slice(1, -1));
  expect(parsePdf).not.toHaveBeenCalled();
  expect(prisma.guide.create).not.toHaveBeenCalled();
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

test('vínculo fiscal recusado não cria guia pendente nem sobrescreve referência no catch do upload', async () => {
  prisma.portalClient.findFirst = jest.fn(async () => ({ id: 'empresa', cnpj: parsed.cnpj }));
  prisma.taxDocument = { create: jest.fn(async () => ({ id: 'auditoria' })), update: jest.fn() };
  prisma.taxDocumentProcessingLog = { create: jest.fn() };
  GuideParserClient.create.mockReturnValue({ parsePdf: async () => ({ ...parsed, tipo: 'SIMPLES' }), getParserSource: () => 'SINTETICO' });
  contextoInclusaoDasMensal.mockRejectedValueOnce(Object.assign(new Error('Regularize o vínculo fiscal.'), { code: 'DAS_VINCULO_FISCAL_NECESSARIO', status: 409 }));
  const resultado = await processUploadedGuides({ files: [{ buffer: pdf, originalname: 'mensal.pdf' }], autorId: 'contador' });
  expect(JSON.stringify(resultado)).toContain('DAS_VINCULO_FISCAL_NECESSARIO');
  expect(prisma.guide.create).not.toHaveBeenCalled();
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

test("reupload após reabrir conserva pendência para contabilização explícita", async () => {
  isMonthClosed.mockResolvedValue(false);
  const anterior = { id: "guia", portalClientId: "empresa", status: "PROCESSED", updatedAt: new Date(), extracted: { contabilizacaoPendente: { motivo: "MES_FECHADO" } } };
  prisma.guide.findFirst.mockResolvedValue(anterior);
  prisma.guide.findUnique.mockResolvedValue(anterior);
  await upload();
  expect(prisma.guide.updateMany.mock.calls[0][0].data.extracted.contabilizacaoPendente).toEqual(anterior.extracted.contabilizacaoPendente);
  expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
});

test("falha do leitor não impede guardar a guia com dados informados, mesmo no mês fechado", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  GuideParserClient.create.mockReturnValue({ parsePdf: async () => { throw Object.assign(new Error("indisponível"), { code: "PDF_READER_HTTP_ERROR" }); } });
  try {
    const result = await upload();
    expect(result).toMatchObject({ needsMetadata: false, guide: { pdfBytes: pdf, status: "PROCESSED", extracted: { parserError: { code: "PDF_READER_HTTP_ERROR" } } } });
    expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

test("operação sem PDF continua protegida pelo fechamento", async () => {
  await expect(createOrUpdateGuideFromProcessing({ portalClientId: "empresa", source: "UPLOAD", parsed })).rejects.toMatchObject({ code: "MES_FECHADO" });
  expect(prisma.guide.create).not.toHaveBeenCalled();
});

test("mensagens não atribuem falha contábil ou técnica à identificação do documento", () => {
  expect(getFriendlyGuideMessage({ code: "MES_FECHADO" })).toMatch(/período contábil fechado/);
  expect(getFriendlyGuideMessage({ code: "GUIDE_CNPJ_MISMATCH" })).toMatch(/CNPJ/);
  expect(getFriendlyGuideMessage({ code: "P2002" })).toMatch(/salvar/);
  expect(getFriendlyGuideMessage({ code: "P2002" })).not.toMatch(/identificar/);
});

test('016 reupload não reclassifica OUTRA processada mesmo com antiga prova pendente',async()=>{
  const anterior={id:'guia',portalClientId:'empresa',tipo:'OUTRA',status:'PROCESSED',updatedAt:new Date(),extracted:{identificacaoTipoPendente:true}};
  prisma.guide.findFirst.mockResolvedValue(anterior);prisma.guide.findUnique.mockResolvedValue(anterior);
  await expect(upload()).rejects.toMatchObject({code:'GUIA_IDENTIDADE_IMUTAVEL'});
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

test('010 upload sem empresa preserva arquivo pendente e erro de parser sem autoria ficticia',async()=>{
 prisma.user.findUnique.mockResolvedValue({id:'authenticated-accountant',role:'contador',status:'active',accountType:'FIRM'});
 prisma.taxDocument={create:jest.fn(async()=>({id:'audit'})),update:jest.fn(async()=>({}))};
 prisma.taxDocumentProcessingLog={create:jest.fn(async()=>({}))};
 GuideParserClient.create.mockReturnValue({parsePdf:async()=>{throw Object.assign(Error('parser sintético indisponível'),{code:'PARSER_SIMULADO'});},getParserSource:()=> 'SINTETICO'});
 const result=await processUploadedGuides({files:[{buffer:pdf,originalname:'pendente.pdf'}],autorId:'authenticated-accountant'});
 expect(result).toMatchObject({total:1,processed:0,errors:1});
 expect(prisma.guide.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({portalClientId:null,status:'ERROR',pdfBytes:pdf,errors:[expect.objectContaining({code:'PARSER_SIMULADO'})]})}));
 const data=prisma.guide.create.mock.calls[0][0].data;
 expect(data.extracted.novaReferenciaGuia).toBeUndefined();expect(data.extracted.cancelamentoGuia).toBeUndefined();
 expect(prisma.taxDocument.update).toHaveBeenCalledWith({where:{id:'audit'},data:{guideId:'guia'}});
});

test('UGI02 primeiro upload geral após perda do perfil funcional não salva guia empresarial', async()=>{
 isMonthClosed.mockResolvedValue(false);
 prisma.portalClient.findFirst=jest.fn(async()=>({id:'empresa',cnpj:parsed.cnpj}));
 prisma.user.findUnique.mockResolvedValue({id:'contador',role:'assistente',status:'active',accountType:'FIRM'});
 prisma.companyFirmAccess={findUnique:jest.fn(async()=>null)};
 prisma.taxDocument={create:jest.fn(async()=>({id:'audit'})),update:jest.fn()};prisma.taxDocumentProcessingLog={create:jest.fn()};
 GuideParserClient.create.mockReturnValue({parsePdf:async()=>parsed,getParserSource:()=> 'SINTETICO'});
 const result=await processUploadedGuides({files:[{buffer:pdf,originalname:'guia.pdf'}],autorId:'contador'});
 expect(result.results[0]).toMatchObject({status:'ERROR',code:'forbidden'});expect(prisma.guide.create).not.toHaveBeenCalled();expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
});

test('UGI05 reupload com parser sem CNPJ não apaga divergência persistida',async()=>{
 const anterior={id:'guia',portalClientId:null,source:'UPLOAD',tipo:'DARF',status:'ERROR',cnpj:'99999999000199',updatedAt:new Date(),extracted:{uploadAutorId:'contador',cnpj:'99999999000199'}};
 prisma.guide.findFirst.mockResolvedValue(anterior);prisma.guide.findUnique.mockResolvedValue(anterior);
 GuideParserClient.create.mockReturnValue({parsePdf:async()=>({...parsed,cnpj:null})});
 await expect(upload()).rejects.toMatchObject({code:'GUIDE_CNPJ_MISMATCH'});expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});
test('UGI09 PDF ilegível novo é pendente sem disponibilidade nem provisão',async()=>{
 require('../lerLinhaDigitavelDoPdf.js').lerLinhaDigitavelDoPdf.mockResolvedValueOnce({linhaDigitavelMotivo:'pdf_ilegivel'});
 const r=await upload();expect(r.guide).toMatchObject({status:'ERROR',hash:null,emailStatus:null});expect(r.warnings).toEqual([]);expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
});
test('UGI09 recaptura inválida preserva documento anterior',async()=>{
 const anterior={id:'guia',portalClientId:'empresa',source:'UPLOAD',tipo:'DARF',status:'PROCESSED',updatedAt:new Date(),pdfBytes:pdf,extracted:{}};
 prisma.guide.findFirst.mockResolvedValue(anterior);prisma.guide.findUnique.mockResolvedValue(anterior);
 require('../lerLinhaDigitavelDoPdf.js').lerLinhaDigitavelDoPdf.mockResolvedValueOnce({linhaDigitavelMotivo:'pdf_ilegivel'});
 await expect(upload()).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

test('listagem e total de uploads sem empresa ficam restritos ao autor ativo', async () => {
  prisma.guide.findMany = jest.fn(async () => []);
  prisma.guide.count = jest.fn(async () => 0);
  prisma.$transaction.mockImplementationOnce(rows => Promise.all(rows));
  await listUnidentifiedGuides({ autorId: 'contador' });
  const where = { source: 'UPLOAD', status: 'ERROR', portalClientId: null, extracted: { path: ['uploadAutorId'], equals: 'contador' } };
  expect(prisma.guide.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
  expect(prisma.guide.count).toHaveBeenCalledWith({ where });
  await expect(listUnidentifiedGuides({})).rejects.toMatchObject({ status: 403 });
});

test('upload incompleto de empresa identificada com conta inativa não cria pendência sem empresa', async () => {
  prisma.portalClient.findFirst = jest.fn(async () => ({ id: 'empresa', cnpj: parsed.cnpj }));
  prisma.user.findUnique.mockResolvedValue({id:"contador",role:"admin",status:"inactive",accountType:"FIRM"});
  GuideParserClient.create.mockReturnValue({ parsePdf: async () => ({ cnpj: parsed.cnpj }), getParserSource: () => 'SINTETICO' });
  const result = await processUploadedGuides({ files: [{ buffer: pdf, originalname: 'incompleta.pdf' }], autorId: 'contador' });
  expect(result.results[0]).toMatchObject({ status: 'ERROR', code: 'forbidden' });
  expect(prisma.guide.create).not.toHaveBeenCalled();
});

test('recaptura não transfere pagamento anterior para outro PDF de INSS', async () => {
  isMonthClosed.mockResolvedValue(false);
  prisma.guide.findUnique.mockResolvedValue({ id:'paga', portalClientId:'empresa', tipo:'INSS', status:'PROCESSED',
    competencia:parsed.competencia, hash:'anterior', paymentStatus:'PAID', updatedAt:new Date() });
  await expect(createOrUpdateGuideFromProcessing({ existingGuideId:'paga', portalClientId:'empresa',
    parsed:{...parsed,tipo:'INSS'}, source:'SERPRO', pdfBytes:pdf, hash:'novo', status:'PROCESSED', extracted:{} }))
    .rejects.toMatchObject({code:'GUIA_ALTERADA',status:409});
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

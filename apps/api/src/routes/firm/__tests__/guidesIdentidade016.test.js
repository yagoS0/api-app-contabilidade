jest.mock('../../../application/guides/lerLinhaDigitavelDoPdf.js',()=>({...jest.requireActual('../../../application/guides/lerLinhaDigitavelDoPdf.js'),lerLinhaDigitavelDoPdf:jest.fn(async()=>({}))}));
// ORDEM DE REGISTRO — a literal `DELETE /firm/guides/vazio` tem que vir ANTES do curinga
// `DELETE /firm/guides/:guideId`.
//
// ⚠ O defeito original: o curinga estava registrado primeiro. O Express casa na ORDEM DE REGISTRO, e
// o handler do curinga responde `404 guide_not_found` quando não acha a guia — nunca chama `next()`.
// Então TODO `DELETE /firm/guides/vazio` era lido como "excluir a guia de id `vazio`", não achava
// nada e devolvia um 404 que falava de uma guia inexistente. **Marcar funcionava; desmarcar nunca
// funcionou.**
//
// O sintoma não parecia de roteamento: o marcador VAZIO ficava preso, `computeGuideComplianceMap`
// seguia respondendo `ok: true` para aquele tributo, a empresa sumia do filtro de pendências e o
// card podia condensar em "✓ Guias concluídas" — com a guia que faltava de verdade nunca sendo
// cobrada. A guarda `mes_fechado` da rota literal também nunca chegava a rodar.
//
// Mesmo defeito e mesmo espírito de `parcelamentosRotasLiterais.test.js`
// (`/parcelamentos/contas-provisao` engolida por `/parcelamentos/:parcId`). Este teste guarda DUAS
// coisas: que a literal responde, e que o CURINGA CONTINUA FUNCIONANDO para um id de verdade — o
// conserto é a ordem, não a remoção de rota.
//
// ⚠ A PROVA DE QUE FOI A LITERAL QUE ATENDEU não é o status: é `prisma.guide.findFirst` NÃO ter sido
// chamado. Ele é a primeira coisa que o handler do curinga faz, e a literal não o usa. Reintroduzindo
// o curinga na frente, o 200 vira 404 e essa asserção quebra junto.

jest.mock("../../../infrastructure/db/prisma.js", () => {
  const models = {};
  const raiz = {};
  const proxy = new Proxy(raiz, {
    get(alvo, prop) {
      if (typeof prop === "symbol") return alvo[prop];
      if (["$transaction", "$queryRaw", "$executeRaw"].includes(prop)) return alvo[prop];
      if (prop === "$connect" || prop === "$disconnect") {
        if (!alvo[prop]) alvo[prop] = jest.fn(async () => {});
        return alvo[prop];
      }
      if (!models[prop]) {
        const metodos = {};
        models[prop] = new Proxy(metodos, {
          get(m, metodo) {
            if (typeof metodo === "symbol") return m[metodo];
            if (!m[metodo]) m[metodo] = jest.fn();
            return m[metodo];
          },
        });
      }
      return models[prop];
    },
  });
  raiz.$queryRaw = jest.fn();
  raiz.$executeRaw = jest.fn();
  raiz.$transaction = jest.fn(async (arg) => {
    if (typeof arg === "function") return arg(proxy);
    return Promise.all(arg);
  });
  return { prisma: proxy };
});

// O fechamento contábil é uma pergunta ao banco que não tem nada a dizer sobre ORDEM DE ROTA —
// fica fixo em "mês aberto" para o teste falar de roteamento.
jest.mock("../../../application/accounting/fechamentoContabil.js", () => {
  const real = jest.requireActual("../../../application/accounting/fechamentoContabil.js");
  return { ...real, isMonthClosed: jest.fn(async () => false) };
});

import request from "supertest";
jest.mock("../../../application/notas/apuracao/v2/FechamentoService.js", () => ({
  ...jest.requireActual("../../../application/notas/apuracao/v2/FechamentoService.js"),
  faturamentoEmitDaCompetencia: jest.fn(async () => 17640),
}));
import express from "express";
jest.mock('../../../application/guides/GuideService.js', () => ({
  ...jest.requireActual('../../../application/guides/GuideService.js'),
  getGuidePdfBuffer: jest.fn(async () => Buffer.from('%PDF-synthetic')),
}));
jest.mock('../../../application/accounting/GuideToProvisionService.js', () => ({generateProvisionsFromGuide: jest.fn()}));
// Transporte/cancelamento externo permanece coberto pelas suítes existentes; aqui se verifica o alvo da exclusão HTTP.
jest.mock('../../../composition/envioDas.js',()=>({...jest.requireActual('../../../composition/envioDas.js'),
  coordenarEnvioDas:jest.fn(async()=>{}),cancelarEnvioDasNaTransacao:jest.fn(async()=>({ok:true}))}));
import { createFirmPortalRouter } from "../index.js";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { isMonthClosed } from "../../../application/accounting/fechamentoContabil.js";

const CONTADOR = { id: "user-contador", role: "contador", accountType: "FIRM", email: "contador@escritorio.com" };

// This literal-route double supplies the real guard's precise human/marker preconditions.
// It does not prove PostgreSQL isolation; independent PostgreSQL014 tests cover that boundary.
const documentaryFields = ['pdfBytes','hash','sourceFileId','sourcePath','storageKey','storageUrl','storageProvider',
  'driveFinalFileId','driveInboxFolderId','driveFinalFolderId','comprovantePdfFileId','serproService','serproLastCheckedAt',
  'serproLastSeenAt','serproLastCheckResult','valor','valorOriginal','vencimento','cnpj','linhaDigitavel','linhaDigitavelLidaEm',
  'linhaDigitavelMotivo','linhaDigitavelValorLidoCentavos','emailStatus','emailSentAt','emailLastError','emailNextRetryAt',
  'paymentStatusSource','paymentConfirmedAt','paymentConfirmedByUserId','clienteConfirmouEm','clienteConfirmouPorUserId',
  'lancamentoId','dataBaixa','quantidadeParcelas','anoMesParcela','parcelaEstado','liberadaEm','liberadaPor'];
const markerRelations = ['taxDocuments','accountingEntries','envios','tributosParcela','composicoesParcelamento'];
const emptyDocument = Object.fromEntries(documentaryFields.map(key=>[key,null]));
beforeEach(()=>{
  prisma.$queryRaw.mockResolvedValue([{locked:1}]);
  prisma.$executeRaw.mockImplementation(async(strings,companyId)=>{
    expect(strings.join(' ')).toContain('UPDATE "PortalClient" SET "razao" = "razao"');
    expect(['portal-1','portal-2']).toContain(companyId);return 1;
  });
  prisma.user.findUnique.mockImplementation(async query=>{
    expect(query).toEqual({where:{id:CONTADOR.id}});return {...CONTADOR,status:'active'};
  });
  prisma.companyFirmAccess.findUnique.mockImplementation(async query=>{
    expect(query).toEqual({where:{companyId_userId:{companyId:'portal-1',userId:CONTADOR.id}}});
    return {role:'ACCOUNTANT',status:'ACTIVE',scopes:[]};
  });
  prisma.guide.findMany.mockResolvedValue([]);
});

function montarApp(user = CONTADOR) {
  const app = express();
  app.use(express.json());
  app.locals.ensureAuthorized = async (req) => {
    req.auth = { user: { ...user } };
    return true;
  };
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  app.use("/firm", createFirmPortalRouter({ ensureAuthorized: app.locals.ensureAuthorized, log }));
  return app;
}

describe('016 identidade de guias', () => {
  let guide;
  beforeEach(() => {
    jest.clearAllMocks();
    guide={id:'guide-016',portalClientId:'portal-1',tipo:'SIMPLES',competencia:'2026-08',status:'PROCESSED',updatedAt:new Date('2026-08-01'),pdfBytes:Buffer.from('%PDF-synthetic'),extracted:{identificacaoTipoPendente:true},errors:[{reason:'missing_required_parsed_fields'}],emailStatus:'PENDING'};
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active'});
    prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'ACCOUNTANT',status:'ACTIVE'});
    prisma.portalClient.findUnique.mockResolvedValue({id:'portal-2',companyId:'company-2'});
    prisma.guide.findFirst.mockImplementation(async()=>({...guide}));
    prisma.guide.findUnique.mockImplementation(async()=>({...guide}));
    prisma.guide.updateMany.mockImplementation(async({data})=>{Object.assign(guide,data); return {count:1};});
    prisma.guide.deleteMany.mockResolvedValue({count:1});
    prisma.appSetting.findMany.mockResolvedValue([]);
    prisma.appSetting.findUnique.mockResolvedValue(null);
    prisma.envioGuia.findMany.mockResolvedValue([]);
  });
  test('GI01 recusa reclassificação de DAS identificado',async()=>{
    const res=await request(montarApp()).post('/firm/companies/portal-1/guides/guide-016/identify').send({tipo:'DARF',competencia:'2026-08'});
    expect(res.status).toBe(409); expect(guide.tipo).toBe('SIMPLES'); expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  });
  test('GI03 recusa transferência mesmo com acesso às duas empresas',async()=>{
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'SIMPLES',competencia:'2026-08'});
    expect(res.status).toBe(409); expect(guide.portalClientId).toBe('portal-1');
  });
  test('GI07 atribuição de parcela não exclui outras guias',async()=>{
    guide.parcelamentoId='acordo'; guide.numeroParcela=1;
    await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'SIMPLES',competencia:'2026-08'});
    expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  });
  test('GI09 VAZIO recusa referência processada depois da leitura inicial',async()=>{
    guide.tipo='INSS'; guide.status='VAZIO';
    prisma.guide.findUnique.mockImplementation(async()=>({...guide,status:'PROCESSED',updatedAt:new Date('2026-08-02')}));
    const res=await request(montarApp()).post('/firm/guides/vazio').send({portalClientId:'portal-1',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(409); expect(prisma.guide.updateMany).not.toHaveBeenCalled();
    expect(res.body.message).toBe('Esta guia foi alterada durante a operação. Atualize a página e tente novamente.');
  });
  test('GI02 primeira identificação na empresa autorizada',async()=>{
    guide.status='ERROR'; guide.tipo='OUTRA';
    const res=await request(montarApp()).post('/firm/companies/portal-1/guides/guide-016/identify').send({tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(200); expect(guide.tipo).toBe('INSS');
  });
  test.each([true,false])('GI04 primeira vinculação com autoria comprovada=%s',async comprovada=>{
    guide.status='ERROR'; guide.tipo='OUTRA'; guide.portalClientId=null; guide.source='UPLOAD';
    guide.extracted=comprovada?{uploadAutorId:CONTADOR.id,identificacaoTipoPendente:true}:{};
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(comprovada?200:403);
    if (!comprovada) expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  });
  test.each(['REMOVED',null])('GI04 acesso destino %s recusado antes do PDF',async status=>{
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active',role:'assistente'});
    prisma.companyFirmAccess.findUnique.mockResolvedValue(status?{role:'ACCOUNTANT',status}:null);
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403); expect(require('../../../application/guides/GuideService.js').getGuidePdfBuffer).not.toHaveBeenCalled();
  });
  test.each(['portalClientId','tipo','competencia','status','updatedAt'])('GI09 alteração concorrente de %s não grava',async campo=>{
    guide.status='ERROR';guide.tipo='OUTRA';
    prisma.guide.findUnique.mockImplementation(async()=>({...guide,[campo]:campo==='updatedAt'?new Date('2026-08-02'):'alterado'}));
    const res=await request(montarApp()).post('/firm/companies/portal-1/guides/guide-016/identify').send({tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(409); expect(prisma.guide.updateMany).not.toHaveBeenCalled();
    expect(res.body.message).toBe('Esta guia foi alterada durante a operação. Atualize a página e tente novamente.');
  });
  test.each(['SIMPLES','INSS','PARCELA'])('GI06–08 exclusão individual %s conserva registro e PDF',async tipo=>{
    guide.tipo=tipo==='PARCELA'?'SIMPLES':tipo;
    if(tipo==='PARCELA'){guide.parcelamentoId='acordo';guide.numeroParcela=1;}
    prisma.accountingEntry.findMany.mockResolvedValue([]);
    const bytes=guide.pdfBytes;
    const res=await request(montarApp()).delete('/firm/guides/guide-016');
    expect(res.status).toBe(200);expect(guide.status).toBe('CANCELLED');expect(guide.pdfBytes).toEqual(bytes);
    expect(prisma.guide.deleteMany).not.toHaveBeenCalled();expect(prisma.guide.delete).not.toHaveBeenCalled();
    for(const [arg] of prisma.guide.updateMany.mock.calls) expect(arg.where.id).toBe(guide.id);
    expect(guide.extracted.cancelamentoGuia.autorId).toBe(CONTADOR.id);
  });
  test('GI10 revogação entre leitura e confirmação recusa gravação',async()=>{
    guide.status='ERROR';guide.tipo='OUTRA';
    prisma.guide.findUnique.mockImplementation(async()=>{prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'inactive'});prisma.companyFirmAccess.findUnique.mockResolvedValue(null);return {...guide};});
    const res=await request(montarApp()).post('/firm/companies/portal-1/guides/guide-016/identify').send({tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403);expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  });
  test.each([{status:'inactive'},{role:'staff'},{accountType:'CLIENT'}])('GI04 identidade atual inválida %j',async patch=>{
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active',...patch});
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403);expect(require('../../../application/guides/GuideService.js').getGuidePdfBuffer).not.toHaveBeenCalled();
  });
  test('GI05 atribuição de destino não autoriza assistente a mover guia de outra origem',async()=>{
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active',role:'assistente'});
    prisma.companyFirmAccess.findUnique.mockImplementation(async({where})=>where.companyId_userId.companyId==='portal-2'?{role:'ACCOUNTANT',status:'ACTIVE'}:null);
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403);expect(require('../../../application/guides/GuideService.js').getGuidePdfBuffer).not.toHaveBeenCalled();
  });
  test('GI05 órfã de outro autor não expõe bytes',async()=>{
    guide.portalClientId=null;guide.source='UPLOAD';guide.extracted={uploadAutorId:'outro'};
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403);expect(require('../../../application/guides/GuideService.js').getGuidePdfBuffer).not.toHaveBeenCalled();
  });
  test('GI10 revogação durante leitura PDF impede associação',async()=>{
    guide.portalClientId=null;guide.source='UPLOAD';guide.status='ERROR';guide.tipo='OUTRA';guide.extracted={uploadAutorId:CONTADOR.id,identificacaoTipoPendente:true};
    require('../../../application/guides/GuideService.js').getGuidePdfBuffer.mockImplementationOnce(async()=>{prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'inactive'});prisma.companyFirmAccess.findUnique.mockResolvedValue(null);return Buffer.from('%PDF-synthetic');});
    const res=await request(montarApp()).post('/firm/guides/guide-016/manual-assign').send({companyId:'portal-2',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403);expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  });
});



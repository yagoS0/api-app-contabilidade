import { criarProvedorDasComOrigem } from '../../../../test-support/dasRespostaFiscalFixture.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';
jest.mock('pdf-parse/lib/pdf-parse.js',()=>jest.fn());
import custodyPdf from 'pdf-parse/lib/pdf-parse.js';
// Baseline 4.4.3: capture, circular/acrescimos writer and accounting generator use real PostgreSQL.
// Provider, credentials, PDF text/line extraction and automatic guide-provision hook are doubles.
// Individual failure tests additionally inject failures at the named persistence boundary.
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: '12345678000199' } }) }));
jest.mock('../../../accounting/GuideToProvisionService.js', () => ({ generateProvisionsFromGuide: jest.fn(async () => ({ skipped: true })) }));
jest.mock('pdf-parse', () => jest.fn());
jest.mock('../../../guides/lerLinhaDigitavelDoPdf.js', () => ({
  NAO_TENTADA: {}, situacaoDaLinhaDigitavel: () => 'NAO_TENTADA', lerLinhaDigitavelDoPdf: jest.fn(async () => ({})),
}));
import { randomUUID } from 'node:crypto';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import pdfParse from 'pdf-parse';
const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const competencia = '2026-10', mockPost = jest.fn();
const providerFixture = criarProvedorDasComOrigem({ db, responder: async (path, payload) => ({ status: 200, dados: await mockPost(path, payload) }) });
// Direct transport fixtures use the same existing human identity as capture().
const postHuman = (portal, client, payload, options) => comContextoSerpro(
  { userId: portal.fixtureActor, acaoId: portal.fixtureAction, referenciaDas: portal.fixtureReference },
  () => client.post('/Emitir', payload, options),
);
async function company() {
  const portal = await criarEmpresaFiscalDas(db);
  return portal;
}
// Only direct HTTP scenarios need to supply the declaratory context normally set by Capture.
async function transportCompany() {
  const portal=await company();
  const circular=await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,pgdasNumeroDeclaracao:'123'}});
  portal.fixtureReference={portalClientId:portal.id,competencia:circular.competencia,cnpj:portal.cnpj,numeroDeclaracao:circular.pgdasNumeroDeclaracao};
  return portal;
}
const where = portal => ({ portalClientId_competencia: { portalClientId: portal.id, competencia } });
const capture = async (portal, extra = {}) => {
 const circular=await db.companyMonthlyCircular.findUnique({where:where(portal)});
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: ${circular?.pgdasNumeroDeclaracao || '123'}`});
 return comContextoSerpro({ userId: portal.fixtureActor, acaoId: extra.acaoId || portal.fixtureAction }, () => capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', ...extra }));
};
function response(number = randomUUID(), valor = 115) {
  return { pdf: Buffer.from('%PDF-SYNTHETIC-' + randomUUID() + '-'.repeat(100)).toString('base64'), numeroDocumento: number, valorTotal: valor, vencimento: '20261120' };
}
const entries = portal => db.accountingEntry.findMany({ where: { portalClientId: portal.id, competencia }, include: { lines: { orderBy: { ordem: 'asc' } } } });
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
jest.mock('axios', () => ({request:jest.fn()}));
import axios from 'axios';
import { guardarResposta, chaveResposta } from '../SerproRespostaCache.js';
import { resolveAmount } from '../../../accounting/AccountingEntryGeneratorService.js';
suite('lote17 residual004 PostgreSQL real, external provider synthetic',()=>{
 beforeAll(async()=>{const u=new URL(process.env.DATABASE_URL);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test'||u.search)throw Error('explicit isolated pilot required');const [actual]=await db.$queryRaw`SELECT current_database() AS name`;expect(actual.name).toBe('altan_piloto_governance_test');});
 beforeEach(()=>{jest.restoreAllMocks();mockPost.mockReset();axios.request.mockReset();providerFixture.reset(); SerproHttpClient.mockImplementation(() => ({ post: providerFixture.post }));pdfParse.mockReset().mockResolvedValue({text:'composition unavailable'});});
 afterAll(async()=>{jest.restoreAllMocks();await db.$disconnect();});
 test.each(['GERARDAS12','GERARDASCOBRANCA17'])('P1 cache from older emission cannot settle new HTTP202 reservation: %s',async idServico=>{
  const portal=await transportCompany();
  const payload={contribuinte:{numero:portal.cnpj},pedidoDados:{idSistema:'PGDASD',idServico,dados:JSON.stringify({periodoApuracao:'202610'})}};
  const older={status:200,dados:{...response('OLD'),cnpj:portal.cnpj,numeroDeclaracao:'123',periodoApuracao:'202610'}};
  // Seed bytes written by the former cache contract, without reinterpreting them as new provenance.
  await db.serproRespostaCache.create({data:{chave:chaveResposta(payload,'/Emitir'),resposta:older,expiraEm:new Date(Date.now()+3600000)}});
  await db.serproRespostaCache.update({where:{chave:chaveResposta(payload,'/Emitir')},data:{expiraEm:new Date(Date.now()-3600000)}});
  const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
  const client=new RealClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
  axios.request.mockResolvedValue({status:202,data:{status:202},headers:{}});
  const validarDocumento=jest.fn(async value=>value);
  await expect(postHuman(portal,client,payload,{validarDocumento})).rejects.toMatchObject({code:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'});
  const reserved=await db.serproChamada.findFirst({where:{cnpj:portal.cnpj,status:'incerta'}});expect(reserved).not.toBeNull();
  await db.$disconnect();
  let error;try{await postHuman(portal,client,payload,{validarDocumento});}catch(e){error=e;}
  const after=await db.serproChamada.findUnique({where:{id:reserved.id}});
  expect({status:after.status,httpStatus:after.httpStatus,validationCalls:validarDocumento.mock.calls.length,requests:axios.request.mock.calls.length,errorCode:error?.code}).toEqual({status:'incerta',httpStatus:202,validationCalls:0,requests:1,errorCode:'SERPRO_CHAMADA_EM_ANDAMENTO'});
 });
 test.each(['RUNNING','ERROR'])('P1 prior declaration principal survives %s refresh and capture total115 without split',async serproSyncStatus=>{
  const portal=await company();await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,receitaBruta:1000,dasTotal:100,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl',serproSyncStatus:'SUCCESS'}});
  await generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO',exigirExtratoCompleto:true});
  await db.companyMonthlyCircular.update({where:where(portal),data:{serproSyncStatus}});
  mockPost.mockResolvedValue(response());await capture(portal);
  const circular=await db.companyMonthlyCircular.findUnique({where:where(portal)}),saved=await entries(portal);
  expect({principal:Number(circular.dasTotal),declaration:circular.pgdasNumeroDeclaracao,lines:saved.find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))}).toEqual({principal:100,declaration:'123',lines:[100,100]});
 });
 test.each(['RUNNING','ERROR'])('real PostgreSQL EXTRATO regeneration retains declared100 against stale split90 in %s',async serproSyncStatus=>{
  const portal=await company();await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,receitaBruta:1000,dasTotal:100,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl',serproSyncStatus,acrescimos:{DAS:{principal:90,juros:5,multa:20}}}});
  await generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO',exigirExtratoCompleto:true});
  const saved=await entries(portal);expect(saved.find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([100,100]);
  await db.companyMonthlyCircular.update({where:where(portal),data:{fechadoContabilEm:new Date(),dasTotal:130}});
  expect(await generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO',exigirExtratoCompleto:true})).toMatchObject({ok:false,reason:'mes_fechado'});
  expect((await entries(portal)).find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([100,100]);
 });
 test.each(['RUNNING','ERROR'])('P1 accounting protects declaration from stale split while refresh %s',serproSyncStatus=>{
  expect(resolveAmount({pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl',serproSyncStatus,dasTotal:100,acrescimos:{DAS:{principal:90,juros:5,multa:20}}},'das_total')).toBe(100);
 });
 test.each(['same','other','race'])('cache provenance reconciliation %s uses exact reservation before callback',async mode=>{
  const portal=await transportCompany(),payload={contribuinte:{numero:portal.cnpj},pedidoDados:{idSistema:'PGDASD',idServico:'GERARDAS12',dados:JSON.stringify({periodoApuracao:'202610'})}};
  const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
  const client=new RealClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
  const body={status:200,dados:{...response('123456'),cnpj:portal.cnpj,numeroDeclaracao:'123',periodoApuracao:'202610'}};
  axios.request.mockResolvedValue({status:200,data:body,headers:{}});
  await expect(postHuman(portal,client,payload,{validarDocumento:async()=>{throw Error('custody temporarily unavailable');}})).rejects.toThrow('custody temporarily unavailable');
  const pending=await db.serproChamada.findFirst({where:{cnpj:portal.cnpj,status:'incerta'}});
  const row=await db.serproRespostaCache.findUnique({where:{chave:chaveResposta(payload,'/Emitir')}});
  expect(row.resposta).toMatchObject({tipo:'ALTAN_DAS_CACHE_V1',reservaId:pending.id,resposta:body});
  await db.serproRespostaCache.update({where:{chave:row.chave},data:{expiraEm:new Date(Date.now()-3600000)}});
  let replacement;
  const replace=async()=>{await db.serproChamada.update({where:{id:pending.id},data:{status:'ok',createdAt:new Date(Date.now()-86400000)}});const {id,...copy}=pending;replacement=await db.serproChamada.create({data:{...copy,status:'incerta',createdAt:new Date()}});};
  if(mode==='other')await replace();
  if(mode==='race'){
    const guard=await import('../SerproCallGuard.js'),original=guard.reservaDocumentoDas;
    jest.spyOn(guard,'reservaDocumentoDas').mockImplementationOnce(async(...args)=>{await replace();return original(...args);});
  }
  await db.$disconnect();const validarDocumento=jest.fn(async value=>value);let failure,result;
  try{result=await postHuman(portal,client,payload,{validarDocumento});}catch(error){failure=error;}
  expect(axios.request).toHaveBeenCalledTimes(1);
  if(mode==='same'){expect(failure).toBeUndefined();expect(result).toEqual(body);expect(validarDocumento).toHaveBeenCalledTimes(1);expect(await db.serproChamada.findUnique({where:{id:pending.id}})).toMatchObject({status:'ok',httpStatus:200});}
  else{expect(failure).toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});expect(validarDocumento).not.toHaveBeenCalled();expect(await db.serproChamada.findUnique({where:{id:replacement.id}})).toMatchObject({status:'incerta'});}
 });
});
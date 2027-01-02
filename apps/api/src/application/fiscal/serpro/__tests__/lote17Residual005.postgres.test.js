import { criarProvedorDasComOrigem } from '../../../../test-support/dasRespostaFiscalFixture.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';
import { registrarCustodiaDasPgdas } from '../../../../composition/custodiaSn.js';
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
async function company() {
  const portal = await criarEmpresaFiscalDas(db);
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

import { markGuidePaidBySerpro, markGuideOpenBySerpro, markGuidePaidByComprovante } from '../../../guides/GuidePaymentStatusService.js';
import { gravarAcrescimosDasCapturado } from '../../../../modules/fiscal/infrastructure/prisma/circularDasCapturado.js';
import { PrismaClient } from '@prisma/client';
suite('005 real PostgreSQL, synthetic providers, exact declaration',()=>{
 let other;
 beforeAll(async()=>{const u=new URL(process.env.DATABASE_URL);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test'||u.search)throw Error('isolated pilot required');expect((await db.$queryRaw`SELECT current_database() AS name`)[0].name).toBe('altan_piloto_governance_test');other=new PrismaClient();});
 beforeEach(()=>{jest.restoreAllMocks();mockPost.mockReset();providerFixture.reset(); SerproHttpClient.mockImplementation(() => ({ post: providerFixture.post }));pdfParse.mockReset().mockResolvedValue({text:'composition unavailable'});});
 afterAll(async()=>{jest.restoreAllMocks();await db.$disconnect();await other?.$disconnect();});
 async function ready(){const portal=await company();await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,receitaBruta:1000,dasTotal:100,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'file-A'}});mockPost.mockResolvedValue(response());const result=await capture(portal);const guide=await db.guide.findUnique({where:{id:result.guide.guideId}});return {portal,guide,esperado:{portalClientId:portal.id,competencia,numeroDeclaracao:'123',pgdasDeclaracaoFileId:'file-A',hash:guide.hash,updatedAt:guide.updatedAt}};}
 test('partial B stores document115 but preserves prior100 and lines; complete B resumes normally',async()=>{
  const {portal}=await ready();const before=await entries(portal);
  await db.companyMonthlyCircular.update({where:where(portal),data:{pgdasNumeroDeclaracao:'456',pgdasDeclaracaoFileId:null,acrescimos:{DAS:{principal:90,juros:2,multa:1}}}});
  const partialBefore=await db.companyMonthlyCircular.findUnique({where:where(portal)});
  // 43.8 requires exclusion before replacement B; historical A remains immutable.
  mockPost.mockResolvedValue(response());
  await expect(capture(portal,{atualizar:true})).rejects.toMatchObject({code:'GUIDE_DUPLICATE_OPERATION'});
  const old=await db.guide.findFirst({where:{portalClientId:portal.id,status:'PROCESSED'}});
  const excluded=await db.guide.update({where:{id:old.id},data:{status:'CANCELLED',hash:null,sourceFileId:null,extracted:{...old.extracted,cancelamentoGuia:{autorId:portal.fixtureActor,canceladaEm:new Date().toISOString(),hashOriginal:old.hash,sourceFileIdOriginal:old.sourceFileId,statusOriginal:old.status}}}});
  const reservationA=await db.serproChamada.findUnique({where:{id:old.extracted.operacaoDas.reservaId}});
  expect(reservationA).toMatchObject({portalClientId:portal.id,competencia,status:'ok',userId:portal.fixtureActor});
  // Synthetic elapsed time only: B remains subject to the real 300s cooldown and all other guards.
  await db.serproChamada.update({where:{id:reservationA.id},data:{createdAt:new Date(Date.now()-360000)}});
  portal.fixtureAction=randomUUID();
  const result=await capture(portal,{atualizar:true});
  expect(result.guide.guideId).not.toBe(old.id);
  expect(await db.guide.findUnique({where:{id:old.id}})).toEqual(excluded);
  expect(result.accounting).toMatchObject({ok:false,reason:'declaracao_incompleta'});
  expect(await db.companyMonthlyCircular.findUnique({where:where(portal)})).toEqual(partialBefore);expect(await entries(portal)).toEqual(before);
  const g=await db.guide.findUnique({where:{id:result.guide.guideId}});expect(g.extracted.custodiaDas.numeroDeclaracao).toBe('456');expect(Number(g.valor)).toBe(115);
  expect(await generateEntriesFromCircular({portalClientId:portal.id,competencia})).toMatchObject({ok:false,reason:'declaracao_incompleta'});expect(await entries(portal)).toEqual(before);
  await db.companyMonthlyCircular.update({where:where(portal),data:{pgdasDeclaracaoFileId:'file-B',dasTotal:100}});
  expect((await generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO'})).ok).toBe(true);
  expect((await entries(portal)).find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([100,100]);
 });
 test.each([markGuidePaidBySerpro,markGuideOpenBySerpro,markGuidePaidByComprovante])('payment intent rejects replacement B on another connection',async mark=>{
  const {portal,guide,esperado}=await ready();await other.companyMonthlyCircular.update({where:where(portal),data:{pgdasNumeroDeclaracao:'456',pgdasDeclaracaoFileId:'file-B'}});
  await expect(mark({guideId:guide.id,esperado})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(guide);
 });
 test('payment CAS rejects competing guide revision and never retries intention against it',async()=>{
  const {portal,guide,esperado}=await ready();
  await other.guide.update({where:{id:guide.id},data:{extracted:{...guide.extracted,custodiaDas:{...guide.extracted.custodiaDas,numeroDeclaracao:'456'}},updatedAt:new Date(guide.updatedAt.getTime()+1000)}});
  const replacement=await db.guide.findUnique({where:{id:guide.id}});
  await expect(markGuidePaidBySerpro({guideId:guide.id,esperado})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(replacement);
 });
 test('unchanged exact declaration permits payment',async()=>{const {guide,esperado}=await ready();expect(await markGuidePaidBySerpro({guideId:guide.id,esperado})).toMatchObject({paymentStatus:'PAID'});});
 test('old A composition/generation cannot mutate new complete B',async()=>{
  const {portal}=await ready();await other.companyMonthlyCircular.update({where:where(portal),data:{pgdasNumeroDeclaracao:'456',pgdasDeclaracaoFileId:'file-B',dasTotal:120}});
  const circular=await db.companyMonthlyCircular.findUnique({where:where(portal)}),before=await entries(portal),versaoFiscal={numeroDeclaracao:'123',pgdasDeclaracaoFileId:'file-A'};
  await expect(gravarAcrescimosDasCapturado({portalClientId:portal.id,competencia,valores:{DAS:{principal:100,juros:10,multa:5}},versaoFiscal})).rejects.toMatchObject({code:'DAS_CIRCULAR_CONFLITO'});
  expect(await generateEntriesFromCircular({portalClientId:portal.id,competencia,versaoFiscal})).toMatchObject({ok:false,reason:'declaracao_incompleta'});
  expect(await db.companyMonthlyCircular.findUnique({where:where(portal)})).toEqual(circular);expect(await entries(portal)).toEqual(before);
 });
 test('manual correction still updates its explicit principal on partial declaration',async()=>{
  const {portal}=await ready();await db.companyMonthlyCircular.update({where:where(portal),data:{pgdasNumeroDeclaracao:'456',pgdasDeclaracaoFileId:null,dasTotal:120,acrescimos:{DAS:{principal:90}}}});
  expect((await generateEntriesFromCircular({portalClientId:portal.id,competencia,edicaoManual:true})).ok).toBe(true);
  expect((await entries(portal)).find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([120,120]);
 });
 test('competing guide update between payment read and CAS never receives stale intent',async()=>{
  const {guide,esperado}=await ready();const original=db.$transaction.bind(db);let replacement,interleaved=false;
  const spy=jest.spyOn(db,'$transaction').mockImplementation((fn,options)=>original(async tx=>{
   const model=tx.guide;
   const scoped=new Proxy(tx,{get(target,key){if(key==='guide')return {...model,updateMany:async args=>{
    if(!interleaved){interleaved=true;replacement=await other.guide.update({where:{id:guide.id},data:{updatedAt:new Date(guide.updatedAt.getTime()+1000),extracted:{...guide.extracted,custodiaDas:{...guide.extracted.custodiaDas,numeroDeclaracao:'456'}}}});}
    return model.updateMany(args);
   }};return Reflect.get(target,key);}});
   return fn(scoped);
  },options));
  let error;try{await markGuidePaidBySerpro({guideId:guide.id,esperado});}catch(e){error=e;}finally{spy.mockRestore();}
  expect(interleaved).toBe(true);expect(['P2034','SN_DAS_CUSTODIA_PENDENTE']).toContain(error?.code);
  expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(replacement);
 });
 test('005 millisecond revision rejects stale payment intent with identical document',async()=>{
  const {guide,esperado}=await ready();const revision=new Date('2026-12-16T10:00:00.100Z');
  await db.guide.update({where:{id:guide.id},data:{updatedAt:revision}});esperado.updatedAt=revision;
  const replacement=await other.guide.update({where:{id:guide.id},data:{updatedAt:new Date(revision.getTime()+1),paymentStatus:'PAID',paymentStatusSource:'MANUAL',paymentConfirmedAt:new Date('2026-11-10T12:00:00Z')}});
  await expect(markGuidePaidBySerpro({guideId:guide.id,esperado})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
  expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(replacement);
 });
 test('005 custody millisecond revision rejects stale identical bytes before promotion',async()=>{
  const {portal,guide}=await ready();const revision=new Date('2026-12-16T10:00:00.100Z');
  const snapshot=await db.guide.update({where:{id:guide.id},data:{updatedAt:revision}});
  const replacement=await other.guide.update({where:{id:guide.id},data:{updatedAt:new Date(revision.getTime()+1),emailStatus:'SENT'}});
  await expect(registrarCustodiaDasPgdas({portalClientId:portal.id,competencia,numeroDeclaracao:'123',cnpj:portal.cnpj},snapshot)).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
  expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(replacement);
 });

 test.each(['SERPRO','UPLOAD'])('006 exact document payment writer accepts validated source %s',async source=>{
  const {guide,esperado}=await ready();
  const extracted={...guide.extracted,numeroDocumento:'DOC-006'};if(source==='UPLOAD')delete extracted.custodiaDas;
  const current=await db.guide.update({where:{id:guide.id},data:{source,extracted}});
  const result=await markGuidePaidByComprovante({guideId:guide.id,esperado:{...esperado,source,numeroDocumento:'DOC-006',updatedAt:current.updatedAt}});
  expect(result).toMatchObject({paymentStatus:'PAID'});
 });
 test.each(['document','source','revision'])('006 payment writer refuses changed %s without any mutation',async mode=>{
  const {guide,esperado}=await ready();
  const current=await db.guide.update({where:{id:guide.id},data:{extracted:{...guide.extracted,numeroDocumento:'DOC-006'}}});
  const expected={...esperado,source:current.source,numeroDocumento:'DOC-006',updatedAt:current.updatedAt};
  if(mode==='document')expected.numeroDocumento='OTHER';
  if(mode==='source')expected.source='UPLOAD';
  if(mode==='revision')expected.updatedAt=new Date(current.updatedAt.getTime()-1);
  await expect(markGuidePaidByComprovante({guideId:guide.id,esperado:expected})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
  expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(current);
 });
});

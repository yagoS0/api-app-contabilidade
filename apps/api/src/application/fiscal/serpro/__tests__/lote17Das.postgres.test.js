import { criarProvedorDasComOrigem } from '../../../../test-support/dasRespostaFiscalFixture.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';
import { cancelarEnvioDas, revisaoCancelamentoEnvioDas, conferirEnvioDasAntesEfeito } from '../../../../composition/envioDas.js';
import { getGuidePdfBuffer } from '../../../guides/GuideService.js';
jest.mock('axios',()=>({request:jest.fn()}));
import axios from 'axios';
jest.mock('pdf-parse/lib/pdf-parse.js',()=>jest.fn());
jest.mock('../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js',()=>({...jest.requireActual('../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js'),persistenciaSnAtiva:jest.fn(()=>true)}));
jest.mock('../../../../modules/fiscal/infrastructure/prisma/custodiaSn.js',()=>({...jest.requireActual('../../../../modules/fiscal/infrastructure/prisma/custodiaSn.js'),custodiarDocumentosSn:jest.fn()}));
import custodyPdf from 'pdf-parse/lib/pdf-parse.js';
import { custodiarDocumentosSn } from '../../../../modules/fiscal/infrastructure/prisma/custodiaSn.js';
import { registrarCustodiaDasPgdas, exigirCustodiaDasVigente } from '../../../../composition/custodiaSn.js';
import { createHash } from 'node:crypto';// Baseline 4.4.3: capture, circular/acrescimos writer and accounting generator use real PostgreSQL.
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
const providerFixture = criarProvedorDasComOrigem({ db, responder: async (path, payload) => mockPost(path, payload) });
async function company() {
  const portal = await criarEmpresaFiscalDas(db);
  return portal;
}
const where = portal => ({ portalClientId_competencia: { portalClientId: portal.id, competencia } });
const capture = (portal, extra = {}) => comContextoSerpro({ userId: portal.fixtureActor, acaoId: extra.acaoId || portal.fixtureAction }, () => capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', ...extra }));
function response(number = randomUUID(), valor = 115) {
  return { pdf: Buffer.from('%PDF-SYNTHETIC-' + randomUUID() + '-'.repeat(100)).toString('base64'), numeroDocumento: number, valorTotal: valor, vencimento: '20261120' };
}
const entries = portal => db.accountingEntry.findMany({ where: { portalClientId: portal.id, competencia }, include: { lines: { orderBy: { ordem: 'asc' } } } });
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
suite('lote17 durable invariants',()=>{
 beforeAll(async()=>{const raw=process.env.TEST_CICLO_PG_URL;const u=new URL(raw);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||!u.pathname.endsWith('_governance_test')||raw!==process.env.DATABASE_URL)throw Error('isolated profile required');});
 beforeEach(()=>{jest.restoreAllMocks();mockPost.mockReset();providerFixture.reset(); SerproHttpClient.mockImplementation(() => ({ post: providerFixture.post }));pdfParse.mockResolvedValue({text:'Totais\n100,00 5,00 10,00 115,00'});});
 afterAll(async()=>{await db.$disconnect();});
 test.each(['service','date'])('P1 uncertain reservation survives changed %s and reconnect',async variant=>{
 const {PrismaClient}=await import('@prisma/client');const other=new PrismaClient();const portal=await company();
 const {autorizarChamada,concluirChamada}=await import('../SerproCallGuard.js');
 const payload=(service,date)=>({contribuinte:{numero:portal.cnpj},pedidoDados:{idSistema:'PGDASD',idServico:service,dados:JSON.stringify({periodoApuracao:'202610',dataConsolidacao:date})}});
 try{const reservation=await autorizarChamada({payload:payload('GERARDAS12','20261120'),rota:'/Emitir'},db);await concluirChamada(reservation,{httpStatus:202,erroCodigo:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'},db);await other.$disconnect();
 await expect(autorizarChamada({payload:payload(variant==='service'?'GERARDASCOBRANCA17':'GERARDAS12',variant==='date'?'20261121':'20261120'),rota:'/Emitir'},other)).rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
 }finally{await other.$disconnect();}
 });
 test('P1 captured bytes without exact custody must not become sendable',async()=>{
 const portal=await company();mockPost.mockResolvedValue(response());
 await capture(portal,{somenteDocumentos:true}).catch(()=>{});
 const guides=await db.guide.findMany({where:{portalClientId:portal.id,competencia}});
 expect(guides.filter(g=>g.status==='PROCESSED'&&g.emailStatus==='PENDING')).toHaveLength(0);
 });
 test('different companies and periods remain independent; same obligation concurrent services reserve once',async()=>{
 const {PrismaClient}=await import('@prisma/client');const other=new PrismaClient();const first=await company(),second=await company();
 const {autorizarChamada}=await import('../SerproCallGuard.js');
 const payload=(portal,service,pa='202610')=>({contribuinte:{numero:portal.cnpj},pedidoDados:{idSistema:'PGDASD',idServico:service,dados:JSON.stringify({periodoApuracao:pa})}});
 try{
 const results=await Promise.allSettled([autorizarChamada({payload:payload(first,'GERARDAS12'),rota:'/Emitir'},db),autorizarChamada({payload:payload(first,'GERARDASCOBRANCA17'),rota:'/Emitir'},other)]);
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 expect(results.find(r=>r.status==='rejected').reason.code).toBe('SERPRO_CHAMADA_EM_ANDAMENTO');
 await expect(autorizarChamada({payload:payload(second,'GERARDAS12'),rota:'/Emitir'},other)).resolves.toHaveProperty('id');
 await expect(autorizarChamada({payload:payload(first,'GERARDAS12','202609'),rota:'/Emitir'},other)).resolves.toHaveProperty('id');
 }finally{await other.$disconnect();}
 }); test.each(['success','refusal','race'])('custody %s keeps promotion tied to exact persisted version',async mode=>{
 const {PrismaClient}=await import('@prisma/client');const other=new PrismaClient();const portal=await company();
 const bytes=Buffer.from('%PDF-synthetic-custody-'+randomUUID()),hash=createHash('sha256').update(bytes).digest('hex');
 const entrada={portalClientId:portal.id,competencia,cnpj:portal.cnpj,numeroDeclaracao:'123',autorId:'synthetic'};
 await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,pgdasNumeroDeclaracao:'123'}});
 const guide=await db.guide.create({data:{portalClientId:portal.id,competencia,tipo:'SIMPLES',source:'SERPRO',sourceFileId:randomUUID(),status:'PENDING',emailStatus:null,pdfBytes:bytes,hash,extracted:{pgdasNumeroDeclaracao:'123'}}});
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123`});
 custodiarDocumentosSn.mockImplementation(async()=>{
 if(mode==='refusal')throw Object.assign(Error('synthetic custody refused'),{code:'SN_CUSTODIA_INCOMPATIVEL'});
 if(mode==='race'){const replacement=Buffer.from('%PDF-other-version-'+randomUUID());await other.guide.update({where:{id:guide.id},data:{pdfBytes:replacement,hash:createHash('sha256').update(replacement).digest('hex')}});}
 return ['synthetic-custody-id'];
 });
 try{
 const result=registrarCustodiaDasPgdas(entrada,guide,db);
 if(mode==='success')await result;else await expect(result).rejects.toThrow();
 const after=await db.guide.findUnique({where:{id:guide.id}});
 if(mode==='success'){await exigirCustodiaDasVigente(after,db);await db.companyMonthlyCircular.update({where:where(portal),data:{pgdasNumeroDeclaracao:'124'}});await expect(exigirCustodiaDasVigente(after,db)).rejects.toThrow();expect(await getGuidePdfBuffer(after)).toEqual(bytes);expect(after.status).toBe('PROCESSED');expect(after.extracted.custodiaDas).toMatchObject({numeroDeclaracao:'123',hash,portalClientId:portal.id,competencia});}
 else{expect(after.status).toBe('PENDING');expect(after.emailStatus).not.toBe('PENDING');expect(after.extracted.custodiaDas).toBeUndefined();}
 expect(custodiarDocumentosSn).toHaveBeenCalled();
 }finally{custodiarDocumentosSn.mockReset();await other.$disconnect();}
 }); test.each(['success','refusal'])('real capture pipeline with declared identity and custody %s',async mode=>{
 const portal=await company();await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,pgdasNumeroDeclaracao:'123',dasTotal:100}});
 const payload={status:200,dados:{...response('123456'),cnpj:portal.cnpj,periodoApuracao:'202610',numeroDeclaracao:'123'}};
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123`});
 custodiarDocumentosSn.mockImplementation(async()=>{if(mode==='refusal')throw Error('synthetic custody refusal');return ['synthetic'];});
 mockPost.mockResolvedValue(payload);
 const operation=capture(portal,{somenteDocumentos:true});
 if(mode==='success')await operation;else await expect(operation).rejects.toThrow('synthetic custody refusal');
 const guides=await db.guide.findMany({where:{portalClientId:portal.id,competencia}});expect(guides).toHaveLength(1);
 expect(mockPost).toHaveBeenCalledTimes(1);expect(custodiarDocumentosSn).toHaveBeenCalled();
 expect(guides[0].status).toBe(mode==='success'?'PROCESSED':'PENDING');
 if(mode==='refusal')expect(guides[0].emailStatus).not.toBe('PENDING');
 expect(await db.accountingEntry.count({where:{portalClientId:portal.id,competencia}})).toBe(0);
 custodiarDocumentosSn.mockReset();
 });

 test('010 recalculo identico preserva cancelamento e recusa fila antiga',async()=>{
 const portal=await company();const user=await db.user.create({data:{email:randomUUID()+'@synthetic.invalid',passwordHash:'synthetic',role:'contador',accountType:'FIRM',status:'active'}});
 await db.companyFirmAccess.create({data:{companyId:portal.id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
 await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,pgdasNumeroDeclaracao:'123',dasTotal:100,serproSyncStatus:'SUCCESS',serproLastSyncAt:new Date('2026-12-01')}});
 const payload={status:200,dados:{...response('123456'),cnpj:portal.cnpj,periodoApuracao:'202610',numeroDeclaracao:'123'}};
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123`});custodiarDocumentosSn.mockResolvedValue(['synthetic']);
 mockPost.mockResolvedValue(payload);
 const initial=await capture(portal,{somenteDocumentos:true,atualizar:true});
 const guide=await db.guide.findUnique({where:{id:initial.guide.guideId}});
 const requestId=randomUUID();await cancelarEnvioDas({requestId,portalClientId:portal.id,competencia,userId:user.id,guideId:guide.id,revisaoDocumento:revisaoCancelamentoEnvioDas(guide)},db);
 const before=await db.guide.findUnique({where:{id:guide.id}});
 // 43.8: cancelling delivery does not remove the active monthly guide.
 await expect(capture(portal,{somenteDocumentos:true,atualizar:true,existingGuideId:guide.id})).rejects.toMatchObject({code:'GUIDE_DUPLICATE_OPERATION'});
 expect(mockPost).toHaveBeenCalledTimes(1);
 const after=await db.guide.findUnique({where:{id:guide.id}});
 expect(after.hash).toBe(before.hash);expect(revisaoCancelamentoEnvioDas(after)).toBe(revisaoCancelamentoEnvioDas(before));
 expect(after.extracted.cancelamentoEnvioDas).toEqual(before.extracted.cancelamentoEnvioDas);
 expect(after.emailStatus).toBe('CANCELLED');
 await expect(conferirEnvioDasAntesEfeito(guide,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
 custodiarDocumentosSn.mockReset();
 });
 test('GMR24 lote33: captura real da retificadora B custodia novo DAS, libera B e preserva A historica',async()=>{
 const portal=await company();const numeroA='123',numeroB='124';
 const oldBytes=Buffer.from('%PDF-SYNTHETIC-HISTORY-A-'+randomUUID()),oldHash=createHash('sha256').update(oldBytes).digest('hex');
 const old=await db.guide.create({data:{portalClientId:portal.id,competencia,tipo:'SIMPLES',source:'SERPRO',sourceFileId:'history-A-'+randomUUID(),status:'PROCESSED',emailStatus:'SENT',pdfBytes:oldBytes,hash:oldHash,extracted:{custodiaDas:{numeroDeclaracao:numeroA,portalClientId:portal.id,competencia,hash:oldHash}}}});
 await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,pgdasNumeroDeclaracao:numeroB,dasTotal:100,serproSyncStatus:'ERROR',serproLastSyncAt:new Date('2026-12-17'),metadata:{declaracaoConfirmadaEm:'2026-12-16T00:00:00Z'}}});
 await db.apuracaoSnapshot.create({data:{portalClientId:portal.id,competencia,rbt12:1000,receitaPorTipo:{},idempotencyKey:randomUUID(),estado:'transmitida',numeroDeclaracao:numeroB,transmitidoEm:new Date('2026-12-16')}});
 await expect(exigirCustodiaDasVigente(old,db)).rejects.toMatchObject({code:'SN_DAS_DESATUALIZADO'});
 const payload={status:200,dados:{...response('124456'),cnpj:portal.cnpj,periodoApuracao:'202610',numeroDeclaracao:numeroB}};
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: ${numeroB}`});
 custodiarDocumentosSn.mockResolvedValue(['synthetic-B']);
 mockPost.mockResolvedValue(payload);
 // 43.8 requires exclusion before replacing A with B.
 await expect(capture(portal,{somenteDocumentos:true,atualizar:true})).rejects.toMatchObject({code:'GUIDE_DUPLICATE_OPERATION'});
 expect(mockPost).not.toHaveBeenCalled();
 const excluded=await db.guide.update({where:{id:old.id},data:{status:'CANCELLED',sourceFileId:null,hash:null,extracted:{...old.extracted,cancelamentoGuia:{autorId:portal.fixtureActor,canceladaEm:new Date().toISOString(),hashOriginal:old.hash,sourceFileIdOriginal:old.sourceFileId,statusOriginal:old.status}}}});
 portal.fixtureAction=randomUUID();
 const result=await capture(portal,{somenteDocumentos:true,atualizar:true});
 const fresh=await db.guide.findUnique({where:{id:result.guide.guideId}});
 expect(fresh.id).not.toBe(old.id);expect(fresh.status).toBe('PROCESSED');
 expect(fresh.extracted.custodiaDas).toMatchObject({numeroDeclaracao:numeroB,portalClientId:portal.id,competencia,hash:fresh.hash});
 await expect(exigirCustodiaDasVigente(fresh,db)).resolves.toBeUndefined();
 expect(await db.guide.findUnique({where:{id:old.id}})).toEqual(excluded);
 // After exclusion the original storage reference is terminal, not merely outdated.
 await expect(exigirCustodiaDasVigente(excluded,db)).rejects.toMatchObject({code:'GUIA_CANCELADA'});
 expect(mockPost).toHaveBeenCalledTimes(1);expect(custodiarDocumentosSn).toHaveBeenCalled();
 expect(await db.accountingEntry.count({where:{portalClientId:portal.id,competencia}})).toBe(0);
 custodiarDocumentosSn.mockReset();
 }); test.each([false,true])('HTTP recovery preserves operation and refuses altered payload: tamper=%s',async tamper=>{
 const portal=await company();await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,pgdasNumeroDeclaracao:'123',dasTotal:100}});
 const payload={status:200,dados:{...response('123456'),cnpj:portal.cnpj,periodoApuracao:'202610',numeroDeclaracao:'123'}};
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123`});
 custodiarDocumentosSn.mockRejectedValueOnce(Error('synthetic custody refusal')).mockResolvedValue(['synthetic']);
 axios.request.mockReset().mockResolvedValue({status:200,data:payload,headers:{}});
 const {SerproHttpClient:ActualClient}=jest.requireActual('../SerproHttpClient.js');
 SerproHttpClient.mockImplementation(()=>new ActualClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}}));
 await expect(capture(portal,{somenteDocumentos:true})).rejects.toThrow('synthetic custody refusal');
 expect(await db.serproChamada.findFirst({where:{portalClientId:portal.id,status:'incerta'}})).not.toBeNull();
 await db.$disconnect();
 const pending=await db.guide.findFirst({where:{portalClientId:portal.id,competencia}});
  const operationBefore=pending.extracted.operacaoDas;
 if(tamper){
   await db.guide.update({where:{id:pending.id},data:{extracted:{...pending.extracted,operacaoDas:{...operationBefore,payload:{...operationBefore.payload,contribuinte:{numero:'99999999000199'}}}}}});
   custodiarDocumentosSn.mockClear();
   await expect(capture(portal,{somenteDocumentos:true,serviceId:'GERARDASCOBRANCA17'})).rejects.toThrow();
   expect(custodiarDocumentosSn).not.toHaveBeenCalled();expect(axios.request).toHaveBeenCalledTimes(1);
   expect(await db.accountingEntry.count({where:{portalClientId:portal.id,competencia}})).toBe(0);
   expect(await db.serproChamada.count({where:{portalClientId:portal.id,status:'ok'}})).toBe(0);
   custodiarDocumentosSn.mockReset();return;
 }
 const result=await capture(portal,{somenteDocumentos:true,serviceId:'GERARDASCOBRANCA17',dataConsolidacao:'20261121'});
 const recovered=await db.guide.findUnique({where:{id:pending.id}});expect(recovered.extracted.operacaoDas).toEqual(operationBefore);
 expect(result.guide.guideId).toBeTruthy();expect(axios.request).toHaveBeenCalledTimes(1);
 expect(await db.guide.count({where:{portalClientId:portal.id,competencia}})).toBe(1);
 expect(await db.serproChamada.count({where:{portalClientId:portal.id,status:'ok'}})).toBe(1);
 expect(await db.accountingEntry.count({where:{portalClientId:portal.id,competencia}})).toBe(0);
 custodiarDocumentosSn.mockReset();
 });});











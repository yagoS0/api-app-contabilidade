import {revisaoConferenciaDas} from '../../../../modules/fiscal/publicPgdas.js';
import PDFDocument from 'pdfkit';
import {createHash} from 'node:crypto';
import {capturePgdasGuideForCompany} from '../CaptureSerproGuidesService.js';
import {comContextoSerpro} from '../serproCallContext.js';
import {completarDocumentosOperacao} from '../../../operacoes/OperationsDocuments.js';
import {consultarDisponibilidadePgdas} from '../../../../composition/documentosPgdas.js';
// PostgreSQL real with independent connections; provider, PDF text and storage are synthetic.
jest.mock('../SerproHttpClient.js',()=>({SerproHttpClient:jest.fn()}));
jest.mock('../SerproRuntimeSettings.js',()=>({getResolvedSerproCredentials:async()=>({certificate:{document:'12345678000199'}})}));
jest.mock('../../../guides/GuideStorageService.js',()=>({GuideStorageService:{create:()=>({upload:async({key})=>({key,url:key})})}}));
jest.mock('pdf-parse',()=>jest.fn());
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {prisma as db} from '../../../../infrastructure/db/prisma.js';
import {SerproHttpClient} from '../SerproHttpClient.js';
import {syncPgdasByCompetencia} from '../SerproPgdasDeclaracaoService.js';
import pdfParse from 'pdf-parse';
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
const competencia='2026-10';
const text='Receita Bruta Informada: R$ 1.000,00\nIRPJCSLLCOFINSPIS/PasepINSS/CPPICMSIPIISSTotal\n10,000,000,000,0090,000,000,000,00100,00';
suite('006 real PostgreSQL circular and snapshot races',()=>{
 let other;
 beforeAll(async()=>{const u=new URL(process.env.DATABASE_URL);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test')throw Error('isolated pilot required');expect((await db.$queryRaw`SELECT current_database() AS name`)[0].name).toBe('altan_piloto_governance_test');other=new PrismaClient();});
 beforeEach(()=>{jest.restoreAllMocks();pdfParse.mockResolvedValue({text});});
 afterAll(async()=>{jest.restoreAllMocks();await db.$disconnect();await other?.$disconnect();});
 async function fixture(){const id=randomUUID();const company=await db.portalClient.create({data:{id,razao:'006 SYNTHETIC',cnpj:BigInt('0x'+id.replace(/-/g,'').slice(0,10)).toString().padStart(14,'0')}});const circular=await db.companyMonthlyCircular.create({data:{portalClientId:id,competencia,pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'file-A',receitaBruta:1000,dasTotal:100,dasPago:false,metadata:{version:'A'}}});return {company,circular};}
 const response=mode=>mode==='NOT_FOUND'?{mensagens:[{texto:'não há declaração transmitida para o período informado'}]}:{dados:JSON.stringify({numeroDeclaracao:'A',...(mode==='SUCCESS'?{declaracao:{pdf:Buffer.from('%PDF-synthetic-A').toString('base64')}}:{})})};
 function transport(onResponse,mode='SUCCESS'){SerproHttpClient.mockImplementation(()=>({post:async(_route,payload)=>{if(payload.pedidoDados.idServico==='CONSDECLARACAO13')return {dados:JSON.stringify({numeroDeclaracao:'A',indiceDas:{dasPago:false}})};await onResponse();return response(mode);}}));}
 test.each(['SUCCESS','INCOMPLETE','NOT_FOUND'])('late A cannot overwrite B in %s branch',async mode=>{
  const {company,circular}=await fixture();let b;
  transport(async()=>{b=await other.companyMonthlyCircular.update({where:{id:circular.id},data:{pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',dasTotal:200,receitaBruta:2000,metadata:{version:'B'},serproSyncStatus:'SUCCESS',updatedAt:new Date(Date.now()+10)}});},mode);
  await expect(syncPgdasByCompetencia({portalClientId:company.id,competencia,atualizar:true})).rejects.toBeTruthy();
  expect(await db.companyMonthlyCircular.findUnique({where:{id:circular.id}})).toEqual(b);
  expect(await db.guide.count({where:{portalClientId:company.id}})).toBe(0);expect(await db.accountingEntry.count({where:{portalClientId:company.id}})).toBe(0);
 });
 test('RUNNING claim cannot overwrite a competing revision after initial read',async()=>{
  const {company,circular}=await fixture();const original=db.companyMonthlyCircular.findUnique.bind(db.companyMonthlyCircular);let b,once=true;
  jest.spyOn(db.companyMonthlyCircular,'findUnique').mockImplementation(async args=>{const found=await original(args);if(once&&found?.id===circular.id){once=false;b=await other.companyMonthlyCircular.update({where:{id:circular.id},data:{pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',serproSyncStatus:'SUCCESS',updatedAt:new Date(found.updatedAt.getTime()+1)}});}return found;});
  const post=jest.fn();SerproHttpClient.mockImplementation(()=>({post}));
  await expect(syncPgdasByCompetencia({portalClientId:company.id,competencia,atualizar:true})).rejects.toBeTruthy();
  expect(await original({where:{id:circular.id}})).toEqual(b);expect(post).not.toHaveBeenCalled();
 });
 test.each(['same','snapshot-other'])('snapshot annotation respects its own declaration: %s',async mode=>{
  const {company}=await fixture();const snap=await db.apuracaoSnapshot.create({data:{portalClientId:company.id,competencia,rbt12:1000,receitaPorTipo:{},idempotencyKey:randomUUID(),numeroDeclaracao:mode==='same'?'A':'B',tributosPorTributo:{preserved:true}}});
  transport(async()=>{});
  const result=await syncPgdasByCompetencia({portalClientId:company.id,competencia,atualizar:true});
  expect(result.circular.pgdasNumeroDeclaracao).toBe('A');
  const after=await db.apuracaoSnapshot.findUnique({where:{id:snap.id}});
  if(mode==='snapshot-other')expect(after).toEqual(snap);else expect(after.tributosPorTributo).not.toEqual({preserved:true});
 });

 test('replacement B between circular CAS and snapshot preserves snapshot and refuses A accounting',async()=>{
  const {company,circular}=await fixture();const snap=await db.apuracaoSnapshot.create({data:{portalClientId:company.id,competencia,rbt12:1000,receitaPorTipo:{},idempotencyKey:randomUUID(),numeroDeclaracao:'A',tributosPorTributo:{preserved:true}}});transport(async()=>{});let b;
  const update=db.companyMonthlyCircular.update.bind(db.companyMonthlyCircular);
  jest.spyOn(db.companyMonthlyCircular,'update').mockImplementation(async args=>{const result=await update(args);if(args.where.id===circular.id&&args.data.serproSyncStatus==='SUCCESS')b=await other.companyMonthlyCircular.update({where:{id:circular.id},data:{pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',dasTotal:200,metadata:{version:'B'}}});return result;});
  const result=await syncPgdasByCompetencia({portalClientId:company.id,competencia,atualizar:true});
  expect(result.accounting.ok).toBe(false);expect(await db.companyMonthlyCircular.findUnique({where:{id:circular.id}})).toEqual(b);expect(await db.apuracaoSnapshot.findUnique({where:{id:snap.id}})).toEqual(snap);expect(await db.accountingEntry.count({where:{portalClientId:company.id}})).toBe(0);
 });
 test('snapshot CAS preserves a competing snapshot revision even with same declaration',async()=>{
  const {company}=await fixture();const snap=await db.apuracaoSnapshot.create({data:{portalClientId:company.id,competencia,rbt12:1000,receitaPorTipo:{},idempotencyKey:randomUUID(),numeroDeclaracao:'A',tributosPorTributo:{preserved:true}}});transport(async()=>{});let newer;
  const transaction=db.$transaction.bind(db);
  jest.spyOn(db,'$transaction').mockImplementation((run,options)=>transaction(async tx=>{
    const model=tx.apuracaoSnapshot,find=model.findUnique.bind(model);
    const wrapped={findUnique:async args=>{const row=await find(args);if(row?.id===snap.id&&!newer)newer=await other.apuracaoSnapshot.update({where:{id:snap.id},data:{tributosPorTributo:{newer:true},updatedAt:new Date(row.updatedAt.getTime()+10)}});return row;},updateMany:model.updateMany.bind(model)};
    return run(new Proxy(tx,{get(target,key){return key==='apuracaoSnapshot'?wrapped:Reflect.get(target,key);}}));
  },options));
  await syncPgdasByCompetencia({portalClientId:company.id,competencia,atualizar:true});expect(newer).toBeTruthy();expect(await db.apuracaoSnapshot.findUnique({where:{id:snap.id}})).toEqual(newer);
 });
 test('real PDF manual remains usable behind historical and invalid candidates after documentary refresh',async()=>{
  const {company,circular:original}=await fixture();const circular=await db.companyMonthlyCircular.update({where:{id:original.id},data:{pgdasNumeroDeclaracao:'123'}});
  const bytes=await new Promise(resolve=>{const doc=new PDFDocument({compress:false}),parts=[];doc.on('data',p=>parts.push(p));doc.on('end',()=>resolve(Buffer.concat(parts)));doc.text('CNPJ: '+company.cnpj+'\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123');doc.end();});
  const base={portalClientId:company.id,cnpj:company.cnpj,competencia,tipo:'SIMPLES',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex')};
  const valid=await db.guide.create({data:{...base,source:'UPLOAD',updatedAt:new Date('2026-11-01'),extracted:{conferenciaManualDas:{autorId:'contador-sintetico',conferidaEm:'2026-11-01T00:00:00Z',numeroDeclaracao:'123',revisao:revisaoConferenciaDas({...base,source:'UPLOAD'})}}}});
  await db.guide.create({data:{...base,source:'LOCAL',hash:createHash('sha256').update(randomUUID()).digest('hex'),updatedAt:new Date('2026-11-02')}});
  const oldBytes=Buffer.concat([bytes,Buffer.from('\n%historical')]),oldHash=createHash('sha256').update(oldBytes).digest('hex');
  await db.guide.create({data:{...base,pdfBytes:oldBytes,hash:oldHash,source:'SERPRO',updatedAt:new Date('2026-11-03'),extracted:{custodiaDas:{numeroDeclaracao:'456',portalClientId:company.id,competencia,hash:oldHash}}}});
  const post=jest.fn();SerproHttpClient.mockImplementation(()=>({post}));
  const captured=await comContextoSerpro({atualizar:true},()=>capturePgdasGuideForCompany({portalClientId:company.id,competencia,somenteDocumentos:true}));
  expect(captured.guide.guideId).toBe(valid.id);expect(captured.reutilizado).toBe(true);expect(post).not.toHaveBeenCalled();
  const sync=jest.fn();const result=await completarDocumentosOperacao(db,{portalClientId:company.id,competencia},{sync,disponibilidade:async(...args)=>({...await consultarDisponibilidadePgdas(...args),extrato:true})});
  expect(result.guia).toMatchObject({ok:true,reutilizado:true});expect(sync).not.toHaveBeenCalled();expect(await db.companyMonthlyCircular.findUnique({where:{id:circular.id}})).toEqual(circular);
 });

 test('missing row claim cannot silently adopt a row created by another connection',async()=>{
  const id=randomUUID();const company=await db.portalClient.create({data:{id,razao:'006 CREATION SYNTHETIC',cnpj:BigInt('0x'+id.replace(/-/g,'').slice(0,10)).toString().padStart(14,'0')}});let b,once=true;
  const find=db.companyMonthlyCircular.findUnique.bind(db.companyMonthlyCircular);
  jest.spyOn(db.companyMonthlyCircular,'findUnique').mockImplementation(async args=>{const row=await find(args);if(once&&!row){once=false;b=await other.companyMonthlyCircular.create({data:{portalClientId:id,competencia,pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',dasTotal:200,metadata:{version:'B'}}});}return row;});
  transport(async()=>{});
  await expect(syncPgdasByCompetencia({portalClientId:id,competencia,atualizar:true})).rejects.toBeTruthy();expect(await find({where:{id:b.id}})).toEqual(b);
 });
});

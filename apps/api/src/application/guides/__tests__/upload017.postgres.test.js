import { autorizarCustodiaInss } from '../../fiscal/serpro/SerproDctfwebService.js';
import { comAutomacaoCicloFiscal, comAutomacaoEmpresa } from '../../fiscal/automacaoCicloFiscalContext.js';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../../infrastructure/db/prisma.js';
import { uploadGuideForPortalClient, processUploadedGuides } from '../GuideUploadService.js';
import { GuideParserClient } from '../GuideParserClient.js';
import { generateProvisionsFromGuide } from '../../accounting/GuideToProvisionService.js';
import { bloquearFechamentoContabil, AVISO_GUIA_MES_FECHADO } from '../../accounting/fechamentoContabil.js';
jest.mock('../GuideRuntimeSettings.js',()=>({getGuideRuntimeSettings:async()=>({pdfReaderUrl:'synthetic'})}));
jest.mock('../GuideParserClient.js',()=>({GuideParserClient:{create:jest.fn()}}));
jest.mock('../lerLinhaDigitavelDoPdf.js',()=>({...jest.requireActual('../lerLinhaDigitavelDoPdf.js'),lerLinhaDigitavelDoPdf:jest.fn(async()=>({}))}));
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};};
jest.setTimeout(30000);
suite('017 upload e fechamento PostgreSQL isolado',()=>{
 let db,other,user,portal,parsed,bytes;
 beforeAll(()=>{const u=new URL(process.env.DATABASE_URL);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test')throw Error('isolated pilot required');db=new PrismaClient();other=new PrismaClient();});
 afterAll(async()=>{await db?.$disconnect();await other?.$disconnect();await prisma.$disconnect();});
 beforeEach(async()=>{
  user=await db.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',role:'contador',accountType:'FIRM',status:'active'}});
  portal=await db.portalClient.create({data:{razao:'017 SYNTHETIC',cnpj:(BigInt('0x'+randomUUID().replace(/-/g,''))%100000000000000n).toString().padStart(14,'0')}});
  await db.companyFirmAccess.create({data:{companyId:portal.id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
  bytes=Buffer.from('%PDF-synthetic-'+randomUUID());
  parsed={cnpj:portal.cnpj,tipo:'DARF',competencia:'2026-08',valor:120,vencimento:'2026-09-20'};
  GuideParserClient.create.mockReturnValue({parsePdf:async()=>parsed,getParserSource:()=> 'SYNTHETIC'});
 });
 const upload=(metadata={})=>uploadGuideForPortalClient({autorId:user.id,portalClientId:portal.id,fileBuffer:bytes,fileName:'synthetic.pdf',metadata:{tipo:'DARF',competencia:'2026-08',...metadata}});
 const fechar=(client)=>client.companyMonthlyCircular.upsert({where:{portalClientId_competencia:{portalClientId:portal.id,competencia:'2026-08'}},create:{portalClientId:portal.id,competencia:'2026-08',fechadoContabilEm:new Date()},update:{fechadoContabilEm:new Date()}});
 test('UGI01/10 primeira inclusão aberta gera uma provisão e replay não duplica',async()=>{
  const first=await upload();expect(first.guide.status).toBe('PROCESSED');expect(first.warnings).toEqual([]);
  await upload();expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(1);expect(await db.accountingEntry.count({where:{portalClientId:portal.id}})).toBe(1);
 });
 test('UGI02/03 desativação do contador durante parser não deixa guia, parcela nem provisão',async()=>{
  GuideParserClient.create.mockReturnValue({parsePdf:async()=>{await other.user.update({where:{id:user.id},data:{status:'inactive'}});return parsed;}});
  await expect(upload({isParcelamento:true,parcelamentoTipo:'OUTRO',numeroParcela:1})).rejects.toMatchObject({code:'forbidden'});
  for(const model of ['guide','parcelamento','accountingEntry'])expect(await db[model].count({where:{portalClientId:portal.id}})).toBe(0);
 });
 test('UGI11/12 fechada guarda, avisa exatamente e não cria contabilidade',async()=>{
  await fechar(db);const result=await upload();expect(result.guide.status).toBe('PROCESSED');
  expect(result.warnings).toEqual([{code:'MES_FECHADO',message:AVISO_GUIA_MES_FECHADO,companyId:portal.id,competencia:'2026-08',guideId:result.guide.id}]);
  expect(await db.accountingEntry.count({where:{portalClientId:portal.id}})).toBe(0);
  expect((await db.guide.findUnique({where:{id:result.guide.id}})).extracted.contabilizacaoPendente.motivo).toBe('MES_FECHADO');
 });
 test('UGI11 fechamento preserva linhas existentes e órfãs sem update/delete',async()=>{
  const {guide}=await upload();
  await db.accountingEntry.create({data:{portalClientId:portal.id,sourceGuideId:guide.id,eventType:'DARF_PIS',competencia:'2026-08',data:new Date('2026-08-31'),historico:'017 orphan',tipo:'PROVISAO',lines:{create:[{conta:'D',tipo:'D',valor:1},{conta:'C',tipo:'C',valor:1}]}}});
  const before=await db.accountingEntry.findMany({where:{sourceGuideId:guide.id},include:{lines:true},orderBy:{id:'asc'}});
  await db.guide.update({where:{id:guide.id},data:{valor:500}});await fechar(db);
  expect((await generateProvisionsFromGuide({guideId:guide.id})).skipped).toBe('MES_FECHADO');
  expect(await db.accountingEntry.findMany({where:{sourceGuideId:guide.id},include:{lines:true},orderBy:{id:'asc'}})).toEqual(before);
 });
 test('UGI14 lote conserva empresa/competência de cada aviso e isola recusa',async()=>{
  await fechar(db);
  const otherPortal=await db.portalClient.create({data:{razao:'017 NO ACCESS',cnpj:(BigInt('0x'+randomUUID().replace(/-/g,''))%100000000000000n).toString().padStart(14,'0')}});
  GuideParserClient.create.mockReturnValue({getParserSource:()=> 'SYNTHETIC',parsePdf:async({filename})=>{
   if(filename==='blocked.pdf') await other.user.update({where:{id:user.id},data:{status:'inactive'}});
   return {...parsed,cnpj:filename==='blocked.pdf'?otherPortal.cnpj:portal.cnpj};
  }});
  const result=await processUploadedGuides({autorId:user.id,files:[{originalname:'allowed.pdf',buffer:bytes},{originalname:'blocked.pdf',buffer:Buffer.from('%PDF-other-'+randomUUID())}]});
  expect(result.processed).toBe(1);expect(result.errors).toBe(1);expect(result.results[1].code).toBe('forbidden');
  expect(result.warnings).toEqual([expect.objectContaining({companyId:portal.id,competencia:'2026-08'})]);
  expect(await db.guide.count({where:{portalClientId:otherPortal.id}})).toBe(0);
 });
 test('UGI14 fechamento concorrente concluído primeiro impede provisão',async()=>{
  const guide=await db.guide.create({data:{portalClientId:portal.id,source:'UPLOAD',tipo:'DARF',status:'PROCESSED',valor:100,competencia:'2026-08',pdfBytes:bytes}});
  const entered=deferred(),release=deferred();
  const closing=other.$transaction(async tx=>{await bloquearFechamentoContabil(tx,portal.id);entered.resolve();await release.promise;await fechar(tx);});
  await entered.promise;const attempt=generateProvisionsFromGuide({guideId:guide.id});
  let blocked=false;
  try {
    for(let i=0;i<100;i++){
      const rows=await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%UPDATE "PortalClient" SET "razao"%') AS blocked`;
      if(rows[0].blocked){blocked=true;break;}await new Promise(r=>setTimeout(r,20));
    }
    expect(blocked).toBe(true);
  }finally{release.resolve();await closing;}

  expect((await attempt).skipped).toBe('MES_FECHADO');expect(await db.accountingEntry.count({where:{portalClientId:portal.id}})).toBe(0);
 });
 test('UGI14 falha no vínculo desfaz guia/contrato sem sobras',async()=>{
  const original=prisma.$transaction.bind(prisma);
  const spy=jest.spyOn(prisma,'$transaction').mockImplementation((fn,opts)=>original(tx=>fn(new Proxy(tx,{get(target,key){
    if(key==='parcela')return {...target.parcela,create:async()=>{throw Object.assign(Error('synthetic rollback'),{code:'TEST_ROLLBACK'});}};
    return target[key];
  }})),opts));
  try {await expect(upload({isParcelamento:true,parcelamentoTipo:'OUTRO',numeroParcela:1})).rejects.toMatchObject({code:'TEST_ROLLBACK'});} finally {spy.mockRestore();}
  expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(0);expect(await db.parcelamento.count({where:{portalClientId:portal.id}})).toBe(0);
 });
 test('UGI14 aviso aponta mês contábil efetivamente bloqueado, distinto do documento',async()=>{
  parsed.vencimento='2026-10-20';
  await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia:'2026-09',fechadoContabilEm:new Date()}});
  const result=await upload();expect(result.warnings).toEqual([expect.objectContaining({companyId:portal.id,competencia:'2026-09'})]);
  expect(await db.accountingEntry.count({where:{portalClientId:portal.id}})).toBe(0);
  expect(result.guide.updatedAt).toEqual((await db.guide.findUnique({where:{id:result.guide.id}})).updatedAt);
 });

 test('UGI03 custódia automática usa contexto real e configuração vigente sem autoria humana',async()=>{
  const rollback=Error('017 rollback synthetic settings');
  await expect(db.$transaction(async tx=>{
    const now=new Date().toISOString();
    const value={paused:false,version:1,reason:'017 SYNTHETIC',actor:{id:user.id},changedAt:now,resumedAt:null};
    await tx.appSetting.upsert({where:{key:'automacao_ciclo_fiscal'},create:{key:'automacao_ciclo_fiscal',value},update:{value}});
    const runtime={enabled:true,rotinas:{inss:{enabled:true}}};
    await tx.appSetting.upsert({where:{key:'serpro_runtime_settings'},create:{key:'serpro_runtime_settings',value:runtime},update:{value:runtime}});
    await tx.companyRotina.create({data:{portalClientId:portal.id,rotina:'inss',enabled:true}});
    await comAutomacaoCicloFiscal({version:1,scheduledAt:now},()=>comAutomacaoEmpresa(portal.id,async()=>{
      await autorizarCustodiaInss(tx,portal.id);
      await tx.companyRotina.update({where:{portalClientId_rotina:{portalClientId:portal.id,rotina:'inss'}},data:{enabled:false}});
      await expect(autorizarCustodiaInss(tx,portal.id)).rejects.toMatchObject({code:'forbidden'});
    },tx),tx);
    throw rollback;
  })).rejects.toBe(rollback);
 });

});

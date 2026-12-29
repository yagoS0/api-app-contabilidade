// Endpoint HTTP real + PostgreSQL isolado; nenhum transporte externo.
import express from 'express';
import request from 'supertest';
import { randomUUID, createHash } from 'node:crypto';
import { createFirmPortalRouter } from '../index.js';
import { prisma } from '../../../infrastructure/db/prisma.js';
import { assertDisposablePostgres } from '../../../test-support/disposablePostgresGuard.js';
import { chaveCoordenacaoFs12 } from '../../../modules/fiscal/infrastructure/prisma/coordenacaoFs12.js';
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
suite('010 cancelamento DAS mensal HTTP com PostgreSQL real',()=>{
 const fixtures=[]; const competencia='2026-09';
 beforeAll(async()=>{
  const raw=process.env.DATABASE_URL, u=new URL(raw);
  if(process.env.NODE_ENV!=='test'||u.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.port!=='55490'
   ||u.username!=='usability_test'||u.pathname!=='/altan_piloto_governance_test'||u.search||u.hash)throw Error('Banco sintético isolado obrigatório');
  const [actual]=await prisma.$queryRaw`SELECT current_database() AS name,current_user AS username,
   host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS "versionNumber"`;
  // Docker publishes55490 but PostgreSQL reports5432; shared guard pins the reviewed CI identity.
  assertDisposablePostgres({raw,actual});
  if(!/^16[0-9]{4}$/.test(String(actual.versionNumber))
   ||(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(actual.address)&&actual.port!==55490))throw Error('Identidade PostgreSQL incompatível');
  const migrations=await prisma.$queryRaw`SELECT migration_name FROM public._prisma_migrations
   WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
   AND migration_name IN ('20261118000000_add_fs12_comando_custodia','20261214110000_sn_leitura_versao','20261215122000_sn_custodia_das_sistema')`;
  expect(migrations.map(m=>m.migration_name).sort()).toEqual([
   '20261118000000_add_fs12_comando_custodia','20261214110000_sn_leitura_versao','20261215122000_sn_custodia_das_sistema']);
 });
 afterAll(async()=>{
  for(const f of fixtures){
   await prisma.envioGuiaTentativa.deleteMany({where:{envioGuia:{guide:{portalClientId:f.portal.id}}}});
   await prisma.envioGuia.deleteMany({where:{guide:{portalClientId:f.portal.id}}});
   await prisma.accountingEntryLine.deleteMany({where:{entry:{portalClientId:f.portal.id}}});
   await prisma.accountingEntry.deleteMany({where:{portalClientId:f.portal.id}});
   await prisma.guide.deleteMany({where:{portalClientId:f.portal.id}});
   await prisma.appSetting.deleteMany({where:{OR:[{value:{path:['portalClientId'],equals:f.portal.id}},
    {key:{in:[chaveCoordenacaoFs12({portalClientId:f.portal.id,competencia})]}}]}});
   await prisma.companyMonthlyCircular.deleteMany({where:{portalClientId:f.portal.id}});
   await prisma.companyFirmAccess.deleteMany({where:{companyId:f.portal.id}});
   await prisma.portalClient.delete({where:{id:f.portal.id}});
   await prisma.user.delete({where:{id:f.user.id}});
  }
  await prisma.$disconnect();
 });
 async function seed(){
  const id=randomUUID();
  const portal=await prisma.portalClient.create({data:{id,razao:'SINTETICO HTTP010',cnpj:BigInt('0x'+id.replace(/-/g,'').slice(0,10)).toString().padStart(14,'0')}});
  const user=await prisma.user.create({data:{email:id+'@synthetic.invalid',passwordHash:'synthetic-no-login',role:'contador',accountType:'FIRM',status:'active'}});
  const f={portal,user};fixtures.push(f);
  await prisma.companyFirmAccess.create({data:{companyId:portal.id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
  const bytes=Buffer.from('%PDF-1.4 SINTETICO HTTP010 '+id);
  f.guide=await prisma.guide.create({data:{portalClientId:portal.id,competencia,tipo:'SIMPLES',source:'MANUAL',
   status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex'),sourceFileId:'sintetico-'+id,
   valor:100,emailStatus:'PENDING'}});
  f.entry=await prisma.accountingEntry.create({data:{portalClientId:portal.id,sourceGuideId:f.guide.id,
   competencia,data:new Date('2026-09-30T00:00:00Z'),historico:'PROVISAO SINTETICA HTTP010',tipo:'PROVISAO',status:'RASCUNHO'}});
  const app=express();app.use(express.json());
  const ensureAuthorized=async req=>{req.auth={user:{...user}};return true;};
  app.locals.ensureAuthorized=ensureAuthorized;
  app.use('/firm',createFirmPortalRouter({ensureAuthorized,log:{info:()=>{},warn:()=>{},debug:()=>{},error:()=>{}}}));
  f.cancel=()=>request(app).delete('/firm/guides/'+f.guide.id).send({portalClientId:'forjado',autorId:'forjado'});
  f.download=()=>request(app).get('/firm/companies/'+portal.id+'/guides/'+f.guide.id+'/download');
  return f;
 }
 test('010 endpoint terminal preserva PDF e recibo anterior, cancela pendente e mantém replay único',async()=>{
  const f=await seed();
  const sent=await prisma.envioGuia.create({data:{guideId:f.guide.id,canal:'WHATSAPP',destino:'+5511999990000',status:'enviado'}});
  const receipt=await prisma.envioGuiaTentativa.create({data:{envioGuiaId:sent.id,status:'enviado',arquivoSha256:f.guide.hash}});
  const pending=await prisma.envioGuia.create({data:{guideId:f.guide.id,canal:'EMAIL',destino:'pending@synthetic.invalid',status:'pendente'}});
  expect((await f.cancel()).status).toBe(200);
  const g=await prisma.guide.findUnique({where:{id:f.guide.id}});
  expect(g).toMatchObject({status:'CANCELLED',hash:null,sourceFileId:null,extracted:{cancelamentoGuia:{autorId:f.user.id,
   hashOriginal:f.guide.hash,sourceFileIdOriginal:f.guide.sourceFileId,statusOriginal:'PROCESSED'}}});
  expect(Buffer.from(g.pdfBytes).equals(Buffer.from(f.guide.pdfBytes))).toBe(true);
  expect(await prisma.accountingEntry.findUnique({where:{id:f.entry.id}})).toBeNull();
  expect((await prisma.envioGuia.findUnique({where:{id:pending.id}})).status).toBe('cancelado');
  expect(await prisma.envioGuiaTentativa.findUnique({where:{id:receipt.id}})).toEqual(receipt);
  expect((await f.cancel()).body).toMatchObject({cancelamentoConfirmado:true,provisoesRemovidas:0});
  expect(await prisma.appSetting.count({where:{key:'guia_cancelamento_operacional:'+g.id}})).toBe(1);
  const download=await f.download();
  expect(download.status).toBe(200);
  expect(Buffer.from(download.body.contentBase64,'base64').equals(Buffer.from(f.guide.pdfBytes))).toBe(true);
 });
 test('010 conflito na auditoria desfaz cancelamento real, provisão e liberação dos índices',async()=>{
  const f=await seed();
  const pending=await prisma.envioGuia.create({data:{guideId:f.guide.id,canal:'EMAIL',destino:'pending@synthetic.invalid',status:'pendente'}});
  await prisma.appSetting.create({data:{key:'guia_cancelamento_operacional:'+f.guide.id,value:{portalClientId:f.portal.id,scenario:'collision-synthetic'}}});
  expect((await f.cancel()).status).toBe(409);
  const g=await prisma.guide.findUnique({where:{id:f.guide.id}});
  expect(g).toMatchObject({status:'PROCESSED',hash:f.guide.hash,sourceFileId:f.guide.sourceFileId,emailStatus:'PENDING'});
  expect(g.extracted?.cancelamentoGuia).toBeUndefined();
  expect(await prisma.accountingEntry.findUnique({where:{id:f.entry.id}})).not.toBeNull();
  expect((await prisma.envioGuia.findUnique({where:{id:pending.id}})).status).toBe('pendente');
  expect(await prisma.appSetting.count({where:{key:{startsWith:'guia_cancelamento_envio:'},value:{path:['guideId'],equals:g.id}}})).toBe(0);
 });
 test('010 entrega indeterminada bloqueia endpoint sem apagar lançamento ou documento',async()=>{
  const f=await seed();
  await prisma.envioGuia.create({data:{guideId:f.guide.id,canal:'WHATSAPP',destino:'+5511999990000',status:'indeterminado'}});
  const r=await f.cancel();expect(r.status).toBe(409);expect(r.body.error).toBe('SN_DAS_ENVIO_EM_ANDAMENTO');
  expect((await prisma.guide.findUnique({where:{id:f.guide.id}})).hash).toBe(f.guide.hash);
  expect(await prisma.accountingEntry.findUnique({where:{id:f.entry.id}})).not.toBeNull();
 });
 test('010 acesso revogado recusa endpoint e mantém outra empresa intacta',async()=>{
  const f=await seed(),other=await seed();
  await prisma.user.update({where:{id:f.user.id},data:{role:'assistente'}});
  await prisma.companyFirmAccess.update({where:{companyId_userId:{companyId:f.portal.id,userId:f.user.id}},data:{status:'REVOKED'}});
  expect((await f.cancel()).status).toBe(403);
  expect(await prisma.guide.findUnique({where:{id:other.guide.id}})).toEqual(other.guide);
  expect((await prisma.guide.findUnique({where:{id:f.guide.id}})).status).toBe('PROCESSED');
 });
});

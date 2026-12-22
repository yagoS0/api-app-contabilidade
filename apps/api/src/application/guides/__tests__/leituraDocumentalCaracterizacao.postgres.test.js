import { assertDisposablePostgres } from '../../../test-support/disposablePostgresGuard.js';
import {randomUUID} from 'node:crypto';
import {prisma} from '../../../infrastructure/db/prisma.js';
import {listGuidesByCompany} from '../GuideService.js';
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
suite('016 listagem ativa exclui cancelados e preserva histórico — PostgreSQL real',()=>{
 let portal,agreement,historico;const guides={};
 const lerHistorico=()=>prisma.guide.findMany({where:{portalClientId:portal.id},include:{parcela:true},orderBy:{id:'asc'}});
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
  portal=await prisma.portalClient.create({data:{id:randomUUID(),cnpj:'11222333000181',razao:'SINTETICO LISTA010'}});
  agreement=await prisma.parcelamento.create({data:{portalClientId:portal.id,label:'SINTETICO',kind:'SIMPLES'}});
  for(const [key,extra] of Object.entries({mensal:{},ativo:{status:'PROCESSED'},inss:{tipo:'INSS'},acordo:{parcelamentoId:agreement.id},numero:{numeroParcela:7},relacao:{},documento:{status:'DOCUMENTO_NAO_ARRECADATORIO'}}))
   guides[key]=await prisma.guide.create({data:{portalClientId:portal.id,competencia:'2026-10',tipo:'SIMPLES',source:'LOCAL',status:'CANCELLED',liberadaCliente:true,...extra}});
  await prisma.parcela.create({data:{portalClientId:portal.id,parcelamentoId:agreement.id,guiaId:guides.relacao.id}});
  historico=await lerHistorico();
 });
 afterAll(async()=>{
  if(portal){await prisma.parcela.deleteMany({where:{portalClientId:portal.id}});await prisma.guide.deleteMany({where:{portalClientId:portal.id}});await prisma.parcelamento.deleteMany({where:{portalClientId:portal.id}});await prisma.portalClient.delete({where:{id:portal.id}});}
  await prisma.$disconnect();
 });
 test.each(['todos','status','mensal','inss','acordo','numero','relacao'])('listagem %s preserva identidade, count e histórico sem liberar cancelados',async modo=>{
  const filtros=modo==='status'?{status:'CANCELLED'}:modo==='todos'?{}:{guideId:guides[modo].id,status:'CANCELLED'};
  const r=await listGuidesByCompany({portalClientId:portal.id,competencia:'2026-10',apenasLiberadas:true,...filtros});
  const keys=modo==='todos'?['ativo']:[];
  expect(r.items.map(g=>g.id).sort()).toEqual(keys.map(k=>guides[k].id).sort());expect(r.total).toBe(keys.length);
  expect(await lerHistorico()).toEqual(historico);
 });
});

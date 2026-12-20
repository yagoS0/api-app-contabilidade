import {randomUUID} from 'node:crypto';
import {prisma} from '../../../infrastructure/db/prisma.js';
import {listGuidesByCompany} from '../GuideService.js';
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
suite('010 listagem preserva cancelados fora do DAS mensal — PostgreSQL real',()=>{
 let portal,agreement;const guides={};
 beforeAll(async()=>{
  const u=new URL(process.env.DATABASE_URL);
  if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test')throw Error('Piloto isolado obrigatório');
  const [p]=await prisma.$queryRaw`SELECT current_database() AS db,inet_server_port() AS port`;
  if(p.db!=='altan_piloto_governance_test'||p.port!==55490)throw Error('Perfil errado');
  portal=await prisma.portalClient.create({data:{id:randomUUID(),cnpj:'11222333000181',razao:'SINTETICO LISTA010'}});
  agreement=await prisma.parcelamento.create({data:{portalClientId:portal.id,label:'SINTETICO',kind:'SIMPLES'}});
  for(const [key,extra] of Object.entries({mensal:{},ativo:{status:'PROCESSED'},inss:{tipo:'INSS'},acordo:{parcelamentoId:agreement.id},numero:{numeroParcela:7},relacao:{},documento:{status:'DOCUMENTO_NAO_ARRECADATORIO'}}))
   guides[key]=await prisma.guide.create({data:{portalClientId:portal.id,competencia:'2026-10',tipo:'SIMPLES',source:'LOCAL',status:'CANCELLED',liberadaCliente:true,...extra}});
  await prisma.parcela.create({data:{portalClientId:portal.id,parcelamentoId:agreement.id,guiaId:guides.relacao.id}});
 });
 afterAll(async()=>{
  if(portal){await prisma.parcela.deleteMany({where:{portalClientId:portal.id}});await prisma.guide.deleteMany({where:{portalClientId:portal.id}});await prisma.parcelamento.deleteMany({where:{portalClientId:portal.id}});await prisma.portalClient.delete({where:{id:portal.id}});}
  await prisma.$disconnect();
 });
 test.each(['todos','status','mensal','inss','acordo','numero','relacao'])('listagem %s preserva identidade e count sem liberar mensal cancelado',async modo=>{
  const filtros=modo==='status'?{status:'CANCELLED'}:modo==='todos'?{}:{guideId:guides[modo].id,status:'CANCELLED'};
  const r=await listGuidesByCompany({portalClientId:portal.id,competencia:'2026-10',apenasLiberadas:true,...filtros});
  const keys=modo==='todos'?['ativo','inss','acordo','numero','relacao']:modo==='status'?['inss','acordo','numero','relacao']:modo==='mensal'?[]:[modo];
  expect(r.items.map(g=>g.id).sort()).toEqual(keys.map(k=>guides[k].id).sort());expect(r.total).toBe(keys.length);
 });
});

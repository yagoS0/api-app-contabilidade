import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { prepararAtualizacaoRegimeHistorico, aplicarAtualizacaoRegimeHistorico } from '../../../composition/atualizacaoRegimeHistorico.js';
import { lerContextoFs12 } from '../../../modules/fiscal/infrastructure/prisma/leituraContextoFs12.js';
import { normalizeRegimeHistorico } from '../../../application/company/companyProfile.js';
const url = process.env.TEST_CICLO_PG_URL;
(url ? test : test.skip)('cadastro PostgreSQL: identidade FS12, edição real, rollback e concorrência em duas conexões', async () => {
 const parsed=new URL(url);
 if(!['localhost','127.0.0.1'].includes(parsed.hostname)||!parsed.pathname.endsWith('_governance_test')) throw Error('Banco sintético loopback obrigatório');
 const pg=new PrismaClient({datasources:{db:{url}}}), writer=new PrismaClient({datasources:{db:{url}}});
 const clientId=randomUUID(),companyId=randomUUID(),portalId=randomUUID();
 const cnpj=(BigInt('0x'+randomUUID().replace(/-/g,''))%100000000000000n).toString().padStart(14,'0');
 const context=()=>lerContextoFs12(pg,{portalClientId:portalId,competencia:'2026-11'});
 const read=()=>pg.company.findUnique({where:{id:companyId},include:{regimeHistorico:true}});
 const input=c=>({expectedCompanyId:companyId,expectedCompanyUpdatedAt:c.updatedAt.toISOString(),expectedRegimeHistorico:c.regimeHistorico.map(r=>({id:r.id,updatedAt:r.updatedAt.toISOString()})),regimeHistorico:normalizeRegimeHistorico(c.regimeHistorico, { preserveIdentity: true }).data});
 try {
  await pg.client.create({data:{id:clientId,name:'D066 SINTETICO',email:clientId+'@example.test',login:clientId,passwordHash:'fixture-sem-login'}});
  await pg.company.create({data:{id:companyId,clientId,cnpj,razaoSocial:'D066 SINTETICO',atividades:[],dataAbertura:new Date('2020-01-01'),regimeTributario:'SIMPLES',regimeHistorico:{create:{regime:'SIMPLES',vigenciaInicio:new Date('2020-01-01'),impostos:[]}}}});
  await pg.portalClient.create({data:{id:portalId,companyId,cnpj,razao:'D066 SINTETICO'}});
  const original=await read(),before=await context();
  // Legado sem IDs: atualização cadastral não escreve a vigência.
  await pg.$transaction(async tx=>{
   const propostos=normalizeRegimeHistorico(original.regimeHistorico.map(({id,updatedAt,...r})=>r)).data;
   const plan=await prepararAtualizacaoRegimeHistorico(tx,companyId,{regimeHistorico:propostos});
   await tx.company.update({where:{id:companyId},data:{nomeFantasia:'Nome sintético'}});
   await aplicarAtualizacaoRegimeHistorico(tx,companyId,plan);
  },{isolationLevel:'Serializable'});
  expect((await read()).regimeHistorico).toEqual(original.regimeHistorico);
  expect(await context()).toEqual(before);
  // Abertura material muda contexto sem recriar vigência.
  await pg.company.update({where:{id:companyId},data:{dataAbertura:new Date('2021-02-01')}});
  expect((await context()).inicioAtividade).toBe('2021-02');
  expect((await context()).regimeDoPeriodo.referencia).toBe(before.regimeDoPeriodo.referencia);
  const current=await read(),change=input(current); change.regimeHistorico[0].regime='LUCRO_PRESUMIDO';
  await expect(pg.$transaction(async tx=>{
   const plan=await prepararAtualizacaoRegimeHistorico(tx,companyId,change);
   await tx.company.update({where:{id:companyId},data:{dataAbertura:new Date('2022-01-01')}});
   await aplicarAtualizacaoRegimeHistorico(tx,companyId,plan);
   throw Error('falha sintética');
  },{isolationLevel:'Serializable'})).rejects.toThrow('falha sintética');
  expect(await read()).toEqual(current);
  await pg.$transaction(async tx=>{
   const plan=await prepararAtualizacaoRegimeHistorico(tx,companyId,change);
   await tx.company.update({where:{id:companyId},data:{nomeFantasia:'Revisado'}});
   await aplicarAtualizacaoRegimeHistorico(tx,companyId,plan);
  },{isolationLevel:'Serializable'});
  expect((await read()).regimeHistorico[0].id).toBe(original.regimeHistorico[0].id);
  expect((await context()).regimeDoPeriodo.tipo).toBe('LUCRO_PRESUMIDO');
  expect((await context()).regimeDoPeriodo.referencia).not.toBe(before.regimeDoPeriodo.referencia);
  // Snapshot antigo não vence nova escrita; identidade de outra empresa é recusada.
  await expect(pg.$transaction(tx=>prepararAtualizacaoRegimeHistorico(tx,companyId,change))).rejects.toMatchObject({code:'COMPANY_CADASTRO_CONFLITO'});
  await expect(pg.$transaction(tx=>prepararAtualizacaoRegimeHistorico(tx,companyId,{...input(current),expectedCompanyId:'outra'}))).rejects.toMatchObject({code:'COMPANY_CADASTRO_CONFLITO'});
  const concurrent=input(await read()); let ready=0,release; const barrier=new Promise(resolve=>{release=resolve;});
  const run=(db,name)=>db.$transaction(async tx=>{
   const plan=await prepararAtualizacaoRegimeHistorico(tx,companyId,concurrent);
   if(++ready===2) release(); await barrier;
   await tx.company.update({where:{id:companyId},data:{nomeFantasia:name}});
   await aplicarAtualizacaoRegimeHistorico(tx,companyId,plan);
  },{isolationLevel:'Serializable',timeout:10000});
  const results=await Promise.allSettled([run(pg,'Concorrente A'),run(writer,'Concorrente B')]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(results.find(r=>r.status==='rejected').reason.code).toBe('P2034');
  expect((await read()).regimeHistorico).toHaveLength(1);
 } finally {
  try {await pg.portalClient.deleteMany({where:{id:portalId,companyId}});await pg.client.deleteMany({where:{id:clientId,name:'D066 SINTETICO'}});}
  finally {await Promise.all([pg.$disconnect(),writer.$disconnect()]);}
 }
},30000);

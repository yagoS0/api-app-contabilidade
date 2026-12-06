import { listarErrosConsultas } from '../OperationsConsultas.js';
import { randomUUID } from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';

it.each(['recusada_cooldown', 'recusada_teto', 'incerta', 'reservada'])('preserva erro após %s e só sucesso posterior resolve', async status => {
  const erro = { id: 'erro', assinatura: 's', portalClientId: 'a', status: 'erro' };
  const attempt = { ...erro, id: 'tentativa', status };
  const db = { serproChamada: { findMany: jest.fn().mockResolvedValue([attempt, erro]) } };
  const pending = await listarErrosConsultas(db, ['a'], '2026-10');
  expect(pending.items).toEqual([expect.objectContaining({ id: 'erro', tentativaPosterior: expect.objectContaining({ id: 'tentativa', status }) })]);
  expect(pending.tentativasPendentes).toHaveLength(1);
  db.serproChamada.findMany.mockResolvedValue([{ ...erro, id: 'sucesso', status: 'ok' }, attempt, erro]);
  expect(await listarErrosConsultas(db, ['a'], '2026-10')).toMatchObject({ items: [], total: 0, tentativasPendentes: [] });
});

const localUrl = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL || process.env.ALTAN_P0_DATABASE_URL;
(localUrl ? test : test.skip)('PostgreSQL: erro → recusa → sucesso seleciona resultado efetivo com isolamento', async () => {
  const target = new URL(localUrl);
  if (!['postgres:', 'postgresql:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
      || !target.pathname.endsWith('_governance_test') || target.searchParams.has('host')) {
    throw Error('Somente PostgreSQL loopback descartável _governance_test.');
  }
  const db = new PrismaClient({ datasources: { db: { url: localUrl } } });
  const prefix = `consultas-${randomUUID()}`;
  const ids = ['erro', 'recusa', 'sucesso', 'outra', 'mes', 'emissao'].map(s => `${prefix}-${s}`);
  const base = { cnpj: '', portalClientId: prefix, assinatura: prefix, competencia: '2026-10', rota: '/Consultar', idServico: 'TESTE_LOCAL' };
  try {
    await db.serproChamada.createMany({ data: [
      { ...base, id: ids[0], status: 'erro', createdAt: new Date('2026-10-01T10:00:00Z') },
      { ...base, id: ids[3], status: 'erro', portalClientId: `${prefix}-outra` },
      { ...base, id: ids[4], status: 'erro', competencia: '2026-09' },
      { ...base, id: ids[5], status: 'erro', rota: '/Emitir' },
    ] });
    expect((await listarErrosConsultas(db, [prefix], '2026-10')).items.map(i => i.id)).toEqual([ids[0]]);
    await db.serproChamada.create({ data: { ...base, id: ids[1], status: 'recusada_cooldown', createdAt: new Date('2026-10-01T10:01:00Z') } });
    const pending = await listarErrosConsultas(db, [prefix], '2026-10');
    expect(pending.total).toBe(1);
    expect(pending.items[0]).toMatchObject({ id: ids[0], tentativaPosterior: { id: ids[1], situacao: 'bloqueada' } });
    await db.serproChamada.create({ data: { ...base, id: ids[2], status: 'ok', createdAt: new Date('2026-10-01T10:02:00Z') } });
    expect(await listarErrosConsultas(db, [prefix], '2026-10')).toMatchObject({ items: [], total: 0, tentativasPendentes: [] });
  } finally {
    try { await db.serproChamada.deleteMany({ where: { id: { in: ids } } }); }
    finally { await db.$disconnect(); }
  }
}, 30000);
it('consulta somente a carteira e competência, exclui envio/emissão e retorna o mesmo conjunto contado', async () => {
  const db = { serproChamada: { findMany: jest.fn(async () => [
    { id: 'erro', portalClientId: 'a', competencia: '2026-10', status: 'erro', idServico: 'CONS', erroMensagem: 'Recusa' },
    { id: 'ok', portalClientId: 'b', status: 'ok' }, { id: 'bloqueio', portalClientId: 'c', status: 'recusada_cooldown' },
  ]) } };
  const r = await listarErrosConsultas(db, ['a', 'b', 'c'], '2026-10');
  expect(db.serproChamada.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { portalClientId: { in: ['a', 'b', 'c'] }, competencia: '2026-10', rota: '/Consultar' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
  expect(r.total).toBe(r.items.length); expect(r.items).toEqual([expect.objectContaining({ id: 'erro', companyId: 'a', errorMessage: 'Recusa' })]);
});
it('recusa mês inválido antes de consultar e não transforma erro em zero', async () => {
  const db = { serproChamada: { findMany: jest.fn().mockRejectedValue(Error('offline')) } };
  await expect(listarErrosConsultas(db, ['a'], '2026-13')).rejects.toMatchObject({ status: 422 });
  expect(db.serproChamada.findMany).not.toHaveBeenCalled();
  await expect(listarErrosConsultas(db, ['a'], '2026-10')).rejects.toThrow('offline');
});

import { listarEvidenciasOperacoes, destinoErroConsulta } from '../OperationsConsultas.js';
import { lerOperacao } from '../OperationsService.js';
const withoutSummary = ({ calculationSummary, confirmationSummary, regime, routine, auditSummary, calculationWarnings, manualCalculation, externalSummary, ...operation }) => operation;
function evidenceDb(ids, overrides = {}) {
 const records={portalClient:ids.map(id=>({id,cnpj:'12345678000190',companyId:null})),cadastroFiscal:[],regimeHistorico:[],company:[],companyMonthlyCircular:[],portalInvoice:[],rbtExtratoCache:[],accountingEntry:[],apuracaoSnapshot:[],pendenciaPosFechamento:[],appSetting:[],...overrides};
 const select=(row,fields)=>!row?null:!fields?row:Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v===true?row[k]:row[k]?.map(r=>select(r,v.select))]));
 const matches=(row,where={})=>Object.entries(where).every(([k,v])=>{
  if(k==='AND') return v.every(clause=>matches(row,clause));
  if(k==='OR') return v.some(clause=>matches(row,clause));
  if(v && typeof v==='object' && !(v instanceof Date)) {
   if(v.path) return v.path.reduce((value,part)=>value?.[part],row[k])===v.equals;
   if(v.startsWith) return typeof row[k]==='string' && row[k].startsWith(v.startsWith);
   if(v.in) return v.in.includes(row[k]);
   if(v.gte || v.lt || v.lte) return (!v.gte || row[k]>=v.gte) && (!v.lt || row[k]<v.lt) && (!v.lte || row[k]<=v.lte);
   return matches(row,v);
  }
  return row[k]===v;
 });
 return Object.fromEntries(Object.entries(records).map(([table,rows])=>[table,{
  findMany:jest.fn(async({where,select:fields,take})=>rows.filter(r=>matches(r,where)).slice(0,take).map(r=>select(r,fields))),
  findUnique:jest.fn(async({where,select:fields})=>select(rows.find(r=>matches(r,where)),fields)),
 }]));
}
test('lote fornece exatamente revisões do serviço existente sem consultas por empresa',async()=>{
 const db=evidenceDb(['a','b']);
 const individual=await lerOperacao(db,'a','2026-10');
 for(const model of Object.values(db)) { model.findMany.mockClear(); model.findUnique.mockClear(); }
 const result=await listarEvidenciasOperacoes(db,['a','b'],'2026-10');
 expect(withoutSummary(result.items[0])).toEqual(individual);expect(result.total).toBe(2);expect(result.items.map(i=>i.companyId)).toEqual(['a','b']);
 for(const [name,model] of Object.entries(db)) {expect(model.findUnique).not.toHaveBeenCalled();expect(model.findMany.mock.calls.length).toBeLessThanOrEqual(name==='appSetting'?3:1);}
 expect(db.portalInvoice.findMany.mock.calls[0][0].where.clientId).toEqual({in:['a','b']});
 expect(db.apuracaoSnapshot.findMany.mock.calls[0][0].where.competencia).toEqual({ gte: '2025-10', lte: '2026-10' });
});

import { contextoOrigemCalculo } from '../../notas/apuracao/v2/RecuperacaoCalculo.js';
import { criarVinculoCalculo } from '../../notas/apuracao/v2/CalculoConfirmado.js';
test('lote mantém fingerprint, revisão e bloqueios com cálculos, confirmação, execução e períodos isolados',async()=>{
 const sources={
  cadastroFiscal:['a','b'].map(portalClientId=>({portalClientId,regime:'SIMPLES',regimeApuracao:'COMPETENCIA'})),
  portalInvoice:['a','b'].map(clientId=>({id:`nota-${clientId}`,clientId,papel:'EMIT',statusEfetivo:'autorizada',competencia:new Date('2026-10-01'),total:100,itens:[{id:`item-${clientId}`,valor:100,tipoReceita:'SERVICOS'}]})),
  accountingEntry:['a','b'].map(portalClientId=>({id:`folha-${portalClientId}`,portalClientId,tipo:'FOLHA',competencia:'2026-09',lines:[{tipo:'DEBIT',valor:50,conta:'folha'}]})),
  rbtExtratoCache:['a','b'].map(portalClientId=>({portalClientId,competencia:'2026-10',rbt12:1200,detalhePorMes:[],origem:'teste'})),
  apuracaoSnapshot:[],appSetting:[],pendenciaPosFechamento:[],
 };
 const db=evidenceDb(['a','b'],sources);
 for(const companyId of ['a','b']) {
  const context=await contextoOrigemCalculo({portalClientId:companyId,competencia:'2026-10'},db);
  const vinculo=criarVinculoCalculo({portalClientId:companyId,competencia:'2026-10',formulario:{atividades:[],folhaMensal12:[],regimeApuracao:'COMPETENCIA'},contribuinteCnpj:'12345678000190',contextoOrigem:context});
  sources.apuracaoSnapshot.push({portalClientId:companyId,competencia:'2026-10',estado:'calculada',dasSimuladoSerpro:10,rbt12:1200,idempotencyKey:vinculo.calculoId,simulacaoSerpro:{_portalCalculo:vinculo},atividadesEscolhidas:[],folhaMensal12:[]});
  const before=await lerOperacao(db,companyId,'2026-10');expect(before.blocked).toBeNull();
  sources.appSetting.push({key:`operations:v1:${companyId}:2026-10`,value:{status:companyId==='a'?'CONFIRMED':'RELEASED',fingerprint:before.fingerprint,contextHash:context.hash,releaseId:companyId==='b'?'release-b':null}});
 }
 sources.appSetting.push({key:'operations_execution:b:2026-10:release-b',value:{status:'DONE',message:'Execução local concluída'}});
 const compare=async competencia=>{
  const individual=await Promise.all(['a','b'].map(id=>lerOperacao(db,id,competencia)));
  const batch=await listarEvidenciasOperacoes(db,['a','b'],competencia);
  expect(batch.items.map(withoutSummary)).toEqual(individual);return batch.items;
 };
 const initial=await compare('2026-10');expect(initial.map(i=>i.status)).toEqual(['CONFIRMED','EXECUTED']);
 sources.portalInvoice[0].total=200;
 sources.pendenciaPosFechamento.push({id:'pendencia-a',portalClientId:'a',competencia:'2026-10',resolvida:false,motivo:'NOTA_POSTERIOR'});
 const changed=await compare('2026-10');expect(changed[0].status).toBe('INVALIDATED');expect(changed[0].blocked).toMatch(/posteriores/);expect(changed[0].revision).not.toBe(initial[0].revision);expect(changed[1]).toEqual(initial[1]);
 const previous=await compare('2026-09');expect(previous.map(i=>i.status)).toEqual(['PENDING','PENDING']);expect(previous[0].pending).toEqual([]);expect(previous[0].fingerprint).not.toBe(changed[0].fingerprint);
});
test('carteira vazia e competência inválida não consultam dados; erro de fonte não vira sucesso parcial',async()=>{
 const db=evidenceDb(['a']);await expect(listarEvidenciasOperacoes(db,[],'2026-10')).resolves.toEqual({items:[],total:0,competencia:'2026-10'});
 await expect(listarEvidenciasOperacoes(db,['a'],'2026-13')).rejects.toMatchObject({status:422});expect(db.portalClient.findMany).not.toHaveBeenCalled();
 db.accountingEntry.findMany.mockRejectedValueOnce(Error('offline'));await expect(listarEvidenciasOperacoes(db,['a'],'2026-10')).rejects.toThrow('offline');
});
test('correção por código desconhecido é conservadora',()=>{
 expect(destinoErroConsulta('CERTIFICADO_VENCIDO')).toBe('certificado');expect(destinoErroConsulta('PROCURACAO_INVALIDA')).toBe('automacao');expect(destinoErroConsulta('qualquer texto certificado')).toBe('automacao');
});

(localUrl ? test : test.skip)('PostgreSQL: lote e leitura individual preservam Decimal, datas, JSON e revisão por empresa/competência', async () => {
 const target = new URL(localUrl);
 if (!['postgres:', 'postgresql:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
     || !target.pathname.endsWith('_governance_test') || target.searchParams.has('host')) throw Error('Somente PostgreSQL loopback descartável _governance_test.');
 const db = new PrismaClient({datasources:{db:{url:localUrl}}});
 const prefix = `evidence-${randomUUID()}`, ids = [`${prefix}-a`, `${prefix}-b`];
 const rollback = new Error('rollback do fixture isolado');
 try {
  await db.$transaction(async tx => {
   const owner = await tx.client.create({data:{name:prefix,email:`${prefix}@example.invalid`,login:prefix,passwordHash:'fixture-inativo'}});
   for (const [index,id] of ids.entries()) {
    const cnpj = (BigInt(`0x${randomUUID().replaceAll('-','')}`) % 100000000000000n).toString().padStart(14,'0');
    const legacy = await tx.company.create({data:{clientId:owner.id,razaoSocial:id,cnpj,atividades:[],regimeTributario:'SIMPLES_NACIONAL',optanteSimples:true,simplesDataOpcao:new Date('2025-01-01T03:00:00Z'),cnaesSecundarios:['6201501','6202300']}});
    await tx.portalClient.create({data:{id,razao:id,cnpj,companyId:legacy.id}});
    await tx.cadastroFiscal.create({data:{portalClientId:id,regime:'SIMPLES_NACIONAL',cnaePrincipal:'6201501',dataOpcaoSN:new Date('2025-01-01T03:00:00Z'),perfilAtividades:[{cnae:'6201501',ativo:true}],regimeApuracao:'COMPETENCIA'}});
    await tx.portalInvoice.create({data:{id:`${id}-nota`,clientId:id,type:'NFSE',papel:'EMIT',statusEfetivo:'autorizada',competencia:new Date('2026-10-01T03:00:00Z'),total:new Prisma.Decimal(index ? '987.65' : '123.45'),itens:{create:[{valor:new Prisma.Decimal('123.45'),flagExportacao:false}]}}});
    await tx.accountingEntry.create({data:{portalClientId:id,tipo:'FOLHA',competencia:'2026-09',data:new Date('2026-09-30T03:00:00Z'),historico:'Fixture local',lines:{create:[{tipo:'D',conta:'folha',valor:new Prisma.Decimal('52.37')},{tipo:'C',conta:'banco',valor:new Prisma.Decimal('52.37')}]}}});
    for (const competencia of ['2026-09','2026-10']) {
     await tx.rbtExtratoCache.create({data:{portalClientId:id,competencia,rbt12:new Prisma.Decimal('12345.67'),detalhePorMes:[{pa:'2026-08',valorInterno:'123.45',valorExterno:null}],origem:'PARCIAL_LOCAL'}});
     const context = await contextoOrigemCalculo({portalClientId:id,competencia},tx);
     const vinculo = criarVinculoCalculo({portalClientId:id,competencia,formulario:{atividades:[],folhaMensal12:[],regimeApuracao:'COMPETENCIA'},contribuinteCnpj:cnpj,contextoOrigem:context});
     await tx.apuracaoSnapshot.create({data:{portalClientId:id,competencia,estado:'calculada',rbt12:new Prisma.Decimal('12345.67'),dasSimuladoSerpro:new Prisma.Decimal('10.25'),receitaPorTipo:{},atividadesEscolhidas:[],folhaMensal12:[],simulacaoSerpro:{_portalCalculo:vinculo},idempotencyKey:vinculo.calculoId,conferidaEm:new Date('2026-10-20T14:12:35Z')}});
     const before = await lerOperacao(tx,id,competencia);
     expect(before.blocked).toBeNull();
     await tx.appSetting.create({data:{key:`operations:v1:${id}:${competencia}`,value:{status:'CONFIRMED',fingerprint:before.fingerprint,contextHash:context.hash,changedAt:'2026-10-20T14:12:35Z'}}});
    }
   }
   const compare = async competencia => {
    const batch = await listarEvidenciasOperacoes(tx,ids,competencia);
    const individual = await Promise.all(ids.map(id=>lerOperacao(tx,id,competencia)));
    expect(batch.items.map(withoutSummary)).toEqual(individual);
    expect(batch.total).toBe(2);
    for(const item of batch.items) { expect(item.fingerprint).toMatch(/^[a-f0-9]{64}$/); expect(item.revision).toMatch(/^[a-f0-9]{64}$/); }
    return batch.items;
   };
   const initial = await compare('2026-10'), previous = await compare('2026-09');
   expect(initial.map(i=>i.status)).toEqual(['CONFIRMED','CONFIRMED']);
   expect(initial[0].fingerprint).not.toBe(previous[0].fingerprint);
   await tx.portalInvoice.update({where:{id:`${ids[0]}-nota`},data:{total:new Prisma.Decimal('123.46')}});
   await tx.pendenciaPosFechamento.create({data:{portalClientId:ids[0],competencia:'2026-10',motivo:'NOTA_POSTERIOR',observacoes:'Fixture local',createdAt:new Date('2026-10-21T14:12:35Z')}});
   const changed = await compare('2026-10');
   expect(changed[0].status).toBe('INVALIDATED');
   expect(changed[0].revision).not.toBe(initial[0].revision);
   expect(changed[0].pending).toHaveLength(1);
   expect(changed[1]).toEqual(initial[1]);
   expect(await compare('2026-09')).toEqual(previous);
   expect((await listarEvidenciasOperacoes(tx,[ids[1]],'2026-10')).items).toEqual([initial[1]]);
   throw rollback;
  },{timeout:30000});
 } catch(error) { if(error !== rollback) throw error; }
 finally { await db.$disconnect(); }
},40000);

test('projeção agregada não promove snapshot automático sem raiz/prova a cálculo confirmável', async () => {
  const snapshots = [{ portalClientId: 'a', competencia: '2026-10', estado: 'calculada', dasSimuladoSerpro: 10,
    idempotencyKey: 'fech:auto:incompleto', simulacaoSerpro: { _portalCalculo: { origemCalculo: 'AUTOMATICO_SIMPLES' } } }];
  const db = evidenceDb(['a'], { apuracaoSnapshot: snapshots });
  const result = await listarEvidenciasOperacoes(db, ['a'], '2026-10');
  expect(result.items[0].blocked).toMatch(/prova/);
  expect(result.items[0].calculation).toBeNull();
  expect(result.items[0].status).toBe('PENDING');
});

test('39 empresas mantêm treze leituras agrupadas incluindo fontes históricas sem consultas por empresa',async()=>{
 const ids=Array.from({length:39},(_,i)=>`empresa-${i}`);
 const db=evidenceDb(ids,{apuracaoSnapshot:[{portalClientId:ids[0],competencia:'2026-10',receitaInterna:'123.45',receitaExterna:0}]});
 const result=await listarEvidenciasOperacoes(db,ids,'2026-10');
 expect(result.total).toBe(39);
 expect(result.items[0].calculationSummary).toEqual({receitaInterna:'123.45',receitaExterna:0});
 expect(result.items[1].calculationSummary).toBeNull();
 expect(Object.values(db).reduce((n,model)=>n+model.findMany.mock.calls.length,0)).toBe(13);
 expect(db.regimeHistorico.findMany).toHaveBeenCalledTimes(1);
 for(const model of Object.values(db)) expect(model.findUnique).not.toHaveBeenCalled();
});


test('confirmação agrupada preserva empresa, competência e fingerprint sem usar programação como autoria',async()=>{
 const records=[];const db=evidenceDb(['a','b'],{appSetting:records});
 const {items}=await listarEvidenciasOperacoes(db,['a','b'],'2026-10');
 const proof=(companyId,fingerprint,action='confirm',competencia='2026-10')=>({key:`operations_request:u:${records.length}`,value:{companyId,competencia,action,userId:'contador-confirmou',result:{companyId,competencia,status:'CONFIRMED',fingerprint,changedAt:'2026-11-01T12:00:00Z'}}});
 records.push(proof('a',items[0].fingerprint,'schedule'),proof('a','revisao-antiga'),proof('b',items[1].fingerprint,'confirm','2026-09'),proof('fora',items[0].fingerprint));
 records.push(proof('a',items[0].fingerprint));
 const result=await listarEvidenciasOperacoes(db,['a','b'],'2026-10');
 expect(result.items[0].confirmationSummary).toEqual({status:'AVAILABLE',confirmation:{by:'contador-confirmou',at:'2026-11-01T12:00:00Z',fingerprint:items[0].fingerprint}});
 expect(result.items[1].confirmationSummary).toEqual({status:'NOT_FOUND',confirmation:null});
 const query=db.appSetting.findMany.mock.calls.filter(([arg])=>arg.where.key?.startsWith === 'operations_request:').at(-1)[0];
 expect(query.where).toEqual({key:{startsWith:'operations_request:'},AND:[{value:{path:['competencia'],equals:'2026-10'}},{value:{path:['action'],equals:'confirm'}}],OR:[{value:{path:['companyId'],equals:'a'}},{value:{path:['companyId'],equals:'b'}}]});
 expect(query.take).toBe(1001);
});

test('limite de confirmações deixa ausência e autoria inconclusivas, sem consultas individuais',async()=>{
 const records=Array.from({length:1001},(_,i)=>({key:`operations_request:u:${i}`,value:{companyId:'a',competencia:'2026-10',action:'confirm'}}));
 const db=evidenceDb(['a','b'],{appSetting:records});
 const result=await listarEvidenciasOperacoes(db,['a','b'],'2026-10');
 expect(result.items.map(item=>item.confirmationSummary)).toEqual([{status:'INCOMPLETE',confirmation:null},{status:'INCOMPLETE',confirmation:null}]);
 expect(db.appSetting.findMany).toHaveBeenCalledTimes(3);expect(db.appSetting.findUnique).not.toHaveBeenCalled();
});


test('resumo agrupado preserva pausa, regime histórico e resultado sem vazar prova', async()=>{
 const db=evidenceDb(['a'],{portalClient:[{id:'a',companyId:'legacy',cnpj:'12345678000190'}],company:[{id:'legacy',regimeTributario:'SIMPLES'}],regimeHistorico:[{companyId:'legacy',regime:'SIMPLES',vigenciaInicio:new Date('2020-01-01')}],appSetting:[
 {key:'ciclo_simples_config:a',value:{enabled:true,fontes:['NFSE']}},
 {key:'operations_calculation:a:2026-10',value:{companyId:'a',competencia:'2026-10',attemptId:'test-request',status:'CALCULATED',audit:{status:'COMPLETE'},warnings:['Anexo alterado'],proof:{secret:'private'},calculation:{receita:100,imposto:6}}}
 ]});
 const result=await listarEvidenciasOperacoes(db,['a'],'2026-10');expect(result.items[0]).toMatchObject({regime:'SIMPLES',routine:{status:'CONFIGURED'},auditSummary:null,calculationWarnings:[],manualCalculation:{status:'STALE',requestId:'test-request',calculation:null}});expect(JSON.stringify(result)).not.toContain('private');expect(db.regimeHistorico.findMany).toHaveBeenCalledTimes(1);expect(db.appSetting.findUnique).not.toHaveBeenCalled();
});


test.each(['atual','empresa','competencia','snapshot','contexto'])('auditoria agrupada exige identidade e vínculo atual: %s', async scenario=>{
 const sources={appSetting:[],apuracaoSnapshot:[]};const db=evidenceDb(['a'],sources);
 const context=await contextoOrigemCalculo({portalClientId:'a',competencia:'2026-10'},db);
 const proof=criarVinculoCalculo({portalClientId:'a',competencia:'2026-10',formulario:{atividades:[],folhaMensal12:[],regimeApuracao:'COMPETENCIA'},contribuinteCnpj:'12345678000190',contextoOrigem:context});
 sources.apuracaoSnapshot.push({portalClientId:'a',competencia:'2026-10',estado:'calculada',idempotencyKey:proof.calculoId,dasSimuladoSerpro:6,simulacaoSerpro:{_portalCalculo:proof},atividadesEscolhidas:[],folhaMensal12:[]});
 const attempt={companyId:scenario==='empresa'?'b':'a',competencia:scenario==='competencia'?'2026-09':'2026-10',attemptId:'test-request',status:'CALCULATED',calculation:{calculoId:scenario==='snapshot'?'older':proof.calculoId,receita:100,imposto:6},audit:{status:'COMPLETE',totalAchados:0,secret:'hidden'},warnings:['Conferir anexo'],proof:{context:scenario==='contexto'?{hash:'old'}:context}};
 sources.appSetting.push({key:'operations_calculation:a:2026-10',value:attempt});
 const item=(await listarEvidenciasOperacoes(db,['a'],'2026-10')).items[0];
 if(scenario==='atual'){expect(item.auditSummary).toMatchObject({status:'COMPLETE',totalAchados:0});expect(item.calculationWarnings).toEqual(['Conferir anexo']);expect(item.manualCalculation.calculation.imposto).toBe(6);}
 else {expect(item.auditSummary).toBeNull();expect(item.calculationWarnings).toEqual([]);if(['empresa','competencia'].includes(scenario))expect(item.manualCalculation).toBeNull();else expect(item.manualCalculation).toMatchObject({status:'STALE',calculation:null});}
 expect(JSON.stringify(item)).not.toContain('hidden');
});
test('histórico Presumido divergente do cadastro não projeta conclusão externa',async()=>{
 const db=evidenceDb(['a'],{portalClient:[{id:'a',companyId:'legacy',cnpj:'12345678000190'}],company:[{id:'legacy',regimeTributario:'SIMPLES'}],regimeHistorico:[{companyId:'legacy',regime:'LUCRO_PRESUMIDO',vigenciaInicio:new Date('2020-01-01')}]});
 const item=(await listarEvidenciasOperacoes(db,['a'],'2026-10')).items[0];expect(item.regime).toBe('PRESUMIDO');expect(item.externalSummary).toMatchObject({apurar:null,transmitir:null});
});

test('opção comprovada mantém lote e leitura individual equivalentes; revisão invalida somente empresa e PA correspondentes', async () => {
 const ids = ['a', 'b'], periodos = ['2026-09', '2026-10'];
 const sources = {
  cadastroFiscal: ids.map(portalClientId => ({ portalClientId, regime:'SIMPLES', regimeApuracao:'COMPETENCIA' })),
  apuracaoSnapshot: [], appSetting: [], pendenciaPosFechamento: [],
 };
 const db = evidenceDb(ids, sources);
 for (const portalClientId of ids) for (const competencia of periodos) {
  // Fatos explícitos e independentes: não propagar opção entre empresas ou meses.
  const opcao = { portalClientId, competencia, valor:'COMPETENCIA', versao:1, revisao:1,
   revisaoAnterior:0, revisaoEsperada:0, autorId:'contador-sintetico',
   referencia:`Documento sintético ${portalClientId}/${competencia}`, motivo:'Conferência sintética',
   confirmadoEm:'2026-10-20T14:12:35.000Z', chaveIdempotencia:`opcao-sintetica-${portalClientId}-${competencia}`,
   pedidoHash:`prova-${portalClientId}-${competencia}-r1` };
  sources.appSetting.push({ key:`opcao_apuracao:${portalClientId}:${competencia}`, value:opcao });
  const contexto = await contextoOrigemCalculo({ portalClientId, competencia }, db);
  const vinculo = criarVinculoCalculo({ portalClientId, competencia, contribuinteCnpj:'12345678000190',
   contextoOrigem:contexto, formulario:{ atividades:[], folhaMensal12:[], regimeApuracao:'COMPETENCIA' } });
  sources.apuracaoSnapshot.push({ portalClientId, competencia, estado:'calculada', dasSimuladoSerpro:10,
   rbt12:0, idempotencyKey:vinculo.calculoId, simulacaoSerpro:{ _portalCalculo:vinculo },
   atividadesEscolhidas:[], folhaMensal12:[] });
  const before = await lerOperacao(db, portalClientId, competencia);
  expect(before.blocked).toBeNull();
  sources.appSetting.push({ key:`operations:v1:${portalClientId}:${competencia}`, value:{ status:'CONFIRMED',
   fingerprint:before.fingerprint, contextHash:contexto.hash, changedAt:'2026-10-20T14:12:35.000Z', changedBy:'contador-sintetico' } });
 }
 const compare = async competencia => {
  const individuais = await Promise.all(ids.map(id => lerOperacao(db, id, competencia)));
  for (const model of Object.values(db)) { model.findMany.mockClear(); model.findUnique.mockClear(); }
  const lote = await listarEvidenciasOperacoes(db, ids, competencia);
  expect(lote.items.map(withoutSummary)).toEqual(individuais);
  expect(lote.items.map(item => item.companyId)).toEqual(ids);
  const chaves = db.appSetting.findMany.mock.calls[0][0].where.key.in;
  expect(chaves.filter(key => key.startsWith('opcao_apuracao:')).sort())
   .toEqual(ids.map(id => `opcao_apuracao:${id}:${competencia}`).sort());
  for (const [name, model] of Object.entries(db)) {
   expect(model.findUnique).not.toHaveBeenCalled();
   expect(model.findMany.mock.calls.length).toBeLessThanOrEqual(name === 'appSetting' ? 3 : 1);
  }
  return lote.items;
 };
 const outubro = await compare('2026-10'), setembro = await compare('2026-09');
 expect(outubro.map(item => item.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
 expect(setembro.map(item => item.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
 const row = sources.appSetting.find(item => item.key === 'opcao_apuracao:a:2026-10');
 row.value = { ...row.value, revisao:2, revisaoAnterior:1, revisaoEsperada:1,
  referencia:'Documento sintético substituto a/2026-10', motivo:'Revisão documental sintética',
  confirmadoEm:'2026-10-21T14:12:35.000Z', chaveIdempotencia:'opcao-sintetica-a-2026-10-r2', pedidoHash:'prova-a-2026-10-r2' };
 const alterado = await compare('2026-10');
 expect(alterado[0].status).toBe('INVALIDATED');
 expect(alterado[0].blocked).toBeTruthy();
 expect(alterado[0].fingerprint).not.toBe(outubro[0].fingerprint);
 expect(alterado[0].revision).not.toBe(outubro[0].revision);
 expect(alterado[1]).toEqual(outubro[1]);
 expect(await compare('2026-09')).toEqual(setembro);
});

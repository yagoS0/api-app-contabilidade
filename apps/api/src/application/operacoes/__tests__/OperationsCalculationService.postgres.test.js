import { createFirmPortalRouter } from '../../../routes/firm/index.js';
import express from 'express';
import request from 'supertest';
import { createOperationsRouter } from '../../../routes/firm/operacoes.js';
import { requireFirmCompanyAccess } from '../../../middlewares/requireFirmCompanyAccess.js';
jest.mock('../../fiscal/serpro/SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { hasCertificate: true, document: '11111111000191' } })) }));
const mockSimular = jest.fn(async () => ({ dasValor: 6, raw: { synthetic: true } }));
jest.mock('../../fiscal/serpro/PgdasSimulacaoService.js', () => ({ ...jest.requireActual('../../fiscal/serpro/PgdasSimulacaoService.js'), PgdasSimulacaoService: jest.fn().mockImplementation(() => ({ simular: args => mockSimular(args), transmitir: () => { throw Error('Transmissão proibida neste teste'); } })) }));
jest.mock('axios', () => ({ __esModule: true, default: { request: () => { throw Error('Rede fiscal proibida neste teste'); } } }));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: new Proxy({}, {get:(_t,k)=>typeof mockPg[k]==='function'?mockPg[k].bind(mockPg):mockPg[k]}) }));
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { prepararCalculoOperacoes, executarCalculoOperacoes, lerResultadoCalculoOperacoes } from '../OperationsCalculationService.js';
import { getDadosFechamento, calcularFechamento } from '../../notas/apuracao/v2/FechamentoService.js';
import { validarCalculoConfirmado } from '../../notas/apuracao/v2/CalculoConfirmado.js';
import { auditarCompetencia } from '../../notas/auditoria/AuditoriaNotasService.js';
import { getRbt12 } from '../../notas/apuracao/v2/RbtExtratoService.js';
import { executarOperacao } from '../OperationsExecution.js';
import { lerOperacao, salvarOperacao } from '../OperationsService.js';
import { listarEvidenciasOperacoes } from '../OperationsConsultas.js';
import { lerOperacaoExterna, salvarOperacaoExterna } from '../OperationsExternalService.js';
const raw=process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL; if(!raw) throw Error('Banco descartável obrigatório.');
const url=new URL(raw); if(!['127.0.0.1','localhost'].includes(url.hostname)||!url.pathname.endsWith('_governance_test')||url.searchParams.has('host')) throw Error('Banco não autorizado.');
const mockPg=new PrismaClient({datasources:{db:{url:raw}}});const pg=mockPg;afterAll(()=>pg.$disconnect());
// One synthetic fiscal identity per fixture, shared by both company records and collection doubles.
function fixtureCnpj() {
 const digits = ('99' + (BigInt('0x' + randomUUID().replace(/-/g, '')) % 10000000000n).toString().padStart(10, '0')).split('').map(Number);
 for (const weights of [[5,4,3,2,9,8,7,6,5,4,3,2], [6,5,4,3,2,9,8,7,6,5,4,3,2]]) {
  const remainder = digits.reduce((sum, digit, index) => sum + digit * weights[index], 0) % 11;
  digits.push(remainder < 2 ? 0 : 11 - remainder);
 }
 return digits.join('');
}
async function fixture(regime,run){const id=randomUUID(),companyId=randomUUID(),clientId=randomUUID(),userId=randomUUID(),cnpj=fixtureCnpj();
try{
 await pg.user.create({data:{id:userId,email:`${userId}@example.test`,passwordHash:'synthetic',role:'admin',accountType:'FIRM',status:'active'}});
 await pg.client.create({data:{id:clientId,name:'TEST',email:`${clientId}@example.test`,login:clientId,passwordHash:'synthetic'}});
 await pg.company.create({data:{id:companyId,clientId,cnpj,razaoSocial:'TEST',atividades:[],regimeTributario:regime}});
 await pg.portalClient.create({data:{id,companyId,cnpj,razao:'TEST',status:'ATIVA'}});
 await pg.companyFirmAccess.create({data:{companyId:id,userId,role:'FIRM_ADMIN',status:'ACTIVE'}});
 await pg.regimeHistorico.create({data:{companyId,regime,vigenciaInicio:new Date('2020-01-01T00:00:00Z')}});
 await pg.cadastroFiscal.create({data:{portalClientId:id,regime:'SIMPLES_NACIONAL',regimeApuracao:'COMPETENCIA',cnaePrincipal:'6201501',usaFatorR:false}});
 await pg.appSetting.create({data:{key:`ciclo_simples_config:${id}`,value:{enabled:false,fontes:['NFSE']}}});
 // Apenas o PA calculável da fixture; setembro permanece sem opção comprovada.
 await pg.appSetting.create({data:{key:`opcao_apuracao:${id}:2026-10`,value:{portalClientId:id,competencia:'2026-10',valor:'COMPETENCIA',versao:1,revisao:1,revisaoAnterior:0,revisaoEsperada:0,autorId:userId,referencia:'Documento sintético conferido para 2026-10',motivo:'Conferência inicial sintética',confirmadoEm:'2026-10-01T00:00:00.000Z',chaveIdempotencia:'opcao-sintetica-2026-10',pedidoHash:'opcao-sintetica-1'}}});
 await run({id,userId,companyId,cnpj});
}finally{await assertFixtureCanBeCleaned(userId);await pg.appSetting.deleteMany({where:{OR:[{key:{contains:id}},{key:{startsWith:`operations_request:${userId}:`}}]}});await pg.portalClient.deleteMany({where:{id}});await pg.company.deleteMany({where:{id:companyId}});await pg.client.deleteMany({where:{id:clientId}});await pg.user.deleteMany({where:{id:userId}});}}
test('PostgreSQL reserva, persiste cálculo, recupera pedido exato e não repete transporte',async()=>fixture('SIMPLES',async({id,userId,cnpj})=>{
 const deps={audit:async()=>({empresa:{portalClientId:id},competencia:'2026-10',totalAchados:0,foraDaConferencia:{total:0},manutencao:{notasNaoLidas:0},perguntas:[1,2,3].map(id=>({id:String(id),situacao:'CONFERIDA',achados:[],naoAvaliadas:[]}))}),context:async()=>({hash:'stable',manifestoRbt12:'a'.repeat(64)}),prepareRbt:async()=>({manifesto:'a'.repeat(64)}),collect:jest.fn(async()=>({ok:true,complete:true,partial:false,cnpj})),getDados:async()=>({atividades:[{idAtividade:'1',valorInterno:100,valorExterno:0,sujeitoFatorR:false}],faturamento:{total:100},rbt12:1000,rbt12Origem:'EXTRATO_PGDAS'}),calculate:jest.fn(async a=>{await a.manualOperation.beforeDispatch();await a.manualOperation.verify();return{ok:true,calculoId:'synthetic',dasValor:6};})};
 const preview=await prepararCalculoOperacoes(pg,id,'2026-10',deps);expect(preview.canCalculate).toBe(true);
 const args={companyId:id,competencia:'2026-10',userId,requestId:randomUUID(),confirmCompetencia:'2026-10',expectedRevision:preview.revision};
 expect((await executarCalculoOperacoes(pg,args,deps)).status).toBe('CALCULATED');expect((await executarCalculoOperacoes(pg,args,deps)).status).toBe('CALCULATED');expect(deps.calculate).toHaveBeenCalledTimes(1);expect((await lerResultadoCalculoOperacoes(pg,id,'2026-10',args.requestId)).attempt.calculation.imposto).toBe(6);
}));

test('D061 PostgreSQL prévia de base zero sem snapshot usa leitura fiscal real sem materializar cache ou cálculo',async()=>fixture('SIMPLES',async({id})=>{
 mockSimular.mockClear();
 const settingsBefore=await pg.appSetting.count({where:{key:{contains:id}}});
 const preview=await prepararCalculoOperacoes(pg,id,'2026-10');
 expect(preview.calculation).toBeNull();
 expect(preview.baseAtual).toMatchObject({origem:'BASE_LOCAL_DA_COMPETENCIA',receita:0,semMovimentoDisponivel:true});
 expect(preview.baseAtual.semMovimento).toBeUndefined();
 expect(await pg.apuracaoSnapshot.count({where:{portalClientId:id}})).toBe(0);
 expect(await pg.rbtExtratoCache.count({where:{portalClientId:id}})).toBe(0);
 expect(await pg.appSetting.count({where:{key:{contains:id}}})).toBe(settingsBefore);
 expect(mockSimular).not.toHaveBeenCalled();
}),60000);
test('Presumido conclui apurar e transmitir externamente, com versão e histórico carteira',async()=>fixture('LUCRO_PRESUMIDO',async({id,userId})=>{
 let view=await lerOperacaoExterna(pg,id,'2026-10');expect(view.apurar.concluida).toBe(false);
 view=await salvarOperacaoExterna(pg,{companyId:id,competencia:'2026-10',userId,chave:'apurar',versao:view.apurar.versao,hash:view.apurar.hash,confirmCompetencia:'2026-10'});expect(view.apurar.concluida).toBe(true);
 view=await salvarOperacaoExterna(pg,{companyId:id,competencia:'2026-10',userId,chave:'transmitir',versao:view.transmitir.versao,hash:view.transmitir.hash,confirmCompetencia:'2026-10'});expect(view.transmitir.concluida).toBe(true);
 const summary=await listarEvidenciasOperacoes(pg,[id],'2026-10');expect(summary.items[0]).toMatchObject({regime:'PRESUMIDO',externalSummary:{apurar:{concluida:true},transmitir:{concluida:true}}});
 expect(await pg.apuracaoSnapshot.count({where:{portalClientId:id}})).toBe(0);const rows=await pg.carteiraTarefa.findMany({where:{portalClientId:id}});expect(rows).toHaveLength(2);expect(rows.every(r=>r.historico.length===1&&r.historico[0].por===userId)).toBe(true);
}));


test('Presumido concorrente: uma conclusão e um evento; versão obsoleta é recusada',async()=>fixture('LUCRO_PRESUMIDO',async({id,userId})=>{
 const second=new PrismaClient({datasources:{db:{url:raw}}});
 try {const before=await lerOperacaoExterna(pg,id,'2026-10');const args={companyId:id,competencia:'2026-10',userId,chave:'apurar',versao:before.apurar.versao,hash:before.apurar.hash,confirmCompetencia:'2026-10'};
 const outcomes=await Promise.allSettled([salvarOperacaoExterna(pg,args),salvarOperacaoExterna(second,args)]);
 expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(outcomes.filter(r=>r.status==='rejected')).toHaveLength(1);
 const stored=await pg.carteiraTarefa.findMany({where:{portalClientId:id}});expect(stored).toHaveLength(1);expect(stored[0].historico).toHaveLength(1);expect(stored[0].historico[0]).toMatchObject({por:userId,acao:'concluir'});
 await expect(salvarOperacaoExterna(pg,args)).rejects.toThrow();expect(await pg.carteiraTarefa.findMany({where:{portalClientId:id}})).toEqual(stored);
 }finally{await second.$disconnect();}
}));
test('Presumido recusa hash anterior após mudança da base sem registrar conclusão',async()=>fixture('LUCRO_PRESUMIDO',async({id,userId})=>{
 const before=await lerOperacaoExterna(pg,id,'2026-10');const invoice=await pg.portalInvoice.create({data:{clientId:id,type:'NFSE',papel:'EMIT',statusEfetivo:'autorizada',competencia:new Date('2026-10-01'),total:100}});
 try{await expect(salvarOperacaoExterna(pg,{companyId:id,competencia:'2026-10',userId,chave:'apurar',versao:before.apurar.versao,hash:before.apurar.hash,confirmCompetencia:'2026-10'})).rejects.toThrow('mudaram');expect(await pg.carteiraTarefa.count({where:{portalClientId:id}})).toBe(0);expect((await lerOperacaoExterna(pg,id,'2026-10')).apurar.concluida).toBe(false);expect(await pg.portalInvoice.findUnique({where:{id:invoice.id}})).toMatchObject({total:expect.anything()});}finally{await pg.portalInvoice.delete({where:{id:invoice.id}});}
}));
test('Presumido rollback após escrita de tarefa preserva histórico anterior integral',async()=>fixture('LUCRO_PRESUMIDO',async({id,userId})=>{
 const initial=await lerOperacaoExterna(pg,id,'2026-10');await salvarOperacaoExterna(pg,{companyId:id,competencia:'2026-10',userId,chave:'apurar',versao:initial.apurar.versao,hash:initial.apurar.hash,confirmCompetencia:'2026-10'});
 const before=await pg.carteiraTarefa.findMany({where:{portalClientId:id}});const view=await lerOperacaoExterna(pg,id,'2026-10');
 let reached=false;
 const faulty=new Proxy(pg,{get(target,key){if(key==='$transaction')return(run,options)=>pg.$transaction(tx=>run(new Proxy(tx,{get(t,k){if(k==='carteiraTarefa')return new Proxy(t[k],{get(model,method){if(method==='create')return async args=>{const row=await model.create(args);reached=true;expect(row.historico).toHaveLength(1);throw Error('Falha sintética após INSERT antes do COMMIT');};return typeof model[method]==='function'?model[method].bind(model):model[method];}});return typeof t[k]==='function'?t[k].bind(t):t[k];}})),options);return typeof target[key]==='function'?target[key].bind(target):target[key];}});
 await expect(salvarOperacaoExterna(faulty,{companyId:id,competencia:'2026-10',userId,chave:'transmitir',versao:view.transmitir.versao,hash:view.transmitir.hash,confirmCompetencia:'2026-10'})).rejects.toThrow('Falha sintética');expect(reached).toBe(true);
 expect(await pg.carteiraTarefa.findMany({where:{portalClientId:id}})).toEqual(before);expect((await lerOperacaoExterna(pg,id,'2026-10')).transmitir.concluida).toBe(false);expect(await pg.apuracaoSnapshot.count({where:{portalClientId:id}})).toBe(0);
}));


async function seedRealBase({id,companyId,cnpj}) {
 const activityId=randomUUID(), numericId=14;
 await pg.company.update({where:{id:companyId},data:{codigosServicoNacional:['010101'],dataAbertura:new Date('2020-01-01T00:00:00Z')}});
 await pg.atividadePgdasd.create({data:{id:activityId,idAtividade:numericId,descricao:'SINTÉTICO sem validade fiscal',anexoImplicito:'III',mercado:'INTERNO',sujeitoFatorR:false,tipoReceita:'SERVICO_ANEXO_III',vigenciaInicio:new Date('2026-10-01')}});
 const months=Array.from({length:12},(_,i)=>new Date(Date.UTC(2025,9+i,1)).toISOString().slice(0,7));
 const rows=months.map(pa=>`${pa.slice(5)}/${pa.slice(0,4)}`);
 await pg.companyMonthlyCircular.create({data:{portalClientId:id,competencia:'2026-10',serproSyncStatus:'SUCCESS',pgdasNumeroDeclaracao:'202610000001',pgdasDeclaracaoFileId:`serpro/pgdas/${id}/2026-10/PGDAS_DECLARACAO-synthetic.pdf`,metadata:{parsedPgdas:{rawText:`CNPJ: ${cnpj} Número da Declaração: 202610000001 Período de Apuração (PA): 10/2026 2.2.1) Mercado Interno `+rows.map(m=>m+' 100,00').join(' ')+' 2.2.2) Mercado Externo '+rows.map(m=>m+' 0,00').join(' ')+' 2.3)'}}}});
 const collect=jest.fn(async()=>{await pg.portalInvoice.create({data:{clientId:id,type:'NFSE',papel:'EMIT',statusEfetivo:'autorizada',competencia:new Date('2026-10-01'),issueDate:new Date('2026-10-15'),total:100,cTribNac:'010101',issqnBaseCalculo:100,issqnAliquota:2,issqnValor:2,camposFiscaisExtraidosEm:new Date(),itens:{create:{valor:100,tipoReceita:'SERVICO_ANEXO_III',flagExportacao:false}}}});return{ok:true,complete:true,partial:false,cnpj};});
 return {activityId,collect};
}

// Complemento do par III existente: persistência real; somente seleção de
// atividade/tratamento, conferência da base zero e retorno fiscal são sintéticos,
// não uma homologação da auditoria automática de uma competência sem notas.
test.each([
 {nome:'IV',idAtividade:17,anexo:'IV',tipo:'SERVICO_ANEXO_IV'},
 {nome:'ISS retido',idAtividade:15,anexo:'III',tipo:'SERVICO_ANEXO_III',retido:true},
 {nome:'sem movimento confirmado',idAtividade:14,anexo:'III',tipo:'SERVICO_ANEXO_III',zero:true},
])('$nome: par independente relê bases, classificação de entrada e tributos no PostgreSQL', async caso => {
 const pares=[];
 const tributos=[{codigoTributo:1001,valor:caso.zero?0:1.23},{codigoTributo:1002,valor:caso.zero?0:2.34},
  {codigoTributo:1010,valor:caso.zero||caso.retido?0:3.45}];
 const imposto=caso.zero?0:caso.retido?3.57:7.02;
 for(const via of ['individual','operacoes']) await fixture('SIMPLES',async({id,userId,companyId,cnpj})=>{
  const seed=await seedRealBase({id,companyId,cnpj});
  mockSimular.mockClear();
  mockSimular.mockResolvedValue({dasValor:imposto,raw:{synthetic:true,valoresDevidos:tributos}});
  try {
   await pg.atividadePgdasd.update({where:{id:seed.activityId},data:{idAtividade:caso.idAtividade,anexoImplicito:caso.anexo,tipoReceita:caso.tipo}});
   let coletaCompleta = false;
   const collect=jest.fn(async()=>{
    if(!caso.zero){
     await seed.collect();
     await pg.notaItem.updateMany({where:{nota:{clientId:id}},data:{tipoReceita:caso.tipo}});
    }
    coletaCompleta = true;
    return {ok:true,complete:true,partial:false,cnpj};
   });
   // Escolha explícita do formulário, com valores vindos da base relida.
   // Não presume que a coleta descubra retenção nem altera o resolvedor real.
   const getDados=async args=>{
    const dados=await getDadosFechamento(args);
    if(collect.mock.calls.length) expect(dados.faturamento.total).toBe(caso.zero?0:100);
    let semMovimentoDisponivel = false;
    if (caso.zero && coletaCompleta) {
     expect(await pg.portalInvoice.count({where:{clientId:id}})).toBe(0);
     expect(dados.faturamento.total).toBe(0);
     expect(dados.semClassificacao).toBe(0);
     expect(dados.disparidades).toEqual([]);
     expect(dados.rbt12).toBe(1200);
     semMovimentoDisponivel = true;
    }
    // Seleção explícita de base zero após coleta completa, sem tratar uma
    // distribuição ainda desconhecida como ausência de receita comprovada.
    return {...dados,...(caso.zero ? {semMovimentoDisponivel,
     ...(semMovimentoDisponivel ? {prefillValor:{total:0,indefinido:false,motivo:null,mercadoAplicado:null,origem:'sem_movimento_confirmado'}} : {})} : {}),atividades:caso.zero?[]:[{idAtividade:caso.idAtividade,valorInterno:dados.faturamento.total,valorExterno:0,sujeitoFatorR:false,
     ...(caso.retido?{qualificacoesTributarias:[{codigoTributo:1010,id:11}]}:{})}]};
   };
   const audit=async (args,options)=>{
    const real=await auditarCompetencia(args,options);
    if(!caso.zero || !coletaCompleta) return real;
    expect(real.empresa.portalClientId).toBe(id);
    expect(real.competencia).toBe('2026-10');
    expect(await pg.portalInvoice.count({where:{clientId:id}})).toBe(0);
    expect(real.totalAchados).toBe(0);
    expect(real.foraDaConferencia.total).toBe(0);
    expect(real.manutencao.notasNaoLidas).toBe(0);
    expect(real.perguntas).toHaveLength(3);
    // SEM_NOTAS real não é conferência. Este par fornece explicitamente a
    // conferência sintética da base zero, sem remover bloqueios do produto.
    return {...real,perguntas:real.perguntas.map(pergunta=>{
     expect(pergunta.motivo).toBe('SEM_NOTAS');
     expect(pergunta.achados).toEqual([]);
     expect(pergunta.naoAvaliadas).toEqual([]);
     return {...pergunta,situacao:'CONFERIDA',motivo:null};
    })};
   };
   let calculoId;
   if(via==='individual'){
    await collect();
    const dados=await getDados({portalClientId:id,competencia:'2026-10',autorId:userId});
    const result=await calcularFechamento({portalClientId:id,competencia:'2026-10',autorId:userId,
     regimeApuracao:'COMPETENCIA',atividades:dados.atividades,folhaMensal12:[],semMovimento:!!caso.zero});
    expect(result).toMatchObject({ok:true,dasValor:imposto});calculoId=result.calculoId;
   }else{
    const deps={collect,getDados,audit};
    const previa=await prepararCalculoOperacoes(pg,id,'2026-10',deps);
    const args={companyId:id,competencia:'2026-10',userId,requestId:randomUUID(),expectedRevision:previa.revision,
     confirmCompetencia:'2026-10',confirmSemMovimento:!!caso.zero};
    const result=await executarCalculoOperacoes(pg,args,deps);
    expect(result.reason).toBeNull();
    expect(result).toMatchObject({status:'CALCULATED',calculation:{receita:caso.zero?0:100,imposto}});
    calculoId=result.calculation.calculoId;
    expect((await executarCalculoOperacoes(pg,args,deps)).calculation.calculoId).toBe(calculoId);
   }
   expect(collect).toHaveBeenCalledTimes(1);expect(mockSimular).toHaveBeenCalledTimes(1);
   const snapshot=await pg.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:id,competencia:'2026-10'}}});
   expect(snapshot).toMatchObject({portalClientId:id,competencia:'2026-10',estado:'calculada',idempotencyKey:calculoId});
   const prova=validarCalculoConfirmado(snapshot,{portalClientId:id,competencia:'2026-10',calculoId});
   expect(prova.contribuinteCnpj).toBe(cnpj);
   expect(prova.formulario.atividades).toEqual(caso.zero?[]:[{idAtividade:caso.idAtividade,valorInterno:100,valorExterno:0,sujeitoFatorR:false,
    ...(caso.retido?{qualificacoesTributarias:[{codigoTributo:1010,id:11}]}:{})}]);
   expect(prova.formulario.folhaMensal12).toEqual([]);
   expect(prova.receitasBrutasAnteriores).toEqual(Array.from({length:12},(_,i)=>({
    pa:new Date(Date.UTC(2025,9+i,1)).toISOString().slice(0,7),valorInterno:100,valorExterno:0})));
   expect(Number(snapshot.rbt12)).toBe(1200);expect(Number(snapshot.receitaInterna)).toBe(caso.zero?0:100);
   expect(Number(snapshot.receitaExterna)).toBe(0);expect(Number(snapshot.dasSimuladoSerpro)).toBe(imposto);
   expect(snapshot.simulacaoSerpro.raw.valoresDevidos).toEqual(tributos);
   expect(await pg.atividadePgdasd.findUnique({where:{id:seed.activityId}})).toMatchObject({idAtividade:caso.idAtividade,anexoImplicito:caso.anexo,sujeitoFatorR:false});
   expect((await getDadosFechamento({portalClientId:id,competencia:'2026-10',autorId:userId})).calculoRecuperavel.calculoId).toBe(calculoId);
   const {contribuinteCnpj,...parametros}=structuredClone(mockSimular.mock.calls[0][0]);
   expect(contribuinteCnpj).toBe(cnpj);
   pares.push({id,calculoId,parametros,formulario:prova.formulario,meses:prova.receitasBrutasAnteriores,
    tributos:snapshot.simulacaoSerpro.raw.valoresDevidos,receitaPorTipo:snapshot.receitaPorTipo});
  }finally{
   mockSimular.mockImplementation(async()=>({dasValor:6,raw:{synthetic:true}}));
   await pg.portalInvoice.deleteMany({where:{clientId:id}});
   await pg.guideIngestionLock.deleteMany({where:{id:{contains:id}}});
   await pg.atividadePgdasd.delete({where:{id:seed.activityId}});
  }
 });
 expect(pares[0].id).not.toBe(pares[1].id);expect(pares[0].calculoId).not.toBe(pares[1].calculoId);
 const [{id:a,calculoId:ca,...individual},{id:b,calculoId:cb,...operacoes}]=pares;
 expect(individual).toEqual(operacoes);
},120000);

test('equivalência fiscal persistida: individual e Operações calculam bases independentes e recuperam a própria prova', async () => {
 const resultados = [];
 const meses = Array.from({length:12}, (_,i) => ({
  pa:new Date(Date.UTC(2025,9+i,1)).toISOString().slice(0,7), valorInterno:100, valorExterno:0,
 }));
 // Sequenciais: cada fixture encerra inclusive seu catálogo antes de iniciar a próxima.
 for (const via of ['individual','operacoes']) {
  await fixture('SIMPLES', async ({id,userId,companyId,cnpj}) => {
   const seed = await seedRealBase({id,companyId,cnpj});
   mockSimular.mockClear();
   try {
    let calculoId;
    if (via === 'individual') {
     await seed.collect();
     const dados = await getDadosFechamento({portalClientId:id,competencia:'2026-10'});
     expect(dados.atividades).toEqual([expect.objectContaining({idAtividade:14,valorInterno:100,valorExterno:0})]);
     const result = await calcularFechamento({portalClientId:id,competencia:'2026-10',autorId:userId,
      regimeApuracao:'COMPETENCIA',atividades:dados.atividades,folhaMensal12:[]});
     expect(result).toMatchObject({ok:true,dasValor:6});
     calculoId = result.calculoId;
    } else {
     const deps = {collect:seed.collect};
     const previa = await prepararCalculoOperacoes(pg,id,'2026-10',deps);
     expect(previa.canCalculate).toBe(true);
     const args = {companyId:id,competencia:'2026-10',userId,requestId:randomUUID(),
      confirmCompetencia:'2026-10',expectedRevision:previa.revision};
     const result = await executarCalculoOperacoes(pg,args,deps);
     expect(result).toMatchObject({status:'CALCULATED',reason:null,calculation:{receita:100,imposto:6}});
     calculoId = result.calculation.calculoId;
     expect((await executarCalculoOperacoes(pg,args,deps)).calculation.calculoId).toBe(calculoId);
    }
    expect(seed.collect).toHaveBeenCalledTimes(1);
    expect(mockSimular).toHaveBeenCalledTimes(1);
    const parametros = structuredClone(mockSimular.mock.calls[0][0]);
    expect(parametros).toMatchObject({contribuinteCnpj:cnpj,competencia:'2026-10',regimeApuracao:'COMPETENCIA',
     receitasBrutasAnteriores:meses,atividades:[expect.objectContaining({idAtividade:14,valorInterno:100,valorExterno:0})]});
    expect(parametros.folhasSalario || []).toEqual([]);
    const snapshot = await pg.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:id,competencia:'2026-10'}}});
    expect(snapshot).toMatchObject({portalClientId:id,competencia:'2026-10',estado:'calculada',idempotencyKey:calculoId});
    const prova = validarCalculoConfirmado(snapshot,{portalClientId:id,competencia:'2026-10',calculoId});
    expect(prova.contribuinteCnpj).toBe(cnpj);
    expect(prova.receitasBrutasAnteriores).toEqual(meses);
    const recuperado = await getDadosFechamento({portalClientId:id,competencia:'2026-10'});
    expect(recuperado.calculoRecuperavel.calculoId).toBe(calculoId);
    expect(await pg.atividadePgdasd.findUnique({where:{id:seed.activityId}}))
     .toMatchObject({idAtividade:14,anexoImplicito:'III',sujeitoFatorR:false});
    const fiscal = {
     estado:snapshot.estado, rbt12:Number(snapshot.rbt12), rbt12Extrato:Number(snapshot.rbt12Extrato),
     receitaInterna:Number(snapshot.receitaInterna), receitaExterna:Number(snapshot.receitaExterna),
     dasSimuladoSerpro:Number(snapshot.dasSimuladoSerpro), atividades:snapshot.atividadesEscolhidas,
     folha:snapshot.folhaMensal12, receitaPorTipo:snapshot.receitaPorTipo,
     formulario:prova.formulario, meses:prova.receitasBrutasAnteriores, raw:snapshot.simulacaoSerpro.raw,
    };
    expect(fiscal).toMatchObject({rbt12:1200,rbt12Extrato:1200,receitaInterna:100,receitaExterna:0,dasSimuladoSerpro:6});
    // A identidade é conferida antes da projeção: CNPJs/UUIDs não são valores fiscais comparáveis.
    const {contribuinteCnpj, ...parametrosFiscais} = parametros;
    resultados.push({id,cnpj,calculoId,fiscal,parametrosFiscais});
   } finally {
    await pg.portalInvoice.deleteMany({where:{clientId:id}});
    await pg.guideIngestionLock.deleteMany({where:{id:{contains:id}}});
    await pg.atividadePgdasd.delete({where:{id:seed.activityId}});
   }
  });
 }
 expect(resultados).toHaveLength(2);
 expect(resultados[0].id).not.toBe(resultados[1].id);
 expect(resultados[0].cnpj).not.toBe(resultados[1].cnpj);
 expect(resultados[0].calculoId).not.toBe(resultados[1].calculoId);
 expect(resultados[0].parametrosFiscais).toEqual(resultados[1].parametrosFiscais);
 expect(resultados[0].fiscal).toEqual(resultados[1].fiscal);
},120000);

test.each([true,false])('novo fluxo real: cache RBT anterior=%s, auditoria, snapshot e conferência',async cacheAnterior=>fixture('SIMPLES',async({id,userId,companyId,cnpj})=>{
 const seed=await seedRealBase({id,companyId,cnpj});mockSimular.mockClear();
 try {
  // Cache previamente consultado é evidência local real, não substituição do getDados.
  if(cacheAnterior) await getRbt12({portalClientId:id,competencia:'2026-10',db:pg});
  const deps={collect:seed.collect};const preview=await prepararCalculoOperacoes(pg,id,'2026-10',deps);expect(preview.canCalculate).toBe(true);
  const args={companyId:id,competencia:'2026-10',userId,requestId:randomUUID(),confirmCompetencia:'2026-10',expectedRevision:preview.revision};
  const result=await executarCalculoOperacoes(pg,args,deps);expect(result.reason).toBeNull();expect(result).toMatchObject({status:'CALCULATED',calculation:{receita:100,imposto:6},audit:{status:'COMPLETE',totalAchados:0}});
  const snapshot=await pg.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:id,competencia:'2026-10'}}});expect(snapshot).toMatchObject({estado:'calculada',idempotencyKey:result.calculation.calculoId});expect(Number(snapshot.receitaInterna)).toBe(100);expect(Number(snapshot.dasSimuladoSerpro)).toBe(6);
  const recovered=await getDadosFechamento({portalClientId:id,competencia:'2026-10'});expect(recovered.calculoRecuperavel.calculoId).toBe(snapshot.idempotencyKey);
  const audit=await auditarCompetencia({portalClientId:id,competencia:'2026-10'},{db:pg});expect(audit.perguntasConferidas).toBe(3);
  const operation=await lerOperacao(pg,id,'2026-10');expect(operation.blocked).toBeNull();const confirmed=await salvarOperacao(pg,id,'2026-10',userId,{action:'confirm',expectedRevision:operation.revision,requestId:randomUUID()},{isAdmin:true});expect(confirmed.status).toBe('CONFIRMED');
  expect(mockSimular).toHaveBeenCalledTimes(1);expect(seed.collect).toHaveBeenCalledTimes(1);expect((await executarCalculoOperacoes(pg,args,deps)).status).toBe('CALCULATED');expect(mockSimular).toHaveBeenCalledTimes(1);
  expect((await pg.apuracaoSnapshot.findUnique({where:{id:snapshot.id}})).estado).toBe('calculada');
  // Compatibilidade legado: o vínculo fiscal é real, mas a confirmação não pode depender da existência da tentativa do novo atalho.
  await pg.appSetting.delete({where:{key:`operations_calculation:${id}:2026-10`}});
  const confirmationBefore=await pg.appSetting.findUnique({where:{key:`operations:v1:${id}:2026-10`}});
  await pg.regimeHistorico.updateMany({where:{companyId},data:{regime:'LUCRO_PRESUMIDO'}});
  await expect(salvarOperacao(pg,id,'2026-10',userId,{action:'release',expectedRevision:confirmed.revision,requestId:randomUUID()},{isAdmin:true})).rejects.toThrow('Simples não comprovado');
  // A mudança material invalida a aptidão atual, sem apagar a confirmação histórica.
  expect((await lerOperacao(pg,id,'2026-10')).status).toBe('INVALIDATED');
  expect(await pg.appSetting.findUnique({where:{key:`operations:v1:${id}:2026-10`}})).toEqual(confirmationBefore);
  await pg.regimeHistorico.updateMany({where:{companyId},data:{regime:'SIMPLES'}});
  const released=await salvarOperacao(pg,id,'2026-10',userId,{action:'release',expectedRevision:confirmed.revision,requestId:randomUUID()},{isAdmin:true});
  await pg.regimeHistorico.updateMany({where:{companyId},data:{regime:'LUCRO_PRESUMIDO'}});
  const transport=jest.fn();await expect(executarOperacao(pg,{companyId:id,competencia:'2026-10',userId,isAdmin:true,revision:released.revision},{credentials:async()=>({certificate:{document:'11111111000191'}}),transmit:transport})).rejects.toThrow('Os dados fiscais mudaram desde a simulação');expect(transport).not.toHaveBeenCalled();
  expect((await pg.apuracaoSnapshot.findUnique({where:{id:snapshot.id}})).estado).toBe('calculada');

 } finally {await pg.portalInvoice.deleteMany({where:{clientId:id}});await pg.guideIngestionLock.deleteMany({where:{id:{contains:id}}});await pg.atividadePgdasd.delete({where:{id:seed.activityId}});}
}));


test('base RBT sem extrato completo permanece revisão sem simular nem inventar zero',async()=>fixture('SIMPLES',async({id,userId,companyId,cnpj})=>{
 const seed=await seedRealBase({id,companyId,cnpj});mockSimular.mockClear();
 try{
  await pg.companyMonthlyCircular.deleteMany({where:{portalClientId:id}});
  const deps={collect:seed.collect};const preview=await prepararCalculoOperacoes(pg,id,'2026-10',deps);
  const result=await executarCalculoOperacoes(pg,{companyId:id,competencia:'2026-10',userId,requestId:randomUUID(),confirmCompetencia:'2026-10',expectedRevision:preview.revision},deps);
  expect(result.status).toBe('REVIEW');expect(result.reason).toContain('RBT12');expect(mockSimular).not.toHaveBeenCalled();expect(await pg.apuracaoSnapshot.count({where:{portalClientId:id}})).toBe(0);
  // Receita parcial da competência não se promove a histórico nem materializa cache zero.
  const base=await getRbt12({portalClientId:id,competencia:'2026-10',db:pg});
  expect(base).toMatchObject({rbt12:null,elegivelCalculo:false,coberturaCompleta:false,origem:'HISTORICO_INCOMPLETO',detalhePorMes:[]});
  expect(base.impedimentos).toEqual(Array.from({length:12},(_,i)=>`${new Date(Date.UTC(2025,9+i,1)).toISOString().slice(0,7)}:RECEITA_NAO_COMPROVADA`));
  expect(await pg.rbtExtratoCache.findUnique({where:{portalClientId_competencia:{portalClientId:id,competencia:'2026-10'}}})).toBeNull();
  expect(await pg.apuracaoSnapshot.count({where:{portalClientId:id}})).toBe(0);
  expect(mockSimular).not.toHaveBeenCalled();
 }finally{await pg.portalInvoice.deleteMany({where:{clientId:id}});await pg.atividadePgdasd.delete({where:{id:seed.activityId}});}
}));

async function assertFixtureCanBeCleaned(ownerId) {
 const running=await pg.manualTask.findMany({where:{ownerId,status:'running'},select:{id:true}});
 if(running.length) throw Error(`Fixture PRESERVED: owner ${ownerId} still has running tasks ${running.map(t=>t.id).join(',')}; do not delete rows until work stops. Investigate the isolated test database.`);
}

test('E1 PostgreSQL: alteração de receita invalida confirmação; recálculo e nova conferência persistem sem transmissão', async () => fixture('SIMPLES', async ({ id, userId, companyId, cnpj }) => {
 const seed = await seedRealBase({ id, companyId, cnpj });
 mockSimular.mockClear();
 const deps = { collect: seed.collect };
 const calculate = async () => {
  const preview = await prepararCalculoOperacoes(pg, id, '2026-10', deps);
  expect(preview.canCalculate).toBe(true);
  return executarCalculoOperacoes(pg, { companyId:id, competencia:'2026-10', userId,
   expectedRevision:preview.revision, requestId:randomUUID(), confirmCompetencia:'2026-10' }, deps);
 };
 try {
  const first = await calculate();
  expect(first.status).toBe('CALCULATED');
  const before = await lerOperacao(pg, id, '2026-10');
  const confirmed = await salvarOperacao(pg, id, '2026-10', userId,
   { action:'confirm', expectedRevision:before.revision, requestId:randomUUID() }, { isAdmin:true });
  expect(confirmed.status).toBe('CONFIRMED');
  const released = await salvarOperacao(pg, id, '2026-10', userId,
   { action:'release', expectedRevision:confirmed.revision, requestId:randomUUID() }, { isAdmin:true });
  expect(released.status).toBe('RELEASED');
  const invoice = await pg.portalInvoice.findFirst({ where:{ clientId:id }, include:{ itens:true } });
  await pg.portalInvoice.update({ where:{ id:invoice.id }, data:{ total:200, issqnBaseCalculo:200, issqnValor:4,
   itens:{ update:{ where:{ id:invoice.itens[0].id }, data:{ valor:200 } } } } });
  const stale = await lerOperacao(pg, id, '2026-10');
  expect(stale.status).toBe('INVALIDATED');
  expect(stale.blocked).toBeTruthy();
  const transmit = jest.fn();
  await expect(executarOperacao(pg, { companyId:id, competencia:'2026-10', userId,
   isAdmin:true, revision:released.revision }, { transmit })).rejects.toThrow(stale.blocked);
  expect(transmit).not.toHaveBeenCalled();
  expect(await pg.appSetting.count({ where:{ key:{ startsWith:`operations_execution:${id}:2026-10:` } } })).toBe(0);
  // A segunda coleta concluída não reimporta a nota nem duplica a receita.
  seed.collect.mockImplementation(async () => ({ ok:true, complete:true, partial:false, cnpj }));
  mockSimular.mockResolvedValueOnce({ dasValor:12, raw:{ synthetic:true, revision:2 } });
  const second = await calculate();
  expect(second).toMatchObject({ status:'CALCULATED', calculation:{ receita:200, imposto:12 } });
  expect(second.calculation.calculoId).not.toBe(first.calculation.calculoId);
  const current = await lerOperacao(pg, id, '2026-10');
  expect(current.blocked).toBeNull();
  await salvarOperacao(pg, id, '2026-10', userId,
   { action:'confirm', expectedRevision:current.revision, requestId:randomUUID() }, { isAdmin:true });
  const connection = new PrismaClient({ datasources:{ db:{ url:raw } } });
  try {
   expect((await lerOperacao(connection, id, '2026-10')).status).toBe('CONFIRMED');
   expect((await lerResultadoCalculoOperacoes(connection, id, '2026-10', first.requestId)).attempt).toEqual(first);
   expect((await lerResultadoCalculoOperacoes(connection, id, '2026-10', second.requestId)).attempt).toEqual(second);
   expect((await lerResultadoCalculoOperacoes(connection, id, '2026-09', second.requestId)).attempt).toBeNull();
   expect((await lerOperacao(connection, id, '2026-09')).status).toBe('PENDING');
  } finally { await connection.$disconnect(); }
  expect(await pg.apuracaoSnapshot.count({ where:{ portalClientId:id } })).toBe(1);
  expect((await pg.apuracaoSnapshot.findUnique({ where:{ portalClientId_competencia:{ portalClientId:id, competencia:'2026-10' } } })).estado).toBe('calculada');
  expect(mockSimular).toHaveBeenCalledTimes(2);
 } finally {
  await pg.portalInvoice.deleteMany({ where:{ clientId:id } });
  await pg.guideIngestionLock.deleteMany({ where:{ id:{ contains:id } } });
  await pg.atividadePgdasd.delete({ where:{ id:seed.activityId } });
 }
}), 120000);
async function drainAcceptedTask(taskId) {
 const deadline=Date.now()+30000;
 while(Date.now()<deadline) {
  const task=await pg.manualTask.findUnique({where:{id:taskId}});
  if(task && task.status!=='running')return;
  await new Promise(resolve=>setTimeout(resolve,20));
 }
 throw Error('Accepted task still running; investigate fixture cleanup');
}
// Uses the production GET handler including owner/company ACL. Session identity is
// supplied by the fixture, as in the existing HTTP integration (no login test).
function mountPersistedTaskRead(app) {
 const firm = createFirmPortalRouter({ensureAuthorized: async () => {}, log: {info(){},warn(){},error(){}}});
 const layer = firm.stack.find(layer => layer.route?.path === '/jobs/tarefas/:taskId' && layer.route.methods.get);
 expect(layer).toBeDefined();
 app.get('/firm/jobs/tarefas/:taskId', ...layer.route.stack.map(entry => entry.handle));
}
async function readFinishedTask(app, taskId) {
 const deadline = Date.now() + 30000;
 while (Date.now() < deadline) {
  const response = await request(app).get(`/firm/jobs/tarefas/${encodeURIComponent(taskId)}`);
  expect(response.status).toBe(200);
  expect(response.body.task.jobId).toBe(taskId);
  if (response.body.task.status !== 'running') return response.body.task;
  await new Promise(resolve => setTimeout(resolve, 20));
 }
 throw Error('Synthetic async task did not finish; inspect persisted task before cleanup');
}

test('HTTP async + PostgreSQL: cálculo 202, resultado persistido, replay e confirmação sem transmissão', async () => fixture('SIMPLES', async ({id,userId,companyId,cnpj}) => {
 const seed=await seedRealBase({id,companyId,cnpj}); mockSimular.mockClear();
 const app=express();app.use(express.json());
 app.use((req,_res,next)=>{req.auth={user:{id:userId,role:'admin',accountType:'FIRM'}};next();});
 app.use(createOperationsRouter({prisma:pg,requireFirmCompanyAccess,calculationDependencies:{collect:seed.collect}}));
 mountPersistedTaskRead(app);
 const base=`/companies/${id}/operacoes/2026-10`, taskIds=[];
 try {
  const preview=await request(app).get(`${base}/calculo/previa`);
  expect(preview.status).toBe(200);expect(preview.body.canCalculate).toBe(true);
  const command={expectedRevision:preview.body.revision,requestId:randomUUID(),confirmCompetencia:'2026-10'};
  const key=randomUUID();
  const accepted=await request(app).post(`${base}/calculo`).set('Prefer','respond-async').set('Idempotency-Key',key).send(command);
  if(accepted.body.taskId)taskIds.push(accepted.body.taskId);
  expect(accepted.status).toBe(202);expect(accepted.body.taskId).toEqual(expect.any(String));
  expect(accepted.body.calculation).toBeUndefined();
  const result=await readFinishedTask(app,accepted.body.taskId);
  expect(result.responseStatus).toBe(200);
  expect(result.result).toMatchObject({ok:true,companyId:id,competencia:'2026-10',requestId:command.requestId,status:'CALCULATED',calculation:{receita:100,imposto:6}});
  const stored=await pg.manualTask.findUnique({where:{id:accepted.body.taskId}});
  expect(stored).toMatchObject({ownerId:userId,kind:'operacoes-calculo-nfse',status:'done',competencia:'2026-10',companyIds:[id]});
  const replay=await request(app).post(`${base}/calculo`).set('Prefer','respond-async').set('Idempotency-Key',key).send(command);
  expect(replay.status).toBe(202);expect(replay.body.taskId).toBe(accepted.body.taskId);
  expect((await readFinishedTask(app,replay.body.taskId)).result).toEqual(result.result);
  const exact=await request(app).get(`${base}/calculo/resultado`).query({requestId:command.requestId});
  expect(exact.status).toBe(200);expect(exact.body.attempt).toMatchObject({requestId:command.requestId,status:'CALCULATED'});
  const operation=await request(app).get(base);expect(operation.status).toBe(200);expect(operation.body.blocked).toBeNull();
  const confirmed=await request(app).put(base).send({action:'confirm',expectedRevision:operation.body.revision,requestId:randomUUID()});
  expect(confirmed.status).toBe(200);expect(confirmed.body.status).toBe('CONFIRMED');
  expect(mockSimular).toHaveBeenCalledTimes(1);expect(seed.collect).toHaveBeenCalledTimes(1);
  expect((await pg.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:id,competencia:'2026-10'}}})).estado).toBe('calculada');
  expect(await pg.manualTask.count({where:{ownerId:userId}})).toBe(1);
 } finally {
  // Drain accepted work before fixture rows are removed, including on assertion failure.
  for(const taskId of taskIds) await drainAcceptedTask(taskId);
  await assertFixtureCanBeCleaned(userId);
  await pg.manualTask.deleteMany({where:{ownerId:userId}});
  await pg.portalInvoice.deleteMany({where:{clientId:id}});
  await pg.guideIngestionLock.deleteMany({where:{id:{contains:id}}});
  await pg.atividadePgdasd.delete({where:{id:seed.activityId}});
 }
}),120000);

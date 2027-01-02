import { listarGuiasPendentesContabilizacao, contabilizarGuiaPendente } from '../../../accounting/GuiasPendentesContabilizacaoService.js';
import express from 'express';
import request from 'supertest';
import {createFirmPortalRouter} from '../../../../routes/firm/index.js';
import * as circularService from '../../circularAcrescimos.js';
import { liberarGuiaCliente, liberarGuiasCliente } from '../../../guides/GuideLiberacaoService.js';
import { listGuidesByCompany, toGuideResponse } from '../../../guides/GuideService.js';
import { conferirEnvioDasAntesEfeito } from '../../../../composition/envioDas.js';
import { GuideStorageService } from '../../../guides/GuideStorageService.js';
import PDFDocument from 'pdfkit';
import {randomUUID,createHash} from 'node:crypto';
import {prisma as db} from '../../../../infrastructure/db/prisma.js';
import {comContextoSerpro} from '../../serpro/serproCallContext.js';
import {capturarLpDaCompetencia,provisionarLpDaDeclaracao,reemitirDarfLp} from '../LucroPresumidoProvisaoService.js';
import {conferirDeclaracaoLp,evidenciaDeclaracaoLp} from '../provaDeclaracaoLp.js';
import {consultarDeclaracaoCompletaLp,emitirDarfDctfweb} from '../../serpro/SerproDctfwebService.js';
import {getGuidePdfBuffer} from '../../../../modules/guides/infrastructure/documentos/leituraPdfGuia.js';
import {autorizarEscritaLp} from '../autorizarEscritaLp.js';
jest.mock('../../serpro/SerproDctfwebService.js',()=>({...jest.requireActual('../../serpro/SerproDctfwebService.js'),consultarDeclaracaoCompletaLp:jest.fn(),emitirDarfDctfweb:jest.fn()}));
const pdf=texto=>new Promise(resolve=>{const d=new PDFDocument({compress:false}),parts=[];d.on('data',b=>parts.push(b));d.on('end',()=>resolve(Buffer.concat(parts)));d.text(texto);d.end();});
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
suite('LP57 declaração comprovada e documento independente',()=>{
 let p,u,e;const competencia='2026-08';
 beforeAll(()=>{const url=new URL(process.env.DATABASE_URL);if(url.hostname!=='127.0.0.1'||url.port!=='55490'||url.pathname!=='/altan_piloto_governance_test')throw Error('isolated PG required');});
 afterAll(()=>db.$disconnect());
 beforeEach(async()=>{
  u=await db.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',status:'active',accountType:'FIRM',role:'contador'}});
  const cnpj=(BigInt('0x'+randomUUID().replace(/-/g,''))%100000000000000n).toString().padStart(14,'0');
  const client=await db.client.create({data:{name:'SYNTHETIC',email:u.email,login:randomUUID(),passwordHash:'SYNTHETIC'}});
  const company=await db.company.create({data:{clientId:client.id,razaoSocial:'LP64 SYNTHETIC',cnpj,atividades:[],regimeTributario:'LUCRO_PRESUMIDO'}});
  p=await db.portalClient.create({data:{razao:'LP57 SYNTHETIC',cnpj,companyId:company.id}});
  await db.companyFirmAccess.create({data:{companyId:p.id,userId:u.id,status:'ACTIVE',role:'ACCOUNTANT'}});
  e=evidenciaDeclaracaoLp(await pdf(`Relatório da Declaração Completa - DCTFWeb\nCNPJ\n${p.cnpj}\nPeríodo apuração\n08/2026\nNúmero do Recibo\nSYNTHETIC123\nTransmissão\n01/09/2026\n`+['8109|PIS','2172|COFINS','2089|IRPJ','2372|CSLL'].map(x=>{const[c,t]=x.split('|');return `Código da Receita\n${c}\nDescrição\n${t}\nDébito Apurado\n100,00\nSaldo a Pagar\n100,00\n`;}).join('')));
  emitirDarfDctfweb.mockReset();
 });
 const executar=fn=>comContextoSerpro({userId:u.id,origem:'LP57_SYNTHETIC'},fn);
 const criar=()=>executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia,evidencia:e}));
 const prepararRetificacao = async (linhas,recibo='RET002',anterior='SYNTHETIC123',data='02/09/2026') => {
  const cabecalho = ['Relatório da Declaração Completa - DCTFWeb','CNPJ',p.cnpj,'Período apuração','08/2026',
    'Número do Recibo',recibo,'Número do Recibo da Declaração Retificada',anterior,'Transmissão',data];
  const campos = linhas.length ? linhas.flatMap(([codigo,tributo,valor]) =>
    ['Código da Receita',codigo,'Descrição',tributo,'Débito Apurado',valor,'Saldo a Pagar',valor])
    : ['Ausência de Fatos Geradores','SIM'];
  e = evidenciaDeclaracaoLp(await pdf([...cabecalho,...campos].join('\n')));
 };
 const retificar = async (...args)=>{await prepararRetificacao(...args);return criar();};
 const circularOnde = () => ({portalClientId_competencia:{portalClientId:p.id,competencia}});
 const circularLp = async () => (await db.companyMonthlyCircular.findUnique({where:circularOnde()})).acrescimos;
 const entradasLp = guideId => db.accountingEntry.findMany({where:{sourceGuideId:guideId},include:{lines:true},orderBy:{eventType:'asc'}});
 const lerGuia = id => db.guide.findUnique({where:{id}});
 const somentePis = [['8109','PIS','171,00']];
 test('LP64 substituição parcial remove principal antigo na Circular e ajusta provisão por evento', async()=>{
  const {guideId}=await criar();
  const antes=await entradasLp(guideId);
  await retificar(somentePis);
  const depois=await entradasLp(guideId);
  expect(depois.map(x=>x.eventType)).toEqual(['DARF_PIS']);
  expect(depois[0].id).toBe(antes.find(x=>x.eventType==='DARF_PIS').id);
  expect(depois[0].lines.map(x=>Number(x.valor))).toEqual([171,171]);
  expect(await circularLp()).toEqual({PIS:{principal:171,juros:0,multa:0}});
  expect(Number((await lerGuia(guideId)).valor)).toBe(171);
  await criar();
  expect(await entradasLp(guideId)).toEqual(depois);
 });
 test.each([
  ['somente IRRF',[['3208','IRRF','32,00']]],
  ['sem movimento',[]],
  ['somente previdenciário',[['1099','CP SEGURADOS','33,00']]],
 ])('LP64 remoção total com %s reverte os quatro eventos e preserva outros tributos',async(_,linhas)=>{
  const {guideId}=await criar();
  const INSS={principal:33,juros:2,multa:1};
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{acrescimos:{...await circularLp(),INSS}}});
  await retificar(linhas);
  expect((await entradasLp(guideId)).map(x=>x.eventType)).toEqual([]);
  expect(await circularLp()).toEqual({INSS});
  expect((await lerGuia(guideId)).extracted.numeroRecibo).toBe('RET002');
 });
 const cancelarDarf = id => {
  const app = express();
  app.use(express.json());
  const ensureAuthorized = async req => {req.auth={user:u};return true;};
  app.locals.ensureAuthorized=ensureAuthorized;
  app.use('/firm', createFirmPortalRouter({log:{info:jest.fn(),warn:jest.fn(),error:jest.fn(),debug:jest.fn()},ensureAuthorized}));
  return request(app).delete('/firm/guides/'+id);
 };
 const pdfDarf = (tag, numero='123456')=>pdf([tag, 'CNPJ',p.cnpj,'Período de Apuração','08/2026','Número do Documento',numero].join('\n'));
 const recuperarDarf = async (guideId, tag='DARF')=>{
  const numeroDocumento = tag==='NOVO' ? '654321' : '123456';
  const pdfBuffer = await pdfDarf(tag+' '+guideId, numeroDocumento);
  emitirDarfDctfweb.mockResolvedValueOnce({cnpj:p.cnpj,competencia,pdfBuffer,valor:409,numeroDocumento,composicao:{itens:[]}});
  await executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId}));
  return pdfBuffer;
 };
 const darfComItens = async (itens,numeroDocumento='735321')=>{
  const fmt=n=>n.toFixed(2).replace('.',',');
  const centavos=n=>Math.round(n*100)/100;
  const campos=['principal','multa','juros','total'];
  const completos=itens.map(({codigo,denominacao=null,principal,multa,juros})=>({
   codigo,denominacao,principal,multa,juros,total:centavos(principal+multa+juros),
  }));
  const totais=Object.fromEntries(campos.map(k=>[k,centavos(completos.reduce((n,it)=>n+it[k],0))]));
  const linha=it=>campos.map(k=>fmt(it[k])).join(' ');
  const pdfBuffer=await pdf(['DARF','CNPJ',p.cnpj,'Período de Apuração','08/2026','Número do Documento',numeroDocumento,
   'Composição do Documento de Arrecadação',...completos.flatMap(it=>[it.codigo+(it.denominacao||''),linha(it)]),
   'Totais',linha(totais)].join('\n'));
  return {cnpj:p.cnpj,competencia,pdfBuffer,numeroDocumento,valor:totais.total,composicao:{itens:completos,totais}};
 };
 const reemitirCom = async (guideId,itens) => {
  emitirDarfDctfweb.mockResolvedValueOnce(await darfComItens(itens));
  return executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId}));
 };
 const estadoLp = async id=>({guia:await lerGuia(id),entradas:await entradasLp(id),circular:await circularLp()});
 test.each([['8109','COFINS'],['9999','DESCONHECIDO']])('LP73 recusa retificação ambígua %s/%s antes de remover eventos ou o DARF',async(codigo,tributo)=>{
  const {guideId}=await criar();await recuperarDarf(guideId);
  const estado=await estadoLp(guideId);
  await expect(retificar([['2372','CSLL','23,00'],[codigo,tributo,'100,00']])).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  expect(await estadoLp(guideId)).toEqual(estado);
 });
 test.each([
  ['8109','COFINS'],['2172','PIS'],['2372','IRPJ'],['2089','CSLL'],['9999','PIS'],['1099','CP SEGURADOS'],
 ])('LP73 recusa composição DARF contraditória ou alheia %s/%s e preserva estado',async(codigo,denominacao)=>{
  const {guideId}=await criar();await recuperarDarf(guideId);
  const estado=await estadoLp(guideId);
  await expect(reemitirCom(guideId,[{codigo:'8109',denominacao:'PIS',principal:17,juros:1,multa:2},{codigo,denominacao,principal:75,juros:2,multa:3}]))
   .rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  expect(await estadoLp(guideId)).toEqual(estado);
 });
 test('LP73 DARF não pode replicar o principal inteiro do mesmo débito',async()=>{
  const {guideId}=await criar();
  const estado=await estadoLp(guideId);
  const item={codigo:'8109',denominacao:'PIS',principal:100,juros:1,multa:2};
  await expect(reemitirCom(guideId,[item,item])).rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  expect(await estadoLp(guideId)).toEqual(estado);
 });
 test('LP73 códigos alternativos, encargos e itens mistos convergem por tributo sem duplicar no replay',async()=>{
  const {guideId}=await criar();
  await retificar([['8109','PIS','12,00'],['2172','COFINS','13,00'],['2089','IRPJ','30,00'],
   ['0220','IRPJ','14,00'],['2484','CSLL','15,00'],['3208','IRRF','11,00'],['1099','CP SEGURADOS','10,00']]);
  const lancamentos=await entradasLp(guideId);
  expect(lancamentos.map(x=>[x.eventType,Number(x.lines[0].valor)])).toEqual([
   ['DARF_COFINS',13],['DARF_CSLL',15],['DARF_IRPJ',44],['DARF_PIS',12],
  ]);
  const itens=[['8109','PIS'],['2172','COFINS'],['2089','IRPJ'],['0220','IRPJ'],['2484','CSLL'],['3208','IRRF'],['1099','CP SEGURADOS']]
   .map(([codigo,denominacao],i)=>({codigo,denominacao,principal:10,juros:(i+1)/100,multa:(i+1)/10}));
  await reemitirCom(guideId,itens);
  const esperado={PIS:{principal:12,juros:0.01,multa:0.1},COFINS:{principal:13,juros:0.02,multa:0.2},
   IRPJ:{principal:44,juros:0.07,multa:0.7},CSLL:{principal:15,juros:0.05,multa:0.5}};
  expect(await circularLp()).toEqual(esperado);
  await criar();
  expect(await circularLp()).toEqual(esperado);
  expect(await entradasLp(guideId)).toEqual(lancamentos);
 });
 test.each(['montante','identidade','omissão'])('LP73 recusa envelope divergente do DARF por %s inclusive no mês fechado',async caso=>{
  const {guideId}=await criar();
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{fechadoContabilEm:new Date()}});
  const estado=await estadoLp(guideId);
  const darf=await darfComItens([{codigo:'8109',denominacao:'PIS',principal:10,juros:2,multa:1}]);
  if(caso==='montante') darf.valor=999;
  if(caso==='identidade') Object.assign(darf.composicao.itens[0],{codigo:'2172',denominacao:'COFINS'});
  if(caso==='omissão') darf.composicao.itens=[];
  emitirDarfDctfweb.mockResolvedValueOnce(darf);
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId})))
   .rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  expect(await estadoLp(guideId)).toEqual(estado);
 });
 test('LP73 recusa DARF de três colunas na substituição sem importar encargos incertos',async()=>{
  const {guideId}=await criar();
  await recuperarDarf(guideId);
  await prepararRetificacao(somentePis);
  const dados=await conferirDeclaracaoLp(e,{cnpj:p.cnpj,competencia});
  consultarDeclaracaoCompletaLp.mockResolvedValueOnce({...dados,evidencia:e});
  const pdfBuffer=await pdf(['DARF','CNPJ',p.cnpj,'Período de Apuração','08/2026','Número do Documento','735321',
   'Composição do Documento de Arrecadação','8109PIS','171,00 4,00 175,00'].join('\n'));
  emitirDarfDctfweb.mockResolvedValueOnce({cnpj:p.cnpj,competencia,pdfBuffer,numeroDocumento:'735321',valor:175});
  const r=await executar(()=>capturarLpDaCompetencia({portalClientId:p.id,competencia}));
  expect(r.warnings.map(w=>w.code)).toContain('LP_DARF_DOCUMENTO_INVALIDO');
  const g=await lerGuia(guideId);
  expect(g).toMatchObject({status:'PENDING',hash:null,pdfBytes:null,extracted:{numeroRecibo:'RET002'}});
  expect(g.extracted.darfComposicao).toBeUndefined();
  expect(await circularLp()).toEqual({PIS:{principal:171,juros:0,multa:0}});
 });
 test.each(['COFINS',null])('LP73 divergência na composição salva (%s) não reprocessa encargos no replay',async denominacao=>{
  const {guideId}=await criar();
  await reemitirCom(guideId,[{codigo:'8109',denominacao:'PIS',principal:40,juros:1,multa:2}]);
  const g=await lerGuia(guideId);
  g.extracted.darfComposicao.itens[0].denominacao=denominacao;
  await db.guide.update({where:{id:guideId},data:{extracted:g.extracted}});
  const estado=await estadoLp(guideId);
  await expect(criar()).rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  expect(await estadoLp(guideId)).toEqual(estado);
 });
 test.each(['três colunas','troca de encargos','hash divergente','sem hash','sem composição'])(
  'LP73 replay recusa fonte divergente no DARF processado (%s)',async caso=>{
   const {guideId}=await criar();
   await reemitirCom(guideId,[{codigo:'8109',denominacao:'PIS',principal:80,juros:12,multa:0},
    {codigo:'2172',denominacao:'COFINS',principal:20,juros:0,multa:12}]);
   const {extracted}=await lerGuia(guideId);
   const data={extracted};
   if(caso==='três colunas'){
    data.pdfBytes=await pdf(['DARF','CNPJ',p.cnpj,'Período de Apuração','08/2026','Número do Documento','735321',
     'Composição do Documento de Arrecadação','8109PIS','80,00 12,00 92,00','2172COFINS','20,00 12,00 0,00 32,00'].join('\n'));
    data.hash=require('node:crypto').createHash('sha256').update(data.pdfBytes).digest('hex');
   }
   if(caso==='troca de encargos'){
    Object.assign(extracted.darfComposicao.itens[0],{juros:0,multa:12});
    Object.assign(extracted.darfComposicao.itens[1],{juros:12,multa:0});
   }
   if(caso==='hash divergente') data.hash=require('node:crypto').createHash('sha256').update(guideId).digest('hex');
   if(caso==='sem hash') data.hash=null;
   if(caso==='sem composição') delete extracted.darfComposicao;
   await db.guide.update({where:{id:guideId},data});
   const estado=await estadoLp(guideId);
   await expect(criar()).rejects.toMatchObject({code:expect.stringMatching(/^(LP_DARF_DOCUMENTO_INVALIDO|GUIA_DOCUMENTO_INVALIDO)$/)});
   expect(await estadoLp(guideId)).toEqual(estado);
  });
 test('LP64 exclusão só do DARF mantém provisões e declaração, recusa entrega antiga e permite recuperação',async()=>{
  const {guideId}=await criar();
  const pdfAnterior=await recuperarDarf(guideId);
  const antes=await entradasLp(guideId), circular=await circularLp(), original=await lerGuia(guideId);
  const resposta=await cancelarDarf(guideId);
  expect(resposta.body).toMatchObject({ok:true,cancelamentoConfirmado:true,provisoesRemovidas:0});
  const antiga=await lerGuia(guideId);
  expect(antiga.status).toBe('CANCELLED');
  await expect(getGuidePdfBuffer(antiga)).rejects.toMatchObject({code:'GUIA_CANCELADA'});
  await expect(conferirEnvioDasAntesEfeito(original,db)).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  expect(await getGuidePdfBuffer(antiga,{autorId:u.id,historico:true})).toEqual(pdfAnterior);
  const nova=await db.guide.findUnique({where:{sourceFileId:original.sourceFileId}});
  expect(nova).toMatchObject({status:'PENDING',pdfBytes:null,hash:null,extracted:{declaracaoLp:e}});
  expect((await entradasLp(nova.id)).map(x=>x.id)).toEqual(antes.map(x=>x.id));
  expect(await circularLp()).toEqual(circular);
  const bytes=await recuperarDarf(nova.id,'NOVO');
  expect(await getGuidePdfBuffer(await lerGuia(nova.id))).toEqual(bytes);
  expect((await entradasLp(nova.id)).map(x=>x.id)).toEqual(antes.map(x=>x.id));
 });
 test('LP64 fechamento preserva Circular, avisa e reconcilia após reabertura externa',async()=>{
  const {guideId}=await criar(), antes=await entradasLp(guideId), circular=await circularLp();
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{fechadoContabilEm:new Date()}});
  expect((await retificar([])).warnings[0].code).toBe('MES_FECHADO');
  expect(await entradasLp(guideId)).toEqual(antes);
  expect(await circularLp()).toEqual(circular);
  expect((await db.companyMonthlyCircular.findUnique({where:circularOnde()})).fechadoContabilEm).toBeTruthy();
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{fechadoContabilEm:null}});
  expect((await criar()).warnings).toEqual([]);
  expect(await entradasLp(guideId)).toEqual([]);
  expect(await circularLp()).toEqual({});
  await retificar(somentePis,'RET003','RET002','03/09/2026');
  expect((await entradasLp(guideId)).map(x=>x.eventType)).toEqual(['DARF_PIS']);
  expect((await circularLp()).PIS.principal).toBe(171);
 });
 test('LP64 falha na Circular após provisões reverte todas as escritas',async()=>{
  const {guideId}=await criar(), antes=await entradasLp(guideId), circular=await circularLp(), original=await lerGuia(guideId);
  const falhar=jest.spyOn(circularService,'gravarAcrescimoCircular').mockRejectedValueOnce(Error('falha intermediária'));
  try { await expect(retificar(somentePis)).rejects.toThrow('falha intermediária'); }
  finally { falhar.mockRestore(); }
  expect(await lerGuia(guideId)).toEqual(original);
  expect(await entradasLp(guideId)).toEqual(antes);
  expect(await circularLp()).toEqual(circular);
 });
 test('LP64 consulta concorrente não sobrescreve versão mais recente e resposta incompleta não altera estado',async()=>{
  const {guideId}=await criar();
  const esperada=await lerGuia(guideId);
  const antiga=e;
  await retificar(somentePis);
  const atual=await lerGuia(guideId), entradas=await entradasLp(guideId), circular=await circularLp();
  await expect(executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia,evidencia:antiga,esperada}))).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  e={sha256:antiga.sha256,pdfBase64:'JVBERi0='};
  await expect(criar()).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  expect(await lerGuia(guideId)).toEqual(atual);
  expect(await entradasLp(guideId)).toEqual(entradas);
  expect(await circularLp()).toEqual(circular);
 });
 test('LP64 contabilização após reabertura revalida vínculo, liquida pendência e reconcilia sem disponibilizar DARF',async()=>{
  const {guideId}=await criar();
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{fechadoContabilEm:new Date()}});
  const alterada=await retificar(somentePis);
  expect(alterada.warnings[0]).toMatchObject({code:'MES_FECHADO',declaracaoSemDarf:true,message:expect.stringContaining('declaração foi salva')});
  const [item]=await listarGuiasPendentesContabilizacao({portalClientId:p.id,competencia});
  expect(item).toMatchObject({id:guideId,declaracaoSemDarf:true});
  expect(item.extracted).toBeUndefined();
  const run=userId=>contabilizarGuiaPendente({portalClientId:p.id,guideId,updatedAt:item.updatedAt,userId});
  await expect(run(u.id)).rejects.toMatchObject({code:'MES_FECHADO'});
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{fechadoContabilEm:null}});
  await expect(run(randomUUID())).rejects.toMatchObject({code:'forbidden'});
  expect((await entradasLp(guideId))).toHaveLength(4);
  await expect(run(u.id)).resolves.toMatchObject({ok:true});
  expect(await circularLp()).toEqual({PIS:{principal:171,juros:0,multa:0}});
  expect((await entradasLp(guideId)).map(x=>x.eventType)).toEqual(['DARF_PIS']);
  const atual=await lerGuia(guideId);
  expect(atual.extracted.contabilizacaoPendente).toBeUndefined();
  expect(atual.status).toBe('PENDING');
  await expect(getGuidePdfBuffer(atual)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
 });
 test('LP64 pagamento integral mantém referência e aviso no replay, tributo incluído não herda baixa',async()=>{
  const {guideId}=await criar();
  await retificar(somentePis);
  const antes=await entradasLp(guideId);
  const pago={paymentStatus:'PAID',paymentStatusSource:'MANUAL',paymentConfirmedAt:new Date()};
  await db.guide.update({where:{id:guideId},data:pago});
  const novas = valor=>[...somentePis,['2172','COFINS',valor]];
  const aviso = r=>expect(r.warnings).toContainEqual(expect.objectContaining({guideId,companyId:p.id,competencia,code:'LP_DIFERENCA_PAGAMENTO'}));
  aviso(await retificar(novas('27,50'),'RET003','RET002','03/09/2026'));
  aviso(await criar());
  aviso(await retificar(novas('28,00'),'RET004','RET003','04/09/2026'));
  expect(await lerGuia(guideId)).toMatchObject(pago);
  const [cofins,pis]=await entradasLp(guideId);
  expect(pis).toEqual(antes[0]);
  expect(cofins.statusPagamento).toBe('ABERTO');
  expect(cofins.lines.map(l=>Number(l.valor))).toEqual([28,28]);
  expect((await circularLp()).COFINS.principal).toBe(28);
  expect((await cancelarDarf(guideId)).status).toBe(409);
 });
 test.each(['PARCIAL','PAGO','EXPORTADO'])('LP64 protege lançamento %s e sinaliza alteração sem tocar a baixa',async(estado)=>{
  const {guideId}=await criar();
  const pis=(await entradasLp(guideId)).find(x=>x.eventType==='DARF_PIS');
  await db.accountingEntry.update({where:{id:pis.id},data:estado==='EXPORTADO'?{status:estado}:{statusPagamento:estado}});
  if (estado!=='EXPORTADO') {
    const valor=estado==='PARCIAL'?33:100;
    await db.accountingEntry.create({data:{portalClientId:p.id,sourceGuideId:guideId,openEntryId:pis.id,
      data:new Date('2026-09-03'),competencia:'2026-09',tipo:'BAIXA',tipoLinha:'PRINCIPAL',codigoTributo:'8109',historico:'PAGAMENTO LP64',
      lines:{create:[{conta:'',tipo:'D',ordem:0,valor},{conta:'',tipo:'C',ordem:1,valor}]}}});
  }
  const antes=(await entradasLp(guideId)).filter(x=>x.id===pis.id || x.tipo==='BAIXA');
  const r=await retificar(somentePis);
  expect(r.warnings).toContainEqual(expect.objectContaining({guideId,code:estado==='EXPORTADO'?'LP_DIFERENCA_EXPORTACAO':'LP_DIFERENCA_PAGAMENTO'}));
  expect(await entradasLp(guideId)).toEqual(antes);
  expect((await circularLp()).PIS.principal).toBe(171);
  expect((await cancelarDarf(guideId)).status).toBe(409);
 });
 test('LP64 rejeita regressão ou mesmo recibo conflitante, sem perder a prova da substituição',async()=>{
  const {guideId}=await criar(), primeira=e;
  await retificar(somentePis);
  const guia=await lerGuia(guideId);
  e=primeira;
  await expect(criar()).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  await expect(retificar([])).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  expect(await lerGuia(guideId)).toEqual(guia);
  const historico=await db.appSetting.findMany({where:{key:{startsWith:'lp_declaracao_historico:'+p.id+':'+competencia+':'+guideId+':'}}});
  expect(historico).toHaveLength(1);
  expect(historico[0].value).toMatchObject({autorId:u.id,reciboAtual:'RET002',declaracaoAnterior:primeira});
 });
 test('LP64 mesmo recibo reimpresso com bytes diferentes conserva a versão em uso do DARF',async()=>{
  const {guideId}=await criar(), primeira=e;
  await recuperarDarf(guideId);
  const texto=(await (await import('pdf-parse')).default(Buffer.from(e.pdfBase64,'base64'))).text;
  e=evidenciaDeclaracaoLp(await pdf(texto+'\nSegunda impressão'));
  expect(e.sha256).not.toBe(primeira.sha256);
  const dados=await conferirDeclaracaoLp(e,{cnpj:p.cnpj,competencia});
  consultarDeclaracaoCompletaLp.mockResolvedValueOnce({...dados,evidencia:e});
  emitirDarfDctfweb.mockRejectedValueOnce(Error('sem novo DARF'));
  const r=await executar(()=>capturarLpDaCompetencia({portalClientId:p.id,competencia}));
  expect(r.provisao.guideId).toBe(guideId);
  expect((await lerGuia(guideId)).extracted.declaracaoLp).toEqual(primeira);
  expect(await entradasLp(guideId)).toHaveLength(4);
 });
 test('LP64 consulta após retificação intermediária, duas versões e empate sem prova',async()=>{
  const {guideId}=await criar();
  await retificar(somentePis,'RET003','RET002','03/09/2026 14:43:00');
  const atual=await lerGuia(guideId);
  await expect(retificar([],'RET005','RET004','03/09/2026 14:43:00')).resolves.toMatchObject({skipped:'ordem_indefinida'});
  expect((await lerGuia(guideId)).extracted.declaracaoLp).toEqual(atual.extracted.declaracaoLp);
  await retificar([],'RET005','RET004','03/09/2026 14:45:00');
  expect(await entradasLp(guideId)).toEqual([]);
 });
 test('LP64 reabertura não permite gerar outra empresa ou regime',async()=>{
  await db.companyMonthlyCircular.create({data:{portalClientId:p.id,competencia,fechadoContabilEm:new Date()}});
  const {guideId}=await criar();
  await db.companyMonthlyCircular.update({where:circularOnde(),data:{fechadoContabilEm:null}});
  const antes=await lerGuia(guideId);
  const run=()=>contabilizarGuiaPendente({portalClientId:p.id,guideId,updatedAt:antes.updatedAt,userId:u.id});
  await db.company.update({where:{id:p.companyId},data:{regimeTributario:'LUCRO_REAL'}});
  await expect(run()).rejects.toMatchObject({code:'REGIME_INVALIDO_LP'});
  await db.company.update({where:{id:p.companyId},data:{regimeTributario:'LUCRO_PRESUMIDO'}});
  await db.portalClient.update({where:{id:p.id},data:{cnpj:(p.cnpj[0]==='1'?'2':'1')+p.cnpj.slice(1)}});
  await expect(run()).rejects.toMatchObject({code:'GUIDE_CNPJ_MISMATCH'});
  expect(await lerGuia(guideId)).toEqual(antes);
  expect(await entradasLp(guideId)).toEqual([]);
 });
 test('LP64 retificação pós-exclusão não sobrescreve versão cancelada nem duplica histórico',async()=>{
  const {guideId}=await criar();
  await retificar(somentePis);
  const bytes=await recuperarDarf(guideId);
  expect((await cancelarDarf(guideId)).status).toBe(200);
  const r=await retificar([],'RET003','RET002','03/09/2026');
  await criar();
  expect(r.guideId).not.toBe(guideId);
  expect((await lerGuia(guideId)).status).toBe('CANCELLED');
  expect(await getGuidePdfBuffer(await lerGuia(guideId),{autorId:u.id,historico:true})).toEqual(bytes);
  expect(await entradasLp(r.guideId)).toEqual([]);
  expect(await circularLp()).toEqual({});
  expect(await db.appSetting.count({where:{key:{startsWith:'lp_declaracao_historico:'+p.id+':'+competencia+':'}}})).toBe(2);
 });
 test('LP64 concorrência em duas transações simultâneas preserva uma referência e um único conjunto contábil',async()=>{
  const resultados=await Promise.allSettled([criar(),criar()]);
  const vencedores=resultados.filter(r=>r.status==='fulfilled');
  expect(vencedores.length).toBeGreaterThan(0);
  for (const r of resultados.filter(x=>x.status==='rejected')) expect(['GUIA_ALTERADA','P2034']).toContain(r.reason.code);
  const {guideId}=vencedores[0].value;
  expect(await db.guide.count({where:{portalClientId:p.id,competencia}})).toBe(1);
  expect((await entradasLp(guideId)).map(x=>x.eventType)).toEqual(['DARF_COFINS','DARF_CSLL','DARF_IRPJ','DARF_PIS']);
  expect(Object.keys(await circularLp()).sort()).toEqual(['COFINS','CSLL','IRPJ','PIS']);
 });
 test('LP68 retificação com DARF processado invalida o documento e substitui a provisão',async()=>{
  const {guideId}=await criar();
  await recuperarDarf(guideId);
  const original=await lerGuia(guideId);
  const retorno=await retificar(somentePis);
  expect(retorno.guideStatus).toBe('PENDING');
  const atual=await lerGuia(retorno.guideId);
  expect(atual.extracted.numeroRecibo).toBe('RET002');
  expect(atual.pdfBytes).toBeNull();
  expect(original.pdfBytes).toBeTruthy();
  await expect(getGuidePdfBuffer(atual)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  expect((await entradasLp(atual.id)).map(x=>x.eventType)).toEqual(['DARF_PIS']);
  expect((await circularLp()).PIS.principal).toBe(171);
 });

 test.each(['SENDING','enviando','indeterminado'])('LP68 aguarda conclusão ou cancelamento de envio %s',async estado=>{
  const {guideId}=await criar();
  await recuperarDarf(guideId);
  if (estado==='SENDING') await db.guide.update({where:{id:guideId},data:{emailStatus:estado}});
  else await db.envioGuia.create({data:{guideId,canal:'WHATSAPP',status:estado}});
  const antiga=await lerGuia(guideId);
  await expect(retificar(somentePis)).rejects.toMatchObject({code:'SN_DAS_ENVIO_EM_ANDAMENTO'});
  expect(await lerGuia(guideId)).toEqual(antiga);
  await db.guide.update({where:{id:guideId},data:{emailStatus:'SENT',emailSentAt:new Date()}});
  await db.envioGuia.updateMany({where:{guideId},data:{status:'entregue'}});
  const r=await criar();
  expect(r.warnings).toContainEqual(expect.objectContaining({code:'LP_DARF_ENVIADO_SUBSTITUIDO',guideId}));
  expect((await lerGuia(guideId)).status).toBe('PENDING');
 });
 test('LP68 empate suspende envio sem sobrescrever versão, impede emissão, aceita sucessão provada',async()=>{
  const {guideId}=await criar();
  await recuperarDarf(guideId);
  const antiga=await lerGuia(guideId), prov=await entradasLp(guideId), circular=await circularLp();
  const r=await retificar(somentePis,'RET004','RET003','01/09/2026');
  expect(r.warnings[0]).toMatchObject({code:'LP_ORDEM_DECLARACAO_INDEFINIDA',message:'Não foi possível identificar a declaração vigente.'});
  const suspensa=await lerGuia(guideId);
  expect(suspensa.extracted.declaracaoLp).toEqual(antiga.extracted.declaracaoLp);
  expect(await entradasLp(guideId)).toEqual(prov);
  expect(await circularLp()).toEqual(circular);
  await expect(getGuidePdfBuffer(antiga)).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId}))).rejects.toMatchObject({code:'LP_ORDEM_DECLARACAO_INDEFINIDA'});
  expect(emitirDarfDctfweb).toHaveBeenCalledTimes(1);
  const conf=await retificar(somentePis,'RET005','RET004','04/09/2026');
  expect(conf.warnings).toEqual([]);
  expect((await lerGuia(guideId)).extracted.ordemDeclaracaoLpPendente).toBeUndefined();
 });
 test('LP68 bloqueia o hash antigo, limpa links, conserva pagamento e recupera novo DARF',async()=>{
  const {guideId}=await criar();
  const pdfBuffer=await recuperarDarf(guideId);
  const pago={paymentStatus:'PAID',paymentStatusSource:'MANUAL',paymentConfirmedAt:new Date()};
  const antiga=await db.guide.update({where:{id:guideId},data:{...pago,storageKey:'sintetico',liberadaCliente:true,liberadaEm:new Date()}});
  const r=await retificar(somentePis);
  expect(r.warnings).toContainEqual(expect.objectContaining({code:'LP_DIFERENCA_PAGAMENTO'}));
  expect(await lerGuia(guideId)).toMatchObject({...pago,hash:null,pdfBytes:null,storageKey:null,liberadaCliente:false});
  await expect(getGuidePdfBuffer(antiga)).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  await expect(conferirEnvioDasAntesEfeito(antiga,db)).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  emitirDarfDctfweb.mockResolvedValueOnce({cnpj:p.cnpj,competencia,pdfBuffer,valor:409,numeroDocumento:'123456',composicao:{itens:[]}});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId}))).rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  await expect(recuperarDarf(guideId,'SEGUNDA VIA')).rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  const novo=await recuperarDarf(guideId,'NOVO');
  expect(await getGuidePdfBuffer(await lerGuia(guideId))).toEqual(novo);
  const prova=await db.appSetting.findMany({where:{key:{startsWith:'lp_declaracao_historico:'+p.id+':'}}});
  expect(prova).toHaveLength(1);
  expect(prova[0].value.documentoAnterior.pdfBase64).toBe(pdfBuffer.toString('base64'));
  await criar();
  expect(prova[0].value.documentoAnterior.pagamento).toMatchObject({...pago,paymentConfirmedAt:pago.paymentConfirmedAt.toISOString()});
  expect(await lerGuia(guideId)).toMatchObject({paymentStatus:'OPEN',paymentConfirmedAt:null,paymentStatusSource:null,status:'PROCESSED'});
  const historico=await db.appSetting.findMany({where:{key:{startsWith:'lp_pagamento_historico:'+guideId+':'}}});
  expect(historico).toHaveLength(1);
  expect(historico[0].value.pagamento).toMatchObject({...pago,paymentConfirmedAt:pago.paymentConfirmedAt.toISOString()});
 });
 test('LP68 falha da Circular após emissão reverte histórico, DARF e provisão',async()=>{
  const {guideId}=await criar();
  const bytes=await recuperarDarf(guideId), antiga=await lerGuia(guideId), antes=await entradasLp(guideId), circular=await circularLp();
  const falhar=jest.spyOn(circularService,'gravarAcrescimoCircular').mockRejectedValueOnce(Error('falha intermediária'));
  try { await expect(retificar(somentePis)).rejects.toThrow('falha intermediária'); }
  finally { falhar.mockRestore(); }
  expect(await lerGuia(guideId)).toEqual(antiga);
  expect(await getGuidePdfBuffer(antiga)).toEqual(bytes);
  expect(await entradasLp(guideId)).toEqual(antes);
  expect(await circularLp()).toEqual(circular);
  expect(await db.appSetting.count({where:{key:{startsWith:'lp_declaracao_historico:'+p.id+':'}}})).toBe(0);
 });
 test('LP68 exclusão conserva números e digest reconstruído para bloquear DARF superado',async()=>{
  const {guideId}=await criar();
  const bytes=await recuperarDarf(guideId);
  expect((await cancelarDarf(guideId)).status).toBe(200);
  const r=await retificar(somentePis);
  await expect(recuperarDarf(r.guideId,'SEGUNDA VIA')).rejects.toMatchObject({code:'LP_DARF_DOCUMENTO_INVALIDO'});
  expect((await lerGuia(r.guideId)).extracted.darfsSuperadosLp).toContain(require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
 });
 test('LP68 DARF superado sem hash, cabeçalho divergente e aviso ao contador na captura',async()=>{
  const {guideId}=await criar();
  const bytes=await recuperarDarf(guideId);
  await db.guide.update({where:{id:guideId},data:{emailStatus:'SENT',emailSentAt:new Date(),hash:null}});
  await prepararRetificacao(somentePis);
  const dados=await conferirDeclaracaoLp(e,{cnpj:p.cnpj,competencia});
  consultarDeclaracaoCompletaLp.mockResolvedValueOnce({...dados,evidencia:e});
  emitirDarfDctfweb.mockResolvedValueOnce({cnpj:p.cnpj,competencia,pdfBuffer:await pdfDarf('CNPJ 11111111111111','654321'),numeroDocumento:'654321'});
  const r=await executar(()=>capturarLpDaCompetencia({portalClientId:p.id,competencia}));
  expect(r.warnings.map(w=>w.code)).toEqual(['LP_DARF_ENVIADO_SUBSTITUIDO','LP_DARF_DOCUMENTO_INVALIDO']);
  const g=await lerGuia(guideId);
  expect(g).toMatchObject({status:'PENDING',hash:null,pdfBytes:null});
  expect(g.extracted.darfsSuperadosLp).toContain(require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
 });
 test.each([
  ['sem número no PDF', '', '123456'],
  ['sem número no envelope nem no PDF', '', null],
  ['com número no PDF e sem número no envelope', 'Número do Documento 123456', null],
  ['com número divergente', 'Número do Documento 654321', '123456'],
  ['com cabeçalhos contraditórios', 'Número do Documento 123456\nNúmero do Documento 654321', '123456'],
  ['com número malformado', 'Número do Documento ------', '------'],
 ])('LP68R recusa DARF %s sem disponibilizar o PDF',async(_,cabecalho,numeroDocumento)=>{
  const {guideId}=await criar(), original=await lerGuia(guideId);
  const pdfBuffer=await pdf(['CNPJ',p.cnpj,'Período de Apuração','08/2026',cabecalho].join('\n'));
  emitirDarfDctfweb.mockResolvedValueOnce({cnpj:p.cnpj,competencia,pdfBuffer,numeroDocumento});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId}))).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  expect(await lerGuia(guideId)).toEqual(original);
 });
 test.each(['direta','suspensão','exclusão'])('LP68R entrega externa vigente origina aviso de DARF superado após %s',async(caso)=>{
  const {guideId}=await criar();
  await recuperarDarf(guideId);
  const {criarEntregaExternaGuia,revisaoEntrega}=require('../../../guides/EntregaExternaGuiaService.js');
  const guia=await lerGuia(guideId);
  const entrega=await criarEntregaExternaGuia({db}).registrar(p.id,guideId,u,{
    idempotencyKey:randomUUID(),confirmado:true,dataEntrega:'2026-09-02',meio:'PESSOAL',revisaoDocumento:revisaoEntrega(guia),
  });
  expect(entrega.entregaExterna.arquivoHash).toBe(guia.hash);
  if (caso==='suspensão') await retificar(somentePis,'RET004','RET003','01/09/2026');
  if (caso==='exclusão') expect((await cancelarDarf(guideId)).status).toBe(200);
  const r=await retificar(somentePis,'RET005','RET004','04/09/2026');
  expect(r.warnings).toContainEqual(expect.objectContaining({code:'LP_DARF_ENVIADO_SUBSTITUIDO',guideId:r.guideId}));
 });
 test.each([true,false])('LP68R êxito seguido de falha no mesmo registro, digest correspondente %s',async(confere)=>{
  const {guideId}=await criar();
  await recuperarDarf(guideId);
  const guia=await lerGuia(guideId);
  const envio=await db.envioGuia.create({data:{guideId,canal:'WHATSAPP',status:'falhou'}});
  await db.envioGuiaTentativa.create({data:{envioGuiaId:envio.id,status:'entregue',arquivoSha256:confere?guia.hash:'f'.repeat(64)}});
  const falha=await db.envioGuiaTentativa.create({data:{envioGuiaId:envio.id,status:'falhou',arquivoSha256:guia.hash}});
  await db.envioGuia.update({where:{id:envio.id},data:{tentativaAtualId:falha.id}});
  const r=await retificar(somentePis);
  expect(r.warnings.some(w=>w.code==='LP_DARF_ENVIADO_SUBSTITUIDO')).toBe(confere);
 });
 test('LP59-01/03 principal individual antes DARF e preparação sem download',async()=>{
  const r=await criar(),g=await db.guide.findUnique({where:{id:r.guideId}});
  expect(g).toMatchObject({status:'PENDING',emailStatus:null,pdfBytes:null,paymentStatus:'OPEN'});
  expect(await db.accountingEntry.count({where:{sourceGuideId:g.id}})).toBe(4);
  await expect(getGuidePdfBuffer({...g,pdfBytes:Buffer.from(e.pdfBase64,'base64')})).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
 });
 test('LP59-02 ausência de prova, digest ou identidade divergente não grava',async()=>{
  for(const evidencia of [{},{...e,sha256:'bad'}]) await expect(executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia,evidencia}))).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  await expect(executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia:'2026-07',evidencia:e}))).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  expect(await db.guide.count({where:{portalClientId:p.id}})).toBe(0);
 });
 test('LP59-04/05/08 recuperar DARF conserva principal, ids e pagamento',async()=>{
  const r=await criar(),before=await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}});
  emitirDarfDctfweb.mockResolvedValue(await darfComItens([['8109','PIS'],['2172','COFINS'],['2372','CSLL'],['2089','IRPJ']].map(([codigo,denominacao])=>({codigo,denominacao,principal:100,juros:10,multa:0}))));
  await executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId:r.guideId}));
  expect(await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}})).toEqual(before);
  const g=await db.guide.findUnique({where:{id:r.guideId}});expect(g.status).toBe('PROCESSED');expect(Number(g.valorOriginal)).toBe(400);expect(Number(g.valor)).toBe(440);expect(g.paymentStatus).toBe('OPEN');expect(g.hash).toHaveLength(64);
 });
 test('LP59-06 fechado salva prova e avisa sem lançamentos',async()=>{
  await db.companyMonthlyCircular.create({data:{portalClientId:p.id,competencia,fechadoContabilEm:new Date()}});
  const r=await criar();expect(r.warnings).toEqual([expect.objectContaining({code:'MES_FECHADO',companyId:p.id,competencia})]);expect(await db.accountingEntry.count({where:{portalClientId:p.id}})).toBe(0);
 });
 test('LP59-07 revogação depois rede conserva preparação e provisões',async()=>{
  const r=await criar(),before=await db.guide.findUnique({where:{id:r.guideId}});
  emitirDarfDctfweb.mockImplementation(async()=>{await db.user.update({where:{id:u.id},data:{status:'inactive'}});await db.companyFirmAccess.updateMany({where:{companyId:p.id},data:{status:'REMOVED'}});return {cnpj:p.cnpj,competencia,pdfBuffer:await pdfDarf('SYNTHETIC DARF'),numeroDocumento:'123456'};});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId:r.guideId}))).rejects.toMatchObject({code:'forbidden'});
  expect(await db.guide.findUnique({where:{id:r.guideId}})).toEqual(before);
 });
 test('LP59-07 CLIENT legítimo e revogado, contato sem usuário e revogado',async()=>{
  const r=await criar();
  const g=await db.guide.update({where:{id:r.guideId},data:{status:'PROCESSED',liberadaCliente:true}});
  const cliente=await db.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',accountType:'CLIENT',role:'cliente',status:'active'}});
  const link=await db.companyClientUser.create({data:{companyId:p.id,userId:cliente.id,status:'ACTIVE',role:'FINANCEIRO'}});
  await comContextoSerpro({userId:cliente.id},()=>db.$transaction(tx=>autorizarEscritaLp(tx,p.id,{guia:g})));
  await db.companyClientUser.update({where:{id:link.id},data:{status:'REMOVED'}});
  await expect(comContextoSerpro({userId:cliente.id},()=>autorizarEscritaLp(db,p.id,{guia:g}))).rejects.toMatchObject({code:'forbidden'});
  const contato=await db.contatoWhatsapp.create({data:{portalClientId:p.id,nome:'SYNTHETIC',telefoneE164:'+5511999999999',ativo:true,optInEm:new Date()}});
  await comContextoSerpro({userId:null},()=>db.$transaction(tx=>autorizarEscritaLp(tx,p.id,{guia:g,contatoId:contato.id})));
  await db.contatoWhatsapp.update({where:{id:contato.id},data:{ativo:false}});
  await expect(comContextoSerpro({userId:null},()=>autorizarEscritaLp(db,p.id,{guia:g,contatoId:contato.id}))).rejects.toMatchObject({code:'forbidden'});
 });
 test('LP59-07 alteração concorrente durante consulta impede aplicar DARF desatualizado',async()=>{
  const r=await criar();let winner;
  emitirDarfDctfweb.mockImplementation(async()=>{winner=await db.guide.update({where:{id:r.guideId},data:{reviewedAt:new Date()}});return {cnpj:p.cnpj,competencia,pdfBuffer:await pdfDarf('DARF SYNTHETIC'),numeroDocumento:'123456'};});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId:r.guideId}))).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  expect(await db.guide.findUnique({where:{id:r.guideId}})).toEqual(winner);
 });
 test('LP59-01 mistos preservam sete débitos mas só quatro provisões, inclusive replay',async()=>{
  const texto=(await (await import('pdf-parse')).default(Buffer.from(e.pdfBase64,'base64'))).text;
  const extras=['1099|CP SEGURADOS','3208|IRRF','1138|CONTRIB PREVIDENCIÁRIA EMPRESA'].map(x=>{const[c,t]=x.split('|');return `\nCódigo da Receita\n${c}\nDescrição\n${t}\nDébito Apurado\n30,00\nSaldo a Pagar\n30,00`;}).join('');
  e=evidenciaDeclaracaoLp(await pdf(texto+extras));const r=await criar();
  const before=await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}});
  expect(before.map(x=>x.eventType).sort()).toEqual(['DARF_COFINS','DARF_CSLL','DARF_IRPJ','DARF_PIS']);
  expect(before.every(x=>x.lines.every(l=>Number(l.valor)===100))).toBe(true);
  expect((await db.guide.findUnique({where:{id:r.guideId}})).extracted.composicao).toHaveLength(7);
  await criar();expect(await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}})).toEqual(before);
 });
 test('LP60 soma débitos repetidos, corrige um centavo e conserva principal no DARF parcial e replay', async () => {
  const texto = (await (await import('pdf-parse')).default(Buffer.from(e.pdfBase64,'base64'))).text;
  const declarar = async valor => {
    // Uma alteração de valor requer prova de nova declaração, não o mesmo recibo com débitos conflitantes.
    const versao = valor === '40,00' ? texto : texto.replace('SYNTHETIC123','RET002\nNúmero do Recibo da Declaração Retificada\nSYNTHETIC123').replace('01/09/2026','02/09/2026');
    e = evidenciaDeclaracaoLp(await pdf(versao + '\nCódigo da Receita\n8109-02\nDescrição\nPIS\nDébito Apurado\n' + valor + '\nSaldo a Pagar\n1,00'));
    return criar();
  };
  const {guideId} = await declarar('40,00');
  const entries = () => db.accountingEntry.findMany({where:{sourceGuideId:guideId},include:{lines:true},orderBy:{id:'asc'}});
  const where = {portalClientId_competencia:{portalClientId:p.id,competencia}};
  const circular = async () => (await db.companyMonthlyCircular.findUnique({where})).acrescimos;
  const pis = linhas => linhas.find(l=>l.eventType==='DARF_PIS');
  const antes = await entries();
  expect(antes).toHaveLength(4);
  expect(pis(antes).lines.map(l=>Number(l.valor))).toEqual([140,140]);
  expect((await circular()).PIS.principal).toBe(140);
  await declarar('40,01');
  const depois = await entries();
  expect(pis(depois).id).toBe(pis(antes).id);
  expect(pis(depois).lines.map(l=>Number(l.valor))).toEqual([140.01,140.01]);
  emitirDarfDctfweb.mockResolvedValue(await darfComItens([
    {codigo:'8109',denominacao:'PIS',principal:20,juros:1.01,multa:0.1},{codigo:'8109',denominacao:'PIS',principal:30,juros:2.02,multa:0.2},
  ]));
  await executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId}));
  const correto = await circular();
  expect(Object.keys(correto).sort()).toEqual(['COFINS','CSLL','IRPJ','PIS']);
  expect(correto.PIS).toEqual({principal:140.01,juros:3.03,multa:0.3});
  expect(correto.COFINS.principal).toBe(100);
  const parcial = {...correto,PIS:{...correto.PIS,principal:40.01}};
  await db.companyMonthlyCircular.update({where,data:{acrescimos:parcial,fechadoContabilEm:new Date()}});
  expect((await criar()).warnings[0].code).toBe('MES_FECHADO');
  expect(await circular()).toEqual(parcial);
  await db.companyMonthlyCircular.update({where,data:{fechadoContabilEm:null}});
  await criar();
  await criar();
  expect(await circular()).toEqual(correto);
  expect(await entries()).toEqual(depois);
  expect(emitirDarfDctfweb).toHaveBeenCalledTimes(1);
 });
 test('INSS60 leitura operacional e histórica só libera PDF do contribuinte e período corretos', async () => {
  const bytes = await pdf('CNPJ: '+p.cnpj+'\nPeriodo de Apuracao: 08/2026');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const sourceFileId = 'serpro:dctfweb:'+p.cnpj+':'+competencia;
  const g = await db.guide.create({data:{sourceFileId,portalClientId:p.id,cnpj:p.cnpj,competencia,source:'SERPRO',tipo:'INSS',status:'PROCESSED',pdfBytes:bytes,hash}});
  expect(await getGuidePdfBuffer(g)).toEqual(bytes);
  for (const texto of ['CNPJ: '+p.cnpj+'\nPeriodo de Apuracao: 07/2026', 'CNPJ: 11111111000191\nPeriodo de Apuracao: 08/2026']) {
    const pdfBytes = await pdf(texto);
    const adulterada = {...g,pdfBytes,hash:createHash('sha256').update(pdfBytes).digest('hex')};
    await expect(getGuidePdfBuffer(adulterada)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
    expect(await getGuidePdfBuffer({...adulterada,source:'UPLOAD'})).toEqual(pdfBytes);
  }
  const cancelada = await db.guide.update({where:{id:g.id},data:{status:'CANCELLED',extracted:{cancelamentoGuia:{
    autorId:u.id,canceladaEm:new Date().toISOString(),statusOriginal:'PROCESSED',hashOriginal:hash,sourceFileIdOriginal:sourceFileId,
  }}}});
  await expect(getGuidePdfBuffer(cancelada)).rejects.toMatchObject({code:'GUIA_CANCELADA'});
  expect(await getGuidePdfBuffer(cancelada,{autorId:u.id,historico:true})).toEqual(bytes);
 });
 test('INSS60 liberação, lista do portal e conferência final de envio exigem documento da empresa',async()=>{
  const pdfBytes = await pdf('CNPJ: '+p.cnpj+'\nPeriodo de Apuracao: 08/2026');
  const hash = createHash('sha256').update(pdfBytes).digest('hex');
  const sourceFileId = 'serpro:dctfweb:'+p.cnpj+':'+competencia;
  const g = await db.guide.create({data:{sourceFileId,portalClientId:p.id,cnpj:p.cnpj,competencia,source:'SERPRO',tipo:'INSS',
    status:'PROCESSED',pdfBytes,hash,valor:123.45,valorOriginal:112.34,vencimento:new Date('2026-09-20T00:00:00Z'),
    linhaDigitavel:'8'.repeat(48),linhaDigitavelLidaEm:new Date(),extracted:{composicao:[{codigo:'1099',total:123.45}]}}});
  const where = {id:g.id};
  const listar = () => listGuidesByCompany({portalClientId:p.id,apenasLiberadas:true});
  await expect(liberarGuiaCliente({guideId:g.id,userId:u.id})).resolves.toEqual({liberadas:1});
  const valida = await listar();
  expect(valida).toMatchObject({total:1,page:1,limit:25});
  expect(Number(valida.items[0].valorOriginal)).toBe(112.34);
  const dtoValido = toGuideResponse(valida.items[0]);
  expect(dtoValido).toMatchObject({guideId:g.id,valor:123.45,vencimento:'2026-09-20T00:00:00.000Z',
    linhaDigitavel:'8'.repeat(48),extracted:{composicao:[{codigo:'1099',total:123.45}]}});
  await conferirEnvioDasAntesEfeito(g,db);
  const storage = jest.spyOn(GuideStorageService,'create').mockReturnValue({downloadBuffer:jest.fn(async()=>pdfBytes)});
  try {
    const externa = {...g,storageKey:'synthetic',pdfBytes:null};
    expect(await getGuidePdfBuffer(externa)).toEqual(pdfBytes);
    await db.portalClient.update({where:{id:p.id},data:{cnpj:(p.cnpj[0]==='1'?'2':'1')+p.cnpj.slice(1)}});
    await expect(getGuidePdfBuffer(externa)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  } finally { storage.mockRestore(); }
  await expect(conferirEnvioDasAntesEfeito(g,db)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  const recusada = await listar();
  expect(recusada).toMatchObject({total:1,page:1,limit:25});
  expect(recusada.items[0]).toMatchObject({id:g.id,valor:null,valorOriginal:null,valorRecalculado:null,
    vencimento:null,cnpj:null,pdfBytes:null,sourceFileId:null});
  const dto = toGuideResponse(recusada.items[0]);
  expect(dto).toMatchObject({guideId:g.id,companyId:p.id,competencia,tipo:'INSS',status:'PROCESSED',
    liberadaCliente:true,paymentStatus:dtoValido.paymentStatus,versaoPagamento:dtoValido.versaoPagamento,
    valor:null,valorRecalculado:null,vencimento:null,vencida:false,vencimentoEstimado:false,avisoDeRecalculo:null,
    linhaDigitavel:null,linhaDigitavelLidaEm:null,linhaDigitavelValorLidoCentavos:null,extracted:null});
  expect(JSON.stringify(dto)).not.toContain(p.cnpj);
  expect(await db.guide.findUnique({where})).toMatchObject({valor:g.valor,valorOriginal:g.valorOriginal,
    cnpj:g.cnpj,vencimento:g.vencimento,linhaDigitavel:g.linhaDigitavel,liberadaCliente:true});
  await db.guide.update({where,data:{liberadaCliente:false}});
  await expect(liberarGuiaCliente({guideId:g.id,userId:u.id})).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  await expect(liberarGuiasCliente({portalClientId:p.id,competencia,userId:u.id})).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  expect((await db.guide.findUnique({where})).liberadaCliente).toBe(false);
 });
 test('LP59-03 histórico LP cancelado segue autorizado e íntegro',async()=>{
  const r=await criar(),bytes=await pdf('DARF SYNTHETIC HISTORICO');const hash=createHash('sha256').update(bytes).digest('hex');
  const g=await db.guide.update({where:{id:r.guideId},data:{status:'CANCELLED',pdfBytes:bytes,hash,extracted:{cancelamentoGuia:{autorId:u.id,canceladaEm:new Date().toISOString(),statusOriginal:'PROCESSED',hashOriginal:hash,sourceFileIdOriginal:`serpro:dctfweb:lp:${p.cnpj}:${competencia}`}}}});
  await expect(getGuidePdfBuffer(g)).rejects.toBeDefined();
  expect(await getGuidePdfBuffer(g,{autorId:u.id,historico:true})).toEqual(bytes);
 });
 test('LP59-01 declaração sem os quatro tributos não usa fallback DARF_OUTROS',async()=>{
  const texto=(await (await import('pdf-parse')).default(Buffer.from(e.pdfBase64,'base64'))).text;
  const cabecalho=texto.slice(0,texto.indexOf('Código da Receita'));
  e=evidenciaDeclaracaoLp(await pdf(cabecalho+'Código da Receita\n3208\nDescrição\nIRRF\nDébito Apurado\n100,00\nSaldo a Pagar\n100,00'));
  const r=await criar();expect(r.guideId).toBeTruthy();expect(await db.accountingEntry.count({where:{sourceGuideId:r.guideId}})).toBe(0);
  expect((await db.guide.findUnique({where:{id:r.guideId}})).extracted.composicao[0].tributo).toBe('IRRF');
 });
});

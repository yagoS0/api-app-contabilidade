import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const src = path => readFileSync(resolve(__dirname, '../../../../../../../', path), 'utf8');
const fiscal = src('apps/api/src/application/fiscal/serpro/SerproPgdasDeclaracaoService.js');
test('missing declaration refuses capture before custody effects', async () => {
 const section = fiscal.slice(fiscal.indexOf('async function ensureDasGuideRecord('), fiscal.indexOf('function parseSerproDados('));
 const guide = {id:'g', pdfBytes:Buffer.from('synthetic')};
 const capture = jest.fn(async()=>({guide:{guideId:'g'}}));
 const custody = jest.fn(async()=>{throw Object.assign(Error('missing declaration'),{code:'SN_DAS_CUSTODIA_PENDENTE'});});
 const db={guide:{findFirst:async()=>null,findUnique:async()=>guide}};
 const run=new Function('prisma','contextoSerproAtual','registrarCustodiaDasPgdas','capturePgdasGuideForCompany','SERPRO_PGDASD_SERVICE_NORMAL','markGuidePaidBySerpro','markGuideOpenBySerpro',section+';return ensureDasGuideRecord;')(db,()=>({}),custody,capture,'GERARDAS12',jest.fn(),jest.fn());
 await expect(run({portalClientId:'p',competencia:'2026-10'})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
 expect(capture).not.toHaveBeenCalled();
});
test('incomplete synchronization never captures or releases unrelated guide', async()=>{
 const source=src('apps/api/src/application/notas/apuracao/v2/FechamentoService.js');
 const body=source.slice(source.indexOf('async function sincronizarExtratoEGuia('),source.indexOf('export async function transmitirFechamento('))
 .replace('const { syncPgdasByCompetencia } = await import("../../../fiscal/serpro/SerproPgdasDeclaracaoService.js");','')
 .replace('const { capturePgdasGuideForCompany } = await import("../../../fiscal/serpro/CaptureSerproGuidesService.js");','');
 const capture=jest.fn(), update=jest.fn();
 const db={guide:{findFirst:jest.fn(async()=>({id:'unrelated',status:'PROCESSED'})),update}};
 const sync=async()=>({circular:{serproSyncStatus:'INCOMPLETE'}});
 const run=new Function('prisma','contextoSerproAtual','syncPgdasByCompetencia','capturePgdasGuideForCompany','consultarDisponibilidadePgdas',body+';return sincronizarExtratoEGuia;')(db,()=>({}),sync,capture,async()=>({extrato:false}));
 const result=await run({portalClientId:'p',competencia:'2026-10',liberarReenvio:true});
 expect(capture).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled(); expect(result.guia.skipped).toBe(true);
});
test.each(['GERARDAS12','GERARDASCOBRANCA17'])('%s HTTP202 keeps durable uncertain reservation',async service=>{
 const source=src('apps/api/src/application/fiscal/serpro/SerproHttpClient.js').replace(/^import .*;\r?\n/gm,'').replace('export class ','class ');
 const guard=src('apps/api/src/application/fiscal/serpro/SerproCallGuard.js');
 const concludeBody=guard.slice(guard.indexOf('export async function concluirChamada('), guard.indexOf('export async function reservaDocumentoDas(')).replace('export async','async');
 const ledger={status:'reservada'};
 const db={serproChamada:{updateMany:async({data})=>{Object.assign(ledger,data);return {count:1};}}};
 const conclude=new Function('prisma',concludeBody+';return concluirChamada;')(db);
 const request=jest.fn(async()=>({status:202,data:{status:202},headers:{}}));
 const names=['axios','statusHttpPgdas','prepararTransporteComandoFs12','custodiarRespostaComandoFs12','conferirContextoCicloFiscal','conferirContribuinteCicloFiscal','mapSerproError','SerproAuthService','getResolvedSerproCredentials','autorizarChamada','autorizarDespacho','concluirChamada','lerResposta','guardarResposta','execucaoDasAutomaticaAtual','SERPRO_PAGTOWEB_SYSTEM','SERPRO_PAGTOWEB_SERVICE_COMPROVANTE','jsonPagamento'];
 const Client=new Function(...names,source+';return SerproHttpClient;')({request},Number,()=>null,async()=>{},async()=>{},async()=>{},x=>x,class{},async()=>({baseUrl:'https://synthetic.invalid'}),async()=>({id:'r',inicio:Date.now()}),async()=>{},conclude,async()=>null,async()=>{},()=>null,'PAGTOWEB','COMPARRECADACAO72',JSON.parse);
 const client=new Client({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
 await expect(client.post('/Emitir',{pedidoDados:{idSistema:'PGDASD',idServico:service}})).rejects.toMatchObject({code:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'});
 expect(ledger.status).toBe('incerta'); expect(ledger.httpStatus).toBe(202); expect(request).toHaveBeenCalledTimes(1);
});

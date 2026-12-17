// Fronteira de leitura documental simulada; conteúdo e identidade são cobertos pelo leitor real.
jest.mock('../../../../composition/documentosPgdas.js', () => ({
  ...jest.requireActual('../../../../composition/documentosPgdas.js'),
  consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, {
    declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId },
  }) }));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {
 appSetting: { upsert: jest.fn(async ({create}) => create) },
 portalClient: { findUnique: jest.fn(async () => ({ id: "c", cnpj: "11222333000181" })) },
 companyMonthlyCircular: { findUnique: jest.fn(async () => null), upsert: jest.fn(async () => ({ id: "circ" })), update: jest.fn(async ({data}) => ({id:"circ", ...data})) },
 apuracaoSnapshot: { updateMany: jest.fn(async () => ({ count: 0 })) },
 guide: {
  findFirst: jest.fn(async () => null),
  findUnique: jest.fn(async () => ({ id: 'guia-sintetica', portalClientId: 'c', competencia: '2026-09',
   tipo: 'SIMPLES', source: 'SERPRO', status: 'PROCESSED', parcelamentoId: null, pdfBytes: Buffer.from('%PDF-1') })),
 },
} }));
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { document: "12345678000199" } })) }));
jest.mock("../SerproProcurationService.js", () => ({ SerproProcurationService: jest.fn(() => ({ checkCompanyProcuration: jest.fn(async () => ({status:"ATIVA",systems:["00146"]})) })) }));
jest.mock("../SerproHttpClient.js", () => ({ SerproHttpClient: jest.fn(() => ({ post: jest.fn(async (_route, body) => ({ dados: JSON.stringify(body.pedidoDados.idServico === "CONSDECLARACAO13" ? { indiceDas:{numeroDas:"1",dasPago:true} } : {numeroDeclaracao:"123",declaracao:{pdf:"JVBERi0x"},recibo:{pdf:"JVBERi0x"}}) })) })) }));
jest.mock("../../../guides/GuideStorageService.js", () => ({ GuideStorageService: { create: () => ({ upload: jest.fn(async ({key}) => ({key,url:key})) }) } }));
jest.mock("pdf-parse", () => jest.fn(async () => ({text:"Receita Bruta Informada: R$ 0,00"})));
jest.mock("../../../accounting/AccountingEntryGeneratorService.js", () => ({ generateEntriesFromCircular: jest.fn(), FONTE_VALOR_EXTRATO:"EXTRATO" }));
jest.mock("../../../accounting/semFaturamento.js", () => ({ marcarSemFaturamento: jest.fn() }));
jest.mock("../CaptureSerproGuidesService.js", () => ({ capturePgdasGuideForCompany: jest.fn(async () => ({ guide: { guideId: 'guia-sintetica' } })) }));
jest.mock("../../../guides/GuidePaymentStatusService.js", () => ({ markGuideOpenBySerpro: jest.fn(), markGuidePaidBySerpro: jest.fn() }));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { syncPgdasByCompetencia } from "../SerproPgdasDeclaracaoService.js";
import { SerproProcurationService } from "../SerproProcurationService.js";
import { SerproHttpClient } from "../SerproHttpClient.js";
import { generateEntriesFromCircular } from "../../../accounting/AccountingEntryGeneratorService.js";
import { marcarSemFaturamento } from "../../../accounting/semFaturamento.js";
import { capturePgdasGuideForCompany } from "../CaptureSerproGuidesService.js";
import { markGuidePaidBySerpro } from "../../../guides/GuidePaymentStatusService.js";
import pdfParse from 'pdf-parse';
// clearAllMocks preserva filas Once que um throw anterior pode não consumir.
// Restaurar os defaults após reset também isola os casos de cache/mês fechado.
const mocksComDefaults = [
 ...Object.values(prisma).flatMap(modelo => Object.values(modelo)),
 SerproProcurationService, SerproHttpClient, generateEntriesFromCircular,
 marcarSemFaturamento, capturePgdasGuideForCompany, markGuidePaidBySerpro, pdfParse,
].map(mock => [mock, mock.getMockImplementation()]);
beforeEach(() => {
 jest.clearAllMocks();
 for (const [mock, implementacao] of mocksComDefaults) {
  mock.mockReset();
  if (implementacao) mock.mockImplementation(implementacao);
 }
});



import { parseDasIndexResponse } from '../SerproPgdasDeclaracaoService.js';
const empresa='11222333000181',pa='2026-09';
const indice=(numeroDeclaracao='A')=>({numeroDeclaracao,indiceDas:{numeroDas:'DAS-A',dasPago:true}});

import { createHash } from 'node:crypto';
import { referenciaDeclaratoriaDas, disponibilidadeEnvioDas, revisaoConferenciaDas } from '../../../../modules/fiscal/domain/disponibilidadeEnvioDas.js';
test.each(['INCOMPLETE','NOT_FOUND'])('consulta %s sem identidade preserva divergência C e confirmação A anteriores',async mode=>{
 const confirmed='2026-11-14T10:00:00.000Z';
 let persisted={id:'circ',portalClientId:'c',competencia:pa,pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'file-A',pgdasReciboFileId:'receipt-A',serproSyncStatus:'SUCCESS',serproLastSyncAt:new Date(confirmed),updatedAt:new Date(confirmed),metadata:{declaracaoConfirmadaEm:confirmed},dasTotal:100,receitaBruta:1000};
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...persisted,metadata:{...persisted.metadata}}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({where,data})=>{
  if(where.updatedAt&&Number(where.updatedAt)!==Number(persisted.updatedAt))throw Object.assign(Error('CAS conflict'),{code:'P2025'});
  persisted={...persisted,...data,updatedAt:new Date(Number(persisted.updatedAt)+1)};return {...persisted};
 });
 prisma.companyMonthlyCircular.updateMany=jest.fn(async()=>({count:0}));
 prisma.guide.findMany=jest.fn(async()=>[]);
 const snapshot={portalClientId:'c',competencia:pa,estado:'transmitida',numeroDeclaracao:'B',transmitidoEm:'2026-11-14T11:00:00.000Z'};
 const bytes=Buffer.from('%PDF-sintetico');
 const guide={portalClientId:'c',competencia:pa,tipo:'SIMPLES',source:'MANUAL',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex'),valor:100,vencimento:'2026-11-20'};
 guide.extracted={conferenciaManualDas:{autorId:'contador-sintetico',conferidaEm:'2026-11-14T12:00:00.000Z',numeroDeclaracao:'B',revisao:revisaoConferenciaDas(guide)}};
 for(const response of [{dados:JSON.stringify({numeroDeclaracao:'C'})},mode==='NOT_FOUND'?{mensagens:[{texto:'não há declaração transmitida para o período informado'}]}:{dados:JSON.stringify({})}]){
  SerproHttpClient.mockImplementation(()=>({post:async(_route,body)=>body.pedidoDados.idServico==='CONSDECLARACAO13'?{dados:JSON.stringify(indice('C'))}:response}));
  const result=await syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true,somenteDocumentos:true});
  expect(result.circular.pgdasNumeroDeclaracao).toBe('A');
  expect(persisted).toMatchObject({pgdasDeclaracaoFileId:'file-A',pgdasReciboFileId:'receipt-A',metadata:{declaracaoConfirmadaEm:confirmed,declaracaoPendente:'C'}});
  expect(referenciaDeclaratoriaDas({snapshot,circular:persisted})).toBe('B');
  expect(disponibilidadeEnvioDas(guide,{snapshot,circular:persisted})).toMatchObject({estado:'ATUALIZAR_DAS',motivo:'PGDAS_VERSAO_DIVERGENTE'});
 }
 expect(persisted.serproSyncStatus).toBe(mode);
 expect(markGuidePaidBySerpro).not.toHaveBeenCalled();expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
});

test.each([false,true])('009 divergencia B parcial preservada no fluxo financeiro/documental %s',async somenteDocumentos=>{
 const stamp=new Date('2026-12-01');let saved={id:'circ',portalClientId:'c',competencia:pa,pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'A-file',pgdasReciboFileId:'A-rec',serproSyncStatus:'SUCCESS',serproLastSyncAt:stamp,updatedAt:stamp,metadata:{declaracaoConfirmadaEm:stamp.toISOString()},dasTotal:100,receitaBruta:1000};
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...saved}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({data})=>saved={...saved,...data});
 prisma.companyMonthlyCircular.updateMany=jest.fn(async({data})=>{saved={...saved,...data};return {count:1};});
 SerproHttpClient.mockImplementation(()=>({post:async()=>({dados:JSON.stringify({numeroDeclaracao:'B'})})}));
 const execute=syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true,somenteDocumentos});
 if(somenteDocumentos)await execute;else await expect(execute).rejects.toMatchObject({code:'DAS_PAGAMENTO_INDISPONIVEL'});
 expect(saved).toMatchObject({pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'A-file',dasTotal:100,metadata:{declaracaoConfirmadaEm:stamp.toISOString(),declaracaoPendente:'B'}});
 const bytes=Buffer.from('%PDF');const guide={portalClientId:'c',competencia:pa,tipo:'SIMPLES',source:'SERPRO',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex')};guide.extracted={custodiaDas:{numeroDeclaracao:'A',portalClientId:'c',competencia:pa,hash:guide.hash}};
 expect(disponibilidadeEnvioDas(guide,{circular:saved}).estado).toBe('ATUALIZAR_DAS');
});

function circularFinanceira009() {
 const stamp=new Date('2026-12-01T00:00:00Z');
 let saved={id:'circ',portalClientId:'c',competencia:pa,pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'A-file',pgdasReciboFileId:'A-rec',serproSyncStatus:'SUCCESS',serproLastSyncAt:stamp,updatedAt:stamp,metadata:{declaracaoConfirmadaEm:stamp.toISOString()},dasTotal:100,receitaBruta:1000};
 const matches=where=>!where.updatedAt||Number(where.updatedAt)===Number(saved.updatedAt);
 const write=data=>{saved={...saved,...data,updatedAt:new Date(Number(saved.updatedAt)+1)};return {...saved};};
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...saved,metadata:{...saved.metadata}}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({where,data})=>{if(!matches(where))throw Object.assign(Error('CAS conflict'),{code:'P2025'});return write(data);});
 prisma.companyMonthlyCircular.updateMany=jest.fn(async({where,data})=>{if(!matches(where)||where.pgdasNumeroDeclaracao!==saved.pgdasNumeroDeclaracao||where.pgdasDeclaracaoFileId!==saved.pgdasDeclaracaoFileId)return {count:0};write(data);return {count:1};});
 return {get:()=>saved,write};
}
function semEfeitosFinanceiros009(){
 expect(generateEntriesFromCircular).not.toHaveBeenCalled();
 expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
 expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
 expect(marcarSemFaturamento).not.toHaveBeenCalled();
}
test('009 PDF B com índice de A mantém A financeira e B pendente',async()=>{
 const state=circularFinanceira009();
 pdfParse.mockResolvedValue({text:'Receita Bruta Informada: R$ 1.000,00\nImposto Apurado: R$ 100,00'});
 SerproHttpClient.mockImplementation(()=>({post:async(_route,body)=>({dados:JSON.stringify(body.pedidoDados.idServico==='CONSDECLARACAO13'?indice('A'):{numeroDeclaracao:'B',declaracao:{pdf:'JVBERi0x'},recibo:{pdf:'JVBERi0x'}})})}));
 await expect(syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true})).rejects.toMatchObject({code:'DAS_PAGAMENTO_INDISPONIVEL'});
 expect(state.get()).toMatchObject({pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'A-file',pgdasReciboFileId:'A-rec',dasTotal:100,receitaBruta:1000,metadata:{declaracaoPendente:'B'}});
 semEfeitosFinanceiros009();
});
test('009 erro posterior sem identidade conserva divergência B já observada',async()=>{
 const state=circularFinanceira009();
 SerproHttpClient.mockImplementation(()=>({post:async()=>({dados:JSON.stringify({numeroDeclaracao:'B'})})}));
 await expect(syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true})).rejects.toMatchObject({code:'DAS_PAGAMENTO_INDISPONIVEL'});
 SerproHttpClient.mockImplementation(()=>({post:async()=>{throw Object.assign(Error('synthetic network'),{code:'ETIMEDOUT'});}}));
 await expect(syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true})).rejects.toMatchObject({code:'ETIMEDOUT'});
 expect(state.get()).toMatchObject({pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'A-file',dasTotal:100,metadata:{declaracaoPendente:'B'}});
 semEfeitosFinanceiros009();
});
test('009 erro de B não sobrescreve confirmação C concorrente nem sua pendência D',async()=>{
 const state=circularFinanceira009();
 SerproHttpClient.mockImplementation(()=>({post:async(_route,body)=>{
  if(body.pedidoDados.idServico==='CONSDECLARACAO13')return {dados:JSON.stringify(indice('A'))};
  state.write({pgdasNumeroDeclaracao:'C',pgdasDeclaracaoFileId:'C-file',pgdasReciboFileId:'C-rec',dasTotal:300,serproSyncStatus:'SUCCESS',metadata:{declaracaoConfirmadaEm:'2026-12-02T00:00:00Z',declaracaoPendente:'D'}});
  return {dados:JSON.stringify({numeroDeclaracao:'B'})};
 }}));
 await expect(syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true})).rejects.toMatchObject({code:'DAS_PAGAMENTO_INDISPONIVEL'});
 expect(state.get()).toMatchObject({pgdasNumeroDeclaracao:'C',pgdasDeclaracaoFileId:'C-file',pgdasReciboFileId:'C-rec',dasTotal:300,serproSyncStatus:'SUCCESS',metadata:{declaracaoConfirmadaEm:'2026-12-02T00:00:00Z',declaracaoPendente:'D'}});
 expect(prisma.companyMonthlyCircular.updateMany).toHaveBeenCalled();
 semEfeitosFinanceiros009();
});

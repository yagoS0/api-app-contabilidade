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
test.each(['different','missing','ambiguous'])('006 index cannot authorize payment with %s declaration binding', mode=>{
 const dados=mode==='different'?indice('A'):mode==='missing'?{indiceDas:indice().indiceDas}:[indice('B'),indice('B')];
 expect(parseDasIndexResponse({dados:JSON.stringify(dados)},{numeroDeclaracao:'B',cnpj:empresa,competencia:pa})).toBeNull();
});
test('006 exact index association is selected independently of array order',()=>{
 const r=parseDasIndexResponse({dados:JSON.stringify([indice('A'),{numeroDeclaracao:'B',indiceDas:{numeroDas:'DAS-B',dasPago:false}}])},{numeroDeclaracao:'B',cnpj:empresa,competencia:pa});
 expect(r).toMatchObject({numeroDeclaracao:'B',numeroDocumento:'DAS-B',dasPago:false});
});
test.each(['SUCCESS','INCOMPLETE','NOT_FOUND'])('006 stale sync cannot overwrite replacement B in %s branch',async mode=>{
 let persisted={id:'circ',portalClientId:'c',competencia:pa,pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'file-A',updatedAt:new Date('2026-11-14T12:00:00.001Z'),metadata:{version:'A'},dasTotal:100};let replacement;
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...persisted}));
 const write=async({where,data})=>{if(where.updatedAt&&new Date(where.updatedAt).getTime()!==new Date(persisted.updatedAt).getTime())throw Object.assign(Error('CAS conflict'),{code:'P2025'});persisted={...persisted,...data,updatedAt:new Date(new Date(persisted.updatedAt).getTime()+1)};return {...persisted};};
 prisma.companyMonthlyCircular.update.mockImplementation(write);
 prisma.companyMonthlyCircular.upsert.mockImplementation(async({update})=>write({where:{},data:update}));
 prisma.companyMonthlyCircular.updateMany=jest.fn(async({where,data})=>{if(where.updatedAt&&new Date(where.updatedAt).getTime()!==new Date(persisted.updatedAt).getTime())return {count:0};if(where.pgdasNumeroDeclaracao&&where.pgdasNumeroDeclaracao!==persisted.pgdasNumeroDeclaracao)return {count:0};persisted={...persisted,...data};return {count:1};});
 SerproHttpClient.mockImplementation(()=>({post:async(_route,body)=>{
  if(body.pedidoDados.idServico==='CONSDECLARACAO13')return {dados:JSON.stringify(indice('A'))};
  persisted={...persisted,pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',dasTotal:200,receitaBruta:2000,metadata:{version:'B'},serproSyncStatus:'SUCCESS',dasPago:false,updatedAt:new Date('2026-11-14T12:00:01.005Z')};replacement={...persisted};
  return mode==='NOT_FOUND'?{mensagens:[{texto:'não há declaração transmitida para o período informado'}]}:{dados:JSON.stringify({numeroDeclaracao:'A',...(mode==='SUCCESS'?{declaracao:{pdf:'JVBERi0x'}}:{})})};
 }}));
 generateEntriesFromCircular.mockResolvedValue({ok:true,generatedEntries:[]});
 await syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true}).catch(()=>{});
 expect(persisted).toEqual(replacement);expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
});

function circularFinanceira(){
 let persisted={id:'circ',portalClientId:'c',competencia:pa,pgdasNumeroDeclaracao:'A',pgdasDeclaracaoFileId:'file-A',pgdasReciboFileId:'receipt-A',updatedAt:new Date('2026-11-14T12:00:00.001Z'),metadata:{},dasTotal:100,receitaBruta:1000,dasPago:true,dasStatus:'PAGO',dasNumeroDocumento:'DAS-A',dasDataEmissao:new Date('2026-10-01T12:00:00Z')};
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({where,data})=>{if(where.updatedAt&&Number(where.updatedAt)!==Number(persisted.updatedAt))throw Object.assign(Error('CAS conflict'),{code:'P2025'});persisted={...persisted,...data,updatedAt:new Date(Number(persisted.updatedAt)+1)};return {...persisted};});
 prisma.companyMonthlyCircular.updateMany=jest.fn(async()=>({count:0}));
 prisma.guide.findMany=jest.fn(async()=>[]);
 return ()=>persisted;
}
test('006 documents A paid to B then C preserve financial origin A without paying new guides',async()=>{
 const current=circularFinanceira();const fields=()=>Object.fromEntries(['dasPago','dasStatus','dasNumeroDocumento','dasDataEmissao'].map(k=>[k,current()[k]]));const financial=fields();
 for(const numeroDeclaracao of ['B','C']){
  SerproHttpClient.mockImplementation(()=>({post:async(_route,body)=>({dados:JSON.stringify(body.pedidoDados.idServico==='CONSDECLARACAO13'?indice(numeroDeclaracao):{numeroDeclaracao,declaracao:{pdf:'JVBERi0x'},recibo:{pdf:'JVBERi0x'}})})}));
  await syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true,somenteDocumentos:true});
  expect(current().pgdasNumeroDeclaracao).toBe(numeroDeclaracao);expect(fields()).toEqual(financial);
  expect(current().metadata.dasFinanceiroPreservado).toEqual({...financial,dasDataEmissao:financial.dasDataEmissao.toISOString(),numeroDeclaracao:'A'});
 }
 expect(markGuidePaidBySerpro).not.toHaveBeenCalled();expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
});
test('006 incomplete B with its bound index cannot inherit financial state A',async()=>{
 const current=circularFinanceira();const before={...current()};
 SerproHttpClient.mockImplementation(()=>({post:async(_route,body)=>({dados:JSON.stringify(body.pedidoDados.idServico==='CONSDECLARACAO13'?indice('B'):{numeroDeclaracao:'B'})})}));
 await expect(syncPgdasByCompetencia({portalClientId:'c',competencia:pa,atualizar:true})).rejects.toMatchObject({code:'PGDAS_DOCUMENTO_INCONCLUSIVO'});
 for(const k of ['pgdasNumeroDeclaracao','pgdasDeclaracaoFileId','dasPago','dasStatus','dasNumeroDocumento','dasDataEmissao'])expect(current()[k]).toEqual(before[k]);
 expect(markGuidePaidBySerpro).not.toHaveBeenCalled();expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
});

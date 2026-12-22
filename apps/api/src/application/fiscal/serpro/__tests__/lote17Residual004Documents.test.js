import {adaptarGuias} from './fixtureCandidatosDas.js';
// Fronteira de leitura documental simulada; conteúdo e identidade são cobertos pelo leitor real.
jest.mock('../../../../composition/documentosPgdas.js', () => ({
  ...jest.requireActual('../../../../composition/documentosPgdas.js'),
  consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, {
    declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId },
  }) }));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {
 appSetting: { findMany: jest.fn(async () => []), upsert: jest.fn(async ({create}) => create) },
 portalClient: { findUnique: jest.fn(async () => ({ id: "c", cnpj: "11222333000181" })) },
 companyMonthlyCircular: { updateMany: jest.fn(async()=>({count:1})), findUnique: jest.fn(async () => null), upsert: jest.fn(async ({create}) => ({...create,updatedAt:new Date()})), update: jest.fn(async ({data}) => ({id:"circ", ...data})) },
 apuracaoSnapshot: { findUnique: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 0 })) },
 guide: {
  findFirst: jest.fn(async () => null),
  findUnique: jest.fn(async () => ({ id: 'guia-sintetica', portalClientId: 'c', competencia: '2026-09',
   tipo: 'SIMPLES', source: 'SERPRO', status: 'PROCESSED', parcelamentoId: null, pdfBytes: Buffer.from('%PDF-1'), updatedAt:new Date('2026-12-16T10:00:00Z'), hash:require('node:crypto').createHash('sha256').update(Buffer.from('%PDF-1')).digest('hex'), extracted:{custodiaDas:{numeroDeclaracao:'123',portalClientId:'c',competencia:'2026-09',hash:require('node:crypto').createHash('sha256').update(Buffer.from('%PDF-1')).digest('hex')}} })),
 },
} }));
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { document: "12345678000199" } })) }));
jest.mock("../SerproProcurationService.js", () => ({ SerproProcurationService: jest.fn(() => ({ checkCompanyProcuration: jest.fn(async () => ({status:"ATIVA",systems:["00146"]})) })) }));
jest.mock("../SerproHttpClient.js", () => ({ SerproHttpClient: jest.fn(() => ({ post: jest.fn(async (_route, body) => ({ dados: JSON.stringify(body.pedidoDados.idServico === "CONSDECLARACAO13" ? { numeroDeclaracao:"123", indiceDas:{numeroDas:"1",dasPago:true} } : {numeroDeclaracao:"123",declaracao:{pdf:"JVBERi0x"},recibo:{pdf:"JVBERi0x"}}) })) })) }));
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
import { markGuidePaidBySerpro, markGuideOpenBySerpro } from "../../../guides/GuidePaymentStatusService.js";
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

import { completarDocumentosOperacao } from '../../../operacoes/OperationsDocuments.js';
test.each([{}, {dasPago:false}, {dasPago:true}])('P1 Operations documentary recovery preserves circular payment for index %j',async payment=>{
 const before={id:'circ',portalClientId:'c',competencia:'2026-09',pgdasNumeroDeclaracao:'123',dasTotal:100,dasPago:true,dasStatus:'PAGO',serproSyncStatus:'SUCCESS'};
 let persisted={...before};
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.upsert.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({data})=>{persisted={...persisted,...data};return {...persisted};});
 prisma.serproChamada={findFirst:jest.fn(async()=>null)};
 prisma.apuracaoSnapshot.findUnique=jest.fn(async()=>null);
 SerproHttpClient.mockImplementation(()=>({post:jest.fn(async(_route,body)=>({dados:JSON.stringify(body.pedidoDados.idServico==='CONSDECLARACAO13'?{numeroDeclaracao:'123',indiceDas:{numeroDas:'1',...payment}}:{numeroDeclaracao:'123',declaracao:{pdf:'JVBERi0x'},recibo:{pdf:'JVBERi0x'}})}))}));
 const sync=jest.fn(syncPgdasByCompetencia);
 const result=await completarDocumentosOperacao(prisma,{portalClientId:'c',competencia:'2026-09'},{sync});
 expect(sync).toHaveBeenCalledTimes(1);
 expect(sync).toHaveBeenCalledWith(expect.objectContaining({somenteDocumentos:true,recuperarDas:true}));
 expect(result.extrato.ok).toBe(true);
 expect({dasPago:persisted.dasPago,dasStatus:persisted.dasStatus}).toEqual({dasPago:true,dasStatus:'PAGO'});
 expect(prisma.companyMonthlyCircular.update.mock.calls.every(([a])=>!Object.hasOwn(a.data,'dasPago')&&!Object.hasOwn(a.data,'dasStatus'))).toBe(true);
 expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
});
test.each([true,false])('inconclusive NOT_FOUND index refuses confirmation and preserves fiscal/payment facts: somenteDocumentos=%s',async somenteDocumentos=>{
 const original={id:'circ',portalClientId:'c',competencia:'2026-09',pgdasNumeroDeclaracao:'123',
  pgdasDeclaracaoFileId:'declaracao-123',pgdasReciboFileId:'recibo-123',receitaBruta:1000,
  dasTotal:100,dasPago:false,dasStatus:'OPEN',metadata:{declaracaoPendente:'124',declaracaoConfirmadaEm:'2026-09-30T00:00:00.000Z'}};
 let persisted={...original,metadata:{...original.metadata},updatedAt:new Date('2026-09-30T00:00:00.000Z')};
 prisma.companyMonthlyCircular.updateMany.mockImplementation(async({where,data})=>{
  const expected={id:persisted.id,updatedAt:persisted.updatedAt,pgdasNumeroDeclaracao:persisted.pgdasNumeroDeclaracao,pgdasDeclaracaoFileId:persisted.pgdasDeclaracaoFileId};
  expect(where).toEqual(expected);
  persisted={...persisted,...data,updatedAt:new Date()};return {count:1};
 });
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.upsert.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({data})=>{persisted={...persisted,...data};return {...persisted};});
 SerproHttpClient.mockImplementation(()=>({post:jest.fn(async(_route,body)=>({dados:JSON.stringify(body.pedidoDados.idServico==='CONSDECLARACAO13'?{indiceDas:{numeroDas:'1',dasPago:true}}:{notFound:true})}))}));
 // GMR34–40: a notFound payload plus an unidentified index is inconclusive, not official absence.
 await expect(syncPgdasByCompetencia({portalClientId:'c',competencia:'2026-09',somenteDocumentos,atualizar:true}))
  .rejects.toMatchObject({code:'PGDAS_DECLARACAO_AMBIGUA',message:'Não foi possível concluir a consulta. Tente novamente.'});
 expect(persisted).toMatchObject(original);
 expect(persisted.serproSyncStatus).toBe('ERROR');
 expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
 expect(markGuidePaidBySerpro).not.toHaveBeenCalled();
 expect(markGuideOpenBySerpro).not.toHaveBeenCalled();
 expect(generateEntriesFromCircular).not.toHaveBeenCalled();
 expect(marcarSemFaturamento).not.toHaveBeenCalled();
 expect({dasPago:persisted.dasPago,dasStatus:persisted.dasStatus}).toEqual({dasPago:false,dasStatus:'OPEN'});
 if(somenteDocumentos){expect(prisma.companyMonthlyCircular.update.mock.calls.every(([a])=>!Object.hasOwn(a.data,'dasPago')&&!Object.hasOwn(a.data,'dasStatus'))).toBe(true);expect(generateEntriesFromCircular).not.toHaveBeenCalled();}
});
beforeEach(()=>adaptarGuias(prisma));

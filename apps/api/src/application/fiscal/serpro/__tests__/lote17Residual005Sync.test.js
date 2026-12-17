import {adaptarGuias} from './fixtureCandidatosDas.js';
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
 companyMonthlyCircular: { findUnique: jest.fn(async () => null), upsert: jest.fn(async ({create}) => ({...create,updatedAt:new Date()})), update: jest.fn(async ({data}) => ({id:"circ", ...data})) },
 apuracaoSnapshot: { updateMany: jest.fn(async () => ({ count: 0 })) },
 guide: {
  findFirst: jest.fn(async () => null),
  findUnique: jest.fn(async () => ({ id: 'guia-sintetica', portalClientId: 'c', competencia: '2026-09',
   tipo: 'SIMPLES', source: 'SERPRO', status: 'PROCESSED', parcelamentoId: null, pdfBytes: Buffer.from('%PDF-1') })),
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


test('005 sync A zero cannot mark, pay, overwrite metadata or generate against replacement B',async()=>{
 let persisted={id:'circ',portalClientId:'c',competencia:'2026-09',pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'old-A',dasTotal:0,receitaBruta:0,metadata:{original:true},updatedAt:new Date()};
 let replacement,expectedA;
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.upsert.mockImplementation(async()=>({...persisted}));
 prisma.companyMonthlyCircular.update.mockImplementation(async({data})=>{persisted={...persisted,...data};return {...persisted};});
 prisma.companyMonthlyCircular.updateMany=jest.fn(async({where,data})=>{
  if(where.pgdasNumeroDeclaracao!==persisted.pgdasNumeroDeclaracao)return {count:0};persisted={...persisted,...data};return {count:1};
 });
 generateEntriesFromCircular.mockImplementation(async({versaoFiscal})=>({ok:false,reason:versaoFiscal.numeroDeclaracao!==persisted.pgdasNumeroDeclaracao?'declaracao_incompleta':'unexpected'}));
 prisma.serproChamada={findFirst:jest.fn(async()=>null)};
 const result=await syncPgdasByCompetencia({portalClientId:'c',competencia:'2026-09',atualizar:true,recuperarDas:true,antesRecuperarDas:async()=>{
  expectedA={numeroDeclaracao:persisted.pgdasNumeroDeclaracao,pgdasDeclaracaoFileId:persisted.pgdasDeclaracaoFileId};
  persisted={...persisted,pgdasNumeroDeclaracao:'456',pgdasDeclaracaoFileId:'file-B',receitaBruta:2000,dasTotal:200,metadata:{versao:'B'},serproSyncStatus:'SUCCESS',dasPago:false,semFaturamento:false};replacement={...persisted};
 }});
 expect(result.guideFetchError).toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
 expect(generateEntriesFromCircular).toHaveBeenCalledWith(expect.objectContaining({versaoFiscal:expectedA}));
 expect(result.accounting).toMatchObject({ok:false,reason:'declaracao_incompleta'});
 expect(persisted).toEqual(replacement);expect(markGuidePaidBySerpro).not.toHaveBeenCalled();expect(marcarSemFaturamento).not.toHaveBeenCalled();expect(capturePgdasGuideForCompany).not.toHaveBeenCalled();
});

beforeEach(()=>adaptarGuias(prisma));

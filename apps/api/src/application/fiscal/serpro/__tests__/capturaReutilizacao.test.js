jest.mock('../../../guides/autorizarEscritaUpload.js',()=>({autorizarEscritaUpload:jest.fn(async()=>{})}));
jest.mock('../serproCallContext.js',()=>({...jest.requireActual('../serproCallContext.js'),contextoSerproAtual:()=>({userId:'contador-sintetico',...jest.requireActual('../serproCallContext.js').contextoSerproAtual()})}));
import {revisaoConferenciaDas} from '../../../../modules/fiscal/publicPgdas.js';
const conferida=guide=>({...guide,extracted:{conferenciaManualDas:{autorId:'contador-sintetico',conferidaEm:'2026-08-01T00:00:00Z',numeroDeclaracao:'123',revisao:revisaoConferenciaDas(guide)}}});
import {adaptarGuias} from './fixtureCandidatosDas.js';
import {createHash} from 'node:crypto';
jest.mock('pdf-parse/lib/pdf-parse.js',()=>jest.fn(async()=>({numpages:1,text:'CNPJ: 12345678000199\nPeriodo de Apuracao: 08/2026\nNumero Declaracao: 123'})));
import { capturePgdasGuideForCompany } from "../CaptureSerproGuidesService.js";
import { syncSerproInssForCompany } from "../SerproDctfwebService.js";
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { SerproPgdasdService } from "../SerproPgdasdService.js";
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: { apuracaoSnapshot: { findUnique: jest.fn(async () => null) }, appSetting: { findMany: jest.fn(async () => []) }, portalClient: { findUnique: jest.fn() }, guide: { findFirst: jest.fn(),findUnique:jest.fn() }, serproChamada:{findFirst:jest.fn(async()=>null)}, companyMonthlyCircular: { findFirst: jest.fn(), findUnique:jest.fn(async()=>({portalClientId:"c1",competencia:"2026-08",pgdasNumeroDeclaracao:"123"})) } } }));
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: "12345678000199" } }) }));
jest.mock("../SerproPgdasdService.js", () => ({ SERPRO_PGDASD_SERVICE_NORMAL: "GERARDAS12", SERPRO_PGDASD_SERVICE_COBRANCA: "GERARDASCOBRANCA17", SerproPgdasdService: jest.fn() }));
jest.mock("../../../guides/GuideService.js", () => ({ lerDasMensalParaInclusao: async () => null, toGuideResponse: g => ({ guideId: g.id }), PUBLICO: { ESCRITORIO: "ESCRITORIO" } }));
const input = { portalClientId: "c1", competencia: "2026-08" };
beforeEach(() => { jest.clearAllMocks(); prisma.portalClient.findUnique.mockResolvedValue({ id: "c1", cnpj: "12345678000199" }); const pdfBytes=Buffer.from('%PDF-synthetic'),hash=createHash('sha256').update(pdfBytes).digest('hex');const guide={id:'g1',portalClientId:'c1',competencia:'2026-08',source:'SERPRO',tipo:'SIMPLES',status:'PROCESSED',pdfBytes,hash,extracted:{custodiaDas:{numeroDeclaracao:'123',portalClientId:'c1',competencia:'2026-08',hash}}};prisma.guide.findFirst.mockImplementation(async ({where}) => {
  if(where.status==='CANCELLED') {
    expect(where).toMatchObject({portalClientId:'c1',competencia:'2026-08',tipo:'SIMPLES',parcelamentoId:null,numeroParcela:null,parcela:null});
    return null;
  }
  if (where.tipo === 'INSS') return {...guide, tipo:'INSS', cnpj:'12345678000199', extracted:{}};
  return guide;
});prisma.guide.findUnique.mockResolvedValue(guide); prisma.companyMonthlyCircular.findFirst.mockResolvedValue({ id: "circular" }); });
test("guia salva evita cliente fiscal e exclui parcelas", async () => {
  expect(await capturePgdasGuideForCompany(input)).toMatchObject({ reutilizado: true, guide: { guideId: "g1" } });
  expect(SerproPgdasdService).not.toHaveBeenCalled();
  expect(prisma.guide.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ portalClientId: "c1", competencia: "2026-08", parcelamentoId: null }) }));
});

test('INSS salvo incompatível não retorna REUSED nem dispara consulta', async () => {
  const credenciais = jest.spyOn(require('../SerproRuntimeSettings.js'), 'getResolvedSerproCredentials');
  require('pdf-parse/lib/pdf-parse.js').mockResolvedValueOnce({text:'CNPJ 12345678000199 Periodo de Apuracao: 07/2026'});
  await expect(syncSerproInssForCompany(input)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  expect(credenciais).not.toHaveBeenCalled();
  credenciais.mockRestore();
});
test('INSS legado confere o arquivo de storage antes do reuso e não projeta o envelope antigo', async () => {
  const pdfBytes = Buffer.from('%PDF-synthetic');
  const downloadBuffer = jest.fn(async () => pdfBytes);
  const storage = jest.spyOn(require('../../../guides/GuideStorageService.js').GuideStorageService,'create')
    .mockReturnValue({downloadBuffer});
  const legado = {...input, id:'legado',tipo:'INSS',source:'SERPRO',cnpj:'12345678000199',status:'PROCESSED',
    storageKey:'synthetic',hash:createHash('sha256').update(pdfBytes).digest('hex')};
  try {
    prisma.guide.findFirst.mockResolvedValueOnce(legado);
    prisma.companyMonthlyCircular.findFirst.mockResolvedValueOnce({id:'circular',metadata:{rawPayload:'privado'},inssPdfUrl:'antigo'});
    const r = await syncSerproInssForCompany(input);
    expect(r.inss.status).toBe('REUSED');
    expect(r.circular).toEqual({id:'circular'});
    expect(downloadBuffer).toHaveBeenCalledWith({key:'synthetic'});
    prisma.guide.findFirst.mockResolvedValueOnce({...legado,hash:'x'});
    await expect(syncSerproInssForCompany(input)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
  } finally { storage.mockRestore(); }
});
test("INSS salvo preserva resultado encontrado sem afirmar nova emissão", async () => {
  expect(await syncSerproInssForCompany(input)).toMatchObject({ reutilizado: true, guide: { guideId: "g1" }, inss: { status: "REUSED", competencia: "2026-08" } });
  expect(prisma.guide.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tipo: "INSS", parcelamentoId: null }) }));
});
test.each([{ atualizar: true }, { existingGuideId: "g1" }, { dataConsolidacao: "20260909" }])("recálculo explícito ignora arquivo anterior: %j", async extra => {
  const emitir = jest.fn(async () => { throw new Error("CHAMADA_FISCAL_SIMULADA"); });
  SerproPgdasdService.mockImplementation(() => ({ emitirDasNormal: emitir, emitirDasCobranca: emitir }));
  if (extra.existingGuideId) {
    await expect(capturePgdasGuideForCompany({ ...input, ...extra })).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    expect(emitir).not.toHaveBeenCalled();
  } else {
    await expect(capturePgdasGuideForCompany({ ...input, ...extra })).rejects.toThrow("CHAMADA_FISCAL_SIMULADA");
    expect(emitir).toHaveBeenCalledTimes(1);
  }
  expect(prisma.guide.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({portalClientId:"c1",competencia:"2026-08",tipo:"SIMPLES",source:"SERPRO"})}));
});


test("upload processado é reutilizado sem emissão nem alteração da guia", async () => {
  prisma.guide.findFirst.mockImplementation(async ({ where }) => where.status==='CANCELLED' || where.source==='SERPRO'?null:conferida({id:'upload',portalClientId:'c1',competencia:'2026-08',tipo:'SIMPLES',status:'PROCESSED',source:'UPLOAD',pdfBytes:Buffer.from('%PDF-synthetic'),hash:createHash('sha256').update(Buffer.from('%PDF-synthetic')).digest('hex')}));
  expect(await capturePgdasGuideForCompany(input)).toMatchObject({ reutilizado: true, guide: { guideId: "upload" }, integration: { chamadaSerpro: false } });
  expect(SerproPgdasdService).not.toHaveBeenCalled();
});

beforeEach(()=>adaptarGuias(prisma));

import { criarProvedorDasComOrigem } from '../../../../test-support/dasRespostaFiscalFixture.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';
import { exigirEnvioDasNaoCancelado } from '../../../../composition/envioDas.js';
jest.mock('pdf-parse/lib/pdf-parse.js', () => jest.fn());
import custodyPdf from 'pdf-parse/lib/pdf-parse.js';
// Baseline 4.4.2: real capture, document funnel and PostgreSQL; no fiscal HTTP.
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: '12345678000199' } }) }));
jest.mock('../../../accounting/AccountingEntryGeneratorService.js', () => ({ generateEntriesFromCircular: jest.fn(), FONTE_VALOR_GUIA: 'GUIA' }));
jest.mock('../../../accounting/GuideToProvisionService.js', () => ({ generateProvisionsFromGuide: jest.fn() }));
jest.mock('pdf-parse', () => jest.fn(async () => ({ text: '' })));
jest.mock('../../../guides/lerLinhaDigitavelDoPdf.js', () => ({
  NAO_TENTADA: {}, situacaoDaLinhaDigitavel: () => 'NAO_TENTADA', lerLinhaDigitavelDoPdf: jest.fn(async () => ({})),
}));

import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
import { generateProvisionsFromGuide } from '../../../accounting/GuideToProvisionService.js';
import { hashPdf } from '../../../guides/GuideService.js';

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const mockPost = jest.fn();
const providerFixture = criarProvedorDasComOrigem({ db, responder: async (path, payload) => ({ status: 200, dados: await mockPost(path, payload) }) });
const competencia = '2026-10';
function response(number = randomUUID(), amount = 100, revision = randomUUID()) {
  const bytes = Buffer.from('%PDF-SYNTHETIC-' + revision + '-'.repeat(110));
  return { bytes, payload: { pdf: bytes.toString('base64'), numeroDocumento: number, valorTotal: amount, vencimento: '20261120' } };
}
async function company() {
  const portal = await criarEmpresaFiscalDas(db);
  portal.fixtureCircular = await db.companyMonthlyCircular.create({ data: { portalClientId: portal.id, competencia, pgdasNumeroDeclaracao: '123' } });
  return portal;
}
const capture = async (portal, extra = {}) => {
  custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
  return comContextoSerpro({ userId: portal.fixtureActor, acaoId: extra.acaoId || portal.fixtureAction }, () => capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', ...extra }));
};
async function seed(portal) {
  const r = response(); mockPost.mockResolvedValue(r.payload);
  const result = await capture(portal, { somenteDocumentos: true });
  return { r, guide: await db.guide.findUnique({ where: { id: result.guide.guideId } }) };
}

suite('DAS documentary persistence baseline 4.4.2 — PostgreSQL16', () => {
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL);
    if (process.env.NODE_ENV !== 'test' || url.hostname !== '127.0.0.1' || url.pathname !== '/altan_piloto_governance_test' || url.search || url.hash) throw Error('Disposable pilot PostgreSQL required');
    const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username, current_setting('server_version_num') AS version`;
    expect(actual.name).toBe(url.pathname.slice(1)); expect(actual.username).toBe(decodeURIComponent(url.username));
    expect(Number(actual.version)).toBeGreaterThanOrEqual(160000); expect(Number(actual.version)).toBeLessThan(170000);
  });
  beforeEach(() => {
    jest.restoreAllMocks(); jest.clearAllMocks(); mockPost.mockReset();
    providerFixture.reset(); SerproHttpClient.mockImplementation(() => ({ post: providerFixture.post }));
    generateEntriesFromCircular.mockReset().mockResolvedValue({ ok: true, generatedEntries: [] });
    generateProvisionsFromGuide.mockReset().mockResolvedValue({ skipped: true });
  });
  afterAll(async () => { jest.restoreAllMocks(); await db.$disconnect(); });

  test('010 recuperacao explicita completa cria novo DAS com PDF identico e custodia sem herdar envio',async()=>{
    const portal=await company();const actor=portal.fixtureActor;
    try {
      const {r,guide}=await seed(portal);
      const cancelamentoGuia={autorId:actor,canceladaEm:new Date().toISOString(),statusOriginal:guide.status,hashOriginal:guide.hash,sourceFileIdOriginal:guide.sourceFileId};
      const old=await db.guide.update({where:{id:guide.id},data:{status:'CANCELLED',hash:null,sourceFileId:null,emailStatus:'CANCELLED',extracted:{...guide.extracted,cancelamentoGuia}}});
      mockPost.mockResolvedValue(r.payload);
      // 43.8: a new recovery after exclusion has its own request identity.
      portal.fixtureAction=randomUUID();
      const result=await capture(portal,{autorIdRecuperacao:actor,somenteDocumentos:true});
      const nova=await db.guide.findUnique({where:{id:result.guide.guideId}});
      expect(nova.id).not.toBe(old.id);expect(nova.hash).toBe(guide.hash);expect(Buffer.from(nova.pdfBytes)).toEqual(r.bytes);
      expect(nova.extracted.novaReferenciaGuia).toMatchObject({anteriorId:old.id,autorId:actor});
      expect(nova.extracted.custodiaDas).toMatchObject({numeroDeclaracao:'123',portalClientId:portal.id,hash:guide.hash});
      expect(nova.emailStatus).toBeNull();expect(await db.envioGuia.count({where:{guideId:nova.id}})).toBe(0);
      expect(await db.guide.findUnique({where:{id:old.id}})).toEqual(old);
      expect(mockPost).toHaveBeenCalledTimes(2);
      await expect(exigirEnvioDasNaoCancelado(nova,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
      const reused=await capture(portal,{somenteDocumentos:true});expect(reused.reutilizado).toBe(true);expect(mockPost).toHaveBeenCalledTimes(2);
    } finally {
      await db.guide.deleteMany({where:{portalClientId:portal.id}});
      await db.companyMonthlyCircular.deleteMany({where:{portalClientId:portal.id}});
      await db.companyFirmAccess.deleteMany({where:{companyId:portal.id}});
      // Retain synthetic fiscal identity and its protected audit references in the isolated DB.
      // Do not disable custody triggers or delete their human author to clean a fixture.
    }
  });
});
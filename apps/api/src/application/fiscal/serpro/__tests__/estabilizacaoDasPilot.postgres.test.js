import { criarProvedorDasComOrigem } from '../../../../test-support/dasRespostaFiscalFixture.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';
jest.mock('pdf-parse/lib/pdf-parse.js',()=>jest.fn());
import custodyPdf from 'pdf-parse/lib/pdf-parse.js';
// Baseline 4.4.3: capture, circular/acrescimos writer and accounting generator use real PostgreSQL.
// Provider, credentials, PDF text/line extraction and automatic guide-provision hook are doubles.
// Individual failure tests additionally inject failures at the named persistence boundary.
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: '12345678000199' } }) }));
jest.mock('../../../accounting/GuideToProvisionService.js', () => ({ generateProvisionsFromGuide: jest.fn(async () => ({ skipped: true })) }));
jest.mock('pdf-parse', () => jest.fn());
jest.mock('../../../guides/lerLinhaDigitavelDoPdf.js', () => ({
  NAO_TENTADA: {}, situacaoDaLinhaDigitavel: () => 'NAO_TENTADA', lerLinhaDigitavelDoPdf: jest.fn(async () => ({})),
}));
import { randomUUID } from 'node:crypto';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import pdfParse from 'pdf-parse';
const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const competencia = '2026-10', mockPost = jest.fn();
const providerFixture = criarProvedorDasComOrigem({ db, responder: async (path, payload) => ({ status: 200, dados: await mockPost(path, payload) }) });
async function company() {
  const portal = await criarEmpresaFiscalDas(db);
  return portal;
}
const where = portal => ({ portalClientId_competencia: { portalClientId: portal.id, competencia } });
const capture = async (portal, extra = {}) => {
 const circular=await db.companyMonthlyCircular.findUnique({where:where(portal)});
 custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: ${circular?.pgdasNumeroDeclaracao || '123'}`});
 return comContextoSerpro({ userId: portal.fixtureActor, acaoId: extra.acaoId || portal.fixtureAction }, () => capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', ...extra }));
};
function response(number = randomUUID(), valor = 115) {
  return { pdf: Buffer.from('%PDF-SYNTHETIC-' + randomUUID() + '-'.repeat(100)).toString('base64'), numeroDocumento: number, valorTotal: valor, vencimento: '20261120' };
}
const entries = portal => db.accountingEntry.findMany({ where: { portalClientId: portal.id, competencia }, include: { lines: { orderBy: { ordem: 'asc' } } } });
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
suite('stabilization PostgreSQL',()=>{
  beforeAll(async () => {
    const raw = process.env.TEST_CICLO_PG_URL || process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
    const url = new URL(raw);
    if (process.env.NODE_ENV !== 'test' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.endsWith('_governance_test') || url.search || raw !== process.env.DATABASE_URL) throw Error('Disposable loopback PostgreSQL required');
    const [actual] = await db.$queryRawUnsafe("SELECT current_database() AS name, current_setting('server_version_num') AS version");
    expect(actual.name).toBe(url.pathname.slice(1)); expect(Number(actual.version)).toBeGreaterThanOrEqual(160000); expect(Number(actual.version)).toBeLessThan(170000);
  });
  beforeEach(() => {
    jest.restoreAllMocks(); mockPost.mockReset();
    providerFixture.reset(); SerproHttpClient.mockImplementation(() => ({ post: providerFixture.post }));
    pdfParse.mockReset().mockResolvedValue({ text: 'Totais\n100,00 5,00 10,00 115,00' });
  });
  afterAll(async () => { jest.restoreAllMocks(); await db.$disconnect(); });

  test('declared principal survives capture without composition and EXTRATO regeneration', async()=>{
    const portal=await company();
    await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,receitaBruta:1000,dasTotal:100,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl',serproSyncStatus:'SUCCESS'}});
    await generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO',exigirExtratoCompleto:true});
    mockPost.mockResolvedValue(response()); pdfParse.mockResolvedValue({text:'composition unavailable'});
    await capture(portal);
    await generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO',exigirExtratoCompleto:true});
    const saved=await entries(portal);
    expect(saved.find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([100,100]);
  });
  test('retification updates principal while closed month preserves lines', async()=>{
    const portal=await company();
    const key={where:where(portal)};
    await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,receitaBruta:1000,dasTotal:100,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl',serproSyncStatus:'SUCCESS',acrescimos:{DAS:{principal:90,juros:5,multa:5}}}});
    const generate=()=>generateEntriesFromCircular({portalClientId:portal.id,competencia,fonteValor:'EXTRATO',exigirExtratoCompleto:true});
    await generate();
    await db.companyMonthlyCircular.update({...key,data:{dasTotal:120,pgdasNumeroDeclaracao:'124'}});
    mockPost.mockResolvedValue(response()); pdfParse.mockResolvedValue({text:'composition unavailable'});
    await capture(portal); await generate();
    expect((await entries(portal)).find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([120,120]);
    await db.companyMonthlyCircular.update({...key,data:{fechadoContabilEm:new Date(),dasTotal:130}});
    expect(await generate()).toMatchObject({ok:false,reason:'mes_fechado'});
    expect((await entries(portal)).find(e=>e.eventType==='DAS_SIMPLES').lines.map(x=>Number(x.valor))).toEqual([120,120]);
  });
  test('concurrent declaration cannot receive stale split or generation',async()=>{
    const {PrismaClient}=await import('@prisma/client');const other=new PrismaClient(),portal=await company();
    await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia,dasTotal:90,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl-A'}});
    let replacement;
    pdfParse.mockImplementationOnce(async()=>{replacement=await other.companyMonthlyCircular.update({where:where(portal),data:{dasTotal:100,pgdasNumeroDeclaracao:'124',pgdasDeclaracaoFileId:'decl-B',serproSyncStatus:'SUCCESS'}});return {text:'Totais\n100,00 5,00 10,00 115,00'};});
    try {mockPost.mockResolvedValue(response());const result=await capture(portal);
      expect(result.accounting).toMatchObject({ok:false,reason:'declaracao_incompleta'});
      expect(await db.companyMonthlyCircular.findUnique({where:where(portal)})).toEqual(replacement);expect(await entries(portal)).toEqual([]);
    } finally {await other.$disconnect();}
  });

  test.each(['GERARDAS12','GERARDASCOBRANCA17'])('%s inconclusive HTTP202 persists and blocks after reconnect',async idServico=>{
    const {PrismaClient}=await import('@prisma/client'); const other=new PrismaClient();
    const {autorizarChamada,concluirChamada}=await import('../SerproCallGuard.js');
    const portal=await company();
    const payload={contribuinte:{numero:portal.cnpj},pedidoDados:{idSistema:'PGDASD',idServico,dados:JSON.stringify({periodoApuracao:'202610'})}};
    try {
      const authorization=await autorizarChamada({payload,rota:'/Emitir'},db);
      await concluirChamada(authorization,{httpStatus:202,erroCodigo:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'},db);
      await other.$disconnect();
      await expect(autorizarChamada({payload,rota:'/Emitir'},other)).rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
      expect(await other.serproChamada.findUnique({where:{id:authorization.id}})).toMatchObject({status:'incerta',httpStatus:202});
    } finally {await other.$disconnect();}
  });

});

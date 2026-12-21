// Only these exact synthetic bytes represent this fiscal identity; unknown bytes are refused.
jest.mock('pdf-parse/lib/pdf-parse.js', () => async input => {
  if (!Buffer.from(input).equals(Buffer.from('%PDF-SYNTHETIC-443-' + '-'.repeat(120)))) throw Error('Unknown synthetic PDF bytes');
  return { numpages: 1, text: 'CNPJ: 12345678000199\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123' };
});
import {adaptarGuias} from './fixtureCandidatosDas.js';
// Custódia é borda simulada nesta suíte; provas PG/PDF reais permanecem separadas no lote17.
jest.mock('../../../../composition/custodiaSn.js', () => ({ validarIdentidadeDasPgdas: jest.requireActual('../../../../composition/custodiaSn.js').validarIdentidadeDasPgdas, prepararCustodiaDasSistema: jest.requireActual('../../../../composition/custodiaSn.js').prepararCustodiaDasSistema, registrarCustodiaDasPgdas: jest.fn() }));
import { registrarCustodiaDasPgdas } from '../../../../composition/custodiaSn.js';
let mockGuide = null;
// Baseline 4.4.3: capture and parsing are real; provider and persistence boundaries are doubles.
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {
  portalClient: { findUnique: jest.fn() }, serproChamada: { findFirst: jest.fn() }, guide: { findUnique: jest.fn(), findFirst: jest.fn(), deleteMany: jest.fn() },
  apuracaoSnapshot: { findUnique: jest.fn(async () => null) }, companyMonthlyCircular: { findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
} }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: '98765432000198' } }) }));
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../../../guides/GuideService.js', () => ({ ...jest.requireActual('../../../guides/GuideService.js'), lerDasMensalParaInclusao: async () => null, createOrUpdateGuideFromProcessing: jest.fn() }));
jest.mock('../../../accounting/AccountingEntryGeneratorService.js', () => ({ generateEntriesFromCircular: jest.fn(), FONTE_VALOR_GUIA: 'GUIA' }));
jest.mock('../../circularAcrescimos.js', () => ({ gravarAcrescimoCircular: jest.fn() }));
jest.mock('../reutilizarGuia.js', () => ({ reutilizarGuia: jest.fn() }));
jest.mock('pdf-parse', () => jest.fn());

import { createHash } from 'node:crypto';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { createOrUpdateGuideFromProcessing, toGuideResponse, PUBLICO } from '../../../guides/GuideService.js';
import { generateEntriesFromCircular, FONTE_VALOR_GUIA } from '../../../accounting/AccountingEntryGeneratorService.js';
import { gravarAcrescimoCircular } from '../../circularAcrescimos.js';
import { reutilizarGuia } from '../reutilizarGuia.js';
import pdfParse from 'pdf-parse';

const company = { id: 'company-443', companyId: 'legacy-443', cnpj: '12345678000199', razao: 'Synthetic accounting' };
const now = new Date('2026-11-14T12:00:00Z');
const bytes = Buffer.from('%PDF-SYNTHETIC-443-' + '-'.repeat(120));
const payload = { status: 200, dados: { pdf: bytes.toString('base64'), numeroDocumento: '443', valorTotal: 115, receitaBruta: 500, inssTotal: 20, vencimento: '20261120' } };
const input = { portalClientId: company.id, competencia: '2026-10', serviceId: 'GERARDAS12' };
let trace, post, circular, accounting;
const record = (name, value) => async () => { trace.push(name); return value; };
beforeEach(() => {
  jest.resetAllMocks();
  mockGuide = null;
  prisma.serproChamada.findFirst.mockResolvedValue(null);
  prisma.guide.findUnique.mockImplementation(async () => mockGuide);
  registrarCustodiaDasPgdas.mockImplementation(async (entrada, guia) => {
    trace.push('custody');
    mockGuide = { ...guia, status: 'PROCESSED', emailStatus: 'PENDING', extracted: { ...guia.extracted, preparacaoCustodiaDas: false,
      custodiaDas: { numeroDeclaracao: entrada.numeroDeclaracao, portalClientId: entrada.portalClientId, competencia: entrada.competencia, hash: guia.hash, modo: 'legado' } } };
    return [];
  });
  jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
  prisma.$transaction = async fn => fn(prisma); prisma.$queryRaw = jest.fn(async()=>[]);
  trace = []; circular = { id: 'circular-443', portalClientId: company.id, competencia: input.competencia, dasTotal: 100, updatedAt: now, pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'decl', serproSyncStatus: null };
  accounting = { ok: true, generatedEntries: [{ entryId: 'entry-443', action: 'created' }] };
  prisma.portalClient.findUnique.mockResolvedValue(company);
  prisma.guide.findFirst.mockResolvedValue(null);
  prisma.guide.deleteMany.mockImplementation(record('cleanup', { count: 0 }));
  prisma.companyMonthlyCircular.findUnique.mockImplementation(record('circularRead', circular));
  prisma.companyMonthlyCircular.upsert.mockImplementation(record('circularWrite', circular));
  prisma.companyMonthlyCircular.updateMany.mockImplementation(record('circularWrite', { count: 1 }));
  reutilizarGuia.mockResolvedValue(null);
  post = jest.fn(record('provider', payload)); SerproHttpClient.mockImplementation(() => ({ post: async (path, payload, options) => options.validarDocumento(await post(path, payload)) }));
  createOrUpdateGuideFromProcessing.mockImplementation(async data => {
    trace.push('documentWrite'); return (mockGuide = { ...data.parsed, ...data, id: 'guide-443', valor: data.parsed.valor, tipo: 'SIMPLES' });
  });
  pdfParse.mockImplementation(record('pdfText', { text: 'Totais\n100,00 5,00 10,00 115,00' }));
  gravarAcrescimoCircular.mockImplementation(record('acrescimos', { DAS: { principal: 100, juros: 10, multa: 5 } }));
  generateEntriesFromCircular.mockImplementation(record('accounting', accounting));
});
afterEach(() => jest.useRealTimers());

test.each(['GERARDAS12', 'GERARDASCOBRANCA17'])('%s conserves circular arguments, split, source and exact effect order', async serviceId => {
  const result = await capturePgdasGuideForCompany({ ...input, serviceId });
  expect(trace.filter(x=>x!=='circularRead')).toEqual(['provider','documentWrite','custody','pdfText','acrescimos','accounting']);
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
  expect(circular).toMatchObject({id:'circular-443',dasTotal:100,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl'});
  expect(gravarAcrescimoCircular).toHaveBeenCalledWith({ client: prisma, portalClientId: company.id, competencia: '2026-10', valores: { DAS: { principal: 100, juros: 10, multa: 5 } } });
  expect(generateEntriesFromCircular).toHaveBeenCalledWith({ portalClientId: company.id, competencia: '2026-10', now, fonteValor: FONTE_VALOR_GUIA, versaoFiscal:{numeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl'} });
  expect(result.circular).toBe(circular); expect(result.accounting).toBe(accounting);
  expect(result.guide.guideId).toBe('guide-443');
});

test.each([{ ok: false, reason: 'mes_fechado', generatedEntries: [] }, { ok: true, generatedEntries: [], skipped: [{ reason: 'missing_rule' }] }])('returns partial accounting unchanged without inferring reconciliation: %j', async value => {
  generateEntriesFromCircular.mockImplementation(record('accounting', value));
  const result = await capturePgdasGuideForCompany(input);
  expect(result.accounting).toBe(value); expect(trace.at(-1)).toBe('accounting'); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});

test.each([Object.assign(new Error('falha de provisão'), { code: 'PROVISION_FAILED' }), new Error(''), null])('accounting rejection is partial, preserves document/circular without removing prior guides: %j', async error => {
  generateEntriesFromCircular.mockImplementation(async () => { trace.push('accounting'); throw error; });
  const result = await capturePgdasGuideForCompany(input);
  expect(result.accounting).toEqual({ ok: false, error: error?.code || 'ACCOUNTING_GENERATION_FAILED', reason: error?.message || 'Falha ao gerar lançamentos a partir da Circular.' });
  expect(result.circular).toBe(circular); expect(trace.at(-1)).toBe('accounting'); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});

test('circular read failure after custody prevents split, accounting and cleanup',async()=>{
 const error=Object.assign(Error('circular unavailable'),{code:'P2002'});
 prisma.companyMonthlyCircular.findUnique.mockImplementation(async()=>{trace.push('circularRead');if(trace.includes('custody'))throw error;return circular;});
 await expect(capturePgdasGuideForCompany(input)).rejects.toBe(error);
 expect(trace.filter(x=>x!=='circularRead')).toEqual(['provider','documentWrite','custody']);
 expect(gravarAcrescimoCircular).not.toHaveBeenCalled();expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});

test.each(['pdf', 'acrescimos'])('%s failure remains best effort, followed by accounting without cleanup', async phase => {
  const target = phase === 'pdf' ? pdfParse : gravarAcrescimoCircular;
  target.mockImplementation(async () => { trace.push(phase === 'pdf' ? 'pdfText' : 'acrescimos'); throw Error('synthetic split failure'); });
  const result = await capturePgdasGuideForCompany(input);
  expect(result.accounting).toBe(accounting);
  expect(trace.slice(-2)).toEqual([phase === 'pdf' ? 'pdfText' : 'acrescimos', 'accounting']); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  if (phase === 'pdf') expect(gravarAcrescimoCircular).not.toHaveBeenCalled();
});

test('split mismatch is ignored and does not change document total or generation source', async () => {
  pdfParse.mockImplementation(record('pdfText', { text: 'Totais\n100,00 5,00 10,00 200,00' }));
  await capturePgdasGuideForCompany(input);
  expect(gravarAcrescimoCircular).not.toHaveBeenCalled();
  expect(generateEntriesFromCircular.mock.calls[0][0].fonteValor).toBe('GUIA');
});

test.each([null, { id: 'existing-circular', portalClientId: company.id, competencia: input.competencia, pgdasNumeroDeclaracao: '123', fechadoContabilEm: now }])('document-only reads existing circular and skips all accounting writes: %j', async value => {
  prisma.companyMonthlyCircular.findUnique.mockImplementation(record('circularRead', value));
  if (!value) {
    await expect(capturePgdasGuideForCompany({ ...input, somenteDocumentos: true })).rejects.toMatchObject({ code: 'SN_DAS_CUSTODIA_PENDENTE' });
    expect(trace).toEqual(['circularRead','circularRead']); expect(post).not.toHaveBeenCalled(); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled(); expect(generateEntriesFromCircular).not.toHaveBeenCalled(); return;
  }
  const result = await capturePgdasGuideForCompany({ ...input, somenteDocumentos: true });
  expect(trace.filter(effect => effect !== 'circularRead')).toEqual(['provider', 'documentWrite', 'custody']);
  expect(result.circular).toBe(value);
  expect(result.accounting).toEqual({ skipped: true, somenteDocumentos: true });
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
});

test('reuse returns previous local result without calling provider or repairing accounting', async () => {
  const saved = { reutilizado: true, guide: { guideId: 'saved' }, accounting: { ok: true, generatedEntries: [] }, integration: { chamadaSerpro: false } };
  const hash = createHash('sha256').update(bytes).digest('hex');
  const guide = { id: 'saved', portalClientId: company.id, competencia: '2026-10', source: 'SERPRO', tipo: 'SIMPLES', status: 'PROCESSED', pdfBytes: bytes, hash,
    extracted: { custodiaDas: { numeroDeclaracao: '123', portalClientId: company.id, competencia: '2026-10', hash } } };
  prisma.guide.findFirst.mockResolvedValue(guide);
  expect(await capturePgdasGuideForCompany(input)).toEqual({ ...saved, company, circular,
    guide: toGuideResponse(guide, { publico: PUBLICO.ESCRITORIO }), integration: { origem: 'ARQUIVO_SALVO', chamadaSerpro: false } });
  expect(trace.every(effect => effect === 'circularRead')).toBe(true);
  expect(post).not.toHaveBeenCalled(); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
  expect(registrarCustodiaDasPgdas).not.toHaveBeenCalled(); expect(generateEntriesFromCircular).not.toHaveBeenCalled();
});


test('CAS conflict remains refused in legacy circular adapter without declaration',async()=>{
 const {gravarCircularDasCapturado}=await import('../../../../modules/fiscal/infrastructure/prisma/circularDasCapturado.js');
 prisma.companyMonthlyCircular.findUnique.mockResolvedValue({id:'legacy',updatedAt:now,pgdasNumeroDeclaracao:null,pgdasDeclaracaoFileId:null,serproSyncStatus:null});
 prisma.companyMonthlyCircular.updateMany.mockResolvedValue({count:0});
 await expect(gravarCircularDasCapturado({portalClient:company,normalizedCompetencia:'2026-10',mapped:{parsed:{valor:115}},resolvedServiceId:'GERARDAS12',procuradorCnpj:'98765432000198',now})).rejects.toMatchObject({code:'DAS_CIRCULAR_CONFLITO'});
 expect(gravarAcrescimoCircular).not.toHaveBeenCalled();expect(generateEntriesFromCircular).not.toHaveBeenCalled();expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});
test('missing circular refuses before provider, document or accounting writes', async()=>{
 prisma.companyMonthlyCircular.findUnique.mockImplementation(record('circularRead',null));
 await expect(capturePgdasGuideForCompany(input)).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
 expect(trace).toEqual(['circularRead','circularRead']);
 expect(post).not.toHaveBeenCalled(); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
 expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
 expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
 expect(generateEntriesFromCircular).not.toHaveBeenCalled();
});
beforeEach(()=>{
 prisma.apuracaoSnapshot={findUnique:jest.fn(async()=>null)};
 prisma.appSetting={findMany:jest.fn(async()=>[])};
 adaptarGuias(prisma);
});

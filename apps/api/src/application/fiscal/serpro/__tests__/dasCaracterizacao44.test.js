// Only these exact synthetic bytes represent this fiscal identity; unknown bytes are refused.
jest.mock('pdf-parse/lib/pdf-parse.js', () => async input => {
  if (!Buffer.from(input).equals(Buffer.from('%PDF-1.4\n' + 'synthetic fixture '.repeat(20)))) throw Error('Unknown synthetic PDF bytes');
  return { numpages: 1, text: 'CNPJ: 12345678000199\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123' };
});
import {adaptarGuias} from './fixtureCandidatosDas.js';
// Custódia é borda simulada nesta suíte; provas PG/PDF reais permanecem separadas no lote17.
jest.mock('../../../../composition/custodiaSn.js', () => ({ validarIdentidadeDasPgdas: jest.requireActual('../../../../composition/custodiaSn.js').validarIdentidadeDasPgdas, prepararCustodiaDasSistema: jest.requireActual('../../../../composition/custodiaSn.js').prepararCustodiaDasSistema, registrarCustodiaDasPgdas: jest.fn() }));
import { registrarCustodiaDasPgdas } from '../../../../composition/custodiaSn.js';
let mockGuide = null;
// Characterization only: these assertions describe the legacy boundary, not new recovery rules.
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {
  portalClient: { findUnique: jest.fn() }, serproChamada: { findFirst: jest.fn() }, guide: { findUnique: jest.fn(), findFirst: jest.fn(), deleteMany: jest.fn() },
  apuracaoSnapshot: { findUnique: jest.fn(async () => null) }, companyMonthlyCircular: { findFirst: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
} }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn() }));
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../../../guides/GuideService.js', () => ({
  ...jest.requireActual('../../../guides/GuideService.js'), lerDasMensalParaInclusao: async () => null, createOrUpdateGuideFromProcessing: jest.fn(),
}));
jest.mock('../../../accounting/AccountingEntryGeneratorService.js', () => ({ generateEntriesFromCircular: jest.fn(), FONTE_VALOR_GUIA: 'GUIA' }));
jest.mock('../../circularAcrescimos.js', () => ({ gravarAcrescimoCircular: jest.fn() }));
jest.mock('pdf-parse', () => jest.fn(async () => ({ text: '' })));

import { createHash } from 'node:crypto';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { getResolvedSerproCredentials } from '../SerproRuntimeSettings.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { createOrUpdateGuideFromProcessing } from '../../../guides/GuideService.js';
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';

const company = { id: 'company-a', companyId: 'legacy-a', cnpj: '12345678000199', razao: 'Synthetic company' };
const bytes = Buffer.from('%PDF-1.4\n' + 'synthetic fixture '.repeat(20));
const input = { portalClientId: company.id, competencia: '2026-10', serviceId: 'GERARDAS12' };
let post, trace;
// Dublê respeita identidade da consulta; registro ativo nunca satisfaz CANCELLED.
function guiasAtivas(guide, bySource=guide) {
  return async ({where})=>{
    if(where.status==='CANCELLED') {
      expect(where).toEqual({portalClientId:company.id,competencia:'2026-10',tipo:'SIMPLES',parcelamentoId:null,numeroParcela:null,parcela:null,status:'CANCELLED'});
      return null;
    }
    if(where.sourceFileId) return bySource;
    if(where.source==='SERPRO' && where.status?.in?.includes('PROCESSED')) return guide;
    if(Array.isArray(where.source?.in)) return where.source.in.includes(guide?.source)?guide:null;
    throw Error('Consulta não modelada pela fixture');
  };
}
function response() { return { dados: JSON.stringify({ pdf: bytes.toString('base64'), numeroDocumento: 'DAS-44', valorTotal: 125.50, dataVencimento: '20261120' }) }; }
beforeEach(() => {
  jest.clearAllMocks();
  mockGuide = null;
  prisma.serproChamada.findFirst.mockResolvedValue(null);
  prisma.guide.findUnique.mockImplementation(async () => mockGuide);
  registrarCustodiaDasPgdas.mockImplementation(async (entrada, guia) => {
    trace.push('custody');
    mockGuide = { ...guia, status: 'PROCESSED', emailStatus: 'PENDING', extracted: { ...guia.extracted, preparacaoCustodiaDas: false,
      custodiaDas: { numeroDeclaracao: entrada.numeroDeclaracao, portalClientId: entrada.portalClientId, competencia: entrada.competencia, hash: guia.hash, modo: 'legado' } } };
    return [];
  }); trace = [];
  prisma.portalClient.findUnique.mockResolvedValue(company);
  prisma.guide.findFirst.mockResolvedValue(null);
  prisma.guide.deleteMany.mockImplementation(async () => { trace.push('cleanup'); return { count: 0 }; });
  prisma.companyMonthlyCircular.findFirst.mockResolvedValue({ id: 'circular' });
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ id: 'circular', portalClientId: company.id, competencia: input.competencia, lockedAt: '2026-11-01', updatedAt: new Date('2026-11-14T12:00:00Z'), pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'declaracao-123', serproSyncStatus: null });
  prisma.companyMonthlyCircular.upsert.mockImplementation(async () => { trace.push('circular'); return { id: 'circular' }; });
  prisma.companyMonthlyCircular.updateMany.mockImplementation(async () => { trace.push('circular'); return { count: 1 }; });
  getResolvedSerproCredentials.mockResolvedValue({ certificate: { document: '98765432000198' } });
  post = jest.fn(async () => { trace.push('provider'); return response(); });
  SerproHttpClient.mockImplementation(() => ({ post: async (path, payload, options) => options.validarDocumento(await post(path, payload)) }));
  createOrUpdateGuideFromProcessing.mockImplementation(async data => {
    trace.push('document');
    return (mockGuide = { ...data.parsed, ...data, id: data.existingGuideId || 'guide-new', valor: data.parsed.valor, competencia: data.parsed.competencia, tipo: 'SIMPLES' });
  });
  generateEntriesFromCircular.mockImplementation(async () => { trace.push('accounting'); return { ok: true, generatedEntries: [] }; });
});

test.each(['GERARDAS12', 'GERARDASCOBRANCA17'])('actual service builds /Emitir envelope for %s and preserves PDF/hash/ownership', async serviceId => {
  const result = await capturePgdasGuideForCompany({ ...input, serviceId, dataConsolidacao: '20261114' });
  expect(post).toHaveBeenCalledWith('/Emitir', {
    contratante: { numero: '98765432000198', tipo: 2 }, autorPedidoDados: { numero: '98765432000198', tipo: 2 },
    contribuinte: { numero: company.cnpj, tipo: 2 }, pedidoDados: { idSistema: 'PGDASD', idServico: serviceId, versaoSistema: '1.0', dados: JSON.stringify({ periodoApuracao: '202610', dataConsolidacao: '20261114' }) },
  });
  expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledWith(expect.objectContaining({
    portalClientId: company.id, legacyCompanyId: 'legacy-a', pdfBytes: bytes,
    hash: createHash('sha256').update(bytes).digest('hex'), status: 'PENDING', source: 'SERPRO', paymentStatus: 'OPEN',
    sourceFileId: `serpro:pgdasd:${serviceId}:${company.cnpj}:2026-10:DAS-44`,
    parsed: expect.objectContaining({ competencia: '2026-10', tipo: 'SIMPLES', valor: 125.5, vencimento: '2026-11-20T00:00:00.000Z' }),
  }));
  expect(result).toMatchObject({ company: { id: company.id }, guide: { guideId: 'guide-new', companyId: company.id }, accounting: { ok: true }, integration: { servico: serviceId } });
  expect(trace).toEqual(['provider', 'document', 'custody', 'accounting']);
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
  expect(generateEntriesFromCircular).toHaveBeenCalledWith(expect.objectContaining({ versaoFiscal: { numeroDeclaracao: '123', pgdasDeclaracaoFileId: 'declaracao-123' } }));
  expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  expect(registrarCustodiaDasPgdas).toHaveBeenCalledTimes(1);
  expect(result.guide.status).toBe('PROCESSED');
});

test('stored PDF is reused, scoped to company/month and excluding installments, without provider or writes', async () => {
  prisma.guide.findFirst.mockImplementation(guiasAtivas({ id: 'stored', portalClientId: company.id, competencia: '2026-10', tipo: 'SIMPLES', pdfBytes: bytes, source: 'SERPRO', status: 'PROCESSED', paymentStatus: 'PAID', hash: createHash('sha256').update(bytes).digest('hex'), extracted: { custodiaDas: { numeroDeclaracao: '123', portalClientId: company.id, competencia: '2026-10', hash: createHash('sha256').update(bytes).digest('hex') } } }));
  expect(await capturePgdasGuideForCompany(input)).toMatchObject({ reutilizado: true, integration: { chamadaSerpro: false }, guide: { guideId: 'stored', paymentStatus: 'PAID' } });
  expect(prisma.guide.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ portalClientId: company.id, competencia: '2026-10', parcelamentoId: null }), orderBy: { updatedAt: 'desc' } }));
  expect(SerproHttpClient).not.toHaveBeenCalled(); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
});
test('storageKey alone does not establish reusable local PDF', async () => {
  prisma.guide.findFirst.mockImplementation(guiasAtivas({ id: 'stored', storageKey: 'private/key', pdfBytes: null },null));
  expect(await capturePgdasGuideForCompany(input)).not.toHaveProperty('reutilizado'); expect(post).toHaveBeenCalledTimes(1);
});
test.each([{ atualizar: true }, { existingGuideId: 'stored' }, { dataConsolidacao: '20261114' }])('explicit request bypasses reuse: %j', async extra => {
  if (extra.existingGuideId) prisma.guide.findUnique.mockResolvedValueOnce({ id: 'stored', portalClientId: company.id,
    competencia: input.competencia, tipo: 'SIMPLES', source: 'SERPRO', status: 'PROCESSED', extracted: { pgdasNumeroDeclaracao: '123' } });
  if (extra.existingGuideId) {
    await expect(capturePgdasGuideForCompany({ ...input, ...extra })).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    expect(post).not.toHaveBeenCalled();
  } else {
    await capturePgdasGuideForCompany({ ...input, ...extra });
    expect(post).toHaveBeenCalledTimes(1);
  }
  expect(prisma.guide.findFirst).toHaveBeenCalledTimes(extra.existingGuideId ? 2 : 3);
  expect(prisma.guide.findFirst.mock.calls[0][0].where).toEqual({portalClientId:company.id,competencia:'2026-10',tipo:'SIMPLES',parcelamentoId:null,numeroParcela:null,parcela:null,status:'CANCELLED'});
  expect(prisma.guide.findFirst.mock.calls[1][0].where).toEqual({ portalClientId: company.id, competencia: '2026-10', tipo: 'SIMPLES', source: 'SERPRO', parcelamentoId: null, status: { in: ['PENDING', 'PROCESSED'] } });
  if (!extra.existingGuideId) expect(prisma.guide.findFirst.mock.calls[2][0].where).toHaveProperty('sourceFileId');
});
test('same source identity preserves paid metadata while replacing documentary bytes', async () => {
  prisma.guide.findFirst.mockImplementation(guiasAtivas({ id: 'stored', paymentStatus: 'PAID', paymentStatusSource: 'MANUAL', paymentConfirmedAt: new Date('2026-11-01') }));
  await capturePgdasGuideForCompany({ ...input, atualizar: true });
  expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledWith(expect.objectContaining({ existingGuideId: 'stored', paymentStatus: 'PAID', paymentStatusSource: 'MANUAL', pdfBytes: bytes }));
});
test.each([
  [{ portalClientId: '' }, 'PORTAL_COMPANY_ID_REQUIRED'],
  [{ competencia: 'invalid' }, 'SERPRO_INVALID_COMPETENCIA'],
])('invalid request fails before provider: %j', async (extra, code) => {
  await expect(capturePgdasGuideForCompany({ ...input, ...extra })).rejects.toMatchObject({ code });
  expect(prisma.portalClient.findUnique).not.toHaveBeenCalled(); expect(post).not.toHaveBeenCalled();
});
test('company missing and credentials unavailable fail before external effect', async () => {
  prisma.portalClient.findUnique.mockResolvedValueOnce(null);
  await expect(capturePgdasGuideForCompany(input)).rejects.toMatchObject({ code: 'PORTAL_COMPANY_NOT_FOUND' });
  getResolvedSerproCredentials.mockRejectedValueOnce(Error('credential unavailable'));
  await expect(capturePgdasGuideForCompany(input)).rejects.toThrow('credential unavailable');
  expect(post).not.toHaveBeenCalled(); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
});
test.each(['ETIMEDOUT', 'SERPRO_PROCURACAO_INATIVA'])('provider rejects %s without local document persistence or service-level retry', async code => {
  const failure = Object.assign(Error('synthetic external failure'), { code }); post.mockRejectedValue(failure);
  await expect(capturePgdasGuideForCompany(input)).rejects.toBe(failure);
  expect(post).toHaveBeenCalledTimes(1); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled(); expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled(); expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
});
test('provider success followed by document write failure propagates, without circular/accounting/cleanup', async () => {
  createOrUpdateGuideFromProcessing.mockRejectedValue(Error('document unavailable'));
  await expect(capturePgdasGuideForCompany(input)).rejects.toThrow('document unavailable');
  expect(post).toHaveBeenCalledTimes(1); expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled(); expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled(); expect(generateEntriesFromCircular).not.toHaveBeenCalled(); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});
test('circular failure follows document write; there is no compensating document write here', async () => {
  const custody = registrarCustodiaDasPgdas.getMockImplementation();
  registrarCustodiaDasPgdas.mockImplementationOnce(async (...args) => {
    const result = await custody(...args);
    prisma.companyMonthlyCircular.findUnique.mockRejectedValueOnce(Error('circular unavailable'));
    return result;
  });
  await expect(capturePgdasGuideForCompany(input)).rejects.toThrow('circular unavailable');
  expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(1); expect(generateEntriesFromCircular).not.toHaveBeenCalled(); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});
test('provision failure returns partial accounting outcome and preserves prior document history', async () => {
  generateEntriesFromCircular.mockRejectedValue(Object.assign(Error('closed period'), { code: 'MES_FECHADO' }));
  expect(await capturePgdasGuideForCompany(input)).toMatchObject({ guide: { guideId: 'guide-new' }, accounting: { ok: false, error: 'MES_FECHADO', reason: 'closed period' } });
  expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  expect(generateEntriesFromCircular).toHaveBeenCalledTimes(1);
  expect(trace).toEqual(['provider', 'document', 'custody']);
});
test('document-only path does not update circular/provision or delete prior guides', async () => {
  expect(await capturePgdasGuideForCompany({ ...input, somenteDocumentos: true })).toMatchObject({ circular: { lockedAt: '2026-11-01' }, accounting: { skipped: true, somenteDocumentos: true } });
  expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(1); expect(generateEntriesFromCircular).not.toHaveBeenCalled(); expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled(); expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled(); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});
test.each([
  [{ mensagens: [{ texto: 'nao foram encontrados debitos' }] }, 'SERPRO_PGDASD_NO_DEBTS_FOUND'],
  [{ mensagens: [{ texto: 'nao ha declaracao transmitida para o periodo informado' }] }, 'SERPRO_PGDASD_DECLARATION_NOT_TRANSMITTED'],
  [{}, 'SERPRO_PGDASD_PDF_NOT_FOUND'],
])('response without PDF retains refusal identity %s', async (payload, code) => {
  post.mockResolvedValue(payload); await expect(capturePgdasGuideForCompany(input)).rejects.toMatchObject({ code });
  expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
});

beforeEach(()=>{
 prisma.apuracaoSnapshot={findUnique:jest.fn(async()=>null)};
 prisma.appSetting={findMany:jest.fn(async()=>[])};
 adaptarGuias(prisma);
});

// Only these exact synthetic bytes represent this fiscal identity; unknown bytes are refused.
jest.mock('pdf-parse/lib/pdf-parse.js', () => async input => {
  if (!Buffer.from(input).equals(Buffer.from('%PDF-1.4\n' + 'synthetic fixture '.repeat(20)))) throw Error('Unknown synthetic PDF bytes');
  return { numpages: 1, text: 'CNPJ: 12345678000199\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123' };
});
import { comContextoSerpro } from '../serproCallContext.js';
import {adaptarGuias} from './fixtureCandidatosDas.js';
jest.mock('../../../../composition/custodiaSn.js',()=>({validarIdentidadeDasPgdas: jest.requireActual('../../../../composition/custodiaSn.js').validarIdentidadeDasPgdas, prepararCustodiaDasSistema: jest.requireActual('../../../../composition/custodiaSn.js').prepararCustodiaDasSistema, registrarCustodiaDasPgdas:jest.fn(async()=>[])}));
// Characterization, not recovery authorization. HTTP client/cache/capture are real; persistence,
// reservation, credentials, PDF parsing and accounting are explicit doubles in this suite.
// Documentary CAS/paid duplicates/closed periods remain covered by 44/442/443 PostgreSQL suites.
jest.mock('axios', () => ({ request: jest.fn(), isAxiosError: error => error?.isAxiosError === true }));
jest.mock('../SerproAuthService.js', () => ({ SerproAuthService: jest.fn(() => ({
  authenticate: jest.fn(async () => ({ accessToken: 'synthetic', jwtToken: 'synthetic' })),
  buildHttpsAgent: jest.fn(async () => null),
})) }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn(async () => ({
  baseUrl: 'https://invalid.test', timeoutMs: 10, certificate: { document: '98765432000198' },
})) }));
jest.mock('../SerproCallGuard.js', () => ({ autorizarChamada: jest.fn(), autorizarDespacho: jest.fn(), reservaDocumentoDas:jest.fn(async()=>({id:"reservation-444"})), concluirChamada: jest.fn() }));
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {
  $transaction: jest.fn(), $queryRaw: jest.fn(),
  apuracaoSnapshot: { findUnique: jest.fn(async()=>null) },
  portalClient: { findUnique: jest.fn() }, guide: { findMany: jest.fn(), findFirst: jest.fn(),findUnique:jest.fn(), deleteMany: jest.fn() },
  companyMonthlyCircular: { findFirst: jest.fn(), findUnique: jest.fn(),updateMany:jest.fn(), upsert: jest.fn() },
  serproChamada: { findMany: jest.fn(), findFirst: jest.fn() },
  serproRespostaCache: { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
  fiscalExecutionLog: { create: jest.fn(), update: jest.fn() },
} }));
jest.mock('../../../guides/GuideService.js', () => ({
  ...jest.requireActual('../../../guides/GuideService.js'),
  // Only this explicitly human unit fixture has a fiscal identity. This is not an ACL/SYSTEM proof.
  lerDasMensalParaInclusao: async (_db, entrada) => {
    if (entrada.autorId !== 'synthetic-human-unit') throw Object.assign(new Error('Fiscal fixture identity required'), {code:'DAS_VINCULO_FISCAL_NECESSARIO'});
    return null;
  }, createOrUpdateGuideFromProcessing: jest.fn(),
}));
jest.mock('../../../accounting/AccountingEntryGeneratorService.js', () => ({ generateEntriesFromCircular: jest.fn(), FONTE_VALOR_GUIA: 'GUIA' }));
jest.mock('../../circularAcrescimos.js', () => ({ gravarAcrescimoCircular: jest.fn() }));
jest.mock('../SerproDctfwebService.js', () => ({ syncSerproInssForCompany: jest.fn() }));
jest.mock('pdf-parse', () => jest.fn(async () => ({ text: '' })));

import axios from 'axios';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { autorizarChamada, autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { chaveResposta } from '../SerproRespostaCache.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { createOrUpdateGuideFromProcessing } from '../../../guides/GuideService.js';
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
import { FiscalManualRunService } from '../../FiscalManualRunService.js';

const company = { id: 'synthetic-444', companyId: 'legacy-444', cnpj: '12345678000199', razao: 'Synthetic 444' };
const bytes = Buffer.from('%PDF-1.4\n' + 'synthetic fixture '.repeat(20));
const body = {status:200,dados: { pdf: bytes.toString('base64'), numeroDocumento: 'DAS-444', valorTotal: 125.5, vencimento: '20261120' }};
const payload = serviceId => ({ contribuinte: { numero: company.cnpj }, pedidoDados: {
  idSistema: 'PGDASD', idServico: serviceId, dados: JSON.stringify({ periodoApuracao: '202610' }),
} });
let cache, preparedGuide;
beforeEach(() => {
  jest.resetAllMocks(); cache = new Map(); preparedGuide = null;
  prisma.$transaction.mockImplementation(async (fn, options) => {
    expect(options).toEqual({isolationLevel:'ReadCommitted',maxWait:10000,timeout:15000});
    return fn(prisma);
  });
  prisma.$queryRaw.mockImplementation(async parts => {
    expect(parts.join('')).toBe('SELECT 1 AS locked FROM pg_advisory_xact_lock(73517001)');
    return [{locked:1}];
  });
  prisma.guide.findMany.mockImplementation(async ({where,select}) => {
    expect(where).toEqual({source:'SERPRO',tipo:'SIMPLES',parcelamentoId:null,numeroParcela:null,parcela:null,
      status:{not:'CANCELLED'},extracted:{path:['preparacaoCustodiaDas'],equals:true}});
    expect(select).toEqual({extracted:true});
    return preparedGuide?.source==='SERPRO' && preparedGuide.tipo==='SIMPLES' && preparedGuide.status!=='CANCELLED'
      && preparedGuide.parcelamentoId==null && preparedGuide.numeroParcela==null && preparedGuide.parcela==null
      && preparedGuide.extracted?.preparacaoCustodiaDas===true ? [{extracted:preparedGuide.extracted}] : [];
  });
  prisma.serproChamada.findMany.mockImplementation(async ({where,select}) => {
    expect(select).toEqual({assinatura:true});
    const original=autorizarChamada.mock.calls.at(-1)?.[0];
    if(!original)return [];
    const row={id:'reservation-444',status:'reservada',assinatura:chaveResposta(original.payload,original.rota)};
    return where.OR.some(clause=>clause.id?.in?.includes(row.id)||clause.status?.in?.includes(row.status))
      ? [{assinatura:row.assinatura}] : [];
  });
  // resetAllMocks also resets the auth/credentials factories; restore explicitly below.
  prisma.serproRespostaCache.findUnique.mockImplementation(async ({ where }) => cache.get(where.chave) || null);
  prisma.serproRespostaCache.upsert.mockImplementation(async ({ where, create, update }) => { const row=cache.has(where.chave)?{...cache.get(where.chave),...update}:create; cache.set(where.chave,row); return row; });
  prisma.serproRespostaCache.deleteMany.mockImplementation(async ({ where }) => {
    let count=0;
    for(const [key,row] of cache) {
      const matchKey=typeof where.chave==='string'?key===where.chave:!where.chave?.notIn?.includes(key);
      if(matchKey&&(!where.expiraEm?.lte||row.expiraEm<=where.expiraEm.lte)){cache.delete(key);count++;}
    }
    return { count };
  });
  autorizarChamada.mockResolvedValue({ id: 'reservation-444', inicio: Date.now() });
  autorizarDespacho.mockResolvedValue(); concluirChamada.mockResolvedValue();
  axios.request.mockResolvedValue({ status: 200, data: body, headers: {} });
  prisma.portalClient.findUnique.mockResolvedValue(company);
  prisma.guide.findFirst.mockResolvedValue(null); prisma.guide.deleteMany.mockResolvedValue({ count: 0 });
    prisma.companyMonthlyCircular.findUnique.mockResolvedValue({id:'circular-444',portalClientId:company.id,competencia:'2026-10',pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'declaracao-123'});
  prisma.companyMonthlyCircular.updateMany.mockResolvedValue({count:1});
  prisma.companyMonthlyCircular.upsert.mockResolvedValue({ id: 'circular-444' });
  prisma.guide.findUnique.mockImplementation(async()=>{const call=createOrUpdateGuideFromProcessing.mock.results.at(-1);return call?call.value:null;});
  require('../SerproCallGuard.js').reservaDocumentoDas.mockResolvedValue({id:'reservation-444'});
  require('../../../../composition/custodiaSn.js').registrarCustodiaDasPgdas.mockResolvedValue([]);
  createOrUpdateGuideFromProcessing.mockImplementation(async data => (preparedGuide={ ...data.parsed, ...data, id: 'guide-444', valor: data.parsed.valor, competencia: data.parsed.competencia, tipo: 'SIMPLES' }));
  generateEntriesFromCircular.mockResolvedValue({ ok: true, generatedEntries: [] });
  prisma.fiscalExecutionLog.create.mockResolvedValue({ id: 'execution-444' });
  prisma.fiscalExecutionLog.update.mockResolvedValue({});
  getResolvedSerproCredentials.mockResolvedValue({ baseUrl: 'https://invalid.test', timeoutMs: 10, certificate: { document: '98765432000198' } });
  SerproAuthService.mockImplementation(() => ({ authenticate: async () => ({ accessToken: 'synthetic', jwtToken: 'synthetic' }), buildHttpsAgent: async () => null }));
  pdfParse.mockResolvedValue({ text: '' });
});
import { SerproAuthService } from '../SerproAuthService.js';
import { getResolvedSerproCredentials } from '../SerproRuntimeSettings.js';
import pdfParse from 'pdf-parse';

describe.each(['GERARDAS12', 'GERARDASCOBRANCA17'])('DAS 4.4.4 %s', serviceId => {
  const capture = () => capturePgdasGuideForCompany({ autorIdRecuperacao:'synthetic-human-unit', portalClientId: company.id, competencia: '2026-10', serviceId });

  test('HTTP 200 followed by cache failure leaves no document and never finalizes or retries', async () => {
    prisma.serproRespostaCache.upsert.mockRejectedValueOnce(Error('synthetic cache failure'));
    await expect(capture()).rejects.toMatchObject({ code: 'SERPRO_REGISTRO_INDETERMINADO' });
    expect(axios.request).toHaveBeenCalledTimes(1); expect(concluirChamada).not.toHaveBeenCalled();
    expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled(); expect(cache.size).toBe(0);
  });

  test('ledger finalization follows document custody; cached retry reconciles without new transport', async () => {
    const error = Object.assign(Error('synthetic ledger failure'), { code: 'SERPRO_REGISTRO_INDETERMINADO' });
    concluirChamada.mockRejectedValueOnce(error);
    await expect(capture()).rejects.toBe(error);
    expect(cache.size).toBe(1); expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(1);
    autorizarChamada.mockRejectedValue(Object.assign(Error('pending'), { code: 'SERPRO_CHAMADA_EM_ANDAMENTO' }));
    const result = await capture();
    expect(result).toMatchObject({ guide: { guideId: 'guide-444', companyId: company.id }, accounting: { ok: true } });
    expect(generateEntriesFromCircular).toHaveBeenCalledWith(expect.objectContaining({ versaoFiscal: { numeroDeclaracao: '123', pgdasDeclaracaoFileId: 'declaracao-123' } }));
    expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
    expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(2);
    expect(createOrUpdateGuideFromProcessing.mock.results.every(r => r.type === "return")).toBe(true);
    expect(axios.request).toHaveBeenCalledTimes(1); expect(autorizarChamada).toHaveBeenCalledTimes(1);
    expect(concluirChamada).toHaveBeenCalledTimes(2); // cached validation reconciles the same reservation
  });

  test('cached response without local guide permits local processing after document failure', async () => {
    createOrUpdateGuideFromProcessing.mockRejectedValueOnce(Error('synthetic document failure'));
    await expect(capture()).rejects.toThrow('synthetic document failure');
    expect(cache.size).toBe(1); expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
    expect(await capture()).toMatchObject({ guide: { guideId: 'guide-444' } });
    expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(2);
    expect(axios.request).toHaveBeenCalledTimes(1); expect(concluirChamada).toHaveBeenCalledTimes(2);
    expect(concluirChamada.mock.calls[0][1].erroCodigo).toBeTruthy();expect(concluirChamada.mock.calls[1][1]).toMatchObject({httpStatus:200,recuperada:true});
  });

  test('timeout propagates mapped DTO and finalizes uncertainty once, without caching or retrying', async () => {
    axios.request.mockRejectedValueOnce(Object.assign(Error('synthetic timeout'), { isAxiosError: true, code: 'ECONNABORTED' }));
    await expect(capture()).rejects.toMatchObject({ code: 'SERPRO_TIMEOUT', status: null, retryable: true });
    expect(concluirChamada).toHaveBeenCalledWith(expect.objectContaining({ id: 'reservation-444' }), expect.objectContaining({ httpStatus: null, erroCodigo: 'SERPRO_TIMEOUT' }));
    expect(concluirChamada).toHaveBeenCalledTimes(1); expect(axios.request).toHaveBeenCalledTimes(1);
    expect(cache.size).toBe(0); expect(createOrUpdateGuideFromProcessing).not.toHaveBeenCalled();
  });

  test('raw cache refuses a pending emission with divergent signature before transport', async () => {
    const data = payload(serviceId);
    cache.set(chaveResposta(data, '/Emitir'), { resposta: body, expiraEm: new Date(Date.now() + 60000) });
    prisma.serproChamada.findFirst.mockResolvedValue({ id: 'uncertain', status: 'incerta' });
    await expect(new SerproHttpClient().post('/Emitir', data, { raw: true })).rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
    expect(prisma.serproChamada.findFirst).toHaveBeenCalled(); expect(autorizarChamada).not.toHaveBeenCalled();
    expect(axios.request).not.toHaveBeenCalled(); expect(concluirChamada).not.toHaveBeenCalled();
  });

  test('manual execution is completed despite accounting.ok false; completed is not reconciliation', async () => {
    generateEntriesFromCircular.mockRejectedValue(Object.assign(Error('synthetic accounting failure'), { code: 'P2034' }));
    let captured;
    const service = new FiscalManualRunService({ captureGuides: async input => { captured = await capturePgdasGuideForCompany(input); return captured; } });
    // The HTTP consumer supplies authenticated SERPRO context; the service forwards no actor field.
    const result = await comContextoSerpro({userId:'synthetic-human-unit'},()=>service.executeAction('search_guides', company.id, '2026-10', { serviceId, userId:'synthetic-human-unit' }));
    expect(captured.accounting).toEqual({ ok: false, error: 'P2034', reason: 'synthetic accounting failure' });
    expect(result).toMatchObject({ status: 'completed', guidesCaptured: 1, circularUpdated: true, entriesGenerated: 0, executionLogId: 'execution-444' });
    expect(prisma.fiscalExecutionLog.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'execution-444' }, data: expect.objectContaining({ status: 'completed', entriesGenerated: 0 }) }));
    expect(axios.request).toHaveBeenCalledTimes(1);
  });
});

beforeEach(()=>{
 prisma.apuracaoSnapshot={findUnique:jest.fn(async()=>null)};
 prisma.appSetting={findMany:jest.fn(async()=>[])};
 adaptarGuias(prisma);
});

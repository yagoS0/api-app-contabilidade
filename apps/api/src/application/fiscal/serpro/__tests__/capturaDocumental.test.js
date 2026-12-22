// Only these exact synthetic bytes represent this fiscal identity; unknown bytes are refused.
jest.mock('pdf-parse/lib/pdf-parse.js', () => async input => {
  if (!Buffer.from(input).equals(Buffer.from('%PDF-' + 'test'.repeat(50)))) throw Error('Unknown synthetic PDF bytes');
  return { numpages: 1, text: 'CNPJ: 12345678000199\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123' };
});
import {adaptarGuias} from './fixtureCandidatosDas.js';
jest.mock('../../../../composition/custodiaSn.js',()=>({validarIdentidadeDasPgdas: jest.requireActual('../../../../composition/custodiaSn.js').validarIdentidadeDasPgdas, prepararCustodiaDasSistema: jest.requireActual('../../../../composition/custodiaSn.js').prepararCustodiaDasSistema, registrarCustodiaDasPgdas:jest.fn(async()=>[])}));
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {
 apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
 appSetting: { findMany: jest.fn(async () => []) },
 portalClient: { findUnique: jest.fn(async () => ({ id: 'a', cnpj: '12345678000199' })) },
 serproChamada:{findFirst:jest.fn(async()=>null)}, guide: { findUnique:jest.fn(async()=>({id:'g'})), findFirst: jest.fn(async () => null), deleteMany: jest.fn() },
 companyMonthlyCircular: { findUnique: jest.fn(async () => ({ id: 'circular-a', portalClientId: 'a', competencia: '2026-10', lockedAt: '2026-10-01', receitaBruta: 900, updatedAt: new Date('2026-11-14T12:00:00Z'), pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'declaracao-123', serproSyncStatus: null })), upsert: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) },
} }));
jest.mock('../reutilizarGuia.js', () => ({ reutilizarGuia: jest.fn(async () => null) }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: '12345678000199' } }) }));
jest.mock('../SerproPgdasdService.js', () => ({ SERPRO_PGDASD_SERVICE_NORMAL: 'GERARDAS12', SERPRO_PGDASD_SERVICE_COBRANCA: 'GERARDASCOBRANCA17', SerproPgdasdService: jest.fn(() => ({ emitirDasNormal: async input => input.validarDocumento({status:200,dados:{pdf: Buffer.from('%PDF-' + 'test'.repeat(50)).toString('base64'), valorTotal: 100, numeroDocumento:'123', vencimento:'20261120'}}) })) }));
jest.mock('../../../guides/GuideService.js', () => ({ lerDasMensalParaInclusao: async () => null, createOrUpdateGuideFromProcessing: jest.fn(async () => ({ id: 'g' })), hashPdf: buffer => require('node:crypto').createHash('sha256').update(buffer).digest('hex'), toGuideResponse: g => ({ guideId: g.id }), PUBLICO: { ESCRITORIO: 'ESCRITORIO' } }));
jest.mock('../../../accounting/AccountingEntryGeneratorService.js', () => ({ generateEntriesFromCircular: jest.fn(async () => ({ ok: true })), FONTE_VALOR_GUIA: 'GUIA' }));
jest.mock('../../circularAcrescimos.js', () => ({ gravarAcrescimoCircular: jest.fn() }));
jest.mock('pdf-parse', () => jest.fn(async () => ({ text: '' })));
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
import { createOrUpdateGuideFromProcessing } from '../../../guides/GuideService.js';
import { gravarAcrescimoCircular } from '../../circularAcrescimos.js';
beforeEach(() => {
 // A fixture de outubro exercita DAS normal antes do vencimento de novembro.
 jest.useFakeTimers({ now: new Date('2026-11-14T12:00:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
 jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());
test('captura documental salva DAS sem sobrescrever circular, gerar lançamentos ou excluir guias', async () => {
 const r = await capturePgdasGuideForCompany({ portalClientId: 'a', competencia: '2026-10', somenteDocumentos: true });
 expect(r.guide.guideId).toBe('g');
 expect(r.circular).toMatchObject({ lockedAt: '2026-10-01', receitaBruta: 900 });
 expect(createOrUpdateGuideFromProcessing).toHaveBeenCalledTimes(1);
 expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
 expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
 expect(generateEntriesFromCircular).not.toHaveBeenCalled();
 expect(gravarAcrescimoCircular).not.toHaveBeenCalled();
 expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
});
test('captura com declaração completa conserva geração contábil sem sobrescrever a fonte', async () => {
 await capturePgdasGuideForCompany({ portalClientId: 'a', competencia: '2026-10' });
 expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
 expect(prisma.companyMonthlyCircular.updateMany).not.toHaveBeenCalled();
 expect(generateEntriesFromCircular).toHaveBeenCalledWith(expect.objectContaining({ versaoFiscal: { numeroDeclaracao: '123', pgdasDeclaracaoFileId: 'declaracao-123' } }));
 expect(generateEntriesFromCircular).toHaveBeenCalledTimes(1);
});

beforeEach(()=>adaptarGuias(prisma));

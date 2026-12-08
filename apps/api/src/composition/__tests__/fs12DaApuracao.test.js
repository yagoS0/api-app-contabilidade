jest.mock('../../modules/fiscal/publicFs12.js', () => ({ consultarFs12DaApuracao: jest.fn(), confirmarFs12DaApuracao: jest.fn() }));
jest.mock('../../modules/fiscal/infrastructure/prisma/fs12DaApuracao.js', () => ({ criarPersistenciaFs12: () => ({
  transacionar: async fn => fn({ autorizar: async () => {}, hash: v => v, lerContexto: async () => 'contexto' }),
}) }));
jest.mock('../../modules/fiscal/publicPgdas.js', () => ({ consultarFolhaDocumentalPgdas: jest.fn() }));
jest.mock('../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js', () => ({ lerFontesRbt12: jest.fn() }));
jest.mock('../../infrastructure/db/prisma.js', () => ({ prisma: { marcador: 'db-sintetico',
  companyDocument: { findMany: jest.fn(async () => []) }, guide: { findMany: jest.fn(async () => []) },
  entregaObrigacaoArquivo: { findMany: jest.fn(async () => []) } } }));
jest.mock('../documentosPgdas.js', () => ({ lerDocumentoPgdas: jest.fn() }));
jest.mock('../../modules/guides/public.js', () => ({ lerRecolhimentosFolhaFiscal: jest.fn() }));
jest.mock('../../modules/accounting/public.js', () => ({ lerFatosFolhaFiscal: jest.fn() }));
import { consultarSerieFs12DaApuracao } from '../fs12DaApuracao.js';
import { consultarFs12DaApuracao } from '../../modules/fiscal/publicFs12.js';
import { consultarFolhaDocumentalPgdas } from '../../modules/fiscal/publicPgdas.js';
import { lerFatosFolhaFiscal } from '../../modules/accounting/public.js';
import { prisma } from '../../infrastructure/db/prisma.js';

test('composição conecta porta pública contábil somente à consulta autorizada', async () => {
  const entrada = { portalClientId: 'sintetica', competencia: '2026-11', autorId: 'contador' };
  consultarFs12DaApuracao.mockResolvedValue({ politica: { janela: { competencias: ['2026-10'] } },
    contextoRevisao: 'contexto', historico: [], confirmacao: null });
  lerFatosFolhaFiscal.mockResolvedValue({ candidatos: [], cobertura: [], componentes: [] });
  consultarFolhaDocumentalPgdas.mockImplementation(async (e, p) => ({ contabilidade: await p.lerFatosContabeis(e), confirmada: false }));
  const r = await consultarSerieFs12DaApuracao(entrada);
  expect(lerFatosFolhaFiscal).toHaveBeenCalledWith(prisma, { ...entrada, meses: ['2026-10'] });
  expect(r.documental.confirmada).toBe(false); expect(r.confirmacao).toBeNull();
});
test('recusa de autorização inicial não consulta fatos contábeis', async () => {
  lerFatosFolhaFiscal.mockClear();
  consultarFs12DaApuracao.mockRejectedValue(new Error('Acesso negado'));
  await expect(consultarSerieFs12DaApuracao({ portalClientId: 'outra' })).rejects.toThrow('Acesso negado');
  expect(lerFatosFolhaFiscal).not.toHaveBeenCalled();
});

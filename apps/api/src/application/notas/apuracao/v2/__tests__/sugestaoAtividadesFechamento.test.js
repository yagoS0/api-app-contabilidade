jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../../composition/sugestaoAtividadesPgdas.js', () => ({ sugestaoAtividadesPgdas: jest.fn() }));
jest.mock('../../../../../composition/composicaoRbt12.js', () => ({ comDocumentosRbt12: run => run() }));
jest.mock('../RbtExtratoService.js', () => ({ getRbt12: jest.fn(async () => ({ rbt12: null, origem: 'INCOMPLETA' })) }));
jest.mock('../ApuracaoConfigMemoryService.js', () => ({ lerConfigMemory: jest.fn(async () => ({ folhaMensal12: [{ pa: '2026-09', valor: 321 }] })) }));
jest.mock('../AtividadeResolver.js', () => ({ montarAtividadesDefault: jest.fn(async () => ({ atividades: [
  { idAtividade: 1, mercado: 'INTERNO', valorInterno: 123, valorExterno: 0 },
], semMapeamento: [] })) }));
jest.mock('../DisparidadeService.js', () => ({ detectarDisparidades: jest.fn(async () => []) }));
jest.mock('../FolhaDerivadaService.js', () => ({ derivarFolha12m: jest.fn(async () => null) }));
jest.mock('../../../../../composition/opcaoApuracaoCompetencia.js', () => ({ resolverOpcaoDaCompetencia: jest.fn(async () => ({ valor: null, comprovada: false })) }));
import { getDadosFechamento } from '../FechamentoService.js';
import { sugestaoAtividadesPgdas } from '../../../../../composition/sugestaoAtividadesPgdas.js';

function fixture() {
  const db = {
    portalClient: { findUnique: jest.fn(async () => ({ id: 'sintetica', cnpj: '11222333000181', companyId: null })) },
    cadastroFiscal: { findUnique: jest.fn(async () => null) },
    companyMonthlyCircular: { findUnique: jest.fn(async () => null) },
    entregaObrigacaoArquivo: { findUnique: jest.fn(async () => null) },
    portalInvoice: { findMany: jest.fn(async () => []) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
  };
  return { portalClientId: 'sintetica', competencia: '2026-10', db };
}
beforeEach(() => { jest.clearAllMocks(); sugestaoAtividadesPgdas.mockResolvedValue({ situacao: 'SUGESTAO', confirmada: false, atividades: [{ idAtividade: 8, valorInterno: null, valorExterno: null }] }); });
test('GET adiciona sugestão pública sem substituir receitas atuais, folha ou opção', async () => {
  const args = fixture(); const r = await getDadosFechamento(args);
  expect(r.sugestaoAtividades.confirmada).toBe(false);
  expect(r.atividades).toEqual([{ idAtividade: 1, mercado: 'INTERNO', valorInterno: 123, valorExterno: 0 }]);
  expect(r.folhaMensal12).toEqual([{ pa: '2026-09', valor: 321 }]);
  expect(r.opcaoApuracao.comprovada).toBe(false);
  expect(sugestaoAtividadesPgdas).toHaveBeenCalledWith({ portalClientId: args.portalClientId, competencia: args.competencia }, args.db);
});
test('preparação automática/lote não incorpora sugestão humana nem abre documentos históricos', async () => {
  const r = await getDadosFechamento({ ...fixture(), preparacaoAutomatica: true });
  expect(r).not.toHaveProperty('sugestaoAtividades');
  expect(sugestaoAtividadesPgdas).not.toHaveBeenCalled();
});

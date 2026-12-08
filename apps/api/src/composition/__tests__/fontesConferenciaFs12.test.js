jest.mock('../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../application/companies/CompanyDocumentsService.js', () => ({ baixarBuffer: jest.fn() }));
jest.mock('../../modules/accounting/public.js', () => ({ lerFatosFolhaFiscal: jest.fn() }));
jest.mock('../../modules/guides/public.js', () => ({ lerRecolhimentosFolhaFiscal: jest.fn() }));
jest.mock('../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js', () => ({ lerFontesRbt12: jest.fn() }));
jest.mock('../../modules/fiscal/publicPgdas.js', () => ({ consultarFolhaDocumentalPgdas: jest.fn() }));
import { lerFatosFolhaFiscal } from '../../modules/accounting/public.js';
import { lerRecolhimentosFolhaFiscal } from '../../modules/guides/public.js';
import { lerFontesRbt12 } from '../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { consultarFolhaDocumentalPgdas } from '../../modules/fiscal/publicPgdas.js';
import { comFontesFs12, prepararFontesFs12, revalidarFontesFs12, comFontesDaRevisaoFs12 } from '../fontesConferenciaFs12.js';

function fixture() {
  const entrada = { portalClientId: 'sintetica', competencia: '2026-11', autorId: 'contador' }, meses = ['2026-10'];
  const docs = [{ id: 'd', portalClientId: entrada.portalClientId, nome: 'Evidência sintética', createdAt: '2026-11-01', fileKey: 'documentos/sintetica/d.pdf' }];
  const db = { $transaction: jest.fn(), portalClient: { findUnique: jest.fn(async () => ({ id: entrada.portalClientId, cnpj: '11222333000181' })) },
    companyDocument: { findMany: jest.fn(async () => docs) }, apuracaoFs12Revisao: { findFirst: jest.fn(async () => ({ id: 'manual' })) },
    appSetting: { findUnique: jest.fn(async () => null) } };
  const tipos = ['REMUNERACOES', 'PRO_LABORE', 'CPP_DAS', 'CPP_FORA_DAS', 'FGTS'];
  const selecao = { versao: 1, confirmado: true, referencia: 'Página sintética conferida', itens: [],
    cobertura: tipos.map(tipo => ({ mes: meses[0], tipo, completa: true, conferenciaDocumental: true, zeroComprovado: true, referencia: 'Página 1', documentoId: 'd' })) };
  const baixar = jest.fn(async () => ({ doc: docs[0], buffer: Buffer.from('%PDF-sintetico') }));
  const parsePdf = jest.fn(async () => ({ numpages: 1, text: 'CNPJ: 11.222.333/0001-81 Competência 10/2026' }));
  lerFatosFolhaFiscal.mockResolvedValue({ candidatos: [], limitado: false });
  lerRecolhimentosFolhaFiscal.mockResolvedValue({ componentes: [], cobertura: [], pendencias: [], limitado: false });
  lerFontesRbt12.mockResolvedValue({ manifesto: 'original', fontes: [] });
  consultarFolhaDocumentalPgdas.mockResolvedValue({ meses: [], tributosDeclarados: [] });
  return { entrada, meses, docs, db, selecao, baixar, parsePdf };
}
beforeEach(() => jest.clearAllMocks());
test('tamanho documental conhecido acima do limite é recusado antes de baixar ou extrair', async () => {
  const f = fixture(); f.docs[0].bytes = 5 * 1024 * 1024 + 1;
  await expect(comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f))).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  expect(f.baixar).not.toHaveBeenCalled(); expect(f.parsePdf).not.toHaveBeenCalled();
});
test('prepara conteúdo fora da transação; releitura na transação não baixa nem extrai novamente', async () => {
  const f = fixture();
  await comFontesFs12(async () => {
    const p = await prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f);
    expect(p.origem).toBe('CONFERENCIA_HUMANA_DOCUMENTAL'); expect(p.resultado.completa).toBe(true);
    expect(p.resultado.confirmada).toBe(false);
    const tx = { ...f.db }; delete tx.$transaction;
    expect(await revalidarFontesFs12(tx, f.entrada, f.selecao, f.meses)).toBe(p);
    expect(f.baixar).toHaveBeenCalledTimes(1); expect(f.parsePdf).toHaveBeenCalledTimes(1);
    f.docs[0].nome = 'Fonte substituída';
    await expect(revalidarFontesFs12(tx, f.entrada, f.selecao, f.meses)).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  });
});
test('não reutiliza cache entre chamadas e recusa PDF ausente ou identidade incompatível', async () => {
  const f = fixture();
  await comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f));
  await expect(comFontesFs12(() => revalidarFontesFs12(f.db, f.entrada, f.selecao, f.meses))).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  f.parsePdf.mockResolvedValue({ numpages: 1, text: 'CNPJ: 99.888.777/0001-66 10/2026' });
  await expect(comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f))).rejects.toThrow();
  f.baixar.mockRejectedValue(new Error('PDF ausente'));
  await expect(comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f))).rejects.toThrow('PDF ausente');
});
test('revisão manual legada não exige fonte e não abre documentos', async () => {
  const f = fixture(), run = jest.fn(async () => 'legado');
  expect(await comFontesDaRevisaoFs12(f.entrada, { db: f.db }, run)).toBe('legado');
  expect(f.baixar).not.toHaveBeenCalled(); expect(f.db.companyDocument.findMany).not.toHaveBeenCalled();
});

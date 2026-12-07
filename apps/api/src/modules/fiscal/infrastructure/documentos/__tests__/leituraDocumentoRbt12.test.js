import { criarLeituraDocumentoRbt12, LIMITE_PDF_RBT12 } from '../leituraDocumentoRbt12.js';
import PDFDocument from 'pdfkit';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
const identidade = 'CNPJ da Matriz: 12.345.678/0001-90 Número da Declaração: 12345678000190202611001 Período de Apuração: 11/2026 ';
const texto = identidade + '2.2.1) Mercado Interno 10/2026 100,00 2.2.2) Mercado Externo 10/2026 0,00 2.3)';
const fonte = { portalClientId: 'p', cnpj: '12345678000190', numeroDeclaracao: '12345678000190202611001', competencia: '2026-11', storageKey: 'serpro/pgdas/p/2026-11/PGDAS_DECLARACAO-file.pdf' };
const reserva = { reservarArquivo: () => true };

test('projeção do PA usa somente RPA identificada; não substitui por tabela histórica nem acessa arquivo', async () => {
  const downloadBuffer = jest.fn(), parsePdf = jest.fn();
  const ler = criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf });
  const rawText = texto + ' Receita Bruta do PA (RPA) - Competência: 200,00 50,00 250,00';
  const result = await ler({ ...fonte, rawText }, { periodos: ['2026-11'], somenteReceitaAtual: true, reservarArquivo: () => false });
  expect(result).toMatchObject({ meio: 'TEXTO_SALVO', erro: null, receitas: [{ pa: '2026-11', valorInterno: 200, valorExterno: 50 }] });
  const ausente = await ler({ ...fonte, rawText: texto.replaceAll('10/2026', '11/2026') }, { periodos: ['2026-11'], somenteReceitaAtual: true, reservarArquivo: () => false });
  expect(ausente.receitas).toEqual([]); expect(ausente.erro).not.toBeNull();
  const conflitante = await ler({ ...fonte, rawText: rawText + ' Receita Bruta do PA (RPA) - Competência: 210,00 50,00 260,00' },
    { periodos: ['2026-11'], somenteReceitaAtual: true, reservarArquivo: () => false });
  expect(conflitante.receitas).toEqual([]); expect(conflitante.erro).not.toBeNull();
  expect(downloadBuffer).not.toHaveBeenCalled(); expect(parsePdf).not.toHaveBeenCalled();
});

test('recupera receitas de PDF sintético com o parser real instalado', async () => {
  const buffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ compress: false });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(10).text(identidade + '2.2.1) Mercado Interno\n10/2026 100,00\n2.2.2) Mercado Externo\n10/2026 0,00\n2.3)');
    doc.end();
  });
  const parsePdf = jest.fn(pdfParse);
  const resultado = await criarLeituraDocumentoRbt12({ downloadBuffer: async () => buffer, parsePdf })(fonte, reserva);
  expect(parsePdf.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
  expect(Buffer.isBuffer(parsePdf.mock.calls[0][0])).toBe(false);
  expect(resultado).toMatchObject({ meio: 'PDF_LOCAL', erro: null, receitas: [{ pa: '2026-10', valorInterno: 100, valorExterno: 0 }] });
});
test('recupera PDF legível, mercados explícitos e nunca chama fiscal', async () => {
  const downloadBuffer = jest.fn(async () => Buffer.from('%PDF-1.4')), parsePdf = jest.fn(async () => ({ text: texto, numpages: 2 }));
  const r = await criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf })(fonte, reserva);
  expect(r.receitas).toEqual([{ pa: '2026-10', valorInterno: 100, valorExterno: 0 }]);
  expect(downloadBuffer).toHaveBeenCalledWith({ key: fonte.storageKey }); expect(r.meio).toBe('PDF_LOCAL');
});
test('texto completo evita PDF e parcial sobrevive a erro individual', async () => {
  const downloadBuffer = jest.fn(async () => { throw Error('private'); }), parsePdf = jest.fn();
  const ler = criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf });
  const interno = Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(2, '0')}/2025 0,00`).join(' ');
  expect((await ler({ ...fonte, rawText: `${identidade}2.2.1) Mercado Interno ${interno} 2.2.2) Mercado Externo ${interno} 2.3)` }, reserva)).receitas).toHaveLength(12);
  expect(downloadBuffer).not.toHaveBeenCalled();
  expect(await ler({ ...fonte, rawText: texto }, reserva)).toMatchObject({ erro: 'PDF_ARMAZENAMENTO_INDISPONIVEL', receitas: [{ valorInterno: 100 }] });
});
test('vínculo de outra empresa, arquivo ausente e limite não baixam', async () => {
  const downloadBuffer = jest.fn(), parsePdf = jest.fn(); const ler = criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf });
  expect((await ler({ ...fonte, storageKey: fonte.storageKey.replace('/p/', '/other/') }, reserva)).erro).toBe('VINCULO_DOCUMENTAL_INVALIDO');
  expect((await ler({ ...fonte, storageKey: null }, reserva)).erro).toBe('PDF_AUSENTE');
  expect((await ler(fonte, { reservarArquivo: () => false })).erro).toBe('LIMITE_ARQUIVOS');
  expect(downloadBuffer).not.toHaveBeenCalled();
});
test('PDF ilegível e tamanho excedido não inventam zero', async () => {
  const downloadBuffer = jest.fn(async () => Buffer.from('%PDF-1.4')), parsePdf = jest.fn(async () => ({ text: identidade + 'sem tabela' }));
  const ler = criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf });
  expect(await ler(fonte, reserva)).toMatchObject({ receitas: [], erro: 'RECEITAS_NAO_LEGIVEIS' });
  parsePdf.mockClear(); downloadBuffer.mockResolvedValue(Buffer.alloc(LIMITE_PDF_RBT12 + 1));
  expect((await ler(fonte, reserva)).erro).toBe('PDF_MUITO_GRANDE'); expect(parsePdf).not.toHaveBeenCalled();
});

test.each([
  ['CNPJ da Matriz: 12.345.678/0001-90', 'CNPJ da Matriz: 98.765.432/0001-10'],
  ['12345678000190202611001', '12345678000190202611002'],
  ['Período de Apuração: 11/2026', 'Período de Apuração: 10/2026'],
])('identidade divergente impede consumo do texto e PDF: %s', async (de, para) => {
  const outro = texto.replace(de, para);
  const ler = criarLeituraDocumentoRbt12({ downloadBuffer: async () => Buffer.from('%PDF-1.4'), parsePdf: async () => ({ text: outro }) });
  expect(await ler({ ...fonte, rawText: outro }, reserva)).toMatchObject({ receitas: [], erro: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' });
});

test('não sobrescreve receita divergente entre texto e PDF da mesma identidade', async () => {
  const ler = criarLeituraDocumentoRbt12({ downloadBuffer: async () => Buffer.from('%PDF-1.4'), parsePdf: async () => ({ text: texto.replace('100,00', '200,00') }) });
  expect((await ler({ ...fonte, rawText: texto }, reserva)).receitas.map(r => r.valorInterno)).toEqual([100, 200]);
});

test('identidade aceita rótulo PGDAS Período de Apuração (PA) com quebra, sem perder confronto do período', async () => {
  const realista = texto.replace('Período de Apuração: 11/2026', 'Período de Apuração (PA):\n11/2026');
  const downloadBuffer = jest.fn();
  const ler = criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf: jest.fn() });
  expect(await ler({ ...fonte, rawText: realista }, { ...reserva, periodos: ['2026-10'] })).toMatchObject({ meio: 'TEXTO_SALVO', erro: null, receitas: [{ valorInterno: 100 }] });
  expect(downloadBuffer).not.toHaveBeenCalled();
  expect(await ler({ ...fonte, storageKey: null, rawText: realista.replace('11/2026', '08/2026') }, reserva)).toMatchObject({ receitas: [], erro: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' });
});

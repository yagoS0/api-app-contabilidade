import { parseArrecadacaoComposicao } from '../parseArrecadacao.js';

import PDFDocument from 'pdfkit';
import { emitirDarfDctfweb } from '../SerproDctfwebService.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../SerproRuntimeSettings.js', () => ({
  getResolvedSerproCredentials: async () => ({ certificate: { document: '12345678000199' } }),
}));

async function emitirSintetico(secao) {
  const pdf = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ compress: false }), chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks).toString('base64')));
    doc.on('error', reject);
    doc.text('DARF\n12.345.678/0001-99\nPeríodo de Apuração\n08/2026\nNúmero do Documento\n123456\n' + secao);
    doc.end();
  });
  SerproHttpClient.mockImplementation(() => ({ post: async () => ({ pdf }) }));
  return emitirDarfDctfweb({ contribuinteCnpj: '12345678000199', competencia: '2026-08' });
}

const titulo = 'Composição do Documento de Arrecadação';
const pis = '8109PIS - FATURAMENTO\n80,0010,002,0092,00';
const cofins = '2172COFINS\n1.000,00 20,00 3,00 1.023,00';
const ler = texto => parseArrecadacaoComposicao(texto, { estritoLp: true });

test('LP75 conserva encargos por linha, inclusive dois débitos do mesmo código', () => {
  const texto = [titulo, pis, cofins, '8109PIS\n12,0012,00', 'Totais', '1.092,0030,005,001.127,00'].join('\n');
  const r = ler(texto);
  expect(r.itens.map(({ codigo, principal, multa, juros }) => [codigo, principal, multa, juros]))
    .toEqual([['8109', 80, 10, 2], ['2172', 1000, 20, 3], ['8109', 12, 0, 0]]);
  expect(r.totais).toEqual({ principal: 1092, multa: 30, juros: 5, total: 1127 });
  expect(ler(texto)).toEqual(r);
});

test('LP75 ausência de seção não inventa composição por CNPJ ou número do DARF', () => {
  expect(ler('DARF\n12345678000199\nNúmero do Documento\n123456\nValor Total 120,00').itens).toEqual([]);
});

test.each([
  ['três colunas ambíguas', '8109PIS\n80,0012,0092,00'],
  ['valor extra', pis + '2,00'],
  ['código anterior sem valores', '2089IRPJ\n' + pis],
  ['código sem linha ao final', pis + '\n2372CSLL'],
  ['seção vazia', ''],
  ['código ausente', 'COFINS\n10,000,000,0010,00'],
  ['valor negativo', '2172COFINS\n80,00 -1,00 0,00 79,00'],
  ['total da linha incorreto', pis.replace('92,00','91,99')],
  ['total de encargos trocados', pis + '\nTotais\n80,002,0010,0092,00'],
  ['total incompleto', pis + '\nTotais'],
  ['bloco repetido integralmente', pis + '\n' + titulo + '\n' + pis],
  ['formato de comprovante em vez de guia', '8109PIS80,0010,002,0092,00\nTotais\n80,0010,002,0092,00'],
  ['valor órfão', pis + '\n12,00'],
  ['valor corrompido', '8109PIS\n1..0,000,000,0010,00'],
  ['código truncado', '809PIS\n10,000,000,0010,00'],
  ['somente uma coluna', '8109PIS\n80,00'],
])('LP75 rejeita a seção inteira por %s', (_, linha) => {
  expect(() => ler([titulo, linha].join('\n'))).toThrow(expect.objectContaining({ code: 'LP_DARF_DOCUMENTO_INVALIDO' }));
});

test('LP75 não confunde seção sem identificação com ausência de composição', () => {
  expect(() => ler(pis)).toThrow();
  expect(parseArrecadacaoComposicao(pis).itens).toHaveLength(1);
});

test('LP75 o emissor LP não lê um valor de quatro dígitos como outro código', async () => {
  const r = await emitirSintetico([titulo, '8109PIS', '1000,00 2,00 3,00 1005,00', cofins].join('\n'));
  expect(r.valor).toBe(2028);
  expect(r.composicao.itens.map(i => i.codigo)).toEqual(['8109', '2172']);
  expect(r.composicao.totais).toEqual({ principal: 2000, multa: 22, juros: 6, total: 2028 });
});

test('LP75 o emissor LP não transforma acréscimo sem identificação em juros', async () => {
  await expect(emitirSintetico(titulo + '\n8109PIS\n80,0012,0092,00')).rejects.toMatchObject({
    code: 'LP_DARF_DOCUMENTO_INVALIDO',
  });
});

test('LP75 total declarado no PDF não pode contrariar a composição', async () => {
  await expect(emitirSintetico('Valor Total 99,00\n' + titulo + '\n' + pis)).rejects.toMatchObject({
    code: 'LP_DARF_DOCUMENTO_INVALIDO',
  });
});

test.each([
  '8109 PIS\n80,00\n' + titulo + '\n' + cofins,
  titulo + '\n8109PIS\n80,00 80,00\nTotais\n80,00 80,00\n2172-01 COFINS',
  '8109\nPIS\n80,00',
  '8109-02 PIS\n12,00',
  titulo + '\n' + pis + '\nTotais 80,0010,002,0092,00\n2172',
  'Código da Receita\n8109\nPIS',
])('LP75 não descarta vestígios de débito fora da seção (%#)', texto => {
  expect(() => ler(texto)).toThrow(expect.objectContaining({ code: 'LP_DARF_DOCUMENTO_INVALIDO' }));
});

test('LP75 cabeçalho fiscal e número do documento não são itens', () => {
  const cabecalho = 'DARF\nCNPJ\n12.345.678/0001-99\nPeríodo de Apuração\n08/2026\nNúmero do Documento\n123456789\nValor Total 92,00';
  expect(ler(cabecalho + '\n' + titulo + '\n' + pis).itens).toHaveLength(1);
});

import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { criarLeituraDocumentoPgdas } from '../leituraDocumentoPgdas.js';
import { fonteSintetica, pdfPgdasSintetico, textoPgdasSintetico } from '../../../../../application/fiscal/serpro/__tests__/fixtures/pgdasDocumentalSintetico.js';
const storageKey = `serpro/pgdas/${fonteSintetica.portalClientId}/2026-09/PGDAS_DECLARACAO-sintetico.pdf`;
test.each(['dados', 'rawPayload'])('recupera PDF sintético real do envelope %s após ENOENT', async campo => {
  const buffer = await pdfPgdasSintetico();
  const dados = { numeroDeclaracao: fonteSintetica.numeroDeclaracao, declaracao: { pdf: buffer.toString('base64') } };
  const metadata = campo === 'dados' ? { dados } : { rawPayload: { dados: JSON.stringify(dados) } };
  const downloadBuffer = jest.fn(async () => { throw Object.assign(Error('ausente'), { code: 'ENOENT' }); });
  const out = await criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf: pdfParse })({ ...fonteSintetica, storageKey, metadata });
  expect(out.erro).toBeNull(); expect(out.meio).toBe('PDF_ENVELOPE'); expect(out.buffer.equals(buffer)).toBe(true);
});
test('ausência, leitura, identidade e limite são distintos', async () => {
  const downloadBuffer = jest.fn(async () => { throw Object.assign(Error('missing'), { code: 'ENOENT' }); });
  const parsePdf = jest.fn(async () => ({ text: textoPgdasSintetico() }));
  const ler = criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf });
  const fonte = { ...fonteSintetica, storageKey };
  expect((await ler(fonte)).erro).toBe('PDF_AUSENTE');
  downloadBuffer.mockRejectedValue(Error('storage'));
  expect((await ler(fonte)).erro).toBe('PDF_ARMAZENAMENTO_INDISPONIVEL');
  downloadBuffer.mockResolvedValue(Buffer.from('%PDF-1.4'));
  parsePdf.mockRejectedValue(Error('invalid'));
  expect((await ler(fonte)).erro).toBe('PDF_ILEGIVEL');
  parsePdf.mockResolvedValue({ text: textoPgdasSintetico({ periodo: '08/2026' }) });
  expect((await ler(fonte)).erro).toBe('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
  downloadBuffer.mockClear();
  expect((await ler(fonte, { reservarArquivo: () => false })).erro).toBe('LIMITE_ARQUIVOS');
  expect(downloadBuffer).not.toHaveBeenCalled();
});
test('envelope incompatível e chave de outra empresa não permitem fallback', async () => {
  const downloadBuffer = jest.fn(), parsePdf = jest.fn();
  const ler = criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf });
  expect((await ler({ ...fonteSintetica, metadata: { dados: { numeroDeclaracao: 'outra' } } })).erro).toBe('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
  expect((await ler({ ...fonteSintetica, storageKey: storageKey.replace('/empresa-sintetica/', '/outra/') })).erro).toBe('VINCULO_DOCUMENTAL_INVALIDO');
  expect(downloadBuffer).not.toHaveBeenCalled();
});

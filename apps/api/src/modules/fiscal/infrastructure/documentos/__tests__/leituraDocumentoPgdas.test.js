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


test.each(['PDF_LOCAL','PDF_ENVELOPE'])('limites de extração e download permanecem distintos em %s',async meio=>{
 const bytes=Buffer.alloc(5*1024*1024+1,32);bytes.write('%PDF-1.4');
 const parsePdf=jest.fn(async()=>({text:textoPgdasSintetico(),numpages:1}));
 const downloadBuffer=jest.fn(async()=>bytes);
 const fonte=meio==='PDF_LOCAL'?{...fonteSintetica,storageKey}:{...fonteSintetica,metadata:{dados:{numeroDeclaracao:fonteSintetica.numeroDeclaracao,declaracao:{pdf:bytes.toString('base64')}}}};
 expect((await criarLeituraDocumentoPgdas({downloadBuffer,parsePdf})(fonte)).erro).toBe('PDF_MUITO_GRANDE');
 expect(parsePdf).not.toHaveBeenCalled();
 const download=criarLeituraDocumentoPgdas({downloadBuffer,parsePdf,finalidade:'DOWNLOAD'});
 expect((await download(fonte)).erro).toBeNull();
 parsePdf.mockResolvedValue({text:textoPgdasSintetico(),numpages:51});
 expect((await download(fonte)).erro).toBe('PDF_MUITO_GRANDE');
 parsePdf.mockResolvedValue({text:'x'.repeat(2*1024*1024+1),numpages:1});
 expect((await download(fonte)).erro).toBe('PDF_MUITO_GRANDE');
});

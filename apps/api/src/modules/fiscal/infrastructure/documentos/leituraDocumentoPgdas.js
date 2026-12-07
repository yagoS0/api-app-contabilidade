import { identidadeDocumentoPgdasConfere } from '../../domain/identidadeDocumentoPgdas.js';
import { validarIdentidadeDocumentalPgdas } from '../../domain/evidenciaDocumentalPgdas.js';

export const LIMITE_PDF_PGDAS = 5 * 1024 * 1024;
export const LIMITE_DOWNLOAD_PGDAS = 8 * 1024 * 1024;
export const LIMITE_TEXTO_PGDAS = 2 * 1024 * 1024;
const json = v => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return null; } };
const falha = erro => ({ erro, buffer: null, rawText: null, meio: null });

export function criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf, finalidade = 'EXTRACAO' }) {
  if (!['EXTRACAO', 'DOWNLOAD'].includes(finalidade)) throw new Error('Finalidade documental inválida.');
  const limitePdf = finalidade === 'DOWNLOAD' ? LIMITE_DOWNLOAD_PGDAS : LIMITE_PDF_PGDAS;
  return async (fonte, { tipo = 'declaracao', reservarArquivo = () => true } = {}) => {
    if (!['declaracao', 'recibo'].includes(tipo) || fonte?.contextoIncompativel || !fonte?.portalClientId || !fonte.numeroDeclaracao
      || !/^\d{14}$/.test(String(fonte.cnpj || '').replace(/\D/g, ''))
      || !/^\d{4}-(0[1-9]|1[0-2])$/.test(fonte.competencia || '')) return falha('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
    const contexto = { cnpj: fonte.cnpj, competencia: fonte.competencia, numeroDeclaracao: String(fonte.numeroDeclaracao) };
    const envelopes = [json(fonte.metadata?.dados), json(json(fonte.metadata?.rawPayload)?.dados ?? json(fonte.metadata?.rawPayload)?.dadosSaida)];
    const candidatos = [];
    for (const dados of envelopes) {
      if (!dados) continue;
      try { validarIdentidadeDocumentalPgdas(dados, contexto); }
      catch { return falha('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA'); }
      const arquivo = dados[tipo];
      const base64 = arquivo?.pdf || arquivo?.PDFByteArrayBase64 || arquivo?.base64;
      if (typeof base64 === 'string' && !candidatos.includes(base64)) candidatos.push(base64);
    }
    let erro = 'PDF_AUSENTE';
    let reservado = false;
    const ler = async (buffer, meio) => {
      if (!Buffer.isBuffer(buffer) || !buffer.length) return falha('PDF_AUSENTE');
      if (buffer.length > limitePdf) return falha('PDF_MUITO_GRANDE');
      if (buffer.subarray(0, 5).toString() !== '%PDF-') return falha('PDF_ILEGIVEL');
      if (!reservado) { if (!reservarArquivo()) return falha('LIMITE_ARQUIVOS'); reservado = true; }
      let pdf;
      try { pdf = await parsePdf(new Uint8Array(buffer), { max: 50 }); } catch { return falha('PDF_ILEGIVEL'); }
      if (pdf?.numpages > 50 || pdf?.text?.length > LIMITE_TEXTO_PGDAS) return falha('PDF_MUITO_GRANDE');
      if (!identidadeDocumentoPgdasConfere(pdf?.text, fonte)) return falha('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
      return { buffer, rawText: pdf.text, meio, erro: null };
    };
    const key = fonte.storageKey;
    if (key) {
      const prefixo = `serpro/pgdas/${fonte.portalClientId}/${fonte.competencia}/PGDAS_${tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO'}-`;
      if (typeof key !== 'string' || !key.startsWith(prefixo) || key.includes('..') || key.includes('\\')) return falha('VINCULO_DOCUMENTAL_INVALIDO');
      if (!reservarArquivo()) return falha('LIMITE_ARQUIVOS');
      reservado = true;
      let buffer;
      try { buffer = await downloadBuffer({ key }); }
      catch (e) { erro = e?.code === 'ENOENT' ? 'PDF_AUSENTE' : 'PDF_ARMAZENAMENTO_INDISPONIVEL'; }
      if (buffer) {
        const resultado = await ler(buffer, 'PDF_LOCAL');
        if (!resultado.erro || resultado.erro === 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' || resultado.erro === 'LIMITE_ARQUIVOS') return resultado;
        erro = resultado.erro;
      }
    }
    for (const base64 of candidatos) {
      if (base64.length > Math.ceil(limitePdf / 3) * 4 + 4) { erro = 'PDF_MUITO_GRANDE'; continue; }
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64.trim())) { erro = 'PDF_ILEGIVEL'; continue; }
      const resultado = await ler(Buffer.from(base64.trim(), 'base64'), 'PDF_ENVELOPE');
      if (!resultado.erro || resultado.erro === 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' || resultado.erro === 'LIMITE_ARQUIVOS') return resultado;
      erro = resultado.erro;
    }
    return falha(erro);
  };
}

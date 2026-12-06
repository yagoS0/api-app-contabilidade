import { receitasDoExtrato } from '../../../../application/notas/apuracao/v2/receitasDoExtrato.js';

export const LIMITE_PDF_RBT12 = 5 * 1024 * 1024;
const LIMITE_TEXTO = 2 * 1024 * 1024;

export function criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf }) {
  return async function lerDocumento(fonte, { reservarArquivo, periodos = null }) {
    const texto = typeof fonte.rawText === 'string' ? fonte.rawText : '';
    const receitas = texto.length <= LIMITE_TEXTO ? receitasDoExtrato(texto) : [];
    // Uma declaração pode não conter todos os 12 meses; o texto salvo continua sendo a primeira fonte.
    const lidos = new Set(receitas.map(r => r.pa));
    if (periodos ? periodos.every(pa => lidos.has(pa)) : lidos.size >= 12) return { receitas, meio: 'TEXTO_SALVO', erro: null };
    const parcial = erro => ({ receitas, meio: receitas.length ? 'TEXTO_SALVO' : null, erro });
    const prefixo = `serpro/pgdas/${fonte.portalClientId}/${fonte.competencia}/`;
    const key = fonte.storageKey;
    if (!key) return parcial('PDF_AUSENTE');
    if (typeof key !== 'string' || !key.startsWith(prefixo) || key.includes('..') || key.includes('\\') || !key.slice(prefixo.length).startsWith('PGDAS_DECLARACAO-')) {
      return parcial('VINCULO_DOCUMENTAL_INVALIDO');
    }
    if (!reservarArquivo()) return parcial('LIMITE_ARQUIVOS');
    try {
      const buffer = await downloadBuffer({ key });
      if (!Buffer.isBuffer(buffer) || !buffer.length) return parcial('PDF_AUSENTE');
      if (buffer.length > LIMITE_PDF_RBT12) return parcial('PDF_MUITO_GRANDE');
      const pdf = await parsePdf(new Uint8Array(buffer), { max: 50 });
      const raw = typeof pdf?.text === 'string' ? pdf.text : '';
      if (raw.length > LIMITE_TEXTO || pdf?.numpages > 50) return parcial('PDF_MUITO_GRANDE');
      const recuperadas = receitasDoExtrato(raw);
      // Mantém leituras conflitantes para o domínio sinalizar, sem sobrescrever texto salvo.
      return { receitas: [...receitas, ...recuperadas], meio: 'PDF_LOCAL', erro: recuperadas.length ? null : 'RECEITAS_NAO_LEGIVEIS' };
    } catch {
      return parcial('PDF_INDISPONIVEL_OU_ILEGIVEL');
    }
  };
}

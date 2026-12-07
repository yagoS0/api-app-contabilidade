import { receitasDoExtrato } from '../../../../application/notas/apuracao/v2/receitasDoExtrato.js';

export const LIMITE_PDF_RBT12 = 5 * 1024 * 1024;
const LIMITE_TEXTO = 2 * 1024 * 1024;

import { identidadeDocumentoPgdasConfere as identidadeConfere } from '../../domain/identidadeDocumentoPgdas.js';
import { criarLeituraDocumentoPgdas } from './leituraDocumentoPgdas.js';

export function criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf }) {
  return async function lerDocumento(fonte, { reservarArquivo, periodos = null, somenteReceitaAtual = false }) {
    const texto = typeof fonte.rawText === 'string' ? fonte.rawText : '';
    const identidadeTexto = !fonte.contextoIncompativel && texto.length <= LIMITE_TEXTO && identidadeConfere(texto, fonte);
    const receitas = identidadeTexto ? receitasDoExtrato(texto, { somenteAtual: somenteReceitaAtual }) : [];
    // Uma declaração pode não conter todos os 12 meses; o texto salvo continua sendo a primeira fonte.
    const lidos = new Set(receitas.map(r => r.pa));
    if (periodos ? periodos.every(pa => lidos.has(pa)) : lidos.size >= 12) return { receitas, meio: 'TEXTO_SALVO', erro: null };
    const parcial = erro => ({ receitas, meio: receitas.length ? 'TEXTO_SALVO' : null, erro });
    const documento = await criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf })(fonte, { reservarArquivo });
    if (documento.erro) return parcial(documento.erro === 'PDF_AUSENTE' && texto && !identidadeTexto
      ? 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' : documento.erro);
    const recuperadas = receitasDoExtrato(documento.rawText, { somenteAtual: somenteReceitaAtual });
    return { receitas: [...receitas, ...recuperadas], meio: documento.meio,
      erro: recuperadas.length ? null : 'RECEITAS_NAO_LEGIVEIS' };
  };
}

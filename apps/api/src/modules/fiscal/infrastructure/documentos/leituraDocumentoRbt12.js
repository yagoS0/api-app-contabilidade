import { receitasDoExtrato } from '../../../../application/notas/apuracao/v2/receitasDoExtrato.js';

export const LIMITE_PDF_RBT12 = 5 * 1024 * 1024;
const LIMITE_TEXTO = 2 * 1024 * 1024;

// Identidade documental, não regra de cálculo. Formatos desconhecidos são inconclusivos.
function identidadeConfere(texto, fonte) {
  const valores = (re, normalizar = v => v) => [...new Set([...texto.matchAll(re)].map(m => normalizar(m[1])))];
  const cnpjs = valores(/CNPJ(?:\s+da\s+Matriz)?\s*:?\s*([\d./-]{14,18})/gi, v => v.replace(/\D/g, ''));
  const numeros = valores(/N[uú]mero\s+da\s+Declara[çc][aã]o\s*:?\s*([\d.-]+)/gi, v => v.replace(/\D/g, ''));
  const periodos = valores(/Per[ií]odo\s+de\s+Apura[çc][aã]o\s*(?:\(PA\)\s*)?:?\s*((?:0[1-9]|1[0-2])\/\d{4})/gi, v => `${v.slice(3)}-${v.slice(0, 2)}`);
  return /^\d{14}$/.test(String(fonte.cnpj || '')) && cnpjs.length === 1 && cnpjs[0] === fonte.cnpj
    && numeros.length === 1 && numeros[0] === String(fonte.numeroDeclaracao || '').replace(/\D/g, '')
    && periodos.length === 1 && periodos[0] === fonte.competencia;
}

export function criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf }) {
  return async function lerDocumento(fonte, { reservarArquivo, periodos = null }) {
    const texto = typeof fonte.rawText === 'string' ? fonte.rawText : '';
    const identidadeTexto = texto.length <= LIMITE_TEXTO && identidadeConfere(texto, fonte);
    const receitas = identidadeTexto ? receitasDoExtrato(texto) : [];
    // Uma declaração pode não conter todos os 12 meses; o texto salvo continua sendo a primeira fonte.
    const lidos = new Set(receitas.map(r => r.pa));
    if (periodos ? periodos.every(pa => lidos.has(pa)) : lidos.size >= 12) return { receitas, meio: 'TEXTO_SALVO', erro: null };
    const parcial = erro => ({ receitas, meio: receitas.length ? 'TEXTO_SALVO' : null, erro });
    const prefixo = `serpro/pgdas/${fonte.portalClientId}/${fonte.competencia}/`;
    const key = fonte.storageKey;
    if (!key) return parcial(texto && !identidadeTexto ? 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' : 'PDF_AUSENTE');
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
      if (!identidadeConfere(raw, fonte)) return parcial('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
      const recuperadas = receitasDoExtrato(raw);
      // Mantém leituras conflitantes para o domínio sinalizar, sem sobrescrever texto salvo.
      return { receitas: [...receitas, ...recuperadas], meio: 'PDF_LOCAL', erro: recuperadas.length ? null : 'RECEITAS_NAO_LEGIVEIS' };
    } catch {
      return parcial('PDF_INDISPONIVEL_OU_ILEGIVEL');
    }
  };
}

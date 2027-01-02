import { createHash } from 'node:crypto';
import { lerLinhaDigitavelDoPdf, textoPadraoDoPdf } from './lerLinhaDigitavelDoPdf.js';
const erro = () => Object.assign(new Error('Documento da guia ausente ou inválido. Remova a indicação anterior e importe ou recupere um documento válido.'), {code:'GUIA_DOCUMENTO_INVALIDO',status:409});
export async function validarDocumentoIdentificacao(guide, bytes, { conferirTexto } = {}) {
  if (guide.status === 'VAZIO' || guide.extracted?.preparacaoCustodiaDas || (guide.extracted?.declaracaoLp && guide.status !== 'PROCESSED') || !bytes?.length
      || Buffer.from(bytes).subarray(0,5).toString() !== '%PDF-') throw erro();
  const hash = createHash('sha256').update(bytes).digest('hex');
  for (const esperado of [guide.hash,guide.extracted?.uploadHash,guide.extracted?.hash].filter(Boolean))
    if (esperado !== hash) throw erro();
  const lerTexto = conferirTexto && (async buffer => {
    const texto = await textoPadraoDoPdf(buffer);
    conferirTexto(texto);
    return texto;
  });
  const leitura = await lerLinhaDigitavelDoPdf(bytes, {valorTotal:guide.valor,vencimento:guide.vencimento}, { lerTexto });
  if (leitura.linhaDigitavelMotivo === 'pdf_ilegivel') throw erro();
  return hash;
}

const digits = value => String(value || '').replace(/\D/g, '');

// O mesmo cabeçalho pode se repetir em mais de uma página. Nunca escolha o primeiro
// valor quando houver contribuintes ou períodos conflitantes.
export function identidadeDarf(texto) {
  const cnpjs = new Set(Array.from(texto.matchAll(/\b(?:\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|CNPJ\s*:?\s*\d{14})\b/gi), m => digits(m[0])));
  const periodos = new Set(Array.from(texto.matchAll(/Per[ií]odo\s+(?:de\s+)?Apura[cç][aã]o\s*:?\s*(0[1-9]|1[0-2])\/(\d{4})\b/gi),
    m => m[2] + '-' + m[1]));
  return {
    cnpj: cnpjs.size === 1 ? [...cnpjs][0] : null,
    competencia: periodos.size === 1 ? [...periodos][0] : null,
  };
}

export function exigirIdentidadeInss(texto, cnpj, competencia) {
  const identificada = identidadeDarf(texto);
  if (!identificada.cnpj || identificada.cnpj !== digits(cnpj)
    || !identificada.competencia || identificada.competencia !== competencia) throw erro();
}

export function exigirVinculoInss(guide, { portalClientId, cnpj, competencia }) {
  if (guide.source !== 'SERPRO' || guide.tipo !== 'INSS' || guide.status !== 'PROCESSED'
    || guide.parcelamentoId || guide.numeroParcela || !portalClientId || guide.portalClientId !== portalClientId
    || guide.competencia !== competencia || !digits(cnpj) || digits(guide.cnpj) !== digits(cnpj)) throw erro();
}

export async function validarInssSalvo(guide, bytes, empresa) {
  exigirVinculoInss(guide, empresa);
  return validarDocumentoIdentificacao(guide, bytes, {
    conferirTexto: texto => exigirIdentidadeInss(texto, empresa.cnpj, empresa.competencia),
  });
}

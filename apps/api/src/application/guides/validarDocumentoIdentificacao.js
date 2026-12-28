import { createHash } from 'node:crypto';
import { lerLinhaDigitavelDoPdf } from './lerLinhaDigitavelDoPdf.js';
const erro = () => Object.assign(new Error('Documento da guia ausente ou inválido. Remova a indicação anterior e importe ou recupere um documento válido.'), {code:'GUIA_DOCUMENTO_INVALIDO',status:409});
export async function validarDocumentoIdentificacao(guide, bytes) {
  if (guide.status === 'VAZIO' || guide.extracted?.preparacaoCustodiaDas || (guide.extracted?.declaracaoLp && guide.status !== 'PROCESSED') || !bytes?.length
      || Buffer.from(bytes).subarray(0,5).toString() !== '%PDF-') throw erro();
  const hash = createHash('sha256').update(bytes).digest('hex');
  for (const esperado of [guide.hash,guide.extracted?.uploadHash,guide.extracted?.hash].filter(Boolean))
    if (esperado !== hash) throw erro();
  const leitura = await lerLinhaDigitavelDoPdf(bytes, {valorTotal:guide.valor,vencimento:guide.vencimento});
  if (leitura.linhaDigitavelMotivo === 'pdf_ilegivel') throw erro();
  return hash;
}

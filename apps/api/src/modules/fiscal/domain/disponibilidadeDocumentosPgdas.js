import { createHash } from 'node:crypto';
// Projeção de fatos fiscais existentes; não autoriza envio, pagamento ou escrita.
export function documentosPgdas(circular, guide, disponibilidade) {
  const declaracao = Boolean(circular?.pgdasNumeroDeclaracao);
  const extrato = declaracao && disponibilidade?.declaracao?.ok === true && disponibilidade?.recibo?.ok === true;
  const total = circular?.dasTotal;
  const valorInformado = total != null && typeof total !== 'boolean' && String(total).trim() !== '' && Number.isFinite(Number(total));
  const semDas = extrato && valorInformado && Number(total) === 0 && !circular.dasNumeroDocumento;
  return { declaracao, extrato, das: custodiaDasConfere(guide, circular?.pgdasNumeroDeclaracao) || semDas };
}

export function custodiaDasConfere(guide, numeroDeclaracao = guide?.extracted?.custodiaDas?.numeroDeclaracao) {
  const prova=guide?.extracted?.custodiaDas;
  return Boolean(guide?.status==='PROCESSED' && guide.tipo==='SIMPLES' && !guide.parcelamentoId && !guide.parcelaId
    && prova?.numeroDeclaracao && String(prova.numeroDeclaracao)===String(numeroDeclaracao || '')
    && prova.portalClientId===guide.portalClientId && prova.competencia===guide.competencia
    && prova.hash===guide.hash && guide.pdfBytes?.length
    && createHash('sha256').update(Buffer.from(guide.pdfBytes)).digest('hex')===guide.hash);
}
export function exigirCustodiaDas(guide) {
  if(guide?.source==='SERPRO' && guide.tipo==='SIMPLES' && !guide.parcelamentoId && !guide.parcelaId && !custodiaDasConfere(guide))
    throw Object.assign(new Error('DAS sem custódia da versão fiscal exata.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
}

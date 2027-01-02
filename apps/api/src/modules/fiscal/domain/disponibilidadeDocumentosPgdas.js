import { guiaCancelada, exigirGuiaAtiva } from '../../guides/domain/classificacaoDocumento.js';
import { impedimentoFiscalDas } from './referenciaDeclaratoriaDas.js';
import { createHash } from 'node:crypto';
// Projeção de fatos fiscais existentes; não autoriza envio, pagamento ou escrita.
export function documentosPgdas(circular, guide, disponibilidade, { exigirGuia = false, numeroDeclaracaoDas = circular?.pgdasNumeroDeclaracao, estadoDas = {} } = {}) {
  const declaracao = Boolean(circular?.pgdasNumeroDeclaracao);
  const extrato = declaracao && disponibilidade?.declaracao?.ok === true && disponibilidade?.recibo?.ok === true;
  const total = circular?.dasTotal;
  const valorInformado = total != null && typeof total !== 'boolean' && String(total).trim() !== '' && Number.isFinite(Number(total));
  const semDas = !exigirGuia && String(numeroDeclaracaoDas || '') === String(circular?.pgdasNumeroDeclaracao || '') && extrato && valorInformado && Number(total) === 0 && !circular.dasNumeroDocumento;
  const manual = ['LOCAL','UPLOAD','MANUAL'].includes(guide?.source) && disponibilidade?.dasManual?.guiaId === guide.id
    && disponibilidade.dasManual.hash === guide.hash
    && disponibilidade.dasManual.numeroDeclaracao === String(numeroDeclaracaoDas || '');
  const impedimento = impedimentoFiscalDas(guide || {portalClientId:circular?.portalClientId,competencia:circular?.competencia}, {...estadoDas,circular});
  return { declaracao, extrato, das: !guiaCancelada(guide) && !impedimento && (custodiaDasConfere(guide, numeroDeclaracaoDas) || manual || semDas) };
}

export function custodiaDasConfere(guide, numeroDeclaracao) {
  const prova=guide?.extracted?.custodiaDas;
  return Boolean(!guiaCancelada(guide) && guide?.status==='PROCESSED' && guide.tipo==='SIMPLES' && !guide.parcelamentoId && !guide.parcelaId
    && prova?.numeroDeclaracao && String(prova.numeroDeclaracao)===String(numeroDeclaracao || '')
    && prova.portalClientId===guide.portalClientId && prova.competencia===guide.competencia
    && prova.hash===guide.hash && guide.pdfBytes?.length
    && createHash('sha256').update(Buffer.from(guide.pdfBytes)).digest('hex')===guide.hash);
}
export function exigirCustodiaDas(guide) {
  exigirGuiaAtiva(guide);
  if(guide?.source==='SERPRO' && guide.tipo==='SIMPLES' && !guide.parcelamentoId && !guide.parcelaId && !custodiaDasConfere(guide, guide?.extracted?.custodiaDas?.numeroDeclaracao))
    throw Object.assign(new Error('DAS sem custódia da versão fiscal exata.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
}

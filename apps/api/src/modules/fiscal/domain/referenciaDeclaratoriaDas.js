export function referenciaDeclaratoriaDas({ snapshot, circular, consulta } = {}) {
  if (consulta?.numeroDeclaracao) return String(consulta.numeroDeclaracao);
  const local = snapshot?.estado === 'transmitida' ? snapshot.numeroDeclaracao : null;
  const oficial = circular?.pgdasNumeroDeclaracao;
  if (!oficial) return String(local || '');
  const confirmadaEm = circular.metadata?.declaracaoConfirmadaEm;
  if (local && String(local) !== String(oficial) && (!confirmadaEm || new Date(snapshot.transmitidoEm).getTime() > new Date(confirmadaEm).getTime())) return String(local);
  return String(oficial);
}

export function impedimentoFiscalDas(guia, {snapshot,circular,consulta} = {}) {
  const bloqueio = (estado,motivo) => ({estado,motivo});
  const escopo = value => !value || (value.portalClientId === guia.portalClientId && value.competencia === guia.competencia);
  if (!escopo(snapshot) || !escopo(circular) || !escopo(consulta)) return bloqueio('ATUALIZAR_DAS', 'GUIA_CONTEXTO_INCOMPLETO');
  const anterior = snapshot?.numeroDeclaracao;
  const reaberta = /^reaberta:/.test(snapshot?.idempotencyKey || '') || snapshot?.simulacaoSerpro?._portalCalculo?.reaberturaReferencia;
  if ((anterior || reaberta) && snapshot?.estado !== 'transmitida') return bloqueio('RETIFICACAO_PENDENTE', 'SN_RETIFICACAO_PENDENTE');
  const numero = referenciaDeclaratoriaDas({ snapshot, circular, consulta });
  if (circular?.metadata?.declaracaoPendente && String(circular.metadata.declaracaoPendente) !== numero) return bloqueio('ATUALIZAR_DAS', 'PGDAS_VERSAO_DIVERGENTE');
  const externa = circular?.metadata?.dasRetificacao;
  if (externa?.estado === 'PENDENTE' && numero === String(externa.numeroDeclaracaoAnterior || ''))
    return bloqueio('RETIFICACAO_PENDENTE', 'SN_RETIFICACAO_PENDENTE');
  return null;
}

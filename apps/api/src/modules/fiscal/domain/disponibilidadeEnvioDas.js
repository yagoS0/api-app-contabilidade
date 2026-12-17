import { createHash } from 'node:crypto';
import { custodiaDasConfere } from './disponibilidadeDocumentosPgdas.js';

export const dasMensal = guia => guia?.tipo === 'SIMPLES' && !guia.parcelamentoId && !guia.parcelaId;
export const origemDas = guia => ['LOCAL', 'UPLOAD', 'MANUAL'].includes(guia?.source) ? 'MANUAL' : 'AUTOMATICA';
export function revisaoConferenciaDas(guia) {
  return createHash('sha256').update(JSON.stringify([guia.portalClientId, guia.competencia, guia.tipo,
    guia.source, guia.hash, guia.valor == null ? null : String(guia.valor),
    guia.vencimento ? new Date(guia.vencimento).toISOString() : null, guia.parcelamentoId || null, guia.parcelaId || null])).digest('hex');
}
export function referenciaDeclaratoriaDas({ snapshot, circular, consulta } = {}) {
  if (consulta?.numeroDeclaracao) return String(consulta.numeroDeclaracao);
  const local = snapshot?.estado === 'transmitida' ? snapshot.numeroDeclaracao : null;
  const oficial = circular?.pgdasNumeroDeclaracao;
  if (!oficial) return String(local || '');
  const confirmadaEm = circular.metadata?.declaracaoConfirmadaEm || ((!circular.serproSyncStatus || circular.serproSyncStatus === 'SUCCESS') ? circular.serproLastSyncAt : null);
  if (local && String(local) !== String(oficial) && (!confirmadaEm || new Date(snapshot.transmitidoEm).getTime() > new Date(confirmadaEm).getTime())) return String(local);
  return String(oficial);
}
export function conferenciaManualDasValida(guia) {
  const prova = guia?.extracted?.conferenciaManualDas || (guia?.reviewedByUserId && guia.reviewedAt
    && new Date(guia.reviewedAt).getTime() === new Date(guia.updatedAt).getTime()
    ? { autorId: guia.reviewedByUserId, conferidaEm: guia.reviewedAt, revisao: revisaoConferenciaDas(guia) } : null);
  return Boolean(origemDas(guia) === 'MANUAL' && dasMensal(guia) && guia.status === 'PROCESSED'
    && prova?.autorId && prova?.conferidaEm && prova.revisao === revisaoConferenciaDas(guia)
    && guia.pdfBytes?.length && createHash('sha256').update(Buffer.from(guia.pdfBytes)).digest('hex') === guia.hash);
}
export function disponibilidadeEnvioDas(guia, { snapshot, circular, consulta } = {}) {
  const origem = origemDas(guia);
  const resposta = (estado, motivo = null) => ({ estado, origem, motivo });
  if (!dasMensal(guia)) return resposta('ENVIAR');
  const escopo = value => !value || (value.portalClientId === guia.portalClientId && value.competencia === guia.competencia);
  if (!escopo(snapshot) || !escopo(circular) || !escopo(consulta)) return resposta('ATUALIZAR_DAS', 'GUIA_CONTEXTO_INCOMPLETO');
  const anterior = snapshot?.numeroDeclaracao;
  const reaberta = /^reaberta:/.test(snapshot?.idempotencyKey || '') || snapshot?.simulacaoSerpro?._portalCalculo?.reaberturaReferencia;
  if ((anterior || reaberta) && snapshot?.estado !== 'transmitida') return resposta('RETIFICACAO_PENDENTE', 'SN_RETIFICACAO_PENDENTE');
  const numero = referenciaDeclaratoriaDas({ snapshot, circular, consulta });
  if (circular?.metadata?.declaracaoPendente && String(circular.metadata.declaracaoPendente) !== numero) return resposta('ATUALIZAR_DAS', 'PGDAS_VERSAO_DIVERGENTE');
  const externa = circular?.metadata?.dasRetificacao;
  if (externa?.estado === 'PENDENTE' && numero === String(externa.numeroDeclaracaoAnterior || ''))
    return resposta('RETIFICACAO_PENDENTE', 'SN_RETIFICACAO_PENDENTE');
  if (origem === 'MANUAL') {
    if (!conferenciaManualDasValida(guia)) return resposta('ATUALIZAR_DAS', 'SN_DAS_CONFERENCIA_PENDENTE');
    const prova = guia.extracted?.conferenciaManualDas;
    const posterior = [snapshot?.transmitidoEm, circular?.serproLastSyncAt].filter(Boolean)
      .some(data => new Date(data).getTime() > new Date(guia.reviewedAt).getTime());
    if (prova ? String(prova.numeroDeclaracao || '') !== numero : posterior)
      return resposta('ATUALIZAR_DAS', 'SN_DAS_DESATUALIZADO');
  } else if (!custodiaDasConfere(guia, numero)) return resposta('ATUALIZAR_DAS', 'SN_DAS_DESATUALIZADO');
  return resposta('ENVIAR');
}

import { guiaCancelada } from '../../guides/domain/classificacaoDocumento.js';
import { createHash } from 'node:crypto';
import { custodiaDasConfere } from './disponibilidadeDocumentosPgdas.js';

export const dasMensal = guia => guia?.tipo === 'SIMPLES' && !guia.parcelamentoId && !guia.parcelaId && !guia.numeroParcela && !guia.parcela;
export const origemDas = guia => ['LOCAL', 'UPLOAD', 'MANUAL'].includes(guia?.source) ? 'MANUAL' : 'AUTOMATICA';
export function revisaoConferenciaDas(guia) {
  return createHash('sha256').update(JSON.stringify([guia.portalClientId, guia.competencia, guia.tipo,
    guia.source, guia.hash, guia.valor == null ? null : String(guia.valor),
    guia.vencimento ? new Date(guia.vencimento).toISOString() : null, guia.parcelamentoId || null, guia.parcelaId || null])).digest('hex');
}
export { referenciaDeclaratoriaDas } from './referenciaDeclaratoriaDas.js';
import { referenciaDeclaratoriaDas, impedimentoFiscalDas } from './referenciaDeclaratoriaDas.js';
export function provaConferenciaManualDas(guia) {
  return guia?.extracted?.conferenciaManualDas || (guia?.reviewedByUserId && guia.reviewedAt
    && new Date(guia.reviewedAt).getTime() === new Date(guia.updatedAt).getTime()
    ? { autorId: guia.reviewedByUserId, conferidaEm: new Date(guia.reviewedAt).toISOString(), revisao: revisaoConferenciaDas(guia), legada: true } : null);
}
export function conferenciaManualDasValida(guia) {
  const prova = provaConferenciaManualDas(guia);
  return Boolean(origemDas(guia) === 'MANUAL' && dasMensal(guia) && guia.status === 'PROCESSED'
    && prova?.autorId && prova?.conferidaEm && prova.revisao === revisaoConferenciaDas(guia)
    && guia.pdfBytes?.length && createHash('sha256').update(Buffer.from(guia.pdfBytes)).digest('hex') === guia.hash);
}
export function disponibilidadeEnvioDas(guia, { snapshot, circular, consulta } = {}) {
  const origem = origemDas(guia);
  const resposta = (estado, motivo = null) => ({ estado, origem, motivo });
  if (guiaCancelada(guia)) return resposta('ATUALIZAR_DAS','GUIA_CANCELADA');
  if (!dasMensal(guia)) return resposta('ENVIAR');
  const impedimento = impedimentoFiscalDas(guia,{snapshot,circular,consulta});
  if (impedimento) return {...impedimento,origem};
  const numero = referenciaDeclaratoriaDas({snapshot,circular,consulta});
  if (origem === 'MANUAL') {
    if (!conferenciaManualDasValida(guia)) return resposta('ATUALIZAR_DAS', 'SN_DAS_CONFERENCIA_PENDENTE');
    const prova = guia.extracted?.conferenciaManualDas;
    const posterior = [snapshot?.transmitidoEm, circular?.metadata?.declaracaoConfirmadaEm].filter(Boolean)
      .some(data => new Date(data).getTime() > new Date(prova?.conferidaEm || guia.reviewedAt).getTime());
    if (prova && !prova.legada ? String(prova.numeroDeclaracao || '') !== numero : posterior)
      return resposta('ATUALIZAR_DAS', 'SN_DAS_DESATUALIZADO');
  } else if (!custodiaDasConfere(guia, numero)) return resposta('ATUALIZAR_DAS', 'SN_DAS_DESATUALIZADO');
  return resposta('ENVIAR');
}

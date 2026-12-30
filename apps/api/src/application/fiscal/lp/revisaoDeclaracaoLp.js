import { conferirDeclaracaoLp, erroDeclaracaoLp } from './provaDeclaracaoLp.js';
import { travarGuiaArrecadatoria } from '../../guides/lib/documentoNaoArrecadatorio.js';
import { exigirSnapshotGuia } from '../../guides/atualizarGuiaComEvidencia.js';
import { pendenciasEnvioDas, recusarPendenciasEnvioDas } from '../../../composition/envioDas.js';
import { contextoSerproAtual } from '../serpro/serproCallContext.js';

function instante(transmissao) {
  const [data, hora] = transmissao.split(' ');
  return data.split('/').reverse().join('-') + (hora ? 'T' + hora : '');
}


export const ordemIndefinida = 'Não foi possível identificar a declaração vigente.';
export const avisoOrdemLp = guia => ({
  code:'LP_ORDEM_DECLARACAO_INDEFINIDA', message:ordemIndefinida,
  companyId:guia.portalClientId, competencia:guia.competencia, guideId:guia.id,
});

export function exigirOrdemLp(guia) {
  if (guia.extracted?.ordemDeclaracaoLpPendente)
    throw Object.assign(new Error(ordemIndefinida), {code:'LP_ORDEM_DECLARACAO_INDEFINIDA',status:409});
}

export async function travarDocumentoLp(tx, guia) {
  const atual = await travarGuiaArrecadatoria(tx, guia.id, guia.portalClientId);
  exigirSnapshotGuia(atual, guia);
  const {pendencias} = await pendenciasEnvioDas(tx, {
    portalClientId:guia.portalClientId, competencia:guia.competencia, guideId:guia.id, cancelarGuia:true,
  });
  // Uma agenda futura ainda não representa um envio em curso. A reserva já
  // iniciada, inclusive com resposta incerta, impede a troca do documento.
  recusarPendenciasEnvioDas(pendencias.filter(item => !item.cancelavel));
  return atual;
}

// Não inferir ordem pela chegada da resposta nem pelo updatedAt da guia.
function substitui(anterior, atual) {
  const a = anterior.cabecalho, b = atual.cabecalho;
  if (a.numeroRecibo === b.numeroRecibo) {
    if (JSON.stringify(anterior) !== JSON.stringify(atual)) throw erroDeclaracaoLp();
    return false;
  }
  const antes = instante(a.dataTransmissao), depois = instante(b.dataTransmissao);
  const precisao = Math.min(antes.length, depois.length);
  const ordem = depois.slice(0,precisao).localeCompare(antes.slice(0,precisao));
  if (ordem < 0 || a.reciboRetificada === b.numeroRecibo) throw erroDeclaracaoLp();
  if (!b.reciboRetificada || a.reciboRetificada === b.reciboRetificada
      || (ordem === 0 && b.reciboRetificada !== a.numeroRecibo)) return null;
  return true;
}

function pagamentoDocumentoLp(guia) {
  const { paymentStatus, paymentStatusSource, paymentConfirmedAt, paymentConfirmedByUserId,
    clienteConfirmouEm, clienteConfirmouPorUserId, comprovantePdfFileId, baixada, dataBaixa, lancamentoId } = guia;
  return { paymentStatus, paymentStatusSource, paymentConfirmedAt, paymentConfirmedByUserId,
    clienteConfirmouEm, clienteConfirmouPorUserId, comprovantePdfFileId, baixada, dataBaixa, lancamentoId,
    comprovante: guia.extracted?.comprovante };
}

// A baixa contábil permanece ligada à referência. A confirmação documental é da versão anterior.
export async function separarPagamentoDarfLp(tx, guia, hash, numero) {
  const anterior = guia.extracted || {};
  if (guia.hash === hash && String(anterior.numeroDocumento || '') === numero) return {};
  if (!(guia.paymentStatus === 'PAID' || guia.paymentConfirmedAt || guia.clienteConfirmouEm
    || guia.baixada || guia.comprovantePdfFileId || anterior.comprovante)) return {};
  const evento = { evento: 'LP_PAGAMENTO_DOCUMENTO_ANTERIOR', autorId: contextoSerproAtual().userId || null,
    portalClientId: guia.portalClientId, competencia: guia.competencia, guideId: guia.id,
    updatedAt: guia.updatedAt, hash: guia.hash || anterior.darfsSuperadosLp?.at(-1),
    numeroDocumento: anterior.numeroDocumento || anterior.numerosSuperadosLp?.at(-1),
    pagamento: pagamentoDocumentoLp(guia), novoHash: hash, novoNumero: numero };
  await tx.appSetting.create({ data: {
    key: `lp_pagamento_historico:${guia.id}:${hash}`,
    value: JSON.parse(JSON.stringify(evento)),
  } });
  return { paymentStatus: 'OPEN', paymentStatusSource: null, paymentConfirmedAt: null,
    paymentConfirmedByUserId: null, clienteConfirmouEm: null, clienteConfirmouPorUserId: null,
    comprovantePdfFileId: null, serproLastCheckResult: null, serproLastCheckedAt: null, serproLastSeenAt: null };
}

// Registro privado e apensado na transação da substituição. Nada deste
// histórico entra no DTO da guia, no retorno da captura ou na configuração.
export async function registrarSubstituicaoLp(tx, guia, atual, evidencia) {
  const antiga = guia?.extracted?.declaracaoLp;
  if (!antiga || antiga.sha256 === evidencia.sha256) {
    if (!antiga && guia?.status === 'PROCESSED') throw erroDeclaracaoLp();
    return false;
  }
  const anterior = await conferirDeclaracaoLp(antiga, guia);
  const substituicao = substitui(anterior, atual);
  if (!substituicao) return substituicao;
  const { id, portalClientId, competencia } = guia;
  const lancamentos = await tx.accountingEntry.findMany({
    where:{sourceGuideId:id, portalClientId, competencia, tipo:'PROVISAO'},
    include:{lines:true},
  });
  const circular = await tx.companyMonthlyCircular.findUnique({
    where:{portalClientId_competencia:{portalClientId, competencia}}, select:{acrescimos:true},
  });
  const evento = {
    evento:'LP_DECLARACAO_SUBSTITUIDA', portalClientId, competencia, guideId:id,
    autorId:contextoSerproAtual().userId || null,
    reciboAnterior:anterior.cabecalho.numeroRecibo, declaracaoAnterior:antiga,
    reciboAtual:atual.cabecalho.numeroRecibo, sha256Atual:evidencia.sha256,
    lancamentos, acrescimos:circular?.acrescimos,
    documentoAnterior: {
      pagamento: pagamentoDocumentoLp(guia),
      hash:guia.hash, pdfBase64:guia.pdfBytes?.length ? Buffer.from(guia.pdfBytes).toString('base64') : null,
      storageProvider:guia.storageProvider, storageKey:guia.storageKey, storageUrl:guia.storageUrl,
      driveFinalFileId:guia.driveFinalFileId, sourcePath:guia.sourcePath,
      numeroDocumento:guia.extracted.numeroDocumento, composicao:guia.extracted.darfComposicao,
      valor:guia.valor, vencimento:guia.vencimento, linhaDigitavel:guia.linhaDigitavel,
      emailSentAt:guia.emailSentAt, emailStatus:guia.emailStatus, liberadaEm:guia.liberadaEm, liberadaPor:guia.liberadaPor,
    },
  };
  await tx.appSetting.create({data:{
    key:`lp_declaracao_historico:${portalClientId}:${competencia}:${id}:${antiga.sha256}`,
    value:JSON.parse(JSON.stringify(evento)),
  }});
  return true;
}

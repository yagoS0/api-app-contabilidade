import { randomUUID } from 'node:crypto';
import { getGuideNumeroDocumento } from '../guideContract.js';

// Os eventos são imutáveis. Só o índice da confirmação ativa muda.
// A chave inclui a empresa para evitar que o histórico atravesse um vínculo.
const chave = g => 'contabil:manual:guia:' + g.portalClientId + ':' + g.id;
const porProvisao = (empresa, id) => 'contabil:manual:provisao:' + empresa + ':' + id;
const json = value => JSON.parse(JSON.stringify(value));
const versao = g => ({
  id: g.id, portalClientId: g.portalClientId, cnpj: g.cnpj, competencia: g.competencia,
  tipo: g.tipo, parcelamentoId: g.parcelamentoId, numeroParcela: g.numeroParcela,
  hash: g.hash, sourceFileId: g.sourceFileId, driveFinalFileId: g.driveFinalFileId,
  storageKey: g.storageKey, source: g.source, numeroDocumento: getGuideNumeroDocumento(g),
});
export function estadoPagamento(g) {
  return {
    paymentStatus: g.paymentStatus, paymentStatusSource: g.paymentStatusSource,
    paymentConfirmedAt: g.paymentConfirmedAt, paymentConfirmedByUserId: g.paymentConfirmedByUserId,
    serproLastCheckResult: g.serproLastCheckResult,
  };
}
export function temProvaIndependente(g) {
  return g.paymentStatusSource === 'SERPRO' && g.paymentStatus === 'PAID'
    || Boolean(g.comprovantePdfFileId || g.extracted?.comprovante || g.serproLastCheckResult === 'COMPROVANTE_FOUND');
}
const apontar = (tx, key, value) => tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });

export async function registrarConfirmacaoManual(tx, anterior, guia, { userId, origem, provisaoId }) {
  const id = randomUUID();
  const evento = json({
    id, origem, provisaoId, userId, em: new Date(), documento: versao(guia),
    versaoAnterior: anterior.updatedAt, versaoConfirmada: guia.updatedAt,
    anterior: estadoPagamento(anterior), confirmado: estadoPagamento(guia),
    comProva: temProvaIndependente(guia),
  });
  await tx.appSetting.create({ data: { key: chave(guia) + ':confirmacao:' + id, value: evento } });
  await apontar(tx, chave(guia), { id });
  if (provisaoId) await apontar(tx, porProvisao(guia.portalClientId, provisaoId), { guideId: guia.id, id });
}

export async function vinculoProvisao(tx, empresa, id) {
  return (await tx.appSetting.findUnique({ where: { key: porProvisao(empresa, id) } }))?.value;
}

export async function confirmacaoAtiva(tx, guia) {
  if (guia.paymentStatusSource !== 'MANUAL') return null;
  const pointer = (await tx.appSetting.findUnique({ where: { key: chave(guia) } }))?.value;
  if (!pointer?.id || pointer.estornoId) return null;
  return (await tx.appSetting.findUnique({ where: { key: chave(guia) + ':confirmacao:' + pointer.id } }))?.value;
}

export function correspondeAConfirmacao(guia, registro) {
  if (!registro || guia.paymentStatus !== 'PAID' || guia.paymentStatusSource !== 'MANUAL') return false;
  return Object.entries(json(versao(guia))).every(([k, v]) => v === registro.documento[k])
    && guia.paymentConfirmedByUserId === registro.userId
    && (guia.paymentConfirmedAt?.toISOString() ?? null) === (registro.confirmado.paymentConfirmedAt ?? null);
}

export async function registrarEstornoManual(tx, guia, original, { motivo, userId, agora, ids }) {
  const estornoId = randomUUID();
  await tx.appSetting.create({ data: { key: chave(guia) + ':estorno:' + original.id, value: json({
    estornoId, confirmacaoId: original.id, documento: versao(guia), anterior: estadoPagamento(guia),
    versao: guia.updatedAt, motivo, userId, em: agora, lancamentos: ids,
  }) } });
  await apontar(tx, chave(guia), { id: original.id, estornoId });
}

// O DAS mensal pode nascer do extrato sem um sourceGuideId. Parcelas de acordos
// têm identidade própria. Trave também provisões abertas para serializar com a
// primeira baixa parcial. Um espelho no mês aberto neutraliza a baixa original.
export async function consultarPagamentoVinculado(tx, guia) {
  const mensal = guia.tipo === 'SIMPLES' && !guia.parcelamentoId && guia.numeroParcela == null;
  if (guia.parcelamentoId) {
    const parcelas = await tx.$queryRaw`SELECT "portalClientId", "parcelamentoId", "numeroParcela",
        "pagamentoStatus", "pagamentoErro", "valorPago", "origemBaixa", "baixadaEm"
      FROM parcelas WHERE "guiaId" = ${guia.id} OR ("guiaId" IS NULL
        AND "portalClientId" = ${guia.portalClientId} AND "parcelamentoId" = ${guia.parcelamentoId}
        AND "numeroParcela" = ${guia.numeroParcela ?? null}::integer)
      ORDER BY id FOR UPDATE`;
    if (parcelas.some(p => p.portalClientId !== guia.portalClientId || p.parcelamentoId !== guia.parcelamentoId
        || p.numeroParcela !== guia.numeroParcela || p.origemBaixa || p.baixadaEm || Number(p.valorPago) > 0
        || p.pagamentoStatus === 'CONFIRMADO' || p.pagamentoErro === 'PAGAMENTO_PARCIAL')) return true;
  }
  const registros = await tx.$queryRaw`SELECT e.tipo, e."statusPagamento" FROM accounting_entries e
    WHERE e."portalClientId" = ${guia.portalClientId}
      AND (e."sourceGuideId" = ${guia.id}
        OR (e."sourceGuideId" IS NULL AND e.competencia = ${guia.competencia}
            AND ${mensal} AND e."parcelamentoId" IS NULL AND e."numeroParcela" IS NULL
            AND (e."eventType" = 'DAS_SIMPLES' OR e.subtipo = 'DAS')))
      AND e.tipo <> 'ESTORNO'
      AND NOT EXISTS (SELECT 1 FROM accounting_entries c WHERE c."portalClientId" = e."portalClientId"
        AND c.tipo = 'ESTORNO' AND c."estornoDeEntryId" = e.id)
    ORDER BY e.id FOR UPDATE OF e`;
  return registros.some(r => r.tipo === 'BAIXA' || ['PAGO','PARCIAL'].includes(r.statusPagamento));
}

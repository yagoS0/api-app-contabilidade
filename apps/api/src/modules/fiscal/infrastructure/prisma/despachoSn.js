import { createHash } from 'node:crypto';
import { contextoSn, transacaoSn } from './persistenciaSn.js';
import { encryptSecret } from '../../../../utils/crypto.js';
import { recusarSn } from '../../domain/insumosSn.js';

const canonico = v => Array.isArray(v) ? v.map(canonico) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canonico(v[k])])) : v;
export const hashDespachoSn = v => createHash('sha256').update(JSON.stringify(canonico(v))).digest('hex');

export async function reservarDespachoSn(db, entrada, parametros) {
  const hash = hashDespachoSn(parametros);
  return transacaoSn(db, async tx => {
    await contextoSn(tx, entrada);
    const [r] = await tx.$queryRaw`SELECT public.sn_reservar_despacho(
      ${entrada.portalClientId},${entrada.autorId},${entrada.competencia + '-01'}::date,
      ${entrada.calculoId},${entrada.retificar ? 'RETIFICADORA' : 'ORIGINAL'},
      ${entrada.chave},${hash},${entrada.comandoId || null})::text AS id`;
    if (!r?.id) recusarSn('SN_RESERVA_AUSENTE');
    return { ...entrada, envioId: r.id, hash };
  });
}

export async function mudarDespachoSn(db, reserva, estado) {
  return transacaoSn(db, async tx => {
    await contextoSn(tx, reserva);
    await tx.$queryRaw`SELECT public.sn_mudar_despacho(${reserva.portalClientId},${reserva.autorId},
      ${reserva.competencia + '-01'}::date,${reserva.envioId}::uuid,${reserva.calculoId},${reserva.hash},${estado})::text`;
  });
}

// Internal only: proof comes from the authenticated response reader or the existing
// fiscal response classifier, never from a request body. No network or retry here.
export async function confirmarDespachoSn(db, entrada, desfecho, referencia) {
  const e = desfecho?.evidencia;
  if (desfecho?.confirmada !== true || desfecho.estado !== 'TRANSMITIDA'
    || !e?.numeroDeclaracao || e.competencia !== entrada.competencia || !referencia) recusarSn('SN_PROVA_OFICIAL_AUSENTE');
  const prova = hashDespachoSn({ referencia, evidencia: e, calculoId: entrada.calculoId });
  const protegido = await encryptSecret(JSON.stringify({ finalidade: 'SN_PROTOCOLO_V1', evidencia: e, referencia }));
  if (typeof protegido !== 'string' || !/^(kms-v1|v1):/.test(protegido)) recusarSn('SN_PROTOCOLO_DESPROTEGIDO');
  return transacaoSn(db, async tx => {
    await contextoSn(tx, entrada);
    await tx.$queryRaw`SELECT public.sn_confirmar_despacho(${entrada.portalClientId},${entrada.autorId},
      ${entrada.competencia + '-01'}::date,${entrada.chave},${entrada.calculoId},${entrada.comandoId || null},
      ${e.contribuinteCnpj},${hashDespachoSn(e.numeroDeclaracao)},${protegido},${prova})::text`;
  });
}

// Only the authenticated custody reader or the server transport classifier calls
// this port. A timeout, missing response or contradictory result is not a refusal.
export async function rejeitarDespachoSn(db, entrada, desfecho, referencia) {
  if (desfecho?.estado !== 'ERRO_VALIDACAO' || desfecho.confirmada !== false
    || !referencia || !entrada.contribuinteCnpj) recusarSn('SN_PROVA_OFICIAL_AUSENTE');
  const prova = hashDespachoSn({ referencia, desfecho, calculoId: entrada.calculoId });
  const protegido = await encryptSecret(JSON.stringify({ finalidade: 'SN_REJEICAO_V1', desfecho, referencia }));
  if (typeof protegido !== 'string' || !/^(kms-v1|v1):/.test(protegido)) recusarSn('SN_PROTOCOLO_DESPROTEGIDO');
  return transacaoSn(db, async tx => {
    await contextoSn(tx, entrada);
    await tx.$queryRaw`SELECT public.sn_rejeitar_despacho(${entrada.portalClientId},${entrada.autorId},
      ${entrada.competencia + '-01'}::date,${entrada.chave},${entrada.calculoId},${entrada.comandoId || null},
      ${entrada.contribuinteCnpj},${protegido},${prova})::text`;
  });
}

// Historical replays predating the structured writer are not backfilled. A
// pending structured send still has to go through the proof-bound confirmation.
export async function temDespachoSn(db, entrada) {
  return transacaoSn(db, async tx => {
    await contextoSn(tx, entrada);
    const [r] = await tx.$queryRaw`SELECT id FROM public.sn_envio
      WHERE comando_fs12_id=${entrada.comandoId} AND chave=${entrada.comandoId}`;
    return Boolean(r);
  });
}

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
    const contexto = await contextoSn(tx, entrada);
    let chave = entrada.chave;
    if (entrada.rejeicaoAnterior) {
      if (entrada.comandoId) recusarSn('SN_CORRECAO_INCOMPATIVEL');
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'sn_arbitro:' + contexto.identidadeFiscal},0))`;
      const anteriores = await tx.$queryRaw`SELECT e.id::text, e.chave, e.hash_payload AS hash,
        e.estado, e.prova_conciliacao AS prova, e.recibo_tecnico AS recibo,
        e.composicao_id::text AS composicao
        FROM public.sn_envio e JOIN public.sn_composicao c ON c.id=e.composicao_id
        JOIN public.sn_mandato m ON m.id=e.mandato_id
        WHERE e.org_id=${contexto.orgId}::uuid AND e.carteira_id=${contexto.carteiraId}::uuid
          AND e.pa=${entrada.competencia + '-01'}::date AND c.manifesto->>'calculoId'=${entrada.calculoId}
          AND e.autor_id=${entrada.autorId}
          AND c.matriz_id=${contexto.vinculoId}::uuid AND e.tipo=${entrada.retificar ? 'RETIFICADORA' : 'ORIGINAL'}
          AND e.comando_fs12_id IS NULL
          AND c.id=(SELECT id FROM public.sn_composicao WHERE org_id=e.org_id AND carteira_id=e.carteira_id AND pa=e.pa ORDER BY rev DESC LIMIT 1)
          AND tstzrange(m.exec_inicio,least(m.exec_fim,m.revogado_em),'[)') @> transaction_timestamp()
          FOR UPDATE OF e`;
      chave = chaveCorrecaoDespachoSn(entrada, hash, anteriores);
    }
    const [r] = await tx.$queryRaw`SELECT public.sn_reservar_despacho(
      ${entrada.portalClientId},${entrada.autorId},${entrada.competencia + '-01'}::date,
      ${entrada.calculoId},${entrada.retificar ? 'RETIFICADORA' : 'ORIGINAL'},
      ${chave},${hash},${entrada.comandoId || null})::text AS id`;
    if (!r?.id) recusarSn('SN_RESERVA_AUSENTE');
    return { ...entrada, chave, envioId: r.id, hash };
  });
}

export function chaveCorrecaoDespachoSn(entrada, hash, anteriores) {
  const ref = entrada.rejeicaoAnterior;
  const anterior = anteriores.find(e => e.id === ref?.envioId && e.hash === ref.hash);
  if (!anterior || anterior.estado !== 'REJEITADO' || !/^[a-f0-9]{64}$/.test(anterior.prova || '')
    || !/^(kms-v1|v1):/.test(anterior.recibo?.rejeicaoProtegida || '')
    || anteriores.some(e => e.hash === hash || e.estado !== 'REJEITADO')) recusarSn('SN_CORRECAO_SEM_REJEICAO_COMPROVADA');
  return `correcao:${hashDespachoSn({ anterior: anterior.id, prova: anterior.prova,
    composicao: anterior.composicao, calculoId: entrada.calculoId, tipo: entrada.retificar ? 'RETIFICADORA' : 'ORIGINAL', hash })}`;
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

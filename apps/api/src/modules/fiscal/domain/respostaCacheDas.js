// Internal cache envelope binds response provenance to one concrete reservation.
// Legacy responses remain readable evidence, but cannot reconcile a pending call.
export function abrirRespostaCacheDas(value) {
  if (value?.tipo !== 'ALTAN_DAS_CACHE_V1') return { resposta: value, reservaId: null };
  if (typeof value.reservaId !== 'string' || !value.reservaId || value.resposta == null)
    throw Object.assign(new Error('Vínculo da resposta DAS inválido.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
  return { resposta: value.resposta, reservaId: value.reservaId };
}
export function envolverRespostaCacheDas(resposta, reservaId) {
  if (typeof reservaId !== 'string' || !reservaId)
    throw Object.assign(new Error('Resposta DAS sem reserva de origem.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
  return { tipo: 'ALTAN_DAS_CACHE_V1', reservaId, resposta };
}

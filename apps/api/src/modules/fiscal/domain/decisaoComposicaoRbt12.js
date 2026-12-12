export const erroDecisaoRbt12 = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const paValido = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const prefixoDecisoesRbt12 = ({ portalClientId, competencia }) => `decisao_rbt12:${encodeURIComponent(portalClientId)}:${competencia}:`;
export const chaveDecisaoRbt12 = e => `${prefixoDecisoesRbt12(e)}${e.mesHistorico}`;

export function validarDecisaoRbt12(e) {
  if (typeof e.portalClientId !== 'string' || !e.portalClientId.trim() || !paValido(e.competencia) || !paValido(e.mesHistorico)
    || !e.autorId || e.confirmado !== true || !Number.isInteger(e.revisaoEsperada) || e.revisaoEsperada < 0
    || !/^[a-f0-9]{64}$/.test(e.manifesto || '') || !/^[a-zA-Z0-9_-]{16,100}$/.test(e.chaveIdempotencia || '')
    || typeof e.fonteId !== 'string' || !e.fonteId || !paValido(e.fonteCompetencia)
    || ['referencia', 'motivo'].some(k => typeof e[k] !== 'string' || e[k].trim().length < 3 || e[k].length > 500)
    || ['valorInterno', 'valorExterno', 'valores'].some(k => Object.hasOwn(e, k))) {
    throw erroDecisaoRbt12('RBT12_DECISAO_INVALIDA', 'Selecione uma fonte e confirme a referência documental e o motivo.', 400);
  }
}

// A decisão seleciona o par integral de uma evidência, nunca um valor digitado.
export function decisaoRbt12Vigente(d, { portalClientId, competencia, manifesto, pa, candidatos, bloqueada = false }) {
  if (!d || bloqueada || d.versao !== 1 || d.portalClientId !== portalClientId || d.competencia !== competencia
    || d.mesHistorico !== pa || d.manifesto !== manifesto || !Number.isInteger(d.revisao) || d.revisao < 1
    || !d.autorId || !d.confirmadoEm || !d.motivo || !d.referencia) return false;
  const encontrados = candidatos.filter(c => c.fonteId === d.fonteId && c.fonteCompetencia === d.fonteCompetencia);
  return encontrados.length === 1 && encontrados[0].valorInterno === d.valorInterno && encontrados[0].valorExterno === d.valorExterno;
}

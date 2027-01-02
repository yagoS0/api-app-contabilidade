import { useEffect, useState } from 'react';

export function estadoLocalCalculado(local) {
  if (!local) return 'Sem dados locais comprovados';
  if (local.revisao === 0) return 'Revisão local pendente';
  if (!local.formulario && local.pendencias?.some(p => p.motivo === 'CONSOLIDACAO_ACESSO_INCOMPLETO')) return 'Acesso incompleto';
  if (local.pendencias?.some(p => p.portalClientId === local.portalClientId) || local.revisao === 0) return 'Revisão local pendente';
  if (receitaLocal(local) === '—') return 'Sem dados locais comprovados';
  if (local.formulario?.semMovimento === true) return 'Sem movimento confirmado';
  return local.revisao && local.formulario?.semMovimento === false ? 'Revisão local com movimento' : 'Sem dados locais comprovados';
}
export function receitaLocal(local) {
  const f = local?.formulario;
  if (!Number.isSafeInteger(local?.revisao) || local.revisao <= 0 || !f || typeof f.semMovimento !== 'boolean') return '—';
  const valores = [f.valorInterno, f.valorExterno];
  const validos = valores.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0
    && Number.isSafeInteger(Math.round(v * 100)) && Math.abs(v * 100 - Math.round(v * 100)) < 0.000001);
  if (!validos) return '—';
  const centavos = valores.reduce((s, v) => s + Math.round(v * 100), 0);
  if (!Number.isSafeInteger(centavos) || (f.semMovimento ? centavos !== 0 : centavos <= 0)) return '—';
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
function validarLocal(out, id, competencia) {
  const l = out?.local;
  return out?.ok === true && l && l.portalClientId === id && l.competencia === competencia
    && typeof l.grupo === 'boolean' && ['MATRIZ', 'FILIAL'].includes(l.papel)
    && Number.isSafeInteger(l.revisao) && l.revisao >= 0 && Array.isArray(l.pendencias)
    && l.pendencias.every(p => p && typeof p.motivo === 'string')
    && (l.formulario === null || (typeof l.formulario === 'object' && typeof l.formulario.semMovimento === 'boolean'));
}

export function useRevisoesLocais(api, competencia, localIds, refreshKey) {
  const localContext = JSON.stringify([competencia, localIds]);
  const [localStates, setLocalStates] = useState({});
  useEffect(() => {
    let cancelled = false;
    setLocalStates({});
    if (typeof api?.getRevisaoLocalSn !== 'function') return undefined;
    const ids = JSON.parse(localIds);
    let next = 0;
    async function worker() {
      while (!cancelled && next < ids.length) {
        const id = ids[next++];
        let text, local = null, solo = false;
        try {
          const out = await api.getRevisaoLocalSn(id, competencia);
          solo = out?.ok === true && out.local === null && out?.status !== 403;
          if (out?.status !== 403 && validarLocal(out, id, competencia)) local = out.local;
          text = out?.status === 403 ? 'Sem acesso à revisão local' : out?.ok === true && out.local === null ? null
            : validarLocal(out, id, competencia) ? estadoLocalCalculado(out.local) : 'Dados locais indisponíveis';
        } catch (error) {
          text = (error?.status || error?.response?.status) === 403 ? 'Sem acesso à revisão local' : 'Falha ao consultar revisão local';
        }
        if (!cancelled) setLocalStates(previous => ({ ...previous, [id]: { context: localContext, text, local, solo } }));
      }
    }
    void worker(); void worker();
    return () => { cancelled = true; };
  }, [api, competencia, localIds, localContext, refreshKey]);
  return { localStates, localContext };
}

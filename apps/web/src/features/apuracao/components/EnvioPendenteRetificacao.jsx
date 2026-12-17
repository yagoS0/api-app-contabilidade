import { useEffect, useRef, useState } from 'react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';

const PENDENTE = 'SN_DAS_ENVIO_PENDENTE';
const ANDAMENTO = 'SN_DAS_ENVIO_EM_ANDAMENTO';
export function bloqueioEnvioRetificacao(error) {
  const payload = error?.payload || error;
  const code = payload?.error || error?.code;
  if (![PENDENTE, ANDAMENTO].includes(code)) return null;
  const envios = Array.isArray(payload?.details?.envios) ? payload.details.envios : [];
  return {
    mensagem: code === ANDAMENTO
      ? 'Envio em andamento. Aguarde a conclusão para retificar.'
      : 'Esta guia possui um envio pendente. Cancele o envio ou aguarde sua conclusão para retificar.',
    envios: [...new Map(envios.map(e => [JSON.stringify([e?.guideId, e?.revisaoDocumento]), e])).values()],
    cancelavel: code === PENDENTE && payload?.details?.cancelavel === true && envios.length > 0
      && envios.every(e => e?.cancelavel === true && e.guideId && e.revisaoDocumento),
  };
}

export function EnvioPendenteRetificacao({ api, companyId, competencia, bloqueio, aoVoltar, aoCancelar, onBusyChange }) {
  const [atual, setAtual] = useState(bloqueio);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const vivo = useRef(true), trava = useRef(false), solicitacoes = useRef(new Map());
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);
  useEffect(() => { onBusyChange?.(ocupado); return () => onBusyChange?.(false); }, [ocupado, onBusyChange]);
  async function cancelar() {
    if (trava.current || !atual.cancelavel || typeof api?.cancelarEnvioDas !== 'function') return;
    trava.current = true; setOcupado(true); setErro('');
    try {
      for (const envio of atual.envios) {
        const identidade = JSON.stringify([companyId, competencia, envio.guideId, envio.revisaoDocumento]);
        if (!solicitacoes.current.has(identidade)) solicitacoes.current.set(identidade, crypto.randomUUID());
        const out = await api.cancelarEnvioDas(companyId, competencia, {
          guideId: envio.guideId, revisaoDocumento: envio.revisaoDocumento, confirmCompetencia: competencia, requestId: solicitacoes.current.get(identidade),
        });
        if (!vivo.current) return;
        if (out?.ok !== true || out.cancelamentoConfirmado !== true || out.guideId !== envio.guideId)
          throw Error('Cancelamento não confirmado. Confira o estado antes de tentar novamente.');
      }
      if (vivo.current) await aoCancelar();
    } catch (e) {
      if (!vivo.current) return;
      const novo = bloqueioEnvioRetificacao(e);
      if (novo) setAtual(novo);
      else { setAtual(a => ({ ...a, cancelavel: false })); setErro(e?.message || 'Cancelamento não confirmado. Confira o estado antes de tentar novamente.'); }
    } finally {
      if (vivo.current) { trava.current = false; setOcupado(false); }
    }
  }
  return <Modal titulo="Reabrir apuração para retificar" tamanho="sm" ocupado={ocupado} aoFechar={aoVoltar}
    rodape={<><Button variant="secondary" disabled={ocupado} onClick={aoVoltar}>Voltar</Button>
      {atual.cancelavel && typeof api?.cancelarEnvioDas === 'function' && <Button disabled={ocupado} onClick={cancelar}>{ocupado ? 'Cancelando…' : 'Cancelar envio'}</Button>}</>}>
    <p role="status">{atual.mensagem}</p>
    {erro && <p role="alert">{erro}</p>}
  </Modal>;
}

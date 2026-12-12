import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../../components/ui/Modal';
import './operationsCalculationFlow.css';

export const OperationsStageContext = createContext(null);

// Presentation only. Commands and their previews remain owned by each stage.
export function OperationsStageModal({ title, competencia, loading, error, suspended, busy, onClose, footer, children, preserveContent = false, calculationFlow = false }) {
  const [contentTitle, setContentTitle] = useState(null);
  const detailClose = useRef(null);
  const registerDetailClose = useCallback(close => {
    detailClose.current = close;
    return () => { if (detailClose.current === close) detailClose.current = null; };
  }, []);
  useEffect(() => setContentTitle(null), [title, competencia]);
  const period = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(competencia || '');
  const periodLabel = period && calculationFlow ? `${period[2]}/${period[1]}` : period ? new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(Number(period[1]), Number(period[2]) - 1, 1))) : competencia;
  return createPortal(<OperationsStageContext.Provider value={{setTitle:setContentTitle,onClose,registerDetailClose}}><Modal titulo={`${contentTitle || (calculationFlow && title === 'Calculado' ? 'Confirmar cálculos' : title)} · ${periodLabel}`} tamanho="lg"
    className={`operacoes operacoes-stage-modal${calculationFlow ? ' operacoes-calculation-flow' : ''}`} ocupado={busy} suspenso={suspended}
    aoFechar={() => detailClose.current ? detailClose.current() : onClose?.()} rodape={footer}>
    <div role="region" aria-label={`Tabela contextual: ${title}`} aria-busy={loading || undefined}>
      {loading && <p role="status">Carregando empresas…</p>}
      {error && <p role="alert">{error}</p>}
      {preserveContent || (!loading && !error) ? children : null}
    </div>
  </Modal></OperationsStageContext.Provider>, document.body);
}

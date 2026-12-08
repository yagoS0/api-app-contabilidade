import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OperationsApproval } from '../OperationsApproval';
import { OperationsStageModal } from '../OperationsStageModal';
test.each([true, false])('empresa bloqueada pode consultar vigências sem leitura individual da operação (resumo agrupado disponível: %s)', async groupedAvailable => {
  const rows = [{ company: { companyId: 'a', razao: 'Empresa sintética', myRole: 'ACCOUNTANT' } }];
  const api = {
    getOperationEvidence: jest.fn(async competencia => ({ competencia, total: 1, items: [{ companyId: 'a', competencia, revision: 'r', regime: null, status: 'PENDING', blocked: 'Regime a conferir', pending: [] }] })),
    getRegimeCompetenciaEvidence: jest.fn(async (companyId, competencia) => ({ ok: true, companyId, competencia, somenteLeitura: true, regime: null, vigencias: [], documentos: [], lacunas: ['Sem vigência comprovada.'] })),
    previewOperationsCalculation: jest.fn(), executeOperationsCalculation: jest.fn(), saveCompanyOperation: jest.fn(),
  };
  if (!groupedAvailable) delete api.getOperationEvidence;
  render(<OperationsApproval api={api} rows={rows} competencia="2026-11" stage="calculado" />);
  if (groupedAvailable) await waitFor(() => expect(api.getOperationEvidence).toHaveBeenCalled());
  expect(screen.getByRole('alert')).toHaveTextContent('Conferência agrupada indisponível');
  fireEvent.click(screen.getByRole('button', { name: 'Conferir vigências' }));
  fireEvent.click(screen.getByLabelText('Empresa sintética'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar evidências (1)' }));
  expect(await screen.findByText('Sem vigência comprovada.')).toBeVisible();
  expect(api.getRegimeCompetenciaEvidence).toHaveBeenCalledWith('a', '2026-11');
  expect(api.previewOperationsCalculation).not.toHaveBeenCalled();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
});

test.each([true, false])('vigências usam o único diálogo da etapa e Escape retorna sem perder contexto (API agrupada: %s)', async groupedAvailable => {
  const rows = [{ company: { companyId: 'a', razao: 'Empresa sintética', myRole: 'ACCOUNTANT' } }];
  const api = {
    getCompanyOperation: jest.fn(),
    getOperationEvidence: jest.fn(async competencia => ({ competencia, total: 1, items: [{ companyId: 'a', competencia, revision: 'r', regime: null, status: 'PENDING', blocked: 'Regime a conferir', pending: [] }] })),
    getRegimeCompetenciaEvidence: jest.fn(async (companyId, competencia) => ({ ok: true, companyId, competencia, somenteLeitura: true, regime: null, vigencias: [], documentos: [], lacunas: ['Sem vigência comprovada.'] })),
    previewOperationsCalculation: jest.fn(), executeOperationsCalculation: jest.fn(), saveCompanyOperation: jest.fn(),
  };
  if (!groupedAvailable) { delete api.getOperationEvidence; delete api.getCompanyOperation; }
  const onClose = jest.fn();
  render(<OperationsStageModal title="Calculado" competencia="2026-11" calculationFlow onClose={onClose}>
    <OperationsApproval api={api} rows={rows} competencia="2026-11" stage="calculado" embedded modalStage contextual />
  </OperationsStageModal>);
  if (groupedAvailable) await waitFor(() => expect(api.getOperationEvidence).toHaveBeenCalled());
  const trigger = screen.getByRole('button', { name: 'Conferir vigências' });
  trigger.focus(); fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(dialog).toHaveAccessibleName('Confirmar cálculos · 11/2026');
  expect(screen.getByRole('heading', { name: 'Vigências do regime · 2026-11' })).toHaveFocus();
  fireEvent.click(screen.getByLabelText('Empresa sintética'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar evidências (1)' }));
  expect(await screen.findByText('Sem vigência comprovada.')).toBeVisible();
  const back = screen.getByRole('button', { name: 'Voltar à conferência de cálculos' });
  const close = within(dialog).getByRole('button', { name: 'Fechar' });
  back.focus(); fireEvent.keyDown(back, { key: 'Tab' }); expect(close).toHaveFocus();
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true }); expect(back).toHaveFocus();
  fireEvent.keyDown(back, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.queryByRole('heading', { name: 'Vigências do regime · 2026-11' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Conferir vigências' })).toHaveFocus();
  expect(api.getRegimeCompetenciaEvidence).toHaveBeenCalledWith('a', '2026-11');
  if (groupedAvailable) expect(api.getOperationEvidence).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Conferir vigências' }));
  fireEvent.click(screen.getByRole('button', { name: 'Voltar à conferência de cálculos' }));
  expect(screen.getByRole('button', { name: 'Conferir vigências' })).toHaveFocus();
  expect(api.previewOperationsCalculation).not.toHaveBeenCalled();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

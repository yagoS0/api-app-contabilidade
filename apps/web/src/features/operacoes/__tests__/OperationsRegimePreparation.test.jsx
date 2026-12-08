import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OperationsApproval } from '../OperationsApproval';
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

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ApuracaoV2Tab } from '../renderApuracaoV2Tab';
test('consulta fica na Apuração, preserva competência e não consulta Receita', async () => {
  const api = { getFechamento: jest.fn(async () => ({ dados: {} })), getApuracaoSnapshot: jest.fn(async () => ({ snapshot: null })),
    getRelatorioFaturamento: jest.fn(async () => ({ relatorio: null })), syncPgdasCircular: jest.fn(),
    getComposicaoRbt12: jest.fn(async () => ({ ok: true, composicao: { portalClientId: 'p', competencia: '2026-11', meses: [], fontes: [], mesesDeclarados: 0, totalDeclarado: null } })) };
  render(<ApuracaoV2Tab api={api} companyId="p" competencia="2026-11" panel={{ pendencias: [] }} feedback={{}} />);
  fireEvent.click(await screen.findByText('Composição histórica do RBT12'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  await waitFor(() => expect(api.getComposicaoRbt12).toHaveBeenCalledWith('p', '2026-11'));
  expect(await screen.findByText(/0\/12 meses/)).toBeInTheDocument(); expect(api.syncPgdasCircular).not.toHaveBeenCalled();
});

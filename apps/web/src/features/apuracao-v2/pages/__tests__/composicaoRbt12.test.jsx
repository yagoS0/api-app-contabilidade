import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ApuracaoV2Tab } from '../renderApuracaoV2Tab';
test.each([12, 3])('consulta fica na Apuração, preserva competência e janela de %i meses sem consultar Receita', async mesesExigidos => {
  const meses = Array.from({ length: mesesExigidos }, (_, i) => {
    const data = new Date(Date.UTC(2026, 10 - mesesExigidos + i, 1));
    return { pa: data.toISOString().slice(0, 7), declarada: null, documental: null, quantidadeNotas: 0, situacao: 'LACUNA' };
  });
  const api = { getFechamento: jest.fn(async () => ({ dados: {} })), getApuracaoSnapshot: jest.fn(async () => ({ snapshot: null })),
    getRelatorioFaturamento: jest.fn(async () => ({ relatorio: null })), syncPgdasCircular: jest.fn(),
    getComposicaoRbt12: jest.fn(async () => ({ ok: true, composicao: { portalClientId: 'p', competencia: '2026-11', meses, mesesExigidos, fontes: [], mesesDeclarados: 0, totalDeclarado: null } })) };
  render(<ApuracaoV2Tab api={api} companyId="p" competencia="2026-11" panel={{ pendencias: [] }} feedback={{}} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Calcular' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));
  fireEvent.click(await screen.findByText('Abrir preenchimento RBT12'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  await waitFor(() => expect(api.getComposicaoRbt12).toHaveBeenCalledWith('p', '2026-11'));
  expect(await screen.findByText(new RegExp(`0/${mesesExigidos} meses`))).toBeInTheDocument();
  expect(screen.getAllByRole('rowheader').map(c => c.textContent)).toEqual(meses.map(m => m.pa));
  expect(screen.getByText(/Total declarado:/)).toHaveTextContent('Total declarado: —');
  expect(api.syncPgdasCircular).not.toHaveBeenCalled();
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ComposicaoRbt12 } from '../ComposicaoRbt12';
const resposta = (empresa = 'p', competencia = '2026-11') => ({ ok: true, composicao: { portalClientId: empresa, competencia, mesesDeclarados: 1, totalDeclarado: null, fontes: [],
  meses: [{ pa: '2026-10', declarada: { valorInterno: 0, valorExterno: 0 }, documental: null, quantidadeNotas: 0, situacao: 'DECLARADA' }] } });
const abrir = () => fireEvent.click(screen.getByText('Composição histórica do RBT12'));
test('consulta explícita apresenta zero e desconhecido sem disparar cálculo', async () => {
  const api = { getComposicaoRbt12: jest.fn(async () => resposta()) };
  render(<ComposicaoRbt12 api={api} companyId="p" competencia="2026-11" />);
  expect(api.getComposicaoRbt12).not.toHaveBeenCalled(); abrir(); fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  expect(await screen.findByText(/1\/12 meses/)).toBeInTheDocument(); expect(screen.getByText(/R\$.*0,00.*R\$.*0,00/)).toBeInTheDocument();
  expect(api.getComposicaoRbt12).toHaveBeenCalledWith('p', '2026-11'); expect(screen.getByText(/— · 0/)).toBeInTheDocument();
  expect(screen.getByText('— indica informação desconhecida; não equivale a valor zero.')).toBeInTheDocument();
});
test.each([['other', '2026-11'], ['p', '2026-12']])('retorno tardio não contamina %s %s', async (empresa, competencia) => {
  let resolve; const api = { getComposicaoRbt12: jest.fn(() => new Promise(r => { resolve = r; })) };
  const { rerender } = render(<ComposicaoRbt12 api={api} companyId="p" competencia="2026-11" />); abrir();
  fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  rerender(<ComposicaoRbt12 api={api} companyId={empresa} competencia={competencia} />);
  await act(async () => resolve(resposta()));
  expect(screen.queryByText(/1\/12 meses/)).not.toBeInTheDocument(); abrir();
  expect(screen.getByRole('button', { name: 'Consultar fontes locais' })).toBeEnabled();
});
test('falha e resposta de outra empresa não se tornam dados vazios', async () => {
  const api = { getComposicaoRbt12: jest.fn(async () => resposta('other')) };
  render(<ComposicaoRbt12 api={api} companyId="p" competencia="2026-11" />); abrir();
  fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível'); expect(screen.queryByText(/1\/12 meses/)).toBeNull();
});

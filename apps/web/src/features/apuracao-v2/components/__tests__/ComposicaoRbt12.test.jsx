import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ComposicaoRbt12 } from '../ComposicaoRbt12';
const resposta = (empresa = 'p', competencia = '2026-11') => ({ ok: true, composicao: { portalClientId: empresa, competencia, mesesDeclarados: 1, mesesExigidos: 12, totalDeclarado: null, fontes: [],
  meses: [{ pa: '2026-10', declarada: { valorInterno: 0, valorExterno: 0 }, documental: null, quantidadeNotas: 0, situacao: 'DECLARADA' }] } });
const abrir = () => fireEvent.click(screen.getByText('Composição histórica do RBT12'));

test('vigência incerta não afirma divergência de valores e foto consumida permanece separada', async () => {
  const r = resposta(); r.composicao.meses[0] = { pa: '2026-10', declarada: null, documental: null,
    quantidadeNotas: 0, situacao: 'CONFLITO', motivos: ['VIGENCIA_INCONCLUSIVA'] };
  render(<ComposicaoRbt12 api={{ getComposicaoRbt12: async () => r }} companyId="p" competencia="2026-11"
    baseConsumida={{ rbt12: 12, detalhePorMes: [{ pa: '2026-10', valorInterno: 12, valorExterno: 0 }] }} />);
  abrir(); fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  expect(await screen.findByText('Vigência a conferir')).toBeInTheDocument();
  expect(screen.queryByText('Valores declarados divergentes')).toBeNull();
  expect(screen.getByText(/Base consumida no cálculo salvo/)).toHaveTextContent('12,00');
  expect(screen.getByText(/Foto do cálculo salvo/)).toBeInTheDocument();
});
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
test('janela de existência exibe denominador recebido, sem inventar meses anteriores à abertura',async()=>{
 const r=resposta(); r.composicao.mesesExigidos=3;
 render(<ComposicaoRbt12 api={{getComposicaoRbt12:async()=>r}} companyId="p" competencia="2026-11"/>);
 abrir();fireEvent.click(screen.getByRole('button',{name:'Consultar fontes locais'}));
 expect(await screen.findByText(/1\/3 meses/)).toBeInTheDocument();
 expect(screen.getByText('Janela do RBT12 para 2026-11')).toBeInTheDocument();
});

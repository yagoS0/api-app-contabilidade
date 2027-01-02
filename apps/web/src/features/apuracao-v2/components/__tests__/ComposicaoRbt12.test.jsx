import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ComposicaoRbt12 } from '../ComposicaoRbt12';
const resposta = (empresa = 'p', competencia = '2026-11') => ({ ok: true, composicao: { portalClientId: empresa, competencia, mesesDeclarados: 1, mesesExigidos: 12, totalDeclarado: null, fontes: [],
  meses: [{ pa: '2026-10', declarada: { valorInterno: 0, valorExterno: 0 }, documental: null, quantidadeNotas: 0, situacao: 'DECLARADA' }] } });
const abrir = () => fireEvent.click(screen.getByText('Fontes e divergências da RBT12'));

test('vigência incerta não afirma divergência de valores e foto consumida permanece separada', async () => {
  const r = resposta(); r.composicao.meses[0] = { pa: '2026-10', declarada: null, documental: null,
    quantidadeNotas: 0, situacao: 'CONFLITO', motivos: ['VIGENCIA_INCONCLUSIVA'] };
  render(<ComposicaoRbt12 api={{ getComposicaoRbt12: async () => r }} companyId="p" competencia="2026-11"
    baseConsumida={{ rbt12: 12, detalhePorMes: [{ pa: '2026-10', valorInterno: 12, valorExterno: 0 }] }} />);
  abrir(); fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  expect(await screen.findByText('Vigência a conferir')).toBeInTheDocument();
  expect(screen.queryByText('Valores declarados divergentes')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getByRole('dialog', { name: 'Composição da RBT12' })).toHaveTextContent('10/2026');
  expect(screen.getByRole('dialog')).toHaveTextContent('12,00');
  expect(screen.getByText('Total RBT12').closest('tr')).toHaveTextContent('12,00');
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

function divergente() {
  const r = resposta();
  Object.assign(r.composicao, { manifesto: 'a'.repeat(64), manifestoFontes: 'a'.repeat(64), mesesDeclarados: 0 });
  Object.assign(r.composicao.meses[0], { declarada: null, situacao: 'CONFLITO', motivos: ['VALORES_DIVERGENTES'], podeConferir: true,
    candidatos: [
      { fonteId: 'v1', fonteCompetencia: '2026-10', numeroDeclaracao: 'd1', valorInterno: 0, valorExterno: 12.34 },
      { fonteId: 'v2', fonteCompetencia: '2026-11', numeroDeclaracao: 'd2', valorInterno: 746.29, valorExterno: 0 },
    ] });
  return r;
}
async function preencherDecisao() {
  abrir(); fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  fireEvent.click(await screen.findByText('Conferir divergência de 2026-10'));
  fireEvent.change(screen.getByLabelText('Fonte e valores (interno / externo)'), { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText('Referência documental'), { target: { value: 'Extrato página 2' } });
  fireEvent.change(screen.getByLabelText('Motivo da decisão ou substituição'), { target: { value: 'Conferência documental' } });
  fireEvent.click(screen.getByLabelText('Conferi a fonte e os dois valores selecionados.'));
}
test('seleção explícita envia fonte, motivo e revisão, sem valores arbitrários; recarrega após persistência', async () => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => 'pedido-sintetico-123456' });
  const r = divergente(), onChanged = jest.fn();
  const api = { getComposicaoRbt12: jest.fn(async () => r), confirmarDecisaoRbt12: jest.fn(async () => ({ ok: true,
    decisao: { portalClientId: 'p', competencia: '2026-11', mesHistorico: '2026-10', revisao: 1 } })) };
  render(<ComposicaoRbt12 api={api} companyId="p" competencia="2026-11" onChanged={onChanged} />);
  await preencherDecisao();
  expect(screen.getByRole('option', { name: /d1/ })).toHaveTextContent('0,00');
  expect(screen.getByRole('option', { name: /d2/ })).toHaveTextContent('746,29');
  expect(api.confirmarDecisaoRbt12).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Registrar decisão documental' })));
  expect(api.confirmarDecisaoRbt12).toHaveBeenCalledWith('p', '2026-11', {
    mesHistorico: '2026-10', fonteId: 'v1', fonteCompetencia: '2026-10', referencia: 'Extrato página 2', motivo: 'Conferência documental',
    manifesto: 'a'.repeat(64), revisaoEsperada: 0, confirmado: true, chaveIdempotencia: 'pedido-sintetico-123456',
  });
  expect(api.getComposicaoRbt12).toHaveBeenCalledTimes(2); expect(onChanged).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status')).toHaveTextContent('Decisão registrada');
  expect(screen.getByRole('status')).toHaveFocus();
});
test('falha conserva formulário e chave idempotente; resposta tardia não atualiza outra empresa', async () => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => 'pedido-sintetico-456789' });
  const r = divergente(), onChanged = jest.fn(); let resolver;
  const api = { getComposicaoRbt12: jest.fn(async () => r), confirmarDecisaoRbt12: jest.fn().mockRejectedValueOnce(Error('Falha ao registrar'))
    .mockImplementationOnce(() => new Promise(resolve => { resolver = resolve; })) };
  const { rerender } = render(<ComposicaoRbt12 api={api} companyId="p" competencia="2026-11" onChanged={onChanged} />);
  await preencherDecisao();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Registrar decisão documental' })));
  expect(screen.getByRole('alert')).toHaveTextContent('Falha ao registrar');
  expect(screen.getByLabelText('Referência documental')).toHaveValue('Extrato página 2');
  fireEvent.click(screen.getByRole('button', { name: 'Registrar decisão documental' }));
  expect(screen.getByRole('button', { name: 'Registrando decisão…' })).toBeDisabled();
  expect(api.confirmarDecisaoRbt12.mock.calls[1][2].chaveIdempotencia).toBe(api.confirmarDecisaoRbt12.mock.calls[0][2].chaveIdempotencia);
  rerender(<ComposicaoRbt12 api={api} companyId="outra" competencia="2026-11" onChanged={onChanged} />);
  await act(async () => resolver({ ok: true, decisao: { portalClientId: 'p', competencia: '2026-11', mesHistorico: '2026-10', revisao: 1 } }));
  expect(onChanged).not.toHaveBeenCalled(); expect(screen.queryByText(/Decisão registrada/)).toBeNull();
});
test('decisão obsoleta e motivo histórico permanecem visíveis sem liberar ação impedida', async () => {
  const r = divergente(), m = r.composicao.meses[0]; m.podeConferir = false;
  m.decisao = { situacao: 'OBSOLETA', revisao: 2 }; m.historicoDecisoes = [{ revisao: 1, motivo: 'Motivo preservado', referencia: 'Página original', autorId: 'contador', confirmadoEm: '2026-12-07' }];
  render(<ComposicaoRbt12 api={{ getComposicaoRbt12: async () => r, confirmarDecisaoRbt12: jest.fn() }} companyId="p" competencia="2026-11" />);
  abrir(); fireEvent.click(screen.getByRole('button', { name: 'Consultar fontes locais' }));
  fireEvent.click(await screen.findByText('Fontes e decisões de 2026-10'));
  expect(screen.getByText(/Decisão obsoleta/)).toBeInTheDocument(); expect(screen.getByText(/Motivo preservado/)).toBeInTheDocument();
  expect(screen.queryByText('Conferir divergência de 2026-10')).toBeNull();
});

test('releitura sem mudança preserva rascunho documental e falha bloqueia confirmação', async () => {
  const r = divergente(); let resolver;
  const api = { getComposicaoRbt12: jest.fn().mockResolvedValueOnce(r)
    .mockImplementationOnce(() => new Promise(resolve => { resolver = resolve; }))
    .mockRejectedValueOnce(Error('Leitura indisponível')), confirmarDecisaoRbt12: jest.fn() };
  render(<ComposicaoRbt12 api={api} companyId="p" competencia="2026-11" />);
  await preencherDecisao();
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar fontes locais' }));
  expect(screen.getByLabelText('Referência documental')).toHaveValue('Extrato página 2');
  expect(screen.getByRole('button', { name: 'Registrar decisão documental' })).toBeDisabled();
  await act(async () => resolver(r));
  expect(screen.getByLabelText('Motivo da decisão ou substituição')).toHaveValue('Conferência documental');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Atualizar fontes locais' })));
  expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível consultar');
  expect(screen.getByLabelText('Referência documental')).toHaveValue('Extrato página 2');
  expect(screen.getByRole('button', { name: 'Registrar decisão documental' })).toBeDisabled();
  expect(api.confirmarDecisaoRbt12).not.toHaveBeenCalled();
});

test.each([
  [undefined, 'A conferir'],
  [[{ pa: '2026-10', valorInterno: 0, valorExterno: 0 }], '0,00'],
  [[{ pa: '2026-10', valorInterno: 10, valorExterno: null }], 'A conferir'],
])('histórico distingue ausência, zero e incompletude', (detalhePorMes, total) => {
  render(<ComposicaoRbt12 api={{}} companyId="p" competencia="2026-11" baseConsumida={{ detalhePorMes, rbt12: 0 }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getByText('Total RBT12').closest('tr')).toHaveTextContent(total);
  expect(screen.getByRole('dialog')).not.toHaveTextContent('999');
});
test('ordena meses e soma centavos, preservando base proporcional', () => {
  render(<ComposicaoRbt12 api={{}} baseConsumida={{ rbt12: 999, detalhePorMes: [
    { pa: '2026-01', valorInterno: 0.2, valorExterno: 0 },
    { pa: '2025-12', valorInterno: 0.1, valorExterno: 0 },
  ] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getAllByRole('rowheader').map(el => el.textContent)).toEqual(['12/2025', '01/2026', 'Total RBT12', 'Soma mensal']);
  expect(screen.getByText('Total RBT12').closest('tr')).toHaveTextContent('999,00');
  expect(screen.getByText('Soma mensal').closest('tr')).toHaveTextContent('0,30');
});

test('base proporcional preserva meses originais e total persistido', () => {
  render(<ComposicaoRbt12 api={{}} baseConsumida={{ rbt12: 144.36, detalhePorMes: [{ pa: '2026-10', valorInterno: 36.09, valorExterno: 0 }] }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Composição da RBT12' }));
  expect(screen.getByText('Total RBT12').closest('tr')).toHaveTextContent('144,36');
  expect(screen.getByText('Soma mensal').closest('tr')).toHaveTextContent('36,09');
});

import { render, screen, fireEvent } from '@testing-library/react';
import { FechamentoModal } from '../FechamentoModal.jsx';
const atividade = { idAtividade: 8, descricao: 'Locação de bens móveis para o exterior', mercado: 'EXTERNO', anexoImplicito: 'III', sujeitoFatorR: false, executavel: true };
function montar(sugestao = {}, extra = {}) {
  const api = { getFechamento: jest.fn(async () => ({ ok: true, dados: {
    cadastroCompleto: true, regimeApuracao: 'COMPETENCIA', faturamento: { interno: 100, externo: 0, total: 100 },
    entregaPgdas: {}, disparidades: [], estado: 'aberta', atividades: [],
    sugestaoAtividades: { situacao: 'SUGESTAO', fonte: { competencia: '2026-09', numeroDeclaracao: 'sintetica-2' },
      mensagem: 'Confira atividades, mercados e retenções. Valores anteriores não foram copiados.', atividades: [atividade], ...sugestao },
  } })), listAtividadesPgdasd: jest.fn(async () => ({ ok: true, atividades: [atividade] })), calcularFechamento: jest.fn() };
  render(<FechamentoModal embedded api={api} feedback={{}} portalClientId="sintetica" competencia="2026-10" onClose={() => {}} {...extra} />);
  return api;
}
test('histórico só entra por ação explícita e com valores vazios, sem cálculo', async () => {
  const api = montar();
  const resumo = await screen.findByText(/Atividades da declaração anterior/);
  expect(screen.queryByLabelText('Receita externa da atividade 1')).not.toBeInTheDocument();
  fireEvent.click(resumo);
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar sugestão' }));
  expect(screen.getByLabelText('Receita externa da atividade 1')).toHaveValue(null);
  expect(screen.getByLabelText('Receita interna da atividade 1')).toHaveValue(null);
  expect(screen.getByRole('button', { name: 'Já incluída' })).toBeDisabled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});
test('descrição ambígua é consultável sem botão que a promova a código', async () => {
  montar({ atividades: [{ descricao: 'Prestação de serviços', executavel: false, idAtividade: null }] });
  fireEvent.click(await screen.findByText(/Atividades da declaração anterior/));
  expect(screen.getByText('Prestação de serviços')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Adicionar sugestão' })).not.toBeInTheDocument();
});
test('falha documental preserva motivo e não apresenta sucesso', async () => {
  montar({ situacao: 'PENDENTE', fonte: null, atividades: [], mensagem: 'Confira a versão vigente da declaração anterior.' });
  fireEvent.click(await screen.findByText(/Atividades da declaração anterior/));
  expect(screen.getByText('Confira a versão vigente da declaração anterior.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Adicionar sugestão' })).not.toBeInTheDocument();
});

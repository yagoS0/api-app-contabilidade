import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FechamentoModal } from '../FechamentoModal';

const formulario = { atividades: [{ idAtividade: 1, descricao: 'Comércio', anexoImplicito: 'I', valorInterno: 200, valorExterno: 0 }], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };
const recuperavel = { calculoId: 'calculo-vigente', rbt12: 2000, dasValor: 8, formulario };
function montar(etapaInicial = 'revisar', estado = 'calculada') {
  const api = {
    getFechamento: jest.fn(async () => ({ dados: { estado, cadastroCompleto: true, calculoRecuperavel: recuperavel, faturamento: { interno: 200, externo: 0 } } })),
    salvarFechamento: jest.fn(async () => ({ ok: true })), transmitirFechamento: jest.fn(), calcularFechamento: jest.fn(),
  };
  const props = { api, individual: true, etapaInicial, portalClientId: 'p', competencia: '2026-10', razao: 'Empresa sintética', onClose: jest.fn(), onChanged: jest.fn() };
  return { api, props, ...render(<FechamentoModal {...props} />) };
}
test('revisão confirma o calculoId recuperado sem transmitir', async () => {
  const { api } = montar();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar apuração' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar apuração' }));
  await waitFor(() => expect(api.salvarFechamento).toHaveBeenCalledWith('p', '2026-10', expect.objectContaining({ calculoId: 'calculo-vigente', atividades: formulario.atividades })));
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});
test('transmissão requer fechamento e confirmação explícita da competência', async () => {
  const { api } = montar('transmitir', 'calculada');
  await screen.findByText('Cálculo salvo — confirmação pendente');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
});
test('resultado desconhecido bloqueia repetição no mesmo modal', async () => {
  const { api } = montar('transmitir', 'fechada');
  api.transmitirFechamento.mockRejectedValue(new Error('Resultado desconhecido'));
  await screen.findByText('Apuração confirmada');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Transmitir apuração' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(api.transmitirFechamento).toHaveBeenCalledTimes(1);
});
test('editar retorna aos dados recuperados; consulta não confirma nem calcula', async () => {
  const { api } = montar();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Editar dados' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Editar dados' }));
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toHaveValue(200);
  expect(screen.queryByRole('button', { name: /Salvar \(fechar\)/ })).toBeNull();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});

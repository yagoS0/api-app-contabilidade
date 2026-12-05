import { render, screen, waitFor } from '@testing-library/react';
import { FechamentoModal } from '../FechamentoModal';

test.each([true, false])('percurso de cálculo restringe transmissão sem alterar acesso completo (%s)', async calculationOnly => {
  const api = {
    getFechamento: jest.fn(async () => ({ ok: true, dados: {
      razao: 'Empresa sintética', regimeApuracao: 'COMPETENCIA', cadastroCompleto: true,
      faturamento: { interno: 1000, externo: 0, total: 1000 },
      entregaPgdas: {}, disparidades: [], rbt12: 10000, estado: 'aberta',
      atividades: [{ idAtividade: 1, descricao: 'Revenda', anexoImplicito: 'I',
        sujeitoFatorR: false, valorInterno: 1000, valorExterno: 0 }],
    } })),
    listAtividadesPgdasd: jest.fn(async () => ({ ok: true, atividades: [] })),
    transmitirFechamento: jest.fn(), calcularFechamento: jest.fn(),
  };
  render(<FechamentoModal embedded calculationOnly={calculationOnly} api={api}
    portalClientId="p1" competencia="2026-10" razao="Empresa sintética" />);
  await waitFor(() => expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeInTheDocument());
  if (calculationOnly) expect(screen.queryByRole('button', { name: /Apurar\/Transmitir/ })).not.toBeInTheDocument();
  else expect(screen.getByRole('button', { name: /Apurar\/Transmitir/ })).toBeDisabled();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});

test('D063 false no prefill não comprova ausência de Fator R', async () => {
  const api = {
    getFechamento: jest.fn(async () => ({ok:true,dados:{cadastroCompleto:true,regimeApuracao:'COMPETENCIA',faturamento:{total:100},
      atividades:[{idAtividade:1,sujeitoFatorR:false,valorInterno:100,valorExterno:0}],disparidades:[],entregaPgdas:{}}})),
    listAtividadesPgdasd:jest.fn(async()=>({atividades:[]})),
    getAptidaoFiscalFechamento:jest.fn(async()=>({ok:true,aptidao:{portalClientId:'p1',competencia:'2026-11',capacidades:{calcular:false},impedimentos:[]}})),
  };
  render(<FechamentoModal embedded calculationOnly api={api} portalClientId="p1" competencia="2026-11" />);
  expect(await screen.findByText(/enquadramento não informado neste contexto/)).toBeInTheDocument();
  expect(screen.queryByText(/nenhuma atividade selecionada está marcada como sujeita/)).not.toBeInTheDocument();
});

import { render, screen, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ResumoIndividual } from '../ApuracaoIndividualViews';
import { GrupoEstabelecimentosPanel, estabelecimentoZerado } from '../../../apuracao/components/GrupoEstabelecimentosPanel';
import { FechamentoModal } from '../../../apuracao/components/FechamentoModal';

test('transmitida mantém revisão confirmada e ações bloqueadas, sem sugerir pagamento', () => {
  render(<ResumoIndividual dados={{ estado: 'transmitida' }} competencia="2026-10" das={{ label: 'DAS', valor: 0 }} />);
  expect(screen.getByText('Apuração confirmada')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Revisar / Fechar' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Transmitir' })).toBeDisabled();
  expect(screen.queryByText(/pagamento confirmado/i)).not.toBeInTheDocument();
});

test.each([null, undefined, '', ' ', 1])('mercado %s não equivale a zero explícito', valor => {
  expect(estabelecimentoZerado({ valorInterno: valor, valorExterno: 0 })).toBe(false);
  expect(estabelecimentoZerado({ valorInterno: 0, valorExterno: valor })).toBe(false);
});

test('Sem movimento é opt-in por linha e reidrata somente o booleano salvo', () => {
  const e = { cnpj: '12345678000100', portalClientId: 'p', companyId: 'c' };
  const onTotais = jest.fn();
  const props = { grupo: { opcoes: [e] }, composicao: { matrizPortalClientId: 'p', estabelecimentos: [e] },
    totais: [{ cnpj: e.cnpj, valorInterno: '0.00', valorExterno: 0 }], onTotais };
  const tela = render(<GrupoEstabelecimentosPanel {...props} />);
  const checkbox = screen.getByRole('checkbox', { name: `Sem movimento de ${e.cnpj}` });
  expect(checkbox).not.toBeChecked();
  fireEvent.click(checkbox);
  expect(onTotais).toHaveBeenCalledWith(e.cnpj, 'semMovimento', true);
  tela.rerender(<GrupoEstabelecimentosPanel {...props} totais={[{ ...props.totais[0], semMovimento: true }]} />);
  expect(checkbox).toBeChecked();
  tela.rerender(<GrupoEstabelecimentosPanel {...props} totais={[{ ...props.totais[0], valorExterno: '' }]} />);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
});

test('referência percentual vem do backend, edição atualiza total de rascunho e invalida referência', async () => {
  const api = { getFechamento: jest.fn(async () => ({ dados: { portalClientId: 'p', competencia: '2026-10',
    cadastroCompleto: true, regimeApuracao: 'COMPETENCIA', rbt12: 10000,
    faturamento: { interno: 100, externo: 0 }, referenciaFatorR: { fatorR: 0.28, folha12m: 2800 },
    atividades: [{ idAtividade: 1, descricao: 'Comércio', anexoImplicito: 'I', mercado: 'INTERNO', valorInterno: 100, valorExterno: 0 }] } })),
    listAtividadesPgdasd: jest.fn(async () => ({ atividades: [] })) };
  const tela = render(<FechamentoModal api={api} individual portalClientId="p" competencia="2026-10" />);
  await screen.findByRole('spinbutton', { name: 'Faturamento interno' });
  expect(screen.getByLabelText('Fator R das bases')).toHaveTextContent('28%');
  const tabela = screen.getByRole('region', { name: 'Classificações da apuração' });
  fireEvent.change(within(tabela).getAllByRole('spinbutton')[0], { target: { value: '80' } });
  expect(within(tabela).getAllByRole('spinbutton')[0]).toHaveValue(80);
  expect(screen.getByRole('spinbutton', { name: 'Faturamento interno' })).toHaveValue(100);
  expect(screen.getByLabelText('Fator R das bases')).toHaveTextContent('A conferir');
  tela.rerender(<FechamentoModal api={api} individual portalClientId="p" competencia="2026-09" />);
  await screen.findByRole('spinbutton', { name: 'Faturamento interno' });
  expect(screen.getByLabelText('Fator R das bases')).not.toHaveTextContent('28%');
});

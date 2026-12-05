import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OperationsCalculationBatch } from '../OperationsCalculationBatch';
import { OperationsExternalBatch } from '../OperationsExternalBatch';

const items = [{ companyId: 'a', name: 'Empresa A' }, { companyId: 'b', name: 'Empresa B' }];
const competencia = '2026-10';
const preview = id => ({ companyId: id, competencia, revision: `revision-${id}`, canCalculate: id === 'a', blockers: id === 'a' ? [] : ['Apuração externa do Lucro Presumido.'], regime: id === 'a' ? 'SIMPLES' : 'PRESUMIDO' });
beforeAll(() => { if (!crypto.randomUUID) crypto.randomUUID = () => 'request-ficticio'; });

test('totais separam aptidão, seleção e impedimentos, inclusive com filtro e desmarcação', async () => {
  const third = { companyId: 'c', name: 'Empresa C' };
  const { api } = setup({ previewOperationsCalculation: jest.fn(async id => ({ ...preview(id), canCalculate: id !== 'c', blockers: id === 'c' ? ['Folha incompleta na competência.'] : [] })) }, { items: [...items, third], compact: true });
  await screen.findByText('2 aptas · 1 bloqueadas no filtro · 2 selecionadas no lote');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar cálculos elegíveis do filtro' }));
  expect(screen.getByText('2 aptas · 1 bloqueadas no filtro · 0 selecionadas no lote')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Calcular selecionadas (0)' })).toBeDisabled();
  expect(screen.getByText('Folha incompleta na competência.')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Empresa A' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar empresa' }), { target: { value: 'Empresa B' } });
  expect(screen.getByText('1 aptas · 0 bloqueadas no filtro · 1 selecionadas no lote · 1 fora do filtro')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar cálculos elegíveis do filtro' }));
  expect(screen.getByText('1 aptas · 0 bloqueadas no filtro · 2 selecionadas no lote · 1 fora do filtro')).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar empresa' }), { target: { value: '' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Situação do cálculo' }), { target: { value: 'blocked' } });
  expect(screen.getByText('0 aptas · 1 bloqueadas no filtro · 2 selecionadas no lote · 2 fora do filtro')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculos elegíveis do filtro' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Empresa C' })).not.toBeChecked();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});

test('totais distinguem leitura em curso, erro de leitura e acesso sem escrita', async () => {
  let finish;
  const { api } = setup({ previewOperationsCalculation: jest.fn(id => id === 'a' ? new Promise(resolve => { finish = resolve; }) : Promise.reject(Error('Prévia indisponível por conexão.'))) }, { canWrite: id => id !== 'a', compact: true });
  expect(screen.getByText('0 aptas · 0 bloqueadas no filtro · 2 em leitura · 0 selecionadas no lote')).toBeVisible();
  await act(async () => finish({ ...preview('a'), canCalculate: true }));
  await screen.findByText('0 aptas · 1 bloqueadas no filtro · 1 com leitura indisponível · 0 selecionadas no lote');
  expect(screen.getByText('Seu acesso permite somente consulta; cálculo indisponível.')).toBeVisible();
  expect(screen.getByText('Prévia indisponível por conexão.')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Empresa A' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Empresa A' })).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Empresa B' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Calcular selecionadas (0)' })).toBeDisabled();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});

test.each([true, false])('motivo integral permanece acessível nos detalhes e padrão preservado (compact=%s)', async compact => {
  const reason = 'Acesso de escrita indisponível para esta empresa na competência selecionada; confirme sua permissão antes de calcular.';
  const { api } = setup({ previewOperationsCalculation: jest.fn(async id => ({ ...preview(id), canCalculate: false, blockers: [reason] })) }, { compact });
  const row = await screen.findByRole('rowheader', { name: /^Empresa A/ });
  await waitFor(() => expect(within(row.closest('tbody')).getByRole('alert')).toHaveTextContent(reason));
  const group = row.closest('tbody');
  const button = within(group).getByRole('button', { name: compact ? 'Detalhes do cálculo de Empresa A · consultar motivo completo' : 'Detalhes do cálculo de Empresa A' });
  if (compact) {
    expect(within(group).getByRole('alert')).toHaveAttribute('title', reason);
    expect(within(group).queryByRole('region')).not.toBeInTheDocument();
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(within(group).getByRole('region')).toHaveTextContent(reason);
    expect(within(group).getByRole('region')).toHaveTextContent('Cálculo não iniciado');
  } else {
    expect(within(group).getByRole('region')).toBeVisible();
    expect(within(group).getByRole('alert')).not.toHaveClass('operacoes-calculation-reason');
    expect(within(group).getByText('Cálculo não iniciado')).toBeVisible();
  }
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});

test.each([0, 200, null])('ausência de movimento usa receita atual %s, não snapshot anterior zero', async receita => {
  setup({ previewOperationsCalculation: jest.fn(async id => ({ ...preview(id), regime: 'SIMPLES', calculation: { receita: 0 }, baseAtual: { receita, semMovimentoDisponivel: receita === 0 } })) });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  const zero = screen.queryByRole('checkbox', { name: /Conferi ausência de receita de Empresa A/ });
  if (receita === 0) expect(zero).toBeEnabled();
  else expect(zero).not.toBeInTheDocument();
});
function setup(overrides = {}, props = {}) {
  const api = { previewOperationsCalculation: jest.fn(async id => preview(id)), executeOperationsCalculation: jest.fn(async (id, pa, input) => ({ companyId: id, competencia, requestId: input.requestId, status: 'CALCULATED', calculation: { receita: 1000, imposto: 60 }, audit: { status: 'COMPLETE', totalAchados: 0 }, warnings: ['Anexo alterado; conferir.'] })), getOperationsCalculationResult: jest.fn(), ...overrides };
  const onChanged = jest.fn();
  const result = render(<OperationsCalculationBatch api={api} items={items} competencia={competencia} onChanged={onChanged} {...props} />);
  return { ...result, api, onChanged };
}
test('prévia não escreve; comando coleta somente aptas e apresenta cálculo/auditoria sem confirmar nem transmitir', async () => {
  const { api, onChanged } = setup();
  const confirm = await screen.findByRole('button', { name: 'Confirmar cálculo (1)' });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await screen.findByText('Calculado')).toBeInTheDocument();
  expect(screen.getByText('Auditoria concluída · 0 achados')).toBeInTheDocument();
  expect(screen.getByText('Anexo alterado; conferir.')).toBeInTheDocument();
  expect(screen.getByText('1 enviada(s) para cálculo · 1 não enviada(s)')).toBeVisible();
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1);
  expect(api.executeOperationsCalculation).toHaveBeenCalledWith('a', competencia, { expectedRevision: 'revision-a', requestId: expect.any(String), confirmCompetencia: competencia });
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: /Confirmar cálculo/ })).not.toBeInTheDocument();
});
test('resultado incerto recupera mesma tentativa por GET sem repetir o POST', async () => {
  const { api } = setup({ executeOperationsCalculation: jest.fn().mockRejectedValue(new Error('Conexão interrompida')) });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  expect(await screen.findByText('Resultado a conferir')).toBeInTheDocument();
  const requestId = api.executeOperationsCalculation.mock.calls[0][2].requestId;
  api.getOperationsCalculationResult.mockResolvedValue({ companyId: 'a', competencia, attempt: { companyId: 'a', competencia, requestId, status: 'CALCULATED', calculation: { imposto: 60 } } });
  fireEvent.click(screen.getByRole('button', { name: 'Conferir resultado' }));
  expect(await screen.findByText('Calculado')).toBeInTheDocument();
  expect(api.getOperationsCalculationResult).toHaveBeenCalledWith('a', competencia, requestId);
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1);
});

test('E1 duas aptas: falha da primeira preserva sucesso da segunda e consulta não repete cálculo', async () => {
  const { api, onChanged } = setup({
    previewOperationsCalculation: jest.fn(async id => ({ ...preview(id), canCalculate:true, blockers:[], regime:'SIMPLES' })),
    executeOperationsCalculation: jest.fn(async (id, pa, input) => {
      if (id === 'a') throw Error('Timeout sintético da empresa A');
      return { companyId:id, competencia:pa, requestId:input.requestId, status:'CALCULATED',
        calculation:{ receita:2000, imposto:120 }, audit:{ status:'COMPLETE', totalAchados:0 } };
    }),
  });
  await waitFor(() => expect(screen.getByRole('button', { name:'Confirmar cálculo (2)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name:'Confirmar cálculo (2)' }));
  await screen.findByText('Calculado');
  const failedRow = screen.getByRole('rowheader', { name:/^Empresa A/ }).closest('tbody');
  const successfulRow = screen.getByRole('rowheader', { name:/^Empresa B/ }).closest('tbody');
  expect(within(failedRow).getByText('Resultado a conferir')).toBeInTheDocument();
  expect(within(successfulRow).getByText('Calculado')).toBeInTheDocument();
  expect(within(successfulRow).queryByRole('alert')).not.toBeInTheDocument();
  expect(api.executeOperationsCalculation.mock.calls.map(([id, pa]) => [id, pa])).toEqual([['a', competencia], ['b', competencia]]);
  expect(onChanged).toHaveBeenCalledTimes(1);
  const requestId = api.executeOperationsCalculation.mock.calls[0][2].requestId;
  api.getOperationsCalculationResult.mockResolvedValue({ companyId:'a', competencia,
    attempt:{ companyId:'a', competencia, requestId, status:'UNCERTAIN', reason:'Resultado externo ainda incerto' } });
  fireEvent.click(within(failedRow).getByRole('button', { name:'Conferir resultado' }));
  await screen.findByText('Resultado externo ainda incerto');
  expect(within(successfulRow).getByText('Calculado')).toBeInTheDocument();
  expect(api.getOperationsCalculationResult).toHaveBeenCalledWith('a', competencia, requestId);
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name:/Confirmar cálculo/ })).not.toBeInTheDocument();
});
test('recusa resultado de outra tentativa e reconhecimento vazio do background', async () => {
  const { api } = setup({ executeOperationsCalculation: jest.fn(async () => ({ companyId: 'a', competencia, status: 'accepted', taskId: 'task' })), getOperationsCalculationResult: jest.fn(async () => ({ companyId: 'a', competencia, attempt: { requestId: 'outro', status: 'CALCULATED' } })) });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  await screen.findByText('Resultado a conferir');
  fireEvent.click(screen.getByRole('button', { name: 'Conferir resultado' }));
  expect(await screen.findByText('Resultado desta tentativa ainda indisponível.')).toBeInTheDocument();
  expect(screen.queryByText('Calculado')).not.toBeInTheDocument();
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1);
});
test('perda de acesso após prévia não faz cálculo', async () => {
  let allowed = true;
  const { api } = setup({}, { canWrite: () => allowed });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  allowed = false;
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  expect(await screen.findByText('Seu acesso mudou. Atualize antes de calcular.')).toBeInTheDocument();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});
test('reabrir recupera a identidade persistida da tentativa incerta sem refazer cálculo', async () => {
  const attempt = { companyId: 'a', competencia, requestId: 'previous-request', status: 'UNCERTAIN' };
  const { api } = setup({ previewOperationsCalculation: jest.fn(async id => ({ ...preview(id), canCalculate: false, blockers: ['Conferir tentativa'], lastAttempt: id === 'a' ? attempt : null })), getOperationsCalculationResult: jest.fn(async () => ({ companyId: 'a', competencia, attempt: { ...attempt, status: 'CALCULATED' } })) });
  const read = await screen.findByRole('button', { name: 'Conferir resultado' });
  await waitFor(() => expect(read).toBeEnabled());
  fireEvent.click(read);
  expect(await screen.findByText('Calculado')).toBeInTheDocument();
  expect(api.getOperationsCalculationResult).toHaveBeenCalledWith('a', competencia, 'previous-request');
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});
test('troca de competência descarta resposta atrasada sem gravar', async () => {
  let resolve;
  const api = { previewOperationsCalculation: jest.fn(() => new Promise(r => { resolve = r; })) };
  const { unmount } = setup(api);
  unmount();
  await act(async () => resolve(preview('a')));
  expect(api.previewOperationsCalculation).toHaveBeenCalledTimes(1);
});
test('conclusão externa preserva chave versão hash e não aciona transmissão', async () => {
  const value = { companyId: 'a', competencia, regime: 'PRESUMIDO', tasks: [{ chave: 'apurar', versao: 4, hash: 'hash-atual', concluida: false, aguardando: [] }] };
  const api = { getOperationsExternal: jest.fn(async () => value), saveOperationsExternal: jest.fn(async () => ({ ...value, tasks: [{ ...value.tasks[0], concluida: true }] })) };
  render(<OperationsExternalBatch api={api} items={[items[0]]} competencia={competencia} taskKey="apurar" />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar conclusão externa (1)' })).toBeEnabled());
  expect(api.saveOperationsExternal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar conclusão externa (1)' }));
  expect(await screen.findByText('Feita externamente')).toBeInTheDocument();
  expect(api.saveOperationsExternal).toHaveBeenCalledWith('a', competencia, { chave: 'apurar', versao: 4, hash: 'hash-atual', confirmCompetencia: competencia });
  expect(api.saveOperationsExternal).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: /Confirmar conclusão externa/ })).not.toBeInTheDocument();
});
test('conclusão externa já persistida não oferece nova gravação', async () => {
  const api = { getOperationsExternal: jest.fn(async () => ({ companyId: 'a', competencia, regime: 'PRESUMIDO', tasks: [{ chave: 'transmitir', versao: 5, hash: 'hash-atual', concluida: true }] })), saveOperationsExternal: jest.fn() };
  render(<OperationsExternalBatch api={api} items={[items[0]]} competencia={competencia} taskKey="transmitir" />);
  await screen.findByText('Feita externamente');
  expect(screen.getByRole('button', { name: 'Confirmar conclusão externa (0)' })).toBeDisabled();
  expect(api.saveOperationsExternal).not.toHaveBeenCalled();
});
test('dependência real da tarefa externa bloqueia gravação e informa o motivo', async () => {
  const api = { getOperationsExternal: jest.fn(async () => ({ companyId: 'a', competencia, regime: 'PRESUMIDO', tasks: [{ chave: 'transmitir', versao: 0, hash: 'hash-atual', concluida: false, aguardando: ['apurar'] }] })), saveOperationsExternal: jest.fn() };
  render(<OperationsExternalBatch api={api} items={[items[0]]} competencia={competencia} taskKey="transmitir" />);
  await screen.findByText('Aguardando: apurar.');
  expect(screen.getByRole('button', { name: 'Confirmar conclusão externa (0)' })).toBeDisabled();
  expect(api.saveOperationsExternal).not.toHaveBeenCalled();
});

test('falha ao criar identidade do cálculo é visível, libera Voltar e não consulta', async () => {
  const { api } = setup();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  const original = crypto.randomUUID;
  crypto.randomUUID = () => { throw Error('Identidade indisponível'); };
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
    expect(await within(screen.getByRole('rowheader',{name:/^Empresa A/}).closest('tbody')).findByRole('alert')).toHaveTextContent('Identidade indisponível');
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeEnabled();
    expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Conferir resultado' })).not.toBeInTheDocument();
  } finally { crypto.randomUUID = original; }
});

test.each([undefined, { ok: false }, { companyId: 'outra', competencia, revision: 'r', canCalculate: true, blockers: [] }])('prévia inválida %j informa erro sem habilitar cálculo', async response => {
  const { api } = setup({ previewOperationsCalculation: jest.fn(async () => response) });
  await screen.findAllByText('Prévia incompatível. Atualize antes de calcular.');
  expect(screen.getByRole('button', { name: 'Confirmar cálculo (0)' })).toBeDisabled();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});

test.each([undefined, { ok: false }])('resposta vazia ou negativa de cálculo %j não comprova sucesso', async response => {
  const { api, onChanged } = setup({ executeOperationsCalculation: jest.fn(async () => response) });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  expect(await within(screen.getByRole('rowheader',{name:/^Empresa A/}).closest('tbody')).findByRole('alert')).toHaveTextContent('Resultado não confirmado');
  expect(screen.getByRole('button', { name: 'Voltar' })).toBeEnabled();
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1);
  expect(onChanged).not.toHaveBeenCalled();
});
test('lote executa somente elegibilidade booleana comprovada na prévia', async () => {
  const { api } = setup({ previewOperationsCalculation: jest.fn(async id => ({ ...preview(id), canCalculate: id === 'a' ? true : 'false' })) });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Voltar' })).toBeEnabled());
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1);
  expect(api.executeOperationsCalculation.mock.calls[0][0]).toBe('a');
});

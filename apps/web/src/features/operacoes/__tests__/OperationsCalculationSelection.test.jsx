import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OperationsApproval } from '../OperationsApproval';
import { resumirEtapasOperacoes } from '../operacoes';

const competencia = '2026-10';
const rows = [{ company: { companyId: 'a', razao: 'Sem cálculo', myRole: 'ACCOUNTANT' } }, { company: { companyId: 'b', razao: 'Presumida', myRole: 'ACCOUNTANT' } }];
const records = [
  { companyId: 'a', competencia, revision: 'r-a', regime: 'SIMPLES', status: 'PENDING', calculation: null, pending: [], routine: { label: 'Rotina pausada' } },
  { companyId: 'b', competencia, revision: 'r-b', regime: 'PRESUMIDO', status: 'PENDING', calculation: null, pending: [], externalSummary: { apurar: { concluida: true }, transmitir: { concluida: false } } },
];
function fixture() { return {
  getCompanyOperation: jest.fn(async id => records.find(r => r.companyId === id)), getOperationEvidence: jest.fn(async () => ({ competencia, total: 2, items: records })),
  previewOperationsCalculation: jest.fn(async id => ({ companyId: id, competencia, revision: `preview-${id}`, canCalculate: id === 'a', blockers: id === 'a' ? [] : ['Apuração externa'] })),
  executeOperationsCalculation: jest.fn(async (id, pa, input) => ({ companyId: id, competencia, requestId: input.requestId, status: 'CALCULATED' })),
  getOperationsExternal: jest.fn(async id => ({ companyId: id, competencia, regime: 'PRESUMIDO', tasks: [{ chave: 'transmitir', versao: 3, hash: 'actual', concluida: false, aguardando: [] }] })),
  saveOperationsExternal: jest.fn(), executeCompanyOperation: jest.fn(), saveCompanyOperation: jest.fn(),
}; }
beforeAll(() => { if (!crypto.randomUUID) crypto.randomUUID = () => 'request-fixture'; });

test.each(['loading', 'error'])('recarga %s bloqueia comandos sem transformar aptidão ou seleção em perda de permissão', async kind => {
  const api = fixture();
  const evidence = { items: records, loading: false, error: '', reload: jest.fn() };
  const props = { api, rows, competencia, stage: 'calculado', embedded: true, evidence };
  const { rerender } = render(<OperationsApproval {...props} />);
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Selecionar Sem cálculo' })).toBeEnabled());
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Sem cálculo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Calcular selecionadas' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  rerender(<OperationsApproval {...props} unavailable evidence={{ ...evidence, loading: kind === 'loading', error: kind === 'error' ? 'Falha ao atualizar carteira.' : '' }} />);
  expect(screen.getByText('1 aptas · 0 bloqueadas no filtro · 1 selecionadas no lote')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Sem cálculo' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Sem cálculo' })).toBeDisabled();
  expect(screen.getByText(/Comandos temporariamente indisponíveis/)).toBeVisible();
  expect(screen.queryByText('Seu acesso permite somente consulta; cálculo indisponível.')).not.toBeInTheDocument();
  const command = screen.getByRole('button', { name: 'Confirmar cálculo (1)' });
  expect(command).toBeDisabled(); fireEvent.click(command);
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  rerender(<OperationsApproval {...props} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  rerender(<OperationsApproval {...props} rows={rows.map(row => row.company.companyId === 'a' ? { ...row, company: { ...row.company, myRole: 'VIEWER' } } : row)} />);
  expect(screen.getByText('0 aptas · 1 bloqueadas no filtro · 0 selecionadas no lote')).toBeVisible();
  expect(screen.getByText('Seu acesso permite somente consulta; cálculo indisponível.')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Selecionar cálculo de Sem cálculo' })).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'Confirmar cálculo (0)' })).toBeDisabled();
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
  expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});

test('cálculo contextual mantém foco e impede fechamento durante execução única', async () => {
  const api = fixture();
  let complete;
  api.executeOperationsCalculation.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const tableContext = { page: 0, order: 'stage', query: '', filter: 'all', setPage: jest.fn(), setOrder: jest.fn(), setQuery: jest.fn(), setFilter: jest.fn() };
  render(<OperationsApproval api={api} rows={rows} competencia={competencia} stage="calculado" embedded contextual tableContext={tableContext} />);
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Selecionar Sem cálculo' })).toBeEnabled());
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Sem cálculo' }));
  fireEvent.click(screen.getByRole('button', { name: 'Calcular selecionadas' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  const dialog = await screen.findByRole('dialog', { name: 'Calcular selecionadas' });
  fireEvent.keyDown(document, { key: 'Escape' }); fireEvent.click(dialog); fireEvent.keyDown(document, { key: 'Tab' });
  expect(dialog).toContainElement(document.activeElement);
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1);
  await act(async () => complete({ companyId: 'a', competencia, status: 'CALCULATED' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Voltar' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
  expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});
test('empresa sem cálculo pode ser selecionada; conferência permanece bloqueada e cálculo limpa seleção', async () => {
  const api = fixture();
  render(<OperationsApproval api={api} rows={rows} competencia={competencia} stage="calculado" embedded />);
  const select = await screen.findByRole('checkbox', { name: 'Selecionar Sem cálculo' });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  expect(screen.getByRole('button', { name: 'Calcular selecionadas' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Conferir selecionadas' })).toBeDisabled();
  expect(screen.getByText('Simples Nacional · Rotina pausada')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Calcular selecionadas' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar cálculo (1)' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo (1)' }));
  await screen.findByText('Calculado');
  fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Selecionar Sem cálculo' })).not.toBeChecked());
  await waitFor(() => expect(screen.getByRole('region', { name: 'Cálculos para conferência' })).toHaveFocus());
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
  expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});

test('linha do modal Calculado usa motor existente só para a empresa escolhida e Conferir navega sem comando', async () => {
  const api = fixture();
  const tableContext = { page:0, query:'', order:'stage', filter:'all', setPage:jest.fn(), setQuery:jest.fn(), setFilter:jest.fn() };
  render(<OperationsApproval api={api} rows={rows} competencia={competencia} stage="calculado" embedded contextual modalStage tableContext={tableContext}/>);
  await waitFor(() => expect(screen.getByRole('checkbox',{name:'Selecionar Sem cálculo'})).toBeEnabled());
  const row = screen.getByText('Sem cálculo',{exact:true}).closest('tr');
  expect(within(row).getAllByRole('button')).toHaveLength(1);
  fireEvent.click(within(row).getByRole('button',{name:'Detalhes'}));
  const detail = await screen.findByRole('region',{name:'Conferir Sem cálculo'});
  expect(within(detail).getByRole('link',{name:'Abrir central de apuração'})).toHaveAttribute('href','/companies/a/cadastro-fiscal?competencia=2026-10');
  expect(api.getCompanyOperation).toHaveBeenCalledWith('a', competencia);
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  fireEvent.click(within(detail).getByRole('button',{name:'Preparar cálculo'}));
  const confirm = await screen.findByRole('button',{name:'Calcular selecionadas (1)'});
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(api.previewOperationsCalculation).toHaveBeenCalledTimes(1);
  expect(api.previewOperationsCalculation).toHaveBeenCalledWith('a','2026-10');
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(api.executeOperationsCalculation).toHaveBeenCalledTimes(1));
  expect(api.executeOperationsCalculation.mock.calls[0][0]).toBe('a');
  expect(api.executeOperationsCalculation.mock.calls[0][1]).toBe('2026-10');
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
  expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});
test('seleção preserva empresa fora da busca e não confunde seleção com aptidão para transmissão', async () => {
  const api = fixture();
  render(<OperationsApproval api={api} rows={rows} competencia={competencia} stage="calculado" embedded />);
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /Selecionar todas as elegíveis do filtro/ })).toBeEnabled());
  fireEvent.click(screen.getByRole('checkbox', { name: /Selecionar todas as elegíveis do filtro/ }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar empresa' }), { target: { value: 'Sem cálculo' } });
  expect(screen.getByText('2 selecionadas · 1 fora da busca')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Conferir selecionadas' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Calcular selecionadas' }));
  await screen.findByText('1 aptas · 1 bloqueadas no filtro · 1 selecionadas no lote');
  expect(api.previewOperationsCalculation).toHaveBeenCalledTimes(2);
  expect(api.executeOperationsCalculation).not.toHaveBeenCalled();
});
test('Presumido apurado entra em Confirmado sem virar aprovação PGDAS e só permite conclusão externa', async () => {
  const api = fixture();
  render(<OperationsApproval api={api} rows={rows} competencia={competencia} stage="confirmado" embedded />);
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Selecionar Presumida' })).toBeEnabled());
  expect(screen.queryByRole('checkbox', { name: 'Selecionar Sem cálculo' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Presumida' }));
  expect(screen.getByRole('button', { name: 'Transmitir selecionadas' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Registrar conclusão externa' }));
  expect(await screen.findByRole('heading', { name: 'Registrar entrega externa' })).toBeInTheDocument();
  await waitFor(() => expect(api.getOperationsExternal).toHaveBeenCalledWith('b', competencia));
  expect(api.executeCompanyOperation).not.toHaveBeenCalled();
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
});
test('Presumido sem conclusão externa não entra em Confirmado por aprovação PGDAS antiga', async () => {
  const api = fixture();
  const legacy = { ...records[1], status: 'CONFIRMED', externalSummary: { apurar: { concluida: false }, transmitir: { concluida: false } } };
  api.getOperationEvidence.mockResolvedValue({ competencia, total: 2, items: [records[0], legacy] });
  render(<OperationsApproval api={api} rows={rows} competencia={competencia} stage="confirmado" embedded />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Atualizar conferências' })).toBeEnabled());
  expect(screen.queryByRole('checkbox', { name: 'Selecionar Presumida' })).not.toBeInTheDocument();
  expect(screen.getByText('Nenhuma empresa nesta etapa ou busca.')).toBeInTheDocument();
  expect(api.executeCompanyOperation).not.toHaveBeenCalled();
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
});

const externalRows = [{ company: { companyId: 'b' }, fluxo: { competencia, regime: 'Presumido', apuracao: { apurada: true, transmitida: false }, tarefas: [{ chave: 'apurar', etapa: 'apuracao', concluida: true }, { chave: 'transmitir', etapa: 'apuracao', concluida: false }], obrigacoes: [], status: { chave: 'apurar' } } }];
test('contador Confirmado inclui a mesma empresa externa exibida no modal sem mudar estado PGDAS', () => {
  const result = resumirEtapasOperacoes(externalRows, [records[1]]);
  expect(result.metrics.confirmado.done.map(row => row.company.companyId)).toEqual(['b']);
  expect(result.items[0].operation.status).toBe('PENDING');
  expect(records[1].status).toBe('PENDING');
});
test.each([[true, 1], [false, 0]])('contador do Presumido respeita conclusão externa %s', (concluida, count) => {
  const evidence = [{ ...records[1], externalSummary: { apurar: { concluida } } }];
  expect(resumirEtapasOperacoes(externalRows, evidence).metrics.confirmado.done).toHaveLength(count);
  expect(evidence[0].status).toBe('PENDING');
});
test('contador não inventa conclusão sem resumo ou com empresa/competência incompatível', () => {
  expect(resumirEtapasOperacoes(externalRows, [{ ...records[1], externalSummary: null }]).items[0].axes.confirmado).toBeNull();
  for (const evidence of [{ ...records[1], competencia: '2026-11' }, { ...records[1], companyId: 'outra' }]) {
    const result = resumirEtapasOperacoes(externalRows, [evidence]);
    expect(result.metrics.confirmado.done).toHaveLength(0);
    expect(result.items[0].axes.confirmado).toBeNull();
  }
});
test.each([['PENDING', 0], ['CONFIRMED', 1], ['INVALIDATED', 0]])('contador do Simples mantém prova PGDAS %s', (status, count) => {
  const evidence = [{ ...records[1], regime: 'SIMPLES', status }];
  expect(resumirEtapasOperacoes(externalRows, evidence).metrics.confirmado.done).toHaveLength(count);
});

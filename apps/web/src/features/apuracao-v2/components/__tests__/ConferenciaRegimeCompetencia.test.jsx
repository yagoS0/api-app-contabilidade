import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConferenciaRegimeCompetencia } from '../ConferenciaRegimeCompetencia';
const companies = [{ companyId: 'a', razao: 'Empresa A' }, { companyId: 'b', razao: 'Empresa B' }];
const value = companyId => ({ ok: true, companyId, competencia: '2026-11', somenteLeitura: true, regime: null,
  vigencias: [], documentos: [{ id: 'doc-a', competencia: '2026-10', verificacao: 'VERIFICADO', cobertura: '2026-10' }], lacunas: ['Regime a conferir na competência.'] });
function abrir() { fireEvent.click(screen.getByRole('button', { name: 'Conferir vigências' })); }
test('abrir e selecionar não consulta; lote somente lê e isola falhas por empresa', async () => {
  const api = { getRegimeCompetenciaEvidence: jest.fn(async id => { if (id === 'b') throw Error('Leitura indisponível B'); return value(id); }), saveCompanyOperation: jest.fn() };
  render(<ConferenciaRegimeCompetencia api={api} companies={companies} competencia="2026-11" />); abrir();
  fireEvent.click(screen.getByRole('button', { name: 'Selecionar todas (2)' }));
  expect(api.getRegimeCompetenciaEvidence).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Consultar evidências (2)' }));
  expect(await screen.findByText('Leitura indisponível B')).toBeVisible();
  expect(screen.getByText('Regime a conferir na competência.')).toBeVisible();
  fireEvent.click(screen.getByText('Fontes, vigências e cobertura'));
  expect(screen.getByText('Identidade e PA verificados · cobertura 2026-10')).toBeVisible();
  expect(api.getRegimeCompetenciaEvidence.mock.calls).toEqual([['a', '2026-11'], ['b', '2026-11']]);
  expect(api.saveCompanyOperation).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Conferir vigências no cadastro' })).toHaveAttribute('href', '/companies/a/cadastro?competencia=2026-11');
});
test('resposta de outra empresa não entra na conferência', async () => {
  const api = { getRegimeCompetenciaEvidence: jest.fn(async () => value('b')) };
  render(<ConferenciaRegimeCompetencia api={api} companies={[companies[0]]} competencia="2026-11" />); abrir();
  fireEvent.click(screen.getByLabelText('Empresa A'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar evidências (1)' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Resposta de conferência inválida');
});
test('troca de competência descarta retorno tardio e interrompe restante do lote', async () => {
  let resolve;
  const api = { getRegimeCompetenciaEvidence: jest.fn(() => new Promise(r => { resolve = r; })) };
  const view = render(<ConferenciaRegimeCompetencia api={api} companies={companies} competencia="2026-11" />); abrir();
  fireEvent.click(screen.getByRole('button', { name: 'Selecionar todas (2)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar evidências (2)' }));
  await waitFor(() => expect(api.getRegimeCompetenciaEvidence).toHaveBeenCalledTimes(1));
  view.rerender(<ConferenciaRegimeCompetencia api={api} companies={companies} competencia="2026-12" />);
  await act(async () => resolve(value('a')));
  expect(api.getRegimeCompetenciaEvidence).toHaveBeenCalledTimes(1);
  abrir(); expect(within(screen.getByRole('dialog')).queryByText('Regime a conferir na competência.')).toBeNull();
});
test('modal retorna foco ao gatilho ao fechar com Escape e 2027 não é alterado', async () => {
  const view = render(<ConferenciaRegimeCompetencia api={{}} companies={companies} competencia="2026-11" />);
  const button = screen.getByRole('button', { name: 'Conferir vigências' }); button.focus(); abrir();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(button).toHaveFocus();
  view.rerender(<ConferenciaRegimeCompetencia api={{}} companies={companies} competencia="2027-01" />);
  expect(screen.queryByRole('button')).toBeNull();
});

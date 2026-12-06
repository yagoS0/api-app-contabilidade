import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PerfilFiscalTab } from '../renderPerfilFiscalTab';

// Only unrelated siblings are replaced: PerfilFiscalTab and its option selector are real.
jest.mock('../../components/AbaFiscalPanel', () => ({ AbaFiscalPanel: () => null }));
jest.mock('../../components/ServicosTributacao', () => ({ ServicosTributacao: () => null }));
jest.mock('../../../reforma/CadastroReforma', () => ({ CadastroReforma: () => null }));

const result = (id, pa, extra = {}) => ({ ok: true, opcao: { portalClientId: id, competencia: pa,
  valor: null, revisao: 0, comprovada: false, legado: 'COMPETENCIA', historico: [], ...extra } });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function Integrated({ api, companyId = 'empresa' }) {
  const [competencia, setCompetencia] = useState('2026-11');
  return <PerfilFiscalTab panel={{}} api={api} companyId={companyId} competencia={competencia} onCompetenciaChange={setCompetencia} podeEditar />;
}
function fillConfirmation() {
  fireEvent.change(screen.getByLabelText('Opção documentada'), { target: { value: 'COMPETENCIA' } });
  fireEvent.change(screen.getByLabelText('Referência documental'), { target: { value: 'Documento sintético' } });
  fireEvent.change(screen.getByLabelText('Motivo da conferência ou substituição'), { target: { value: 'Conferência sintética' } });
  fireEvent.click(screen.getByRole('checkbox'));
}

test('Perfil fiscal conserva o mesmo campo focado e habilitado durante trocas sucessivas e leituras pendentes', async () => {
  const novembro = deferred(), dezembro = deferred(), janeiro = deferred();
  const api = { getOpcaoApuracao: jest.fn().mockReturnValueOnce(novembro.promise).mockReturnValueOnce(dezembro.promise).mockReturnValueOnce(janeiro.promise), confirmarOpcaoApuracao: jest.fn() };
  render(<Integrated api={api} />);
  const input = screen.getByLabelText('Competência da opção');
  input.focus();
  expect(input).toBeEnabled();
  fireEvent.change(input, { target: { value: '2026-12' } });
  expect(screen.getByLabelText('Competência da opção')).toBe(input);
  expect(input).toHaveFocus();
  expect(input).toBeEnabled();
  fireEvent.change(input, { target: { value: '2027-01' } });
  expect(input).toHaveFocus();
  await act(async () => janeiro.resolve(result('empresa', '2027-01')));
  await act(async () => { dezembro.resolve(result('empresa', '2026-12', { valor: 'CAIXA', comprovada: true })); novembro.resolve(result('empresa', '2026-11', { valor: 'CAIXA', comprovada: true })); });
  expect(input).toHaveFocus();
  expect(input.value).toBe('2027-01');
  expect(screen.getByLabelText('Opção documentada').value).toBe('');
  expect(api.getOpcaoApuracao.mock.calls).toEqual([['empresa', '2026-11'], ['empresa', '2026-12'], ['empresa', '2027-01']]);
  expect(api.confirmarOpcaoApuracao).not.toHaveBeenCalled();
});

test('troca integrada limpa confirmação e rascunho, inclusive ao voltar à competência anterior', async () => {
  const api = { getOpcaoApuracao: jest.fn(async (id, pa) => result(id, pa)), confirmarOpcaoApuracao: jest.fn() };
  render(<Integrated api={api} />);
  await screen.findByLabelText('Opção documentada'); fillConfirmation();
  expect(screen.getByRole('button', { name: 'Registrar opção conferida' })).toBeEnabled();
  const input = screen.getByLabelText('Competência da opção'); input.focus();
  fireEvent.change(input, { target: { value: '2026-12' } });
  await screen.findByLabelText('Opção documentada');
  expect(input).toHaveFocus(); expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByLabelText('Referência documental')).toHaveValue('');
  fireEvent.change(input, { target: { value: '2026-11' } });
  await screen.findByLabelText('Opção documentada');
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByLabelText('Motivo da conferência ou substituição')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Registrar opção conferida' })).toBeDisabled();
  expect(api.confirmarOpcaoApuracao).not.toHaveBeenCalled();
});

test('gravação mantém seletor bloqueado até recarga confirmada, sem bloqueá-lo nas consultas seguintes', async () => {
  const save = deferred(), reload = deferred();
  const api = { getOpcaoApuracao: jest.fn().mockResolvedValueOnce(result('empresa', '2026-11')).mockReturnValueOnce(reload.promise), confirmarOpcaoApuracao: jest.fn(() => save.promise) };
  render(<Integrated api={api} />);
  await screen.findByLabelText('Opção documentada'); fillConfirmation();
  fireEvent.click(screen.getByRole('button', { name: 'Registrar opção conferida' }));
  expect(screen.getByLabelText('Competência da opção')).toBeDisabled();
  await act(async () => save.resolve(result('empresa', '2026-11', { revisao: 1, comprovada: true, valor: 'COMPETENCIA' })));
  expect(screen.getByLabelText('Competência da opção')).toBeDisabled();
  await act(async () => reload.resolve(result('empresa', '2026-11', { revisao: 1, comprovada: true, valor: 'COMPETENCIA' })));
  await waitFor(() => expect(screen.getByLabelText('Competência da opção')).toBeEnabled());
  expect(api.confirmarOpcaoApuracao).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

test('troca de empresa desmonta o contexto anterior e ignora gravação tardia sem alterar a nova empresa', async () => {
  const save = deferred();
  const api = { getOpcaoApuracao: jest.fn(async (id, pa) => result(id, pa)), confirmarOpcaoApuracao: jest.fn(() => save.promise) };
  const view = render(<Integrated api={api} />);
  await screen.findByLabelText('Opção documentada'); fillConfirmation();
  fireEvent.click(screen.getByRole('button', { name: 'Registrar opção conferida' }));
  view.rerender(<Integrated api={api} companyId="outra" />);
  await screen.findByLabelText('Opção documentada');
  await act(async () => save.resolve(result('empresa', '2026-11', { valor: 'CAIXA', revisao: 1, comprovada: true })));
  expect(api.getOpcaoApuracao).toHaveBeenLastCalledWith('outra', '2026-11');
  expect(screen.getByLabelText('Opção documentada')).toHaveValue('');
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByLabelText('Competência da opção')).toBeEnabled();
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OpcaoApuracaoCompetencia } from '../OpcaoApuracaoCompetencia';
const base = { portalClientId: 'empresa', competencia: '2026-11', valor: null, revisao: 0, comprovada: false, legado: 'COMPETENCIA', historico: [] };
function fixture() {
  const api = { getOpcaoApuracao: jest.fn(async () => ({ ok: true, opcao: base })), confirmarOpcaoApuracao: jest.fn() };
  return api;
}

test('seletor local altera somente a competência da opção sem registrar evidência', async () => {
  const api = fixture(), onCompetenciaChange = jest.fn();
  render(<OpcaoApuracaoCompetencia api={api} companyId="empresa" competencia="2026-11" onCompetenciaChange={onCompetenciaChange} podeEditar />);
  await screen.findByLabelText('Opção documentada');
  fireEvent.change(screen.getByLabelText('Competência da opção'), { target: { value: '2026-12' } });
  expect(onCompetenciaChange).toHaveBeenCalledWith('2026-12');
  expect(api.confirmarOpcaoApuracao).not.toHaveBeenCalled();
});
test('consulta legado não preenche nem confirma opção; somente ação humana permite registrar', async () => {
  const api = fixture();
  render(<OpcaoApuracaoCompetencia api={api} companyId="empresa" competencia="2026-11" podeEditar />);
  const select = await screen.findByLabelText('Opção documentada');
  expect(select.value).toBe('');
  const save = screen.getByRole('button', { name: 'Registrar opção conferida' });
  expect(save.disabled).toBe(true);
  fireEvent.change(select, { target: { value: 'COMPETENCIA' } });
  fireEvent.change(screen.getByLabelText('Referência documental'), { target: { value: 'Declaração local' } });
  fireEvent.change(screen.getByLabelText('Motivo da conferência ou substituição'), { target: { value: 'Conferência documental' } });
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(save.disabled).toBe(false);
  fireEvent.change(select, { target: { value: 'CAIXA' } });
  expect(save.disabled).toBe(true);
  expect(api.confirmarOpcaoApuracao).not.toHaveBeenCalled();
});
test('permissão de consulta não mostra campos de gravação e resposta de outra empresa é recusada', async () => {
  const api = fixture(); api.getOpcaoApuracao.mockResolvedValue({ ok: true, opcao: { ...base, portalClientId: 'outra' } });
  render(<OpcaoApuracaoCompetencia api={api} companyId="empresa" competencia="2026-11" podeEditar={false} />);
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('Opção documentada')).toBeNull();
  expect(api.confirmarOpcaoApuracao).not.toHaveBeenCalled();
});
test('troca de competência descarta resposta atrasada e não transporta seleção', async () => {
  const api = fixture(); let resolver;
  api.getOpcaoApuracao.mockImplementationOnce(() => new Promise(r => { resolver = r; }));
  api.getOpcaoApuracao.mockResolvedValue({ ok: true, opcao: { ...base, competencia: '2026-12' } });
  const { rerender } = render(<OpcaoApuracaoCompetencia api={api} companyId="empresa" competencia="2026-11" podeEditar />);
  rerender(<OpcaoApuracaoCompetencia api={api} companyId="empresa" competencia="2026-12" podeEditar />);
  await screen.findByLabelText('Opção documentada');
  resolver({ ok: true, opcao: { ...base, valor: 'CAIXA', comprovada: true } });
  await waitFor(() => expect(screen.getByLabelText('Opção documentada').value).toBe(''));
  expect(api.getOpcaoApuracao).toHaveBeenLastCalledWith('empresa', '2026-12');
});

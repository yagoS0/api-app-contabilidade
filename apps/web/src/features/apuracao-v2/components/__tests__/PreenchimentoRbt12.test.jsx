import { createRef, StrictMode } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { PreenchimentoRbt12, centavosRbt12 } from '../PreenchimentoRbt12';
const base = (companyId = 'p', revisao = 0) => ({ portalClientId: companyId, competencia: '2026-11', manifesto: String(revisao).repeat(64), revisaoManual: revisao,
  meses: [{ pa: '2026-10', declarada: null, fonteId: null, situacao: 'LACUNA' }] });

test('StrictMode libera nova geração e descarta resposta da montagem anterior', async () => {
  let antiga;
  const api = { getComposicaoRbt12: jest.fn().mockImplementationOnce(() => new Promise(r => { antiga = r; }))
    .mockResolvedValue({ ok: true, composicao: base() }) };
  render(<StrictMode><PreenchimentoRbt12 api={api} companyId="p" competencia="2026-11" /></StrictMode>);
  const campo = await screen.findByRole('textbox', { name: 'RBT12 2026-10 interno' });
  fireEvent.change(campo, { target: { value: '17' } });
  await act(async () => antiga({ ok: true, composicao: { ...base(), meses: [] } }));
  expect(campo).toHaveValue('17');
  expect(screen.getByRole('button', { name: 'Consultar RBT12' })).toBeEnabled();
  expect(api.getComposicaoRbt12).toHaveBeenCalledTimes(2);
});
test('rascunho preserva centavos/zero, só salva por comando e consulta confirma substituição sem FS12', async () => {
  const ref = createRef(), onEdit = jest.fn();
  const api = { getComposicaoRbt12: jest.fn(async () => ({ ok: true, composicao: base() })), salvarComposicaoRbt12: jest.fn(async () => ({ ok: true, manual: { portalClientId: 'p', competencia: '2026-11', revisao: 1 } })) };
  render(<PreenchimentoRbt12 ref={ref} api={api} companyId="p" competencia="2026-11" onEdit={onEdit} />);
  const interno = await screen.findByRole('textbox', { name: 'RBT12 2026-10 interno' });
  fireEvent.change(interno, { target: { value: '10,01' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'RBT12 2026-10 externo' }), { target: { value: '0' } });
  expect(api.salvarComposicaoRbt12).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Consultar RBT12' }));
  expect(screen.getByRole('group', { name: 'Substituir rascunho RBT12' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Manter valores' })); expect(interno).toHaveValue('10,01');
  api.getComposicaoRbt12.mockResolvedValue({ ok: true, composicao: { ...base('p', 1), meses: [{ pa: '2026-10', declarada: { valorInterno: 10.01, valorExterno: 0 }, origem: 'MANUAL_APURACAO' }] } });
  await act(async () => { expect(await ref.current.salvar()).toBe('1'.repeat(64)); });
  expect(api.salvarComposicaoRbt12).toHaveBeenCalledWith('p', '2026-11', expect.objectContaining({ serie: [{ pa: '2026-10', valorInternoCentavos: 1001, valorExternoCentavos: 0 }], revisaoEsperada: 0 }));
});
test('cancelar desmontando não escreve; consulta falha preserva rascunho e contexto novo ignora retorno antigo', async () => {
  const api = { getComposicaoRbt12: jest.fn(async () => ({ ok: true, composicao: base() })), salvarComposicaoRbt12: jest.fn() };
  const view = render(<PreenchimentoRbt12 api={api} companyId="p" competencia="2026-11" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'RBT12 2026-10 interno' }), { target: { value: '23' } });
  api.getComposicaoRbt12.mockRejectedValueOnce(Error('Indisponível'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar RBT12' })); fireEvent.click(screen.getByRole('button', { name: 'Substituir RBT12' }));
  await screen.findByRole('alert'); expect(screen.getByRole('textbox', { name: 'RBT12 2026-10 interno' })).toHaveValue('23');
  view.unmount(); expect(api.salvarComposicaoRbt12).not.toHaveBeenCalled();
});
test.each(['', '-1', '1.001', '1e2', 'Infinity'])('parser não inventa ou arredonda %s', valor => { expect(centavosRbt12(valor)).toBeNull(); });
test('mercado ausente recusa gravação e pede foco na base', async () => {
  const ref = createRef(), onInvalid = jest.fn(), api = { getComposicaoRbt12: async () => ({ ok: true, composicao: base() }), salvarComposicaoRbt12: jest.fn() };
  render(<PreenchimentoRbt12 ref={ref} api={api} companyId="p" competencia="2026-11" onInvalid={onInvalid} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'RBT12 2026-10 interno' }), { target: { value: '0' } });
  await act(async () => { await expect(ref.current.salvar()).rejects.toThrow('confira'); });
  expect(onInvalid).toHaveBeenCalled(); expect(api.salvarComposicaoRbt12).not.toHaveBeenCalled();
});

import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AgendaColetaDocumentalAdn } from '../renderRotinasPage';

test('hora editável desligada envia somente agenda documental e encaminha foco ao resultado', async () => {
  const api = { saveRotinas: jest.fn(async input => ({ ok: true, coletaDocumentalAdn: { ...input.coletaDocumentalAdn, revision: 'next' } })) };
  const onSaved = jest.fn();
  render(<table><tbody><AgendaColetaDocumentalAdn api={api} config={{ enabled: false, hour: 7, revision: null }} onSaved={onSaved} /></tbody></table>);
  const hour = screen.getByLabelText('Horário da coleta documental ADN diária');
  expect(hour).not.toBeDisabled();
  fireEvent.change(hour, { target: { value: '18:00' } });
  const save = screen.getByRole('button', { name: 'Salvar agenda documental' }); save.focus(); fireEvent.click(save);
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(api.saveRotinas).toHaveBeenCalledWith({ requestId: expect.any(String), coletaDocumentalAdn: { enabled: false, hour: 18, expectedRevision: null } });
  await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
});
test('resposta vazia não confirma salvamento; erro recebe foco', async () => {
  const onSaved = jest.fn(), api = { saveRotinas: jest.fn(async () => undefined) };
  render(<table><tbody><AgendaColetaDocumentalAdn api={api} config={{ enabled: false, hour: 7, revision: null }} onSaved={onSaved} /></tbody></table>);
  fireEvent.click(screen.getByRole('button', { name: 'Salvar agenda documental' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  expect(onSaved).not.toHaveBeenCalled();
});

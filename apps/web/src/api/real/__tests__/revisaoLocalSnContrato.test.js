import { createRealApi } from '../realApi';
test('revisão local codifica contexto e envia apenas campos permitidos', async () => {
  const anterior = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, local: null }) }));
  try {
    const api = createRealApi();
    expect(await api.getRevisaoLocalSn('p/id', '2026-12')).toEqual({ ok: true, local: null });
    await api.confirmarRevisaoLocalSn('p/id', '2026-12', { formulario: {}, revisaoEsperada: 2, autorId: 'forjado' });
    expect(global.fetch).toHaveBeenNthCalledWith(1, expect.stringContaining('/p%2Fid/fechamento/2026-12/estabelecimento-local'), expect.any(Object));
    expect(global.fetch).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({ method: 'POST', body: JSON.stringify({ formulario: {}, revisaoEsperada: 2 }) }));
  } finally { global.fetch = anterior; }
});

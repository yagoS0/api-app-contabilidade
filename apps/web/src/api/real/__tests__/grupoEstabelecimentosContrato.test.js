import { createRealApi } from '../realApi';

test('consulta e confirmação preservam contexto, revisão e manifesto sem transporte fiscal', async () => {
  const anterior = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, grupo: {} }) }));
  try {
    const api = createRealApi();
    const payload = { matrizPortalClientId: 'm', estabelecimentos: ['m', 'f'], revisaoEsperada: 2, manifestoEsperado: 'manifesto' };
    await api.getGrupoEstabelecimentosFechamento('empresa/id', '2026-10');
    await api.confirmarGrupoEstabelecimentosFechamento('empresa/id', '2026-10', payload);
    expect(global.fetch).toHaveBeenNthCalledWith(1, expect.stringContaining('/empresa%2Fid/fechamento/2026-10/estabelecimentos'), expect.any(Object));
    expect(global.fetch).toHaveBeenNthCalledWith(2, expect.stringContaining('/empresa%2Fid/fechamento/2026-10/estabelecimentos'), expect.objectContaining({ method: 'POST', body: JSON.stringify(payload) }));
    expect(global.fetch).toHaveBeenCalledTimes(2);
  } finally { global.fetch = anterior; }
});

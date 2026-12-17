import { createRealApi } from '../realApi';
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });
test('conferência e cancelamento preservam revisão e intenção explícita no HTTP', async () => {
  global.fetch = jest.fn(async () => ({ok:true,status:200,json:async()=>({ok:true})}));
  const api=createRealApi();
  const conferir={revisao:'2026-12-17T10:00:00.000Z',hash:'hash-exibido',confirmado:true};
  await api.conferirDas('g',conferir);
  expect(String(global.fetch.mock.calls[0][0])).toContain('/firm/guides/g/conferir-das');
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual(conferir);
  const cancelar={revisaoEsperada:'reaberta:r',confirmCompetencia:'2026-11',confirmarValidadeAnterior:true};
  await api.cancelarRetificacao('c','2026-11',cancelar);
  expect(String(global.fetch.mock.calls[1][0])).toContain('/firm/companies/c/fechamento/2026-11/cancelar-retificacao');
  expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual(cancelar);
});

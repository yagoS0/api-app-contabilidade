import { createRealApi } from '../realApi';
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });
test('ADN usa operação explícita e identidade codificada sem ampliar corpo/ambiente', async () => {
  const result = { ok: true, conferencia: { status: 'nao_conferivel', persistido: false } };
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => result }));
  const api = createRealApi();
  expect(global.fetch).not.toHaveBeenCalled();
  await expect(api.conferirNotasAdnFechamento('company/id', '2026-11')).resolves.toEqual(result);
  expect(global.fetch).toHaveBeenCalledTimes(1);
  const [url, options] = global.fetch.mock.calls[0];
  expect(String(url)).toContain('/firm/companies/company%2Fid/fechamento/2026-11/conferencia');
  expect(options.method).toBe('POST');
  expect(options.body).toBeUndefined();
});

test('ADN acompanha tarefa assíncrona sem repetir o POST', async () => {
  jest.useFakeTimers();
  const result = { ok: true, conferencia: { status: 'divergente', persistido: true } };
  const replies = [
    { status: 202, body: { ok: true, taskId: 'task/adn' } },
    { status: 200, body: { task: { status: 'running' } } },
    { status: 200, body: { task: { status: 'done', responseStatus: 200, result } } },
  ];
  global.fetch = jest.fn(async () => {
    const next = replies.shift();
    if (!next) throw new Error('Consulta inesperada');
    return { ok: true, status: next.status, json: async () => next.body };
  });
  try {
    const pending = createRealApi().conferirNotasAdnFechamento('company/id', '2026-11');
    await jest.runAllTimersAsync();
    await expect(pending).resolves.toEqual(result);
    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(global.fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
    expect(global.fetch.mock.calls[0][1].headers.Prefer).toBe('respond-async');
    expect(global.fetch.mock.calls[0][1].headers['Idempotency-Key']).toEqual(expect.any(String));
    for (const [url] of global.fetch.mock.calls.slice(1)) expect(String(url)).toContain('/firm/jobs/tarefas/task%2Fadn');
  } finally { jest.useRealTimers(); }
});

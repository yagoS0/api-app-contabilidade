import fs from 'node:fs';
import path from 'node:path';

// Executa o handler exato registrado na rota, isolando os demais serviços fiscais.
const source = fs.readFileSync(path.join(__dirname, '../apuracaoV2.js'), 'utf8');
const trecho = source.slice(source.indexOf("  for (const method of ['get', 'post'])"), source.indexOf("  for (const method of ['get','post'])"));
function preparar() {
  const handlers = {}, ler = jest.fn(), salvar = jest.fn(), acl = jest.fn(() => 'acl');
  const router = Object.fromEntries(['get', 'post'].map(m => [m, (url, guard, fn) => { handlers[m] = fn; expect(guard).toBe('acl'); }]));
  new Function('router', 'requireFirmCompanyAccess', 'consultarRevisaoLocalSn', 'confirmarRevisaoLocalSn', trecho)(router, acl, ler, salvar);
  const res = { set: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  return { handlers, ler, salvar, acl, res };
}
test('rota exige ACCOUNTANT e autenticação; corpo não forja identidade', async () => {
  const { handlers, salvar, acl, res } = preparar();
  expect(acl).toHaveBeenCalledWith({ minRole: 'ACCOUNTANT' });
  await handlers.post({}, res);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(salvar).not.toHaveBeenCalled();
  salvar.mockResolvedValue({ revisao: 2 });
  await handlers.post({ auth: { user: { id: 'ator' } }, params: { companyId: 'p', competencia: '2026-12' }, body: { autorId: 'falso', portalClientId: 'outro', competencia: '2000-01', formulario: {}, revisaoEsperada: 1 } }, res);
  expect(salvar).toHaveBeenCalledWith({ autorId: 'ator', portalClientId: 'p', competencia: '2026-12', formulario: {}, revisaoEsperada: 1 });
  expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(res.json).toHaveBeenCalledWith({ ok: true, local: { revisao: 2 } });
});
test.each([403, 409, 500])('recusa %s não revela erro interno', async status => {
  const { handlers, ler, res } = preparar();
  ler.mockRejectedValue({ status, message: 'segredo', code: 'segredo' });
  await handlers.get({ auth: { user: { id: 'a' } }, params: { companyId: 'p', competencia: '2026-12' } }, res);
  expect(res.status).toHaveBeenCalledWith(status === 500 ? 503 : status);
  expect(JSON.stringify(res.json.mock.calls)).not.toContain('segredo');
});

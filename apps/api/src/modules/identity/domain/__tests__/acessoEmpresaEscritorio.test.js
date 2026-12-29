import { avaliarAcessoEmpresaEscritorio as avaliar } from '../acessoEmpresaEscritorio.js';
const user = { id: 'contador', role: 'user' };
const link = { role: 'ACCOUNTANT', status: 'ACTIVE', scopes: ['READ'] };
test.each(['ACCOUNTANT', ' accountant ', 'FIRM_ADMIN', 'firm_admin'])('limita papel local a ACCOUNTANT %s', role => {
  expect(avaliar({ user, link: { ...link, role }, minRole: ' accountant ' }).access.role).toBe('ACCOUNTANT');
});
test.each(['REMOVED', 'INACTIVE', 'active', null])('não normaliza status do vínculo %s', status => {
  expect(avaliar({ user, link: { ...link, status } }).error).toBe('forbidden');
});
test('preserva precedência, scopes e normalização exata de admin', () => {
  expect(avaliar({}).error).toBe('unauthorized');
  expect(avaliar({ user, link: null }).error).toBe('forbidden');
  expect(avaliar({ user, link: { ...link, role: 'STAFF' }, minRole: 'ACCOUNTANT', scopes: ['WRITE'] }).error).toBe('insufficient_role');
  expect(avaliar({ user, link, minRole: 'ACCOUNTANT', scopes: ['WRITE'] }).error).toBe('scope_required');
  expect(avaliar({ user, link, scopes: ' read ' }).access.scopes).toEqual(['READ']);
  expect(avaliar({ user: { role: 'ADMIN' }, minRole: 'FIRM_ADMIN' }).error).toBe('forbidden');
  expect(avaliar({ user: { role: ' admin ' } }).error).toBe('forbidden');
});


test.each([['admin','FIRM_ADMIN'],['contador','ACCOUNTANT']])('%s usa o papel vigente sem atribuição', (role, papel) => {
  const usuario = {id:'u',accountType:'FIRM',status:'active',role};
  for (const atrib of [null,{...link,status:'REMOVED'}, {...link,role:'STAFF'}]) {
    expect(avaliar({user:usuario,link:atrib,minRole:'ACCOUNTANT'}).access.role).toBe(papel);
  }
  for (const change of [{status:'inactive'},{accountType:'CLIENT'},{role:'assistente'}])
    expect(avaliar({user:{...usuario,...change}}).status).toBe(403);
});
test('atribuição individual não concede administração do escritório', () => {
  for (const role of ['assistente','contador']) {
    const usuario={accountType:'FIRM',status:'active',role};
    expect(avaliar({user:usuario,link:{...link,role:'FIRM_ADMIN'},minRole:'FIRM_ADMIN'}).status).toBe(403);
  }
});

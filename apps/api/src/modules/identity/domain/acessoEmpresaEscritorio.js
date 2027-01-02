// Política existente do middleware, compartilhada com revalidações transacionais.
const pesos = { STAFF: 1, ACCOUNTANT: 2, FIRM_ADMIN: 3 };
const normalizar = value => String(value || '').trim().toUpperCase();
// Somente a identidade já autenticada no servidor ou relida do banco.
// Escritório único (44.3). Não usar no portal do cliente nem para mandato fiscal.
export function papelEscritorio(user) {
  if (user?.status !== 'active' || user.accountType !== 'FIRM') return null;
  if (user.role === 'admin') return 'FIRM_ADMIN';
  return user.role === 'contador' ? 'ACCOUNTANT' : null;
}

export function avaliarAcessoEmpresaEscritorio({ user, link, minRole = null, scopes = [] }) {
  if (!user) return { status: 401, error: 'unauthorized' };
  if ((user.status && user.status !== 'active') || (user.accountType && user.accountType !== 'FIRM'))
    return {status:403, error:'forbidden'};
  const papel = papelEscritorio(user);
  if (papel === 'FIRM_ADMIN') return {access:{role:papel,status:'ACTIVE',scopes:['*']}};
  if (papel === 'ACCOUNTANT') {
    link = {role:papel,status:'ACTIVE',scopes:link?.status === 'ACTIVE' ? link.scopes : []};
  }
  if (!link || link.status !== 'ACTIVE' || !Object.hasOwn(pesos, normalizar(link.role))) return { status: 403, error: 'forbidden' };
  // Atribuições locais, inclusive legadas, nunca concedem administração global.
  if (normalizar(link.role) === 'FIRM_ADMIN') link = { ...link, role: 'ACCOUNTANT' };
  if (normalizar(minRole) === 'FIRM_ADMIN' || (minRole && !Object.hasOwn(pesos,normalizar(minRole))))
    return {status:403,error:'insufficient_role'};
  if ((pesos[normalizar(link.role)] || 0) < (minRole ? pesos[normalizar(minRole)] || 0 : 0))
    return { status: 403, error: 'insufficient_role' };
  const exigidos = Array.isArray(scopes) ? scopes : [scopes];
  if (exigidos.length && (!Array.isArray(link.scopes)
    || !exigidos.every(s => new Set(link.scopes.map(normalizar)).has(normalizar(s)))))
    return { status: 403, error: 'scope_required' };
  return { access: { role: normalizar(link.role), status: link.status, scopes: Array.isArray(link.scopes) ? link.scopes : [] } };
}

import { avaliarAcessoEmpresaEscritorio, papelEscritorio } from '../../modules/identity/public.js';

// Releitura inclusive em transações e execuções diferidas. A prévia e o corpo do
// pedido não determinam o perfil, nem substituem autorização fiscal específica.
export async function acessoOperacoes(db, userId, companyId, { escrita = true, envio = false } = {}) {
  if (!userId || !companyId) return false;
  const user = await db.user.findUnique({ where: { id: String(userId) } });
  if (user?.status !== 'active' || user.accountType !== 'FIRM') return false;
  if (papelEscritorio(user)) return true;
  if (envio && escrita) return false;
  const link = await db.companyFirmAccess.findUnique({
    where: { companyId_userId: { companyId, userId: String(userId) } },
  });
  return Boolean(avaliarAcessoEmpresaEscritorio({ user, link, minRole: escrita ? 'ACCOUNTANT' : null }).access);
}

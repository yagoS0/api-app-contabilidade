import { bloquearCicloFiscal } from '../fiscal/AutomacaoCicloFiscalService.js';
import { bloquearPoliticaEmpresa } from '../fiscal/serpro/CompanySerproPolicy.js';
import { conferirAutorizacaoDasAutomatica, conferirContextoCicloFiscal } from '../fiscal/automacaoCicloFiscalContext.js';
import { erroGuiaAlterada } from './atualizarGuiaComEvidencia.js';
import { avaliarAcessoEmpresaEscritorio } from '../../modules/identity/public.js';
import { prisma } from '../../infrastructure/db/prisma.js';

export async function exigirAcessoGuia(portalClientId, userId, db = prisma, minRole = null) {
  if (db !== prisma) {
    await db.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR SHARE`;
    await db.$queryRaw`SELECT "companyId" FROM "CompanyFirmAccess" WHERE "companyId" = ${portalClientId} AND "userId" = ${userId} FOR SHARE`;
  }
  const [user, link] = await Promise.all([
    db.user.findUnique({ where: { id: userId } }),
    db.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: portalClientId, userId } } }),
  ]);
  const access = avaliarAcessoEmpresaEscritorio({ user, link, minRole });
  if (user?.status !== 'active' || user.accountType !== 'FIRM'
      || (minRole && !['admin', 'contador'].includes(String(user.role).toLowerCase())) || access.error)
    throw Object.assign(new Error('Acesso à empresa não confirmado.'), { code: 'forbidden', status: 403 });
}

// A mesma decisão do middleware, sob travas mantidas até a gravação do pagamento.
export async function autorizarPagamentoEmpresa(companyId, userId, db = prisma, minRole = 'ACCOUNTANT', guia) {
  if (!companyId || !userId) throw Object.assign(new Error('Acesso negado.'), {status:403,code:'forbidden'});
  await exigirAcessoGuia(companyId, userId, db, minRole);
  const empresa = db === prisma
    ? await db.portalClient.findUnique({where:{id:companyId},select:{status:true,cnpj:true}})
    : (await db.$queryRaw`SELECT status, cnpj FROM "PortalClient" WHERE id = ${companyId} FOR SHARE`)[0];
  if (empresa?.status !== 'ATIVA')
    throw Object.assign(new Error('Acesso à empresa não confirmado.'), {status:403,code:'forbidden'});
  if (guia && (guia.portalClientId !== companyId || !empresa.cnpj ||
      String(guia.cnpj || '').replace(/\D/g, '') !== String(empresa.cnpj).replace(/\D/g, ''))) throw erroGuiaAlterada();
}

// Mesma ordem de travas da custódia fiscal, sem chamada externa dentro da conferência.
export async function autorizarPagamentoAgendado(tx, portalClientId, rotina, competencia) {
  await bloquearCicloFiscal(tx);
  await bloquearPoliticaEmpresa(tx, portalClientId);
  await tx.$queryRaw`SELECT "key" FROM "AppSetting" WHERE "key" = 'serpro_runtime_settings' FOR SHARE`;
  const [ativa] = await tx.$queryRaw`SELECT id FROM company_rotinas WHERE "portalClientId" = ${portalClientId}
    AND rotina = ${rotina} AND enabled = true FOR SHARE`;
  const negar = () => { throw Object.assign(new Error('A rotina de pagamento não está autorizada.'), {status:403,code:'forbidden'}); };
  if (!ativa) negar();
  if (rotina === 'das') return conferirAutorizacaoDasAutomatica(tx, { portalClientId, competencia });
  const runtime = (await tx.appSetting.findUnique({where:{key:'serpro_runtime_settings'}}))?.value;
  if (runtime?.enabled !== true || runtime.rotinas?.[rotina]?.enabled !== true) negar();
  if (!await conferirContextoCicloFiscal(tx, { requireCompany:true, portalClientId })) negar();
}

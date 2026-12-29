import { papelEscritorio, avaliarAcessoEmpresaEscritorio } from '../../modules/identity/public.js';
import { prisma } from "../../infrastructure/db/prisma.js";

export function vinculoCarteira(req) {
  if (papelEscritorio(req.auth?.user)) return null;
  const userId = String(req.auth?.user?.id || "");
  return { userId, status: "ACTIVE", role: { in: ["FIRM_ADMIN", "ACCOUNTANT", "STAFF"] },
    user: { status: "active", accountType: "FIRM" } };
}

// Nunca passar um filtro nulo para consultas em CompanyFirmAccess.
export function filtroEmpresas(req) {
  const vinculo = vinculoCarteira(req);
  return vinculo ? { companyFirmAccess: { some: vinculo } } : {};
}

export async function listarCarteira(req, select) {
  const role = papelEscritorio(req.auth?.user);
  if (role) {
    const rows = await prisma.portalClient.findMany({ select, orderBy: { razao: 'asc' } });
    return rows.map(company => ({company, role, scopes:role === 'FIRM_ADMIN' ? ['*'] : []}));
  }
  const links = await prisma.companyFirmAccess.findMany({
    where: vinculoCarteira(req), include: { company: { select } }, orderBy: { createdAt: 'desc' },
  });
  return links.flatMap(link => {
    const {access} = avaliarAcessoEmpresaEscritorio({user:req.auth.user, link});
    return access ? [{...link, role:access.role}] : [];
  });
}

export async function empresasVisiveis(req) {
  if (papelEscritorio(req.auth?.user)) {
    const empresas = await prisma.portalClient.findMany({select:{id:true}});
    return empresas.map(e => e.id);
  }
  const links = await prisma.companyFirmAccess.findMany({
    where: vinculoCarteira(req),
    select: { companyId: true },
  });
  return links.map((l) => l.companyId).filter(Boolean);
}

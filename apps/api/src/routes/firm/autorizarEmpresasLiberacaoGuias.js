import { consultarAcessoEmpresa } from '../../middlewares/requireFirmCompanyAccess.js';

// Autorizar por empresa para que uma recusa não cancele as outras liberações.
export async function autorizarEmpresasLiberacaoGuias(req, companyId) {
  const result = await consultarAcessoEmpresa(req.auth.user, companyId, { minRole: 'ACCOUNTANT' });
  return result.error;
}

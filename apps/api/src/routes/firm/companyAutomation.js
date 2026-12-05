import { lerReferenciaVencimento, salvarReferenciaVencimento } from '../../application/guides/ReferenciaVencimentoService.js';
import { lerAcompanhamentoGuias } from '../../application/guides/CicloAcompanhamentoGuiasService.js';
import { lerCicloEnvioGuias } from '../../application/guides/CicloEnvioGuiasService.js';
import { lerCicloSimples, revisarCicloSimples } from '../../application/notas/apuracao/v2/CicloSimplesService.js';
import { Router } from 'express';
import { lerAutomacaoEmpresa, salvarAutomacaoEmpresa } from '../../application/fiscal/serpro/CompanyAutomationService.js';
import { empresasVisiveis } from './empresasVisiveis.js';
import { listarRotinasOperacoes } from '../../application/operacoes/OperationsRoutines.js';

export function createCompanyAutomationRouter({ prisma, requireFirmCompanyAccess, consultarOrigemCursorAdn, confirmarOrigemCursorAdn }) {
  const router = Router();
  const run = action => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { res.json({ ok: true, ...await action(req) }); }
    catch (e) {
      const conflict = ['P2034', 'P2002'].includes(e.code);
      res.status(conflict ? 409 : e.status || 503).json({ ok: false, error: conflict ? 'AUTOMATION_CHANGED' : e.status ? e.code : 'AUTOMATION_UNAVAILABLE',
        message: conflict ? 'Houve outra alteração simultânea. Recarregue a configuração antes de continuar.' : e.status ? e.message : 'Não foi possível confirmar o resultado. Recarregue para conferir o que foi salvo; nenhuma consulta é iniciada ao salvar.' });
    }
  };
  // Endpoint novo; contratos e mensagens das rotas legadas permanecem intactos.
  const referenceRun = action => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { res.json({ ok: true, ...await action(req) }); }
    catch (e) {
      const conflict = ['P2034', 'P2002'].includes(e.code);
      res.status(conflict ? 409 : e.status || 503).json({ ok: false,
        error: conflict ? 'REFERENCE_CHANGED' : e.status ? e.code : 'REFERENCE_UNAVAILABLE',
        message: conflict ? 'Houve alteração simultânea. Recarregue a referência.' : e.status ? e.message : 'Não foi possível confirmar o resultado. Recarregue antes de repetir.' });
    }
  };
  const referenceBase = '/companies/:companyId/automacao/referencia-vencimento';
  router.get(referenceBase, requireFirmCompanyAccess(), referenceRun(req => lerReferenciaVencimento(prisma, req.params.companyId, req.auth.user.id, req.query)));
  router.put(referenceBase, requireFirmCompanyAccess({ minRole: 'ACCOUNTANT' }), referenceRun(req => salvarReferenciaVencimento(prisma, req.params.companyId, req.auth.user.id, req.body)));
  const base = '/companies/:companyId/automacao';
  router.get('/operacoes/rotinas', run(async req => listarRotinasOperacoes(prisma, await empresasVisiveis(req))));
  const snapshot = async id => ({ ...await lerAutomacaoEmpresa(prisma, id), ...(consultarOrigemCursorAdn ? { origemCursorAdn: await consultarOrigemCursorAdn(id) } : {}) });
  router.get(base, requireFirmCompanyAccess(), run(req => snapshot(req.params.companyId)));
  router.put(base, requireFirmCompanyAccess({ minRole: 'ACCOUNTANT' }), run(async req => {
    if (Object.hasOwn(req.body || {}, 'adocaoCursorAdn')) {
      if (!confirmarOrigemCursorAdn || Object.keys(req.body).some(k => k !== 'adocaoCursorAdn')) throw Object.assign(new Error('Confirme a origem separadamente das configurações.'), { code: 'ADN_ORIGEM_INVALIDA', status: 422 });
      await confirmarOrigemCursorAdn(req.params.companyId, req.auth.user.id, req.body.adocaoCursorAdn);
    } else {
      const result = await salvarAutomacaoEmpresa(prisma, req.params.companyId, req.auth.user.id, req.body, { isAdmin: String(req.auth.user.role).toLowerCase() === 'admin' });
      return { ...result, ...(consultarOrigemCursorAdn ? { origemCursorAdn: await consultarOrigemCursorAdn(req.params.companyId) } : {}) };
    }
    return snapshot(req.params.companyId);
  }));
  const ciclo = '/companies/:companyId/operacoes/:competencia/ciclo-simples';
  router.get(ciclo, requireFirmCompanyAccess(), run(req => lerCicloSimples({ portalClientId: req.params.companyId, competencia: req.params.competencia }, { db: prisma })));
  router.post(`${ciclo}/revisao`, requireFirmCompanyAccess({ minRole: 'ACCOUNTANT' }), run(req => revisarCicloSimples({ portalClientId: req.params.companyId, competencia: req.params.competencia, expectedRevision: req.body?.expectedRevision, motivo: req.body?.motivo, userId: req.auth.user.id }, { db: prisma })));
  router.get('/companies/:companyId/operacoes/:competencia/envio-guias', requireFirmCompanyAccess(), run(req => lerCicloEnvioGuias({ portalClientId: req.params.companyId, competencia: req.params.competencia }, { db: prisma })));
  router.get('/companies/:companyId/operacoes/:competencia/acompanhamento-guias', requireFirmCompanyAccess(), run(req => lerAcompanhamentoGuias({ portalClientId: req.params.companyId, competencia: req.params.competencia }, { db: prisma })));
  return router;
}

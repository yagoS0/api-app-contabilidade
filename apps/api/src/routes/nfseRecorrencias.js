import { requireAccountType } from '../middlewares/requireAccountType.js';
import { requireClientCompanyAccess } from '../middlewares/requireClientCompanyAccess.js';
import { Router } from 'express';
import { prisma } from '../infrastructure/db/prisma.js';
import { NFSE_ENV } from '../config.js';
import { workerRecorrenciaHabilitado } from '../application/nfse/recorrenciaConfiguracao.js';
import { ensureLegacyCompanyAccess, resolveLegacyCompanyId } from './middlewares/portalAccess.js';
import { ensureEmissaoNfseAutorizada } from './middlewares/emissaoNfseGate.js';
import { criarRecorrencia, listarRecorrencias, pausarRecorrencia, retomarRecorrencia } from '../application/nfse/NfseRecorrenciaService.js';

// Revalida o usuário e as permissões atuais a cada execução, nunca uma cópia antiga do papel.
export async function autorizarExecucaoRecorrente(item) {
  const user = await prisma.user.findUnique({ where: { id: item.autorizadoPor } });
  if (!user || user.status !== 'active') return false;
  const req = { auth: { user } };
  const res = { status() { return this; }, json() { return this; } };
  const origem = item.modelo?.portalClienteId;
  // Sem origem comprovada, o mestre também precisa de autorização atual no estabelecimento.
  if (origem || String(user.role).toLowerCase() === 'admin') {
    if (!item.companyId) return false;
    const portal = await prisma.portalClient.findUnique({
      where: { companyId: item.companyId }, select: { id: true },
    });
    if (!portal?.id || (origem && origem !== portal.id)) return false;
    let contaPermitida = false;
    requireAccountType('CLIENT')(req, res, () => { contaPermitida = true; });
    if (!contaPermitida) return false;
    req.params = { companyId: portal.id };
    let autorizado = false;
    await requireClientCompanyAccess('CLIENT_ADMIN')(req, res, () => { autorizado = true; });
    if (!autorizado) return false;
  } else if (!(await ensureLegacyCompanyAccess(req, res, item.companyId)).ok) return false;
  return (await ensureEmissaoNfseAutorizada(req, res, item.companyId)).ok;
}

export function createNfseRecorrenciasRouter({ ensureAuthorized, log, portalCliente = false }) {
  const router = Router({ mergeParams: true });
  router.use(async (req, res, next) => {
    try {
      if (portalCliente && !req.access) return res.status(403).json({ error: 'forbidden' });
      if (!portalCliente && !(await ensureAuthorized(req, res, { allowApiKeyFallback: false }))) return;
      const id = portalCliente
        ? (await prisma.portalClient.findUnique({
            where: { id: req.params.companyId }, select: { companyId: true },
          }))?.companyId
        : await resolveLegacyCompanyId(req.query.companyId || req.body?.companyId);
      if (!id) return res.status(404).json({ message: 'Empresa não encontrada.' });
      if (!portalCliente && !(await ensureLegacyCompanyAccess(req, res, id)).ok) return;
      const leituraCliente = portalCliente && req.method === 'GET';
      if (!leituraCliente && !(await ensureEmissaoNfseAutorizada(req, res, id, { log })).ok) return;
      req.recorrenciaCompanyId = id;
      next();
    } catch (e) { next(e); }
  });
  router.get('/', async (req, res, next) => {
    try { res.json({ items: await listarRecorrencias(req.recorrenciaCompanyId), workerAtivo: workerRecorrenciaHabilitado(process.env, NFSE_ENV) }); }
    catch (e) { next(e); }
  });
  router.post('/', async (req, res, next) => {
    try { res.status(201).json(await criarRecorrencia({ companyId: req.recorrenciaCompanyId, userId: req.auth.user.id, portalClienteId: portalCliente ? req.params.companyId : null, body: req.body })); }
    catch (e) { next(e); }
  });
  router.post('/:id/pausar', async (req, res, next) => {
    try {
      const ok = await pausarRecorrencia(req.recorrenciaCompanyId, req.params.id);
      res.status(ok ? 200 : 404).json({ ok });
    } catch (e) { next(e); }
  });
  router.post('/:id/retomar', async (req, res, next) => {
    try {
      if (req.body.confirmada !== true) return res.status(400).json({ message: 'Confirme a retomada mensal.' });
      await retomarRecorrencia({ companyId: req.recorrenciaCompanyId, id: req.params.id, userId: req.auth.user.id, portalClienteId: portalCliente ? req.params.companyId : null, inicio: req.body.inicio });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.use((err, req, res, next) => {
    log?.error?.({ code: err.code }, 'Falha na recorrência NFS-e');
    res.status(err.status || 500).json({ message: err.status ? err.message : 'Não foi possível salvar ou carregar a recorrência.' });
  });
  return router;
}

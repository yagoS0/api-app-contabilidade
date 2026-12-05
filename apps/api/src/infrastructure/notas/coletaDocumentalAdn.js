import { createHash, randomUUID } from 'node:crypto';

export const COLETA_ADN = 'coleta_documental_adn';
export const SELECAO_ADN = 'coleta_documental_adn_config:';
const settingsKey = 'coleta_documental_adn_agenda';
const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status });

export async function lerOrigemCursorAdn(db, portalClientId) {
  const portal = await db.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, companyId: true, cnpj: true } });
  if (!portal) throw fail('COMPANY_NOT_FOUND', 'Empresa não encontrada.', 404);
  const state = await db.portalSyncState.findUnique({ where: { clientId: portalClientId } });
  const context = (await db.appSetting.findUnique({ where: { key: `adn_cursor_context:${portalClientId}` } }))?.value ?? null;
  const identity = { portalClientId, companyId: portal.companyId, cnpj: String(portal.cnpj || '').replace(/\D/g, ''), env: 'prod', modalidade: 'company_a1' };
  const nsu = String(state?.adnNsuCursor ?? 0);
  const valid = Boolean(identity.companyId && /^\d{14}$/.test(identity.cnpj));
  const status = !valid ? 'IDENTIDADE_INCOMPLETA' : context ? Object.keys(identity).every(k => context[k] === identity[k]) ? 'CONFIRMADO' : 'CONTEXTO_DIVERGENTE' : nsu === '0' ? 'SEM_CURSOR_LEGADO' : 'ORIGEM_LEGADA_PENDENTE';
  const revision = createHash('sha256').update(JSON.stringify([identity, nsu, context])).digest('hex');
  return { ...identity, nsu, status, revision };
}

export async function adotarOrigemCursorAdn(db, adquirirLease, portalClientId, userId, input) {
  const fields = ['expectedRevision', 'requestId', 'evidenceReference', 'confirmedOrigin'];
  if (!input || Object.keys(input).some(k => !fields.includes(k)) || input.confirmedOrigin !== true
    || !/^[a-f0-9]{64}$/.test(input.expectedRevision || '') || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.requestId || '')
    || typeof input.evidenceReference !== 'string' || input.evidenceReference.trim().length < 10 || input.evidenceReference.length > 500)
    throw fail('ADN_ORIGEM_INVALIDA', 'Informe a referência documental e confirme expressamente a origem do cursor.', 422);
  const lease = await adquirirLease(`adn-sync:${portalClientId}`);
  if (!lease) throw fail('ADN_SYNC_IN_PROGRESS', 'Aguarde a coleta em andamento e recarregue.');
  try {
    return await db.$transaction(async tx => {
      lease.assertActive();
      await tx.$queryRaw`SELECT id FROM "PortalClient" WHERE id = ${portalClientId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "clientId" FROM "PortalSyncState" WHERE "clientId" = ${portalClientId} FOR UPDATE`;
      const actor = await tx.user.findUnique({ where: { id: String(userId) } });
      if (!actor || String(actor.status).toLowerCase() !== 'active') throw fail('ACCESS_CHANGED', 'Confira seu acesso.', 403);
      if (String(actor.role).toLowerCase() !== 'admin') {
        const access = await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: portalClientId, userId: String(userId) } } });
        if (actor.accountType !== 'FIRM' || access?.status !== 'ACTIVE' || !['ACCOUNTANT', 'FIRM_ADMIN'].includes(access.role)) throw fail('ACCESS_CHANGED', 'Acesso não permite confirmar a origem.', 403);
      }
      const before = await lerOrigemCursorAdn(tx, portalClientId);
      const auditKey = `adn_cursor_adoption:${userId}:${input.requestId}`;
      const previous = (await tx.appSetting.findUnique({ where: { key: auditKey } }))?.value;
      const hash = createHash('sha256').update(JSON.stringify([portalClientId, input])).digest('hex');
      if (previous) {
        if (previous.hash !== hash || previous.result.revision !== before.revision) throw fail('ADN_ORIGEM_ALTERADA', 'Solicitação ou contexto alterado. Recarregue.');
        return before;
      }
      if (before.revision !== input.expectedRevision || before.status !== 'ORIGEM_LEGADA_PENDENTE') throw fail('ADN_ORIGEM_ALTERADA', 'Cursor ou identidade alterados. Recarregue antes de confirmar.');
      const { portalClientId: id, companyId, cnpj, env, modalidade } = before;
      const value = { portalClientId: id, companyId, cnpj, env, modalidade,
        observedNsu: before.nsu, observedRevision: before.revision, confirmedBy: String(userId), confirmedAt: new Date().toISOString(),
        evidenceReference: input.evidenceReference.trim(), source: 'DECLARACAO_EXPRESSA_ORIGEM_LEGADA' };
      await tx.appSetting.create({ data: { key: `adn_cursor_context:${portalClientId}`, value } });
      const result = await lerOrigemCursorAdn(tx, portalClientId);
      await tx.appSetting.create({ data: { key: auditKey, value: { hash, before, result, declaration: value } } });
      lease.assertActive();
      return result;
    }, { isolationLevel: 'Serializable' });
  } finally { await lease.release(); }
}

export function criarPersistenciaColetaAdn(db) {
  return {
    async listarSelecionadas() {
      const rows = await db.appSetting.findMany({ where: { key: { startsWith: SELECAO_ADN } }, select: { key: true, value: true } });
      return rows.filter(r => r.value?.enabled === true).map(r => r.key.slice(SELECAO_ADN.length));
    },
    async lerContexto(portalClientId) {
      return db.$transaction(async tx => {
        const portal = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, companyId: true, cnpj: true, status: true, razao: true } });
        const selection = (await tx.appSetting.findUnique({ where: { key: `${SELECAO_ADN}${portalClientId}` } }))?.value;
        const schedule = (await tx.appSetting.findUnique({ where: { key: settingsKey } }))?.value;
        const cnpj = String(portal?.cnpj || '').replace(/\D/g, '');
        // A1 próprio é validado novamente pelo coletor; regime não é capacidade ADN.
        return { identity: portal?.companyId && /^\d{14}$/.test(cnpj) ? JSON.stringify([portal.id, portal.companyId, cnpj, 'prod', 'company_a1']) : null,
          companyName: portal?.razao || null, eligible: portal?.status === 'ATIVA', selection: selection?.selectionToken,
          schedule: JSON.stringify(schedule ?? null), changedAt: [selection?.updatedAt, schedule?.updatedAt].filter(Boolean).sort().at(-1) || null,
          enabled: selection?.enabled === true && typeof selection.selectionToken === 'string' && schedule?.enabled === true
            && schedule.frequency === 'DAILY' && Number.isInteger(schedule.hour) && schedule.hour >= 0 && schedule.hour <= 23 };
      }, { isolationLevel: 'RepeatableRead' });
    },
  };
}

// Salvamento exclusivo da nova agenda: CAS, autoria e auditoria na mesma transação.
// Não toca as seleções empresariais nem executa o worker.
export async function salvarAgendaColetaAdn(db, actor, input) {
  const config = input?.coletaDocumentalAdn;
  if (!actor?.id || !config || Object.keys(input).some(k => !['coletaDocumentalAdn', 'requestId'].includes(k))
    || Object.keys(config).some(k => !['enabled', 'hour', 'expectedRevision'].includes(k))
    || typeof config.enabled !== 'boolean' || !Number.isInteger(config.hour) || config.hour < 0 || config.hour > 23
    || !Object.hasOwn(config, 'expectedRevision') || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.requestId || '')) {
    throw fail('ADN_AGENDA_INVALIDA', 'Confira o horário e recarregue a agenda documental.', 422);
  }
  return db.$transaction(async tx => {
    const user = await tx.user.findUnique({ where: { id: String(actor.id) }, select: { role: true, status: true, accountType: true } });
    if (!user || String(user.status).toLowerCase() !== 'active' || user.accountType !== 'FIRM' || !['admin', 'contador'].includes(String(user.role).toLowerCase())) throw fail('ACCESS_CHANGED', 'Acesso interno necessário.', 403);
    const row = await tx.appSetting.findUnique({ where: { key: settingsKey } });
    const previous = row?.value ?? null;
    const key = `coleta_adn_agenda_request:${actor.id}:${input.requestId}`;
    const replay = await tx.appSetting.findUnique({ where: { key } });
    if (replay) {
      if (JSON.stringify(replay.value.input) !== JSON.stringify(config) || previous?.revision !== replay.value.result.revision) throw fail('ADN_AGENDA_ALTERADA', 'Recarregue a agenda antes de salvar.');
      return replay.value.result;
    }
    if ((previous?.revision ?? null) !== config.expectedRevision) throw fail('ADN_AGENDA_ALTERADA', 'A agenda mudou em outra sessão. Recarregue antes de salvar.');
    const result = { enabled: config.enabled, hour: config.hour, day: 1, frequency: 'DAILY', revision: randomUUID(), updatedAt: new Date().toISOString(), updatedBy: String(actor.id) };
    const value = result;
    if (row) {
      const changed = await tx.appSetting.updateMany({ where: { key: settingsKey, value: { equals: row.value } }, data: { value } });
      if (changed.count !== 1) throw fail('ADN_AGENDA_ALTERADA', 'A configuração mudou. Recarregue antes de salvar.');
    } else await tx.appSetting.create({ data: { key: settingsKey, value } });
    await tx.appSetting.create({ data: { key, value: { input: config, before: previous, result } } });
    return result;
  }, { isolationLevel: 'Serializable' });
}

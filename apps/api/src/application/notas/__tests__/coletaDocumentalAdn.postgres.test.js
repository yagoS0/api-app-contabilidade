import { randomUUID } from 'node:crypto';
import { salvarAgendaColetaAdn, lerOrigemCursorAdn, adotarOrigemCursorAdn } from '../../../infrastructure/notas/coletaDocumentalAdn.js';
import { assertDisposablePostgres } from '../../../test-support/disposablePostgresGuard.js';

// Somente no PostgreSQL16 descartável da CI existente. Nunca DATABASE_URL/dotenv.
const pg = process.env.ALTAN_ADN_TESTE_POSTGRES16 === '1' ? describe : describe.skip;
pg('Agenda documental: concorrência e auditoria PostgreSQL16', () => {
  let clients, own = false;
  const actor = { id: randomUUID() }, key = 'coleta_documental_adn_agenda';
  const requestPrefix = `coleta_adn_agenda_request:${actor.id}:`;
  function database(client, failAudit = false) {
    return { $transaction: fn => client.$transaction(tx => fn({
      // Identidade de serviço sintética; aqui a prova é transacional, não login/RBAC.
      user: { findUnique: async () => ({ status: 'active', role: 'contador', accountType: 'FIRM' }) },
      appSetting: { findUnique: args => tx.appSetting.findUnique(args), updateMany: args => tx.appSetting.updateMany(args),
        create: args => { if (failAudit && args.data.key.startsWith(requestPrefix)) throw Error('audit fixture'); return tx.appSetting.create(args); } },
    }), { isolationLevel: 'Serializable' }) };
  }
  beforeAll(async () => {
    const raw = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
    if (!raw) throw Error('URL de teste explícita obrigatória');
    const url = new URL(raw);
    if (process.env.NODE_ENV !== 'test' || !['postgres:', 'postgresql:'].includes(url.protocol)
      || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !/^\/[a-zA-Z0-9_]+_governance_test$/.test(url.pathname)
      || url.search || url.hash) throw Error('Banco descartável loopback obrigatório');
    const { PrismaClient } = require('@prisma/client');
    clients = [1, 2].map(() => new PrismaClient({ datasources: { db: { url: raw } } }));
    const [actual] = await clients[0].$queryRaw`SELECT current_database() AS name, current_user AS username, host(inet_server_addr()) AS address, inet_server_port() AS port, current_setting('server_version_num') AS "versionNumber"`;
    assertDisposablePostgres({ raw, actual });
    if (Number(actual.versionNumber) < 160000 || Number(actual.versionNumber) >= 170000) throw Error('PostgreSQL16 obrigatório');
    // Não sobrescrever fixture de outra frente; a chave precisa estar livre.
    await clients[0].appSetting.create({ data: { key, value: { revision: actor.id, enabled: false, day: 1, hour: 7, frequency: 'DAILY' } } });
    own = true;
  });
  test('duas conexões não sobrescrevem a mesma revisão; falha de auditoria reverte', async () => {
    const results = await Promise.allSettled(clients.map((client, i) => salvarAgendaColetaAdn(database(client), actor,
      { requestId: `concurrent-${i}`, coletaDocumentalAdn: { expectedRevision: actor.id, enabled: false, hour: 10 + i } })));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const before = await clients[0].appSetting.findUnique({ where: { key } });
    await expect(salvarAgendaColetaAdn(database(clients[0], true), actor,
      { requestId: 'rollback-fixture', coletaDocumentalAdn: { expectedRevision: before.value.revision, enabled: true, hour: 18 } })).rejects.toThrow('audit fixture');
    expect((await clients[1].appSetting.findUnique({ where: { key } })).value).toEqual(before.value);
    expect(await clients[0].appSetting.count({ where: { key: { startsWith: requestPrefix } } })).toBe(1);
  });
  test('adoção preserva cursor, rejeita revisão concorrente e reverte falha de auditoria', async () => {
    const id = randomUUID(), userId = randomUUID();
    await clients[0].portalClient.create({ data: { id, companyId: randomUUID(), razao: 'ADN origem sintética', cnpj: '99223344000199' } });
    await clients[0].portalSyncState.create({ data: { clientId: id, adnNsuCursor: 25n } });
    const keyContext = 'adn_cursor_context:' + id, auditPrefix = 'adn_cursor_adoption:' + userId + ':';
    const wrap = (client, failAudit = false) => ({ $transaction: run => client.$transaction(tx => run({
      portalClient: tx.portalClient, portalSyncState: tx.portalSyncState, $queryRaw: tx.$queryRaw.bind(tx),
      user: { findUnique: async () => ({ status: 'active', role: 'admin' }) },
      appSetting: { findUnique: args => tx.appSetting.findUnique(args), create: args => {
        if (failAudit && args.data.key.startsWith(auditPrefix)) throw Error('audit adoption fixture');
        return tx.appSetting.create(args);
      } },
    }), { isolationLevel: 'Serializable' }) });
    const lease = async () => ({ assertActive() {}, async release() {} });
    try {
      const before = await lerOrigemCursorAdn(clients[0], id);
      const input = { expectedRevision: before.revision, requestId: 'adoption-rollback', confirmedOrigin: true, evidenceReference: 'Referência sintética da origem' };
      await expect(adotarOrigemCursorAdn(wrap(clients[0], true), lease, id, userId, input)).rejects.toThrow('audit adoption fixture');
      expect(await clients[1].appSetting.findUnique({ where: { key: keyContext } })).toBeNull();
      const outcomes = await Promise.allSettled(clients.map((client, i) => adotarOrigemCursorAdn(wrap(client), lease, id, userId, { ...input, requestId: 'adoption-concurrent-' + i })));
      expect(outcomes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect((await clients[1].portalSyncState.findUnique({ where: { clientId: id } })).adnNsuCursor).toBe(25n);
      expect(await clients[0].appSetting.count({ where: { key: { startsWith: auditPrefix } } })).toBe(1);
    } finally {
      await clients[0].appSetting.deleteMany({ where: { OR: [{ key: keyContext }, { key: { startsWith: auditPrefix } }] } });
      await clients[0].portalClient.delete({ where: { id } });
    }
  });
  afterAll(async () => {
    if (own) {
      await clients[0].appSetting.deleteMany({ where: { key: { startsWith: requestPrefix } } });
      await clients[0].appSetting.deleteMany({ where: { key } });
    }
    await Promise.all((clients || []).map(client => client.$disconnect()));
  });
});

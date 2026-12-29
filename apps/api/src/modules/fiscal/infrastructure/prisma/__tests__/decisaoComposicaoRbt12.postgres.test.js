import { randomUUID, createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { assertDisposablePostgres } from '../../../../../test-support/disposablePostgresGuard.js';
import { criarConfirmacaoDecisaoRbt12 } from '../../../application/confirmarDecisaoComposicaoRbt12.js';
import { transacionarDecisaoRbt12, lerDecisoesRbt12 } from '../decisaoComposicaoRbt12.js';
import { prefixoDecisoesRbt12, chaveDecisaoRbt12 } from '../../../domain/decisaoComposicaoRbt12.js';
import { chaveCoordenacaoFs12 } from '../coordenacaoFs12.js';

const raw = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const suite = raw ? describe : describe.skip;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
suite('decisão RBT12: transações reais isoladas, sem I/O fiscal', () => {
  let db, segunda;
  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: raw } } });
    const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username, host(inet_server_addr()) AS address, inet_server_port() AS port, current_setting('server_version_num') AS "versionNumber"`;
    assertDisposablePostgres({ raw, actual });
    segunda = new PrismaClient({ datasources: { db: { url: raw } } });
  });
  afterAll(async () => { await db?.$disconnect(); await segunda?.$disconnect(); });
  test('duas conexões, CAS, replay, rollback, lease e revogação de acesso', async () => {
    const id = randomUUID(), userId = randomUUID();
    const e = { portalClientId: id, competencia: '2026-10', mesHistorico: '2026-04', fonteId: 'sintetica-a', fonteCompetencia: '2026-06',
      autorId: userId, manifesto: 'b'.repeat(64), confirmado: true, revisaoEsperada: 0, chaveIdempotencia: randomUUID(),
      referencia: 'Página sintética', motivo: 'Conferência sintética' };
    // Fronteira documental simulada; persistência, autorização e coordenação são reais.
    const consultar = async () => ({ manifestoFontes: e.manifesto, meses: [{ pa: e.mesHistorico, podeConferir: true,
      candidatos: [{ fonteId: e.fonteId, fonteCompetencia: e.fonteCompetencia, numeroDeclaracao: 'sintetica', valorInterno: 192.37, valorExterno: 14.62 }] }] });
    const criar = (client, lease = { assertActive() {} }) => criarConfirmacaoDecisaoRbt12({ preparar: consultar,
      transacionar: transacionarDecisaoRbt12(client, (_e, f) => f(lease), consultar), hash, agora: () => new Date().toISOString() });
    await db.portalClient.create({ data: { id, razao: 'SYNTHETIC RBT12 DECISION', cnpj: id } });
    await db.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: 'not-a-login', role: 'assistente', status: 'active', accountType: 'FIRM' } });
    await db.companyFirmAccess.create({ data: { companyId: id, userId, role: 'ACCOUNTANT', status: 'ACTIVE' } });
    try {
      const confirmar = criar(db), outro = { ...e, chaveIdempotencia: randomUUID(), motivo: 'Outra conferência' };
      const resultados = await Promise.allSettled([confirmar(e), criar(segunda)(outro)]);
      expect(resultados.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(resultados.find(r => r.status === 'rejected').reason.code).toBe('RBT12_REVISAO_CONFLITO');
      const vencedor = resultados[0].status === 'fulfilled' ? e : outro;
      const antes = await lerDecisoesRbt12(db, e);
      expect(antes.atuais).toHaveLength(1); expect(antes.historico).toHaveLength(1);
      expect(await confirmar(vencedor)).toMatchObject({ revisao: 1, replay: true, valorInterno: 192.37, valorExterno: 14.62 });
      expect((await lerDecisoesRbt12(db, { ...e, competencia: '2026-11' })).atuais).toEqual([]);
      expect((await lerDecisoesRbt12(db, { ...e, portalClientId: randomUUID() })).atuais).toEqual([]);
      const tentativa = { ...e, revisaoEsperada: 1, chaveIdempotencia: randomUUID() };
      const falha = { $transaction: (f, options) => db.$transaction(tx => f(new Proxy(tx, { get(target, name) {
        if (name === 'appSetting') return { ...target.appSetting, create: args => {
          if (args.data.key.includes(':pedido:')) throw Error('FALHA_SINTETICA_AUDITORIA');
          return target.appSetting.create(args);
        } };
        const value = target[name]; return typeof value === 'function' ? value.bind(target) : value;
      } })), options) };
      await expect(criar(falha)(tentativa)).rejects.toThrow('FALHA_SINTETICA_AUDITORIA');
      expect(await lerDecisoesRbt12(db, e)).toEqual(antes);
      expect(await db.appSetting.findUnique({ where: { key: `${chaveDecisaoRbt12(e)}:pedido:${tentativa.chaveIdempotencia}` } })).toBeNull();
      await expect(criar(db, { assertActive() { throw Error('LEASE_LOST'); } })(tentativa)).rejects.toThrow('LEASE_LOST');
      expect(await lerDecisoesRbt12(db, e)).toEqual(antes);
      const nova = await confirmar({ ...tentativa, motivo: 'Substituição explícita' });
      expect(nova).toMatchObject({ revisao: 2, revisaoAnterior: 1, motivo: 'Substituição explícita' });
      expect((await lerDecisoesRbt12(db, e)).historico).toContainEqual(antes.atuais[0]);
      await db.companyFirmAccess.update({ where: { companyId_userId: { companyId: id, userId } }, data: { status: 'INACTIVE' } });
      await expect(confirmar({ ...tentativa, motivo: 'Substituição explícita' })).rejects.toMatchObject({ status: 403 });
      await db.user.update({ where: { id: userId }, data: { status: 'inactive' } });
      await expect(confirmar(vencedor)).rejects.toMatchObject({ code: 'RBT12_ACESSO_NEGADO' });
    } finally {
      await db.appSetting.deleteMany({ where: { OR: [{ key: { startsWith: prefixoDecisoesRbt12(e) } }, { key: chaveCoordenacaoFs12(e) }] } });
      await db.companyFirmAccess.deleteMany({ where: { companyId: id, userId } });
      await db.portalClient.delete({ where: { id } }); await db.user.delete({ where: { id: userId } });
    }
  });
});

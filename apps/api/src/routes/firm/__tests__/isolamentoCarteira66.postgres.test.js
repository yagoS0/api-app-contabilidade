import { randomUUID } from 'node:crypto';
import { prisma as db } from '../../../infrastructure/db/prisma.js';
import { assertDisposablePostgres } from '../../../test-support/disposablePostgresGuard.js';
import { listar } from '../../../application/onboarding/OnboardingService.js';
import { escopoComercial, exigirEscopo } from '../../../application/onboarding/ComercialService.js';

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
async function checkDatabase() {
  const raw = process.env.DATABASE_URL;
  const url = new URL(raw);
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '55490'
      || url.pathname !== '/altan_piloto_governance_test' || url.search || url.hash) {
    throw new Error('PostgreSQL descartável do piloto obrigatório');
  }
  const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username,
    host(inet_server_addr()) AS address, inet_server_port() AS port,
    current_setting('server_version_num') AS "versionNumber"`;
  assertDisposablePostgres({ raw, actual });
}

suite('Carteira comercial — escopo da ficha e de seu histórico em PostgreSQL', () => {
  beforeAll(checkDatabase);
  afterAll(() => db.$disconnect());

  test('busca comum e acesso por ID não misturam fichas, mesmo com CNPJ idêntico', async () => {
    const q = 'qa66-' + randomUUID();
    const actors = [0, 1].map(() => ({ id: randomUUID(), role: 'assistente' }));
    const ids = actors.map(() => randomUUID());
    try {
      await db.onboarding.createMany({ data: actors.map(({ id }, i) => ({
        id: ids[i], origem: 'TRANSFERENCIA', status: 'RECEBIDO', cnpj: '11222333000181',
        razaoSocial: q, criadoPorId: id,
      })) });
      await db.onboardingEvento.createMany({ data: ids.map((onboardingId, i) => ({
        onboardingId, tipo: 'RETORNO_COMERCIAL', dados: { acao: actors[i].id, quando: '2026-10-20T12:00:00Z' },
      })) });
      for (const [i, actor] of actors.entries()) {
        const records = await listar({ q, escopo: escopoComercial(actor) }, db);
        expect(records.map(r => r.id)).toEqual([ids[i]]);
        expect(records[0].retornoComercial.dados.acao).toBe(actor.id);
        expect(JSON.stringify(records)).not.toContain(actors[1 - i].id);
        await expect(exigirEscopo(ids[i], actor, db)).resolves.toMatchObject({ criadoPorId: actor.id });
        for (const id of [ids[1 - i], randomUUID()]) {
          await expect(exigirEscopo(id, actor, db)).rejects.toMatchObject({ code: 'onboarding_nao_encontrado', status: 404 });
        }
      }
      await expect(exigirEscopo(ids[0], null, db)).rejects.toMatchObject({ status: 401 });
      expect(await listar({ q, escopo: escopoComercial(null) }, db)).toEqual([]);
      const visible = await listar({ q, escopo: escopoComercial({ role: 'contador', id: randomUUID() }) }, db);
      expect(visible.map(r => r.id).sort()).toEqual([...ids].sort());
    } finally {
      await db.onboardingEvento.deleteMany({ where: { onboardingId: { in: ids } } });
      await db.onboarding.deleteMany({ where: { id: { in: ids }, razaoSocial: q } });
    }
  });
});

import request from 'supertest';
import express from 'express';
import { createFirmPortalRouter } from '../index.js';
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

  test('QA74 HTTP separa propostas, histórico, leitura e escrita mesmo com CNPJ compartilhado', async () => {
    const q = 'qa74-' + randomUUID();
    const actors = [0, 1].map(() => ({ id: randomUUID(), accountType:'FIRM', role: 'assistente' }));
    const ids = actors.map(() => randomUUID());
    const editorId = randomUUID();
    function session(user) {
      const app = express();
      app.use(express.json());
      const ensureAuthorized = async req => { req.auth = { user }; return true; };
      app.locals.ensureAuthorized = ensureAuthorized;
      app.use('/firm', createFirmPortalRouter({ ensureAuthorized, log: console }));
      return request(app);
    }
    const route = id => '/firm/onboardings/' + id;
    try {
      await db.onboarding.createMany({ data: actors.map(({ id }, i) => ({
        id: ids[i], origem: 'TRANSFERENCIA', status: 'RECEBIDO', cnpj: '11222333000181',
        razaoSocial: q, criadoPorId: id, proposta: { texto: 'privado-' + id },
      })) });
      for (const [i, actor] of actors.entries()) {
        const client = session(actor);
        const mine = ids[i], other = ids[1 - i];
        const before = await db.onboarding.findUnique({ where: { id: other } });
        const events = await db.onboardingEvento.findMany({ where: { onboardingId: other } });
        const list = await client.get('/firm/onboardings').query({ q, criadoPorId: actors[1 - i].id }).expect(200);
        expect(list.body.itens.map(item => item.id)).toEqual([mine]);
        const own = await client.get(route(mine)).expect(200);
        expect(own.body.onboarding.id).toBe(mine);
        const panel = await client.get(route(mine) + '/comercial').expect(200);
        for (const response of [list, own, panel]) {
          expect(response.text).not.toContain(other);
          expect(response.text).not.toContain(actors[1 - i].id);
        }
        const unknown = await client.get(route(randomUUID())).expect(404);
        const forbidden = await client.get(route(other)).expect(404);
        expect(forbidden.body).toEqual(unknown.body);
        await client.get(route(other) + '/comercial').expect(404);
        await client.get(route(other) + '/analises/' + randomUUID() + '/pdf').expect(403).expect(({ body }) => expect(body.error).toBe('forbidden_admin_or_contador_only'));
        await client.patch(route(other) + '/comercial').send({ proposta: { texto: 'cruzado' } }).expect(404);
        await client.post(route(other) + '/links').send({ diasValidade: 1 }).expect(404);
        await client.get('/firm/comercial/onboardings/' + other + '/acompanhamento').expect(403);
        expect(await db.onboarding.findUnique({ where: { id: other } })).toEqual(before);
        expect(await db.onboardingEvento.findMany({ where: { onboardingId: other } })).toEqual(events);
        const proposta = { texto: 'alterado-' + actor.id };
        await client.patch(route(mine) + '/comercial').send({ proposta }).expect(403);
        const editor = session({ id: editorId, role: 'contador', accountType:'FIRM' });
        await editor.patch(route(mine) + '/comercial').send({ proposta }).expect(200);
        const changed = await client.get(route(mine) + '/comercial').expect(200);
        expect(changed.body.proposta).toEqual(proposta);
        expect(changed.body.eventos).toHaveLength(1);
        expect((await db.onboarding.findUnique({ where: { id: mine } })).proposta).toEqual(proposta);
        expect(await db.onboardingEvento.findMany({ where: { onboardingId: mine } })).toEqual([
          expect.objectContaining({ tipo:'COMERCIAL_ATUALIZADO', atorId:editorId }),
        ]);
      }
      const portal = session({ ...actors[0], accountType: 'CLIENT' });
      await portal.get(route(ids[0])).expect(403);
      const manager = session({ ...actors[0], role:'contador' });
      const list = await manager.get('/firm/onboardings').query({ q }).expect(200);
      expect(list.body.itens.map(item => item.id).sort()).toEqual([...ids].sort());
    } finally {
      await db.onboardingEvento.deleteMany({ where: { onboardingId: { in: ids } } });
      await db.onboarding.deleteMany({ where: { id: { in: ids }, razaoSocial: q } });
    }
  }, 30000);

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

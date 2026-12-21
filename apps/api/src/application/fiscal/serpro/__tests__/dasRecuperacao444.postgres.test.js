// Real PostgreSQL reservations, dispatch markers and response cache. No HTTP/authentication
// or credentials leave this process. Guide/accounting persistence is covered by 44/442/443.
jest.mock('axios', () => ({ request: jest.fn(), isAxiosError: error => error?.isAxiosError === true }));
jest.mock('../SerproAuthService.js', () => ({ SerproAuthService: jest.fn(() => ({
  authenticate: jest.fn(async () => ({ accessToken: 'synthetic', jwtToken: 'synthetic' })),
  buildHttpsAgent: jest.fn(async () => null),
})) }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ baseUrl: 'https://invalid.test', timeoutMs: 10 })) }));

import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import axios from 'axios';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { autorizarChamada, autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { chaveResposta, lerResposta, guardarResposta } from '../SerproRespostaCache.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const databaseUrl = process.env.TEST_CICLO_PG_URL || process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const route = '/Emitir';
const response = () => ({ status: 200, data: { pdf: Buffer.from('%PDF-SYNTHETIC-' + randomUUID()).toString('base64'), numeroDocumento: randomUUID() }, headers: {} });
let connections = [];
function connection() {
  const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  connections.push(client); return client;
}
async function fixture(serviceId) {
  // Human fiscal identity is committed independently; concurrent connections remain real.
  // Immutable identity/audit rows are retained in this disposable database.
  const portal = await criarEmpresaFiscalDas(db);
  const cnpj = portal.cnpj;
  const circular = await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia:'2026-10',pgdasNumeroDeclaracao:'123'}});
  const referenciaDas={portalClientId:portal.id,competencia:circular.competencia,cnpj,numeroDeclaracao:circular.pgdasNumeroDeclaracao};
  const payload = { contribuinte: { numero: cnpj, tipo: 2 }, pedidoDados: {
    idSistema: 'PGDASD', idServico: serviceId, dados: JSON.stringify({ periodoApuracao: '202610' }),
  } };
  const human = fn => comContextoSerpro({ userId: portal.fixtureActor, origem: 'das444-synthetic', referenciaDas }, fn);
  return {
    dispatch: (reservation, client=db) => human(() => autorizarDespacho(reservation, client)),
    portal, payload, signature: chaveResposta(payload, route),
    post: options => human(() => new SerproHttpClient().post(route, payload, options)),
    reserve: (client = db, request = payload) => human(() => autorizarChamada({ payload: request, rota: route }, client)),
  };
}
const rows = (client, signature) => client.serproChamada.findMany({ where: { assinatura: signature }, orderBy: { createdAt: 'asc' } });

suite('DAS 4.4.4 real PostgreSQL16 — persistent uncertainty and cache boundaries', () => {
  beforeAll(async () => {
    const raw = databaseUrl;
    const url = new URL(raw);
    if (process.env.NODE_ENV !== 'test' || raw !== process.env.DATABASE_URL ||
        !['postgres:', 'postgresql:'].includes(url.protocol) ||
        !['127.0.0.1', 'localhost'].includes(url.hostname) ||
        !/^\/[a-zA-Z0-9_]+_governance_test$/.test(url.pathname) || url.search || url.hash) {
      throw Error('Explicit disposable loopback PostgreSQL URL required');
    }
    // Read only validation precedes all fixtures/writes. Never silently accept another database/version.
    const [actual] = await db.$queryRawUnsafe("SELECT current_database() AS name, current_setting('server_version_num') AS version");
    expect(actual.name).toBe(url.pathname.slice(1));
    expect(Number(actual.version)).toBeGreaterThanOrEqual(160000);
    expect(Number(actual.version)).toBeLessThan(170000);
  });
  beforeEach(() => { jest.restoreAllMocks(); axios.request.mockReset().mockResolvedValue(response()); });
  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(connections.map(client => client.$disconnect())); connections = [];
  });
  afterAll(async () => { await db.$disconnect(); });

  describe.each(['GERARDAS12', 'GERARDASCOBRANCA17'])('%s', serviceId => {
    test('HTTP timeout becomes incerta; disconnect/new PrismaClient and force cannot repeat signature', async () => {
      const { portal, payload, signature, post, reserve } = await fixture(serviceId);
      axios.request.mockRejectedValueOnce(Object.assign(Error('synthetic timeout'), { isAxiosError: true, code: 'ECONNABORTED' }));
      await expect(post()).rejects.toMatchObject({ code: 'SERPRO_TIMEOUT', retryable: true });
      const [before] = await rows(db, signature);
      expect(before).toMatchObject({ status: 'incerta', httpStatus: null, erroCodigo: 'SERPRO_TIMEOUT', portalClientId: portal.id });
      await db.$disconnect();
      const fresh = connection();
      expect((await rows(fresh, signature))[0]).toMatchObject({ id: before.id, status: 'incerta' });
      expect(await fresh.appSetting.findUnique({ where: { key: `serpro_dispatch:${before.id}` } })).not.toBeNull();
      await expect(comContextoSerpro({ forcar: true, userId: portal.fixtureActor, origem: 'das444-synthetic' }, () => reserve(fresh)))
        .rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO', status: 409 });
      const after = await rows(fresh, signature);
      expect(after.filter(row => row.status === 'incerta')).toHaveLength(1);
      expect(after.filter(row => row.status === 'recusada_cooldown')).toHaveLength(1);
      await expect(lerResposta(payload, route, fresh)).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      expect(axios.request).toHaveBeenCalledTimes(1);
    });

    test('HTTP accepted but cache write fails: reservation and dispatch survive without response or local document', async () => {
      const { portal, payload, signature, post, reserve } = await fixture(serviceId);
      const transact = db.$transaction.bind(db);
      const cacheFailure = jest.fn(async () => { throw Error('synthetic cache outage'); });
      // Pass through the real transaction/locks; inject failure only at its cache write.
      const fail = jest.spyOn(db, '$transaction').mockImplementation((work, options) =>
        transact(tx => work(new Proxy(tx, { get(target, key) {
          if (key === 'serproRespostaCache') return new Proxy(target[key], { get(delegate, method) {
            return method === 'upsert' ? cacheFailure : Reflect.get(delegate, method);
          } });
          return Reflect.get(target, key);
        } })), options));
      await expect(post()).rejects.toMatchObject({ code: 'SERPRO_REGISTRO_INDETERMINADO' });
      expect(cacheFailure).toHaveBeenCalledTimes(1);
      fail.mockRestore();
      const [reservation] = await rows(db, signature);
      expect(reservation).toMatchObject({ status: 'reservada', httpStatus: null });
      await db.$disconnect();
      const fresh = connection();
      expect((await rows(fresh, signature))[0].id).toBe(reservation.id);
      expect(await fresh.appSetting.findUnique({ where: { key: `serpro_dispatch:${reservation.id}` } })).not.toBeNull();
      await expect(lerResposta(payload, route, fresh)).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      expect(await fresh.guide.count({ where: { portalClientId: portal.id } })).toBe(0);
      await expect(reserve(fresh)).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      expect(axios.request).toHaveBeenCalledTimes(1);
    });

    test('ledger outage after HTTP/cache requires documentary callback before reconciling the same reservation', async () => {
      const { portal, payload, signature, post, reserve } = await fixture(serviceId);
      const accepted = response(); axios.request.mockResolvedValueOnce(accepted);
      // Transporte real; callback documental é uma borda simulada nesta suíte. Custódia real tem prova lote17.
      const validarDocumento = jest.fn(async document => document);
      const fail = jest.spyOn(db.serproChamada, 'updateMany').mockRejectedValueOnce(Error('synthetic ledger outage'));
      await expect(post({ validarDocumento })).rejects.toMatchObject({ code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
      fail.mockRestore();
      const [reservation] = await rows(db, signature);
      expect(reservation.status).toBe('reservada');
      await db.$disconnect();
      const fresh = connection();
      expect(await lerResposta(payload, route, fresh)).toEqual(accepted.data);
      await expect(post({ raw: true })).rejects.toMatchObject({ code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA' });
      expect(await rows(fresh, signature)).toEqual([reservation]);
      expect(await fresh.guide.count({ where: { portalClientId: portal.id } })).toBe(0);
      const recusa = jest.fn(async () => { throw Object.assign(Error('documento não comprovado'), { code: 'SN_DAS_CUSTODIA_PENDENTE' }); });
      await expect(comContextoSerpro({ atualizar: true }, () => post({ validarDocumento: recusa })))
        .rejects.toMatchObject({ code: 'SN_DAS_CUSTODIA_PENDENTE' });
      expect((await fresh.serproRespostaCache.findUnique({ where: { chave: signature } })).resposta).toEqual({ tipo: 'ALTAN_DAS_CACHE_V1', reservaId: reservation.id, resposta: accepted.data });
      expect((await rows(fresh, signature)).find(row => row.id === reservation.id).status).toBe('reservada');
      const recuperar = jest.fn(async document => document);
      expect(await post({ validarDocumento: recuperar })).toEqual(accepted.data);
      expect(recuperar).toHaveBeenCalledWith(accepted.data, { reservaId: reservation.id, payload, rota: route });
      expect(await rows(fresh, signature)).toEqual([expect.objectContaining({ id: reservation.id, status: 'ok', httpStatus: 200 })]);
      expect(axios.request).toHaveBeenCalledTimes(1);
    });

    test('incerta preserves cached evidence after expiration and requires documentary validation without HTTP', async () => {
      const { payload, signature, post, reserve, dispatch } = await fixture(serviceId);
      const reservation = await reserve();
      await dispatch(reservation);
      await concluirChamada(reservation, { erroCodigo: 'SERPRO_TIMEOUT' });
      const accepted = response();
      await guardarResposta(payload, route, accepted, db, { reservaId: reservation.id });
      const before = await rows(db, signature);
      await expect(post()).rejects.toMatchObject({ code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA' });
      expect(await rows(db, signature)).toEqual(before);
      await db.serproRespostaCache.update({ where: { chave: signature }, data: { expiraEm: new Date(Date.now() - 1000) } });
      expect(await lerResposta(payload, route)).toEqual(accepted.data);
      await expect(post()).rejects.toMatchObject({ code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA' });
      expect((await rows(db, signature)).find(row => row.id === reservation.id).status).toBe('incerta');
      const validarDocumento = jest.fn(async document => document);
      expect(await post({ validarDocumento })).toEqual(accepted.data);
      expect(validarDocumento).toHaveBeenCalledWith(accepted.data, { reservaId: reservation.id, payload, rota: route });
      expect(await rows(db, signature)).toEqual([expect.objectContaining({ id: reservation.id, status: 'ok', httpStatus: 200 })]);
      expect(axios.request).not.toHaveBeenCalled();
    });
    test('two connections contend for canonical signature; another company has separate reservation and cache', async () => {
      const a = await fixture(serviceId), b = await fixture(serviceId), other = connection();
      const reordered = { pedidoDados: { dados: { periodoApuracao: '202610' }, idServico: serviceId, idSistema: 'PGDASD' }, contribuinte: { tipo: 2, numero: a.portal.cnpj } };
      expect(chaveResposta(reordered, route)).toBe(a.signature);
      const results = await Promise.allSettled([a.reserve(), a.reserve(other, reordered)]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find(result => result.status === 'rejected').reason).toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      const winner = results.find(result => result.status === 'fulfilled').value;
      // Diagnostic observer only: execute the real transaction unchanged and rethrow its error.
      const observers = [db, other].map((client, connectionIndex) => {
        const transaction = client.$transaction.bind(client);
        return jest.spyOn(client, '$transaction').mockImplementation(async (...args) => {
          try { return await transaction(...args); }
          catch (error) {
            process.stderr.write('QA45_DISPATCH_RAW ' + JSON.stringify({ serviceId, connectionIndex,
              code: error.code, meta: error.meta, message: error.message }) + '\n');
            throw error;
          }
        });
      });
      let dispatches;
      try { dispatches = await Promise.allSettled([a.dispatch(winner), a.dispatch(winner, other)]); }
      finally { observers.forEach(observer => observer.mockRestore()); }
      expect(dispatches.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(dispatches.find(result => result.status === 'rejected').reason).toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      await concluirChamada(winner, { erroCodigo: 'SERPRO_TIMEOUT' });
      const second = await b.reserve(other);
      const accepted = response(); await guardarResposta(a.payload, route, accepted, db, { reservaId: winner.id });
      expect(await lerResposta(a.payload, route, other)).toEqual(accepted.data);
      await expect(lerResposta(b.payload, route, other)).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      expect((await rows(other, a.signature)).filter(row => row.status === 'incerta')).toHaveLength(1);
      expect(await rows(other, b.signature)).toEqual([expect.objectContaining({ id: second.id, portalClientId: b.portal.id, status: 'reservada' })]);
      expect(axios.request).not.toHaveBeenCalled();
    });
  });
});

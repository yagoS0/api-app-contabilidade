import request from 'supertest';
import express from 'express';
import { randomUUID, createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { createFirmPortalRouter } from '../../../routes/firm/index.js';
import { prisma as db } from '../../../infrastructure/db/prisma.js';
import { criarEmpresaFiscalDas } from '../../../test-support/dasFiscalFixture.js';
import { assertDisposablePostgres, assertRotinasPostgresDestination } from '../../../test-support/disposablePostgresGuard.js';

const mockConsulta = jest.fn();
const mockUpload = jest.fn(async ({ key }) => ({ key }));
jest.mock('../../fiscal/serpro/SerproPagtoWebService.js', () => ({
  confirmarPagamento: input => mockConsulta(input),
}));
jest.mock('../../guides/GuideStorageService.js', () => ({
  GuideStorageService: class { static create() { return { upload: input => mockUpload(input) }; } },
}));

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const competencia = '2026-10';
const bytes = () => Buffer.from('%PDF-1.4 QA90 ' + randomUUID());
const hash = pdf => createHash('sha256').update(pdf).digest('hex');
const paid = () => ({
  pago: true, comprovantePdfBuffer: bytes(),
  comprovante: { dataArrecadacao: '12/11/2026', total: 100, confiavel: true },
});
const one = row => ({ id: row.id });
let peer;
const current = g => peer.guide.findUnique({ where: one(g) });

async function check(client) {
  const raw = process.env.DATABASE_URL;
  const url = new URL(raw);
  if (url.port === '54661') assertRotinasPostgresDestination({ raw });
  else if (process.env.NODE_ENV !== 'test' || url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' || url.port !== '55490' || url.username !== 'usability_test' ||
      url.pathname !== '/altan_piloto_governance_test' || url.search || url.hash) {
    throw new Error('PostgreSQL descartável do piloto obrigatório');
  }
  const [actual] = await client.$queryRaw`SELECT pg_backend_pid() AS pid, current_database() AS name,
    current_user AS username, host(inet_server_addr()) AS address, inet_server_port() AS port,
    current_setting('server_version_num') AS "versionNumber"`;
  assertDisposablePostgres({ raw, actual });
  expect(actual.versionNumber).toMatch(/^16\d{4}$/);
  if (actual.address === '127.0.0.1') expect(actual.port).toBe(Number(url.port));
  return actual.pid;
}

function client(userId) {
  const app = express();
  app.use(express.json());
  const ensureAuthorized = async (req, res) => {
    const user = await db.user.findUnique({ where: { id: userId } });
    if (user?.status !== 'active') { res.sendStatus(403); return false; }
    req.auth = { user };
    return true;
  };
  app.locals.ensureAuthorized = ensureAuthorized;
  const log = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  app.use('/firm', createFirmPortalRouter({ ensureAuthorized, log }));
  return request(app);
}

function confirmarManual(empresa, g, body = { updatedAt: g.updatedAt, hash: g.hash }) {
  return client(empresa.fixtureActor).post('/firm/guides/' + g.id + '/confirm-payment').send(body);
}

function consultar(empresa) {
  return client(empresa.fixtureActor).post('/firm/companies/' + empresa.id + '/serpro/payment-confirmation').send({ competencia });
}

async function guia(empresa, tipo = 'INSS') {
  const pdfBytes = bytes();
  return db.guide.create({ data: {
    id: randomUUID(), portalClientId: empresa.id, cnpj: empresa.cnpj, tipo, competencia,
    status: 'PROCESSED', source: 'SERPRO', paymentStatus: 'OPEN', valor: 100, hash: hash(pdfBytes),
    sourceFileId: (tipo === 'OUTRA' ? 'serpro:dctfweb:lp:' : 'serpro:inss:') + randomUUID(),
    pdfBytes, vencimento: new Date('2026-11-20'), extracted: { numeroDocumento: randomUUID() },
  } });
}

suite('AE82-03 · PAGTOWEB por empresa com duas conexões', () => {
  beforeAll(async () => {
    peer = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    const [primaryPid, peerPid] = await Promise.all([check(db), check(peer)]);
    expect(primaryPid).not.toBe(peerPid);
  });
  beforeEach(() => {
    mockConsulta.mockReset().mockImplementation(async () => paid());
    mockUpload.mockClear();
  });
  afterAll(async () => { await Promise.all([peer?.$disconnect(), db.$disconnect()]); });

  test('revogação do contador após consulta INSS impede confirmação, arquivo e exposição', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa);
    mockConsulta.mockImplementationOnce(async () => {
      await peer.user.update({ where: { id: empresa.fixtureActor }, data: { role: 'assistente' } });
      return paid();
    });
    const res = await consultar(empresa);
    expect(mockConsulta).toHaveBeenCalledTimes(1);
    expect({ http: res.status, pagamento: (await current(g)).paymentStatus, uploads: mockUpload.mock.calls.length })
      .toEqual({ http: 403, pagamento: 'OPEN', uploads: 0 });
    expect(res.text).not.toContain(g.id);
    expect(await current(g)).toEqual(g);
  });

  test('reemissão de DARF LP no mesmo ID não herda comprovante nem pagamento', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa, 'OUTRA');
    let substituta;
    mockConsulta.mockImplementationOnce(async () => {
      const pdfBytes = bytes();
      substituta = await peer.guide.update({ where: one(g), data: {
        pdfBytes, hash: hash(pdfBytes), extracted: { numeroDocumento: randomUUID() },
      } });
      return paid();
    });
    const res = await consultar(empresa);
    expect(mockConsulta).toHaveBeenCalledWith(expect.objectContaining({ numeroDocumento: g.extracted.numeroDocumento }));
    expect({ http: res.status, pagamento: (await current(g)).paymentStatus, uploads: mockUpload.mock.calls.length })
      .toEqual({ http: 409, pagamento: 'OPEN', uploads: 0 });
    expect(await current(g)).toEqual(substituta);
  });

  test('exclusão durante a consulta impede gravação e exige reconferência', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa);
    mockConsulta.mockImplementationOnce(async () => {
      await peer.guide.delete({ where: one(g) });
      return paid();
    });
    const res = await consultar(empresa);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/guia.*alterada|guia.*atualizada/i);
    expect(await current(g)).toBeNull();
    expect(mockUpload).not.toHaveBeenCalled();
  });

  test('duas confirmações do mesmo documento disputam uma gravação e repetição preserva o histórico', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa);
    const outra = await guia(await criarEmpresaFiscalDas(db));
    let liberar;
    const ambas = new Promise(resolve => { liberar = resolve; });
    mockConsulta.mockImplementation(async () => {
      if (mockConsulta.mock.calls.length === 2) liberar();
      await ambas;
      return paid();
    });
    const respostas = await Promise.all([consultar(empresa), consultar(empresa)]);
    expect(respostas.map(res => res.status).sort()).toEqual([200, 409]);
    const quitada = await current(g);
    expect(quitada).toMatchObject({
      paymentStatus: 'PAID', paymentStatusSource: 'SERPRO', comprovantePdfFileId: expect.any(String),
      paymentConfirmedAt: new Date('2026-11-12'), extracted: { numeroDocumento: g.extracted.numeroDocumento },
    });
    await consultar(empresa).expect(200);
    expect(mockConsulta).toHaveBeenCalledTimes(2);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(await current(g)).toEqual(quitada);
    expect(await current(outra)).toEqual(outra);
  }, 15000);

  test('travas protegem papel, empresa e guia até a gravação do comprovante', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa);
    const locks = [];
    mockUpload.mockImplementationOnce(async ({ key }) => {
      // NOWAIT em outra sessão verifica as travas sem depender de atrasos artificiais.
      for (const tentativa of [
        () => peer.$queryRaw`SELECT id FROM "User" WHERE id = ${empresa.fixtureActor} FOR UPDATE NOWAIT`,
        () => peer.$queryRaw`SELECT id FROM "PortalClient" WHERE id = ${empresa.id} FOR UPDATE NOWAIT`,
        () => peer.$queryRaw`SELECT id FROM "Guide" WHERE id = ${g.id} FOR UPDATE NOWAIT`,
      ]) {
        try { await tentativa(); locks.push('livre'); }
        catch (err) { locks.push(err.meta?.code); }
      }
      return { key };
    });
    await consultar(empresa).expect(200);
    expect(locks).toEqual(['55P03', '55P03', '55P03']);
    expect((await current(g)).paymentStatus).toBe('PAID');
  });

  test('falha depois da escrita e antes do commit desfaz o pagamento e permite nova consulta', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa);
    const original = db.$transaction.bind(db);
    let abortou = false;
    // Injeta uma exceção dentro da transação real, após confirmar o estado não publicado.
    const spy = jest.spyOn(db, '$transaction').mockImplementation((work, options) => {
      if (typeof work !== 'function') return original(work, options);
      return original(async tx => {
        const result = await work(tx);
        const dentro = await tx.guide.findUnique({ where: one(g) });
        if (dentro?.paymentStatus === 'PAID') {
          abortou = true;
          throw new Error('Falha sintética antes do commit');
        }
        return result;
      }, options);
    });
    let res;
    try { res = await consultar(empresa); } finally { spy.mockRestore(); }
    expect(abortou).toBe(true);
    expect(res.body.result.errors).toBe(1);
    expect(await current(g)).toEqual(g);
    await consultar(empresa).expect(200);
    expect((await current(g)).paymentStatus).toBe('PAID');
    expect(mockConsulta).toHaveBeenCalledTimes(2);
  });

  test('manual recusa versão ausente, antiga ou hash divergente antes de consultar e preserva pagamento já lançado', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa);
    for (const body of [{}, { hash: g.hash, updatedAt: new Date(+g.updatedAt - 1) },
      { hash: hash(bytes()), updatedAt: g.updatedAt }]) {
      const res = await confirmarManual(empresa, g, body).expect(409);
      expect(res.body.error).toBe('GUIA_ALTERADA');
      expect(res.body.message).toMatch(/confira|conferência/i);
    }
    expect(mockConsulta).not.toHaveBeenCalled();
    expect(await current(g)).toEqual(g);
    await confirmarManual(empresa, g).expect(200);
    const registrada = await current(g);
    expect(registrada).toMatchObject({ paymentStatus: 'PAID', paymentStatusSource: 'MANUAL',
      paymentConfirmedByUserId: empresa.fixtureActor, paymentConfirmedAt: new Date('2026-11-12') });
    await confirmarManual(empresa, registrada).expect(200);
    expect(await current(g)).toEqual(registrada);
    expect(mockConsulta).toHaveBeenCalledTimes(1);
  });

  test('manual sem comprovante rejeita reemissão durante consulta mesmo com o mesmo updatedAt', async () => {
    const empresa = await criarEmpresaFiscalDas(db);
    const g = await guia(empresa, 'OUTRA');
    let substituta;
    mockConsulta.mockImplementationOnce(async () => {
      const pdfBytes = bytes();
      substituta = await peer.guide.update({ where: one(g), data: {
        pdfBytes, hash: hash(pdfBytes), updatedAt: g.updatedAt, extracted: { numeroDocumento: randomUUID() },
      } });
      return { pago: false };
    });
    await confirmarManual(empresa, g).expect(409);
    expect(mockConsulta).toHaveBeenCalledTimes(1);
    expect(await current(g)).toEqual(substituta);
  });
});

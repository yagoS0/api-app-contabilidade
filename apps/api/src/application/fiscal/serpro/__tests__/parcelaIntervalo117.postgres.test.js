import { PrismaClient } from '@prisma/client';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { assertDisposablePostgres, assertRotinasPostgresDestination } from '../../../../test-support/disposablePostgresGuard.js';
import { confirmarPagamentoParcela, confirmarPagamentosParcelasEmLote } from '../SerproParcelaPagamentoService.js';

const mockConsulta = jest.fn();
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: async () => ({ certificate: { document: '11111111000191' } }) }));
jest.mock('../SerproParcelamentoService.js', () => ({
  SerproParcelamentoService: class { consultarPagamentoParcela(input) { return mockConsulta(input); } },
}));

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
let peer;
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


const competencia = '2026-09';
async function preparar() {
  const { id: portalClientId } = await criarEmpresaFiscalDas(db);
  const acordo = await db.parcelamento.create({ data: {
    portalClientId, kind: 'SIMPLES', label: 'Sintético 117', tipo: 'PARCSN', numeroParcelamento: '123',
  } });
  const p = await db.parcela.create({ data: {
    portalClientId, parcelamentoId: acordo.id, competencia, numeroParcela: 3, anoMesParcela: '202609',
    valorPrevisto: 100, pagamentoStatus: 'NAO_LOCALIZADO', pagamentoEvidencia: { anterior: true },
  } });
  return { portalClientId, parcelaId: p.id, competencia, force: true };
}
const ler = ({ parcelaId }) => peer.parcela.findUniqueOrThrow({ where: { id: parcelaId } });
const divergencia = { raw: { status: 200, dados: { numeroParcelamento: 123, paDasGerado: 202609, numeroParcela: 4 } } };

suite('PG112 · intervalo de consulta das parcelas', () => {
  beforeAll(async () => {
    peer = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    const [pid, segundo] = await Promise.all([check(db), check(peer)]);
    expect(pid).not.toBe(segundo);
  });
  beforeEach(() => { mockConsulta.mockReset().mockResolvedValue(divergencia); });
  afterAll(async () => { await Promise.all([peer?.$disconnect(), db.$disconnect()]); });

  test('reserva observável durante o despacho e divergência repetida sem custo nem exposição entre empresas', async () => {
    const input = await preparar();
    const outra = await preparar();
    const antes = await ler(outra);
    let reserva;
    mockConsulta.mockImplementationOnce(async () => {
      reserva = await ler(input);
      expect(await confirmarPagamentoParcela(input)).toMatchObject({ ok: false, resultadoAnterior: 'INCONCLUSIVO' });
      return divergencia;
    });
    expect(await confirmarPagamentoParcela(input)).toMatchObject({ status: 'DIVERGENTE' });
    const lote = await confirmarPagamentosParcelasEmLote({ portalClientIds: [input.portalClientId], competencia });
    expect(lote).toMatchObject({ total: 1, consultas: 0, results: [{ parcelaId: input.parcelaId,
      status: 'intervalo_minimo', resultadoAnterior: 'DIVERGENTE', motivo: 'PARCELA_DIVERGENTE',
      consultadoEm: reserva.pagamentoConsultadoEm.toISOString() }] });
    expect(await ler(input)).toMatchObject({ pagamentoStatus: 'NAO_LOCALIZADO', pagamentoEvidencia: { anterior: true },
      pagamentoErro: 'PARCELA_DIVERGENTE', pagamentoConsultadoEm: reserva.pagamentoConsultadoEm });
    expect(await ler(outra)).toEqual(antes);
    expect(mockConsulta).toHaveBeenCalledTimes(1);
  });

  test('baixa concorrente em outra conexão impede diagnóstico tardio', async () => {
    const input = await preparar();
    mockConsulta.mockImplementationOnce(async () => {
      await peer.parcela.update({ where: { id: input.parcelaId }, data: {
        origemBaixa: 'DEBITO_AUTOMATICO', baixadaEm: new Date(),
      } });
      return divergencia;
    });
    await expect(confirmarPagamentoParcela(input)).rejects.toMatchObject({ status: 409 });
    expect(await ler(input)).toMatchObject({ origemBaixa: 'DEBITO_AUTOMATICO', pagamentoErro: 'CONSULTA_PENDENTE',
      pagamentoStatus: 'NAO_LOCALIZADO', pagamentoEvidencia: { anterior: true } });
    expect(await confirmarPagamentoParcela(input)).toMatchObject({ skipped: 'already_paid' });
    expect(mockConsulta).toHaveBeenCalledTimes(1);
  });
  test('rollback após a reserva preserva prova e impede repetição manual', async () => {
    const input = await preparar();
    const assertActive = async tx => {
      if (!tx || !mockConsulta.mock.calls.length) return;
      await tx.parcela.update({ where: { id: input.parcelaId }, data: { pagamentoErro: 'NAO_DEVE_PERSISTIR' } });
      throw Object.assign(new Error('revogada'), { status: 403 });
    };
    await expect(confirmarPagamentoParcela({ ...input, assertActive })).rejects.toMatchObject({ status: 403 });
    expect(await ler(input)).toMatchObject({ pagamentoStatus: 'NAO_LOCALIZADO', pagamentoEvidencia: { anterior: true },
      pagamentoErro: 'CONSULTA_PENDENTE', pagamentoConsultadoEm: expect.any(Date) });
    expect(await confirmarPagamentoParcela(input)).toMatchObject({ ok: false, resultadoAnterior: 'INCONCLUSIVO' });
    expect(mockConsulta).toHaveBeenCalledTimes(1);
  });
});

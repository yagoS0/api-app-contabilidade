import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { assertDisposablePostgres } from '../../../../../test-support/disposablePostgresGuard.js';
import { criarConfirmacaoOpcao } from '../../../application/confirmarOpcaoApuracaoCompetencia.js';
import { transacionarOpcao, lerConsultaOpcao } from '../opcaoApuracaoCompetencia.js';
import { chaveCoordenacaoFs12 } from '../coordenacaoFs12.js';
let mockDb, mockAntesTransacao, mockLease, mockReservaAdquirida = false;
jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: new Proxy({}, { get(_target, key) {
  if (key === '$transaction') return async (f, options) => { if (mockReservaAdquirida) await mockAntesTransacao?.(); return mockDb.$transaction(f, options); };
  const value = mockDb[key]; return typeof value === 'function' ? value.bind(mockDb) : value;
} }) }));
jest.mock('../../../../../application/guides/GuideLockService.js', () => ({ acquireGuideLease: jest.fn(async () => { mockReservaAdquirida = true; return mockLease; }) }));
jest.mock('../../../../../application/notas/apuracao/v2/RecuperacaoCalculo.js', () => ({
  ...jest.requireActual('../../../../../application/notas/apuracao/v2/RecuperacaoCalculo.js'),
  contextoOrigemCalculo: jest.fn(async () => ({ versao: 1, hash: 'origem-sintetica', contribuinteCnpj: '12345678000199', regimeApuracao: 'COMPETENCIA' })),
}));
import { salvarFechamento } from '../../../../../application/notas/apuracao/v2/FechamentoService.js';
import { criarVinculoCalculo } from '../../../../../application/notas/apuracao/v2/CalculoConfirmado.js';
const raw = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const suite = raw ? describe : describe.skip;
suite('opção por competência: persistência e concorrência reais, sem transporte fiscal', () => {
  let db;
  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: raw } } });
    mockDb = db;
    const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username, host(inet_server_addr()) AS address, inet_server_port() AS port, current_setting('server_version_num') AS "versionNumber"`;
    assertDisposablePostgres({ raw, actual });
  });
  afterAll(async () => db?.$disconnect());
  test.each([false, true])('confirmação legada suspensa, lease perdida e opção alterada=%s não muda snapshot', async alterar => {
    const id = randomUUID(), userId = randomUUID(), competencia = '2026-10';
    const scope = { portalClientId: id, competencia };
    const opcao = { ...scope, autorId: userId, valor: 'COMPETENCIA', confirmado: true, referencia: 'Documento sintético', motivo: 'Conferência sintética', revisaoEsperada: 0, chaveIdempotencia: randomUUID() };
    await db.portalClient.create({ data: { id, razao: 'SYNTHETIC CONSUMER', cnpj: id } });
    await db.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: 'not-a-login', role: 'admin', status: 'active', accountType: 'FIRM' } });
    const confirmar = criarConfirmacaoOpcao({ transacionar: transacionarOpcao(db, (_e, f) => f({ assertActive() {} })), hash: JSON.stringify, agora: () => new Date().toISOString() });
    // Suspender a confirmação reservada, não a leitura documental preparatória.
    mockReservaAdquirida = false;
    let soltar, avisar, ativa = true;
    const chegou = new Promise(r => { avisar = r; }), barreira = new Promise(r => { soltar = r; });
    mockLease = { assertActive: () => { if (!ativa) throw Object.assign(new Error('Reserva perdida'), { code: 'LEASE_LOST' }); }, release: jest.fn() };
    try {
      await confirmar(opcao);
      const formulario = { atividades: [], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };
      const vinculo = criarVinculoCalculo({ ...scope, formulario, receitasBrutasAnteriores: [], folhasSalario: [], contribuinteCnpj: '12345678000199', contratanteCnpj: '11111111000191',
        contextoOrigem: { versao: 1, hash: 'origem-sintetica', contribuinteCnpj: '12345678000199', regimeApuracao: 'COMPETENCIA' } });
      const snapshot = await db.apuracaoSnapshot.create({ data: { ...scope, estado: 'calculada', rbt12: 0, receitaPorTipo: {}, atividadesEscolhidas: [], folhaMensal12: [], idempotencyKey: vinculo.calculoId, simulacaoSerpro: { _portalCalculo: vinculo } } });
      mockAntesTransacao = async () => { mockAntesTransacao = null; avisar(); await barreira; };
      const salvar = salvarFechamento({ ...scope, ...formulario, userId, calculoId: vinculo.calculoId });
      const resultado = salvar.then(value => ({ value }), error => ({ error }));
      await chegou; expect(mockReservaAdquirida).toBe(true); ativa = false;
      if (alterar) await confirmar({ ...opcao, valor: 'CAIXA', revisaoEsperada: 1, chaveIdempotencia: randomUUID() });
      soltar();
      expect((await resultado).error.code).toBe(alterar ? 'REGIME_APURACAO_NAO_SUPORTADO' : 'LEASE_LOST');
      expect(await db.apuracaoSnapshot.findUnique({ where: { id: snapshot.id } })).toEqual(snapshot);
      expect(await db.apuracaoConfigMemory.findUnique({ where: { portalClientId: id } })).toBeNull();
    } finally {
      soltar(); mockAntesTransacao = null; mockReservaAdquirida = false;
      await db.apuracaoSnapshot.deleteMany({ where: scope });
      await db.appSetting.deleteMany({ where: { OR: [{ key: { startsWith: `opcao_apuracao:${id}:` } }, { key: chaveCoordenacaoFs12(scope) }] } });
      await db.portalClient.delete({ where: { id } }); await db.user.delete({ where: { id: userId } });
    }
  });
  test('CAS concorrente preserva uma revisão, replay e isolamento, sem mudar CadastroFiscal', async () => {
    const id = randomUUID(), userId = randomUUID();
    const e = { portalClientId: id, competencia: '2026-11', autorId: userId, valor: 'COMPETENCIA', confirmado: true,
      referencia: 'Documento sintético', motivo: 'Conferência sintética', revisaoEsperada: 0, chaveIdempotencia: randomUUID() };
    await db.portalClient.create({ data: { id, razao: 'SYNTHETIC OPTION', cnpj: id } });
    await db.user.create({ data: { id: userId, email: `${userId}@example.test`, name: 'SYNTHETIC', passwordHash: 'not-a-login', role: 'admin', status: 'active', accountType: 'FIRM' } });
    await db.cadastroFiscal.create({ data: { portalClientId: id, regime: 'SIMPLES_NACIONAL', regimeApuracao: 'CAIXA', cnaePrincipal: '6201501' } });
    const baseline = await db.cadastroFiscal.findUnique({ where: { portalClientId: id } });
    // Isola a atomicidade do adapter: a disputa é serializada pela coordenação PostgreSQL real.
    const confirmar = criarConfirmacaoOpcao({ transacionar: transacionarOpcao(db, (_e, f) => f({ assertActive() {} })), hash: JSON.stringify, agora: () => new Date().toISOString() });
    try {
      const resultados = await Promise.allSettled([confirmar(e), confirmar({ ...e, chaveIdempotencia: randomUUID(), valor: 'CAIXA' })]);
      expect(resultados.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(resultados.find(r => r.status === 'rejected').reason.code).toBe('OPCAO_REVISAO_CONFLITO');
      const atual = (await lerConsultaOpcao(db, { portalClientId: id, competencia: e.competencia })).atual;
      expect(await confirmar({ ...e, valor: atual.valor, chaveIdempotencia: atual.chaveIdempotencia })).toMatchObject({ replay: true, revisao: 1 });
      expect((await lerConsultaOpcao(db, { portalClientId: id, competencia: '2026-12' })).atual).toBeNull();
      expect(await db.cadastroFiscal.findUnique({ where: { portalClientId: id } })).toEqual(baseline);
      expect(await db.appSetting.count({ where: { key: { startsWith: `opcao_apuracao:${id}:2026-11:revisao:` } } })).toBe(1);
      const erroNoPedido = { $transaction: (f, options) => db.$transaction(tx => f(new Proxy(tx, { get(target, name) {
        if (name === 'appSetting') return { ...target.appSetting, create: args => {
          if (args.data.key.includes(':pedido:')) throw Error('FALHA_SINTETICA_ENTRE_INSERTS');
          return target.appSetting.create(args);
        } };
        const value = target[name]; return typeof value === 'function' ? value.bind(target) : value;
      } })), options) };
      const falhar = criarConfirmacaoOpcao({ transacionar: transacionarOpcao(erroNoPedido, (_e, f) => f({ assertActive() {} })), hash: JSON.stringify, agora: () => new Date().toISOString() });
      const tentativa = { ...e, revisaoEsperada: 1, chaveIdempotencia: randomUUID() };
      await expect(falhar(tentativa)).rejects.toThrow('FALHA_SINTETICA_ENTRE_INSERTS');
      expect((await lerConsultaOpcao(db, { portalClientId: id, competencia: e.competencia })).atual).toEqual(atual);
      expect(await db.appSetting.count({ where: { key: { startsWith: `opcao_apuracao:${id}:2026-11:revisao:` } } })).toBe(1);
      expect(await db.appSetting.findUnique({ where: { key: `opcao_apuracao:${id}:2026-11:pedido:${tentativa.chaveIdempotencia}` } })).toBeNull();
      await db.user.update({ where: { id: userId }, data: { status: 'inactive' } });
      await expect(confirmar({ ...e, revisaoEsperada: 1, chaveIdempotencia: randomUUID() })).rejects.toMatchObject({ code: 'OPCAO_ACESSO_NEGADO' });
    } finally {
      await db.appSetting.deleteMany({ where: { OR: [{ key: { startsWith: `opcao_apuracao:${id}:` } }, { key: chaveCoordenacaoFs12(e) }] } });
      await db.cadastroFiscal.deleteMany({ where: { portalClientId: id } });
      await db.portalClient.delete({ where: { id } });
      await db.user.delete({ where: { id: userId } });
    }
  });
});

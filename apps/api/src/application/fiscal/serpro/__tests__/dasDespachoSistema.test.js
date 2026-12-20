import { autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { contextoInclusaoDasMensal } from '../../../../composition/grupoEstabelecimentosPgdas.js';
jest.mock('../../../../composition/grupoEstabelecimentosPgdas.js', () => ({ contextoInclusaoDasMensal: jest.fn() }));
jest.mock('../../automacaoCicloFiscalContext.js', () => ({
  execucaoDasAutomaticaAtual: () => ({ key: 'fiscal_schedule:das:test', owner: 'owner' }),
  conferirContextoCicloFiscal: async () => {}, conferirTentativaAutomaticaDespacho: async () => {},
  tentativaAutomaticaSemDespacho: () => true, marcarDespachoTentativaAutomatica: () => {},
}));
jest.mock('../CompanySerproPolicy.js', () => ({ conferirPoliticaSerpro: async () => {}, bloquearPoliticaEmpresa: async () => {} }));
jest.mock('../ConsultaPagamentoAutomaticaService.js', () => ({ conferirModoConsultaDespacho: async () => {} }));
jest.mock('../../AutomacaoCicloFiscalService.js', () => ({
  bloquearCicloFiscal: async () => {}, AutomacaoCicloFiscalError: class extends Error {},
}));
jest.mock('../../../../modules/fiscal/publicComandosFs12.js', () => ({
  identidadeComandoFs12Atual: () => null, revalidarFs12NaTx: async () => {},
}));
const authorization = { id: 'reservation', inicio: Date.now() };
const sqlRefusal = () => Object.assign(new Error('SQL recusou'), { code: 'P2010', meta: { code: 'P0001', message: 'ERROR: SN_DAS_ROTINA_NAO_AUTORIZADA' } });
function database({ concurrentDispatch = false, service = 'GERARDAS12' } = {}) {
  let row = { id: authorization.id, status: 'reservada', portalClientId: 'company', competencia: '2026-10', idSistema: 'PGDASD', idServico: service };
  let marker = null, transactions = 0;
  const trace = [], isolation = [];
  const db = {
    $queryRaw: async () => [{ locked: 1 }],
    serproChamada: {
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }) => {
        if (where.id !== row.id || where.status !== row.status) return { count: 0 };
        row = { ...row, ...data }; trace.push(data.status); return { count: 1 };
      },
    },
    appSetting: { findUnique: async () => marker, create: async ({ data }) => { marker = data; } },
    $transaction: async (fn, options) => {
      transactions++; isolation.push(options.isolationLevel);
      if (transactions === 2 && concurrentDispatch) marker = { key: 'serpro_dispatch:reservation' };
      const before = { ...row }, beforeMarker = marker;
      try { const result = await fn(db); trace.push('commit'); return result; }
      catch (error) { row = before; marker = beforeMarker; trace.push('rollback'); throw error; }
    },
  };
  return { db, trace, isolation, current: () => row, marker: () => marker };
}
beforeEach(() => contextoInclusaoDasMensal.mockReset().mockResolvedValue({}));
test('revogação conhecida antes do despacho registra recusa, sem marcador', async () => {
  const fixture = database();
  contextoInclusaoDasMensal.mockRejectedValue(Object.assign(new Error('revogada'), { code: 'AUTOMACAO_DAS_CONTEXTO_INVALIDO' }));
  await expect(autorizarDespacho(authorization, fixture.db)).rejects.toMatchObject({ code: 'AUTOMACAO_DAS_CONTEXTO_INVALIDO' });
  expect(fixture.current().status).toBe('abortada_politica'); expect(fixture.marker()).toBeNull();
});
test('P0001 reconhecido da porta pré-despacho só registra recusa após rollback', async () => {
  const fixture = database(); contextoInclusaoDasMensal.mockRejectedValue(sqlRefusal());
  await expect(autorizarDespacho(authorization, fixture.db)).rejects.toMatchObject({ code: 'AUTOMACAO_DAS_CONTEXTO_INVALIDO', recusaAntesDespacho: true });
  expect(fixture.trace).toEqual(['rollback', 'abortada_politica', 'commit']); expect(fixture.marker()).toBeNull();
});
test('marcador concorrente impede sobrescrever reserva após rollback', async () => {
  const fixture = database({ concurrentDispatch: true }); contextoInclusaoDasMensal.mockRejectedValue(sqlRefusal());
  await expect(autorizarDespacho(authorization, fixture.db)).rejects.toMatchObject({ code: 'SERPRO_REGISTRO_INDETERMINADO' });
  expect(fixture.current().status).toBe('reservada'); expect(fixture.marker()).not.toBeNull();
});
test('conflito de banco não é convertido em recusa conhecida nem autoriza retry', async () => {
  const fixture = database(); contextoInclusaoDasMensal.mockRejectedValue(Object.assign(sqlRefusal(), { meta: { code: '40001', message: 'SN_DAS_ROTINA_NAO_AUTORIZADA' } }));
  await expect(autorizarDespacho(authorization, fixture.db)).rejects.toMatchObject({ code: 'SERPRO_MEDICAO_INDISPONIVEL' });
  expect(fixture.current().status).toBe('reservada'); expect(fixture.trace).toEqual(['rollback']);
});
test('erro semelhante depois do transporte é resultado fiscal, nunca abortada_politica', async () => {
  const fixture = database();
  await concluirChamada(authorization, { httpStatus: 200, erroCodigo: 'SN_DAS_ROTINA_NAO_AUTORIZADA' }, fixture.db);
  expect(fixture.current().status).toBe('erro');
});
test('consulta auxiliar conserva ReadCommitted e não entra na porta DAS', async () => {
  const fixture = database({ service: 'CONSULTIMADECREC14' });
  await autorizarDespacho(authorization, fixture.db);
  expect(fixture.isolation).toEqual(['ReadCommitted']); expect(contextoInclusaoDasMensal).not.toHaveBeenCalled();
});

// Only the post-rollback classification boundary is simulated here. PG444 proves the real conflict.
test.each([
  ['exact winner DAS12', 'GERARDAS12', 'P2034', 'reservation', false, 'SERPRO_CHAMADA_EM_ANDAMENTO'],
  ['exact winner DAS17', 'GERARDASCOBRANCA17', 'P2034', 'reservation', false, 'SERPRO_CHAMADA_EM_ANDAMENTO'],
  ['missing marker', 'GERARDAS12', 'P2034', null, false, 'SERPRO_MEDICAO_INDISPONIVEL'],
  ['another reservation', 'GERARDAS12', 'P2034', 'another-reservation', false, 'SERPRO_MEDICAO_INDISPONIVEL'],
  ['failed marker read', 'GERARDAS12', 'P2034', 'reservation', true, 'SERPRO_MEDICAO_INDISPONIVEL'],
  ['different database error', 'GERARDAS12', 'P2002', 'reservation', false, 'SERPRO_MEDICAO_INDISPONIVEL'],
  ['non-DAS service', 'CONSULTIMADECREC14', 'P2034', 'reservation', false, 'SERPRO_MEDICAO_INDISPONIVEL'],
])('011 P2034 refuses without retry: %s', async (_name, service, code, markerId, failedRead, expected) => {
  const fixture = database({ service }), order = [];
  const transaction = jest.spyOn(fixture.db, '$transaction').mockImplementation(async () => {
    order.push('rollback');
    throw Object.assign(Error('synthetic completed transaction rollback'), { code });
  });
  const read = jest.spyOn(fixture.db.appSetting, 'findUnique').mockImplementation(async query => {
    expect(order).toEqual(['rollback']);
    expect(query).toEqual({ where: { key: 'serpro_dispatch:reservation' } });
    order.push('marker-read');
    if (failedRead) throw Error('synthetic read outage');
    return markerId === null ? null : { key: query.where.key, value: { reservaId: markerId } };
  });
  const create = jest.spyOn(fixture.db.appSetting, 'create');
  const update = jest.spyOn(fixture.db.serproChamada, 'updateMany');
  await expect(autorizarDespacho(authorization, fixture.db)).rejects.toMatchObject({ code: expected });
  expect(transaction).toHaveBeenCalledTimes(1);
  expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
    maxWait: 10000, timeout: 15000,
    isolationLevel: service === 'CONSULTIMADECREC14' ? 'ReadCommitted' : 'Serializable',
  });
  const eligible = service !== 'CONSULTIMADECREC14' && code === 'P2034';
  expect(read).toHaveBeenCalledTimes(eligible ? 1 : 0);
  expect(order).toEqual(eligible ? ['rollback', 'marker-read'] : ['rollback']);
  expect(create).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
  expect(fixture.current().status).toBe('reservada'); expect(fixture.marker()).toBeNull();
  expect(contextoInclusaoDasMensal).not.toHaveBeenCalled();
});

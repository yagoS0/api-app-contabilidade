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

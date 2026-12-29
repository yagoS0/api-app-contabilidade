// Fronteira documental simulada; leitura de conteúdo/identidade tem testes do adaptador real.
jest.mock('../../../composition/documentosPgdas.js', () => ({ consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, { declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId } }) }));
// A preparação documental e sua guarda transacional são exercitadas com composição real
// em preparacaoAutomaticaSimples.test.js; aqui permanecem as assertivas da operação fiscal.
jest.mock('../../../composition/composicaoRbt12.js', () => ({
  ...jest.requireActual('../../../composition/composicaoRbt12.js'),
  comDocumentosAutomaticosRbt12: (db, ids, competencia, run) => run(),
}));jest.mock('../../notas/apuracao/v2/RecuperacaoCalculo.js', () => ({ contextoOrigemCalculo: jest.fn(async () => ({ hash: 'fiscal', contribuinteCnpj: '123' })) }));
jest.mock('../OperationsService.js', () => ({ lerOperacao: jest.fn(async () => ({ status: 'RELEASED', revision: 'rev', calculation: { calculoId: 'calc' } })) }));
import { executarOperacao, conferirEvolucaoDocumental } from '../OperationsExecution.js';
import { completarDocumentosOperacao } from '../OperationsDocuments.js';
import { contextoSerproAtual } from '../../fiscal/serpro/serproCallContext.js';

function setup() {
  const values = new Map([
    ['operations:v1:a:2026-09', { releaseId: 'release' }],
    ['serpro_procuration_status:a', { cnpj: '123', procuradorCnpj: '456', status: 'ATIVA', systems: ['PGDAS-D'], checkedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 86400000).toISOString() }],
  ]);
  const db = {
    user: { findUnique: jest.fn(async ({where}) => ({id:where.id, role:'accountant', accountType:'FIRM', status:'active'})) },
    companyFirmAccess: { findUnique: jest.fn(async () => ({ role: 'FIRM_ADMIN', status: 'ACTIVE' })) },
    portalClient: { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy', cnpj: '123' })) },
    regimeHistorico: { findMany: jest.fn(async () => [{ regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01') }]) },
    cadastroFiscal: { findUnique: jest.fn(async () => ({ regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA', dataOpcaoSN: new Date('2020-01-01') })) },
    company: { findUnique: jest.fn(async () => ({ id: 'legacy', regimeTributario: 'SIMPLES' })) },
    appSetting: { findUnique: jest.fn(async ({ where }) => values.has(where.key) ? { value: values.get(where.key) } : null), create: jest.fn(async ({ data }) => { if (values.has(data.key)) throw Error('duplicate'); values.set(data.key, data.value); }), update: jest.fn(async ({ where, data }) => values.set(where.key, data.value)) },
    companyMonthlyCircular: { findUnique: jest.fn(async () => null) }, guide: { findFirst: jest.fn(async () => null) },
    pendenciaPosFechamento: { count: jest.fn(async () => 0) }, $queryRaw: jest.fn() };
  db.$transaction = fn => fn(db);
  const transmit = jest.fn(async args => { await args.antesDeTransmitir(); return { ok: true }; });
  const args = { companyId: 'a', competencia: '2026-09', userId: 'u', isAdmin: true, revision: 'rev' };
  const deps = { transmit, credentials: async () => ({ certificate: { document: '456' } }) };
  return { db, values, transmit, args, deps };
}

// Operações usa o mesmo resultado fiscal que o lote. Nenhum worker é iniciado.
test.each([
  { ok: true, confirmada: false, estado: 'DESCONHECIDA' },
  { ok: true, estado: 'EM_PROCESSAMENTO' },
  { ok: true, snapshot: { estado: 'erro_transmissao' } },
  { ok: true, transmissao: { confirmada: false } },
])('retorno resolvido inconclusivo mantém atenção e uma tentativa: %j', async result => {
  const { db, values, transmit, args, deps } = setup();
  transmit.mockResolvedValue(result);
  await expect(executarOperacao(db, args, deps)).rejects.toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
  expect(values.get('operations_execution:a:2026-09:release')).toMatchObject({ status: 'ATTENTION', message: 'Transmissão aguardando confirmação. Confira a situação da transmissão.' });
  await expect(executarOperacao(db, { ...args, userId: 'outro-contador' }, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
});

test('erro incerto mantém atenção sem orientar repetição', async () => {
  const { db, values, transmit, args, deps } = setup();
  transmit.mockRejectedValue(Object.assign(Error('conexão perdida'), { code: 'TRANSMISSAO_RESULTADO_INCERTO' }));
  await expect(executarOperacao(db, args, deps)).rejects.toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
  expect(values.get('operations_execution:a:2026-09:release').status).toBe('ATTENTION');
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
});

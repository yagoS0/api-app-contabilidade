import { prepararCalculoOperacoes } from '../OperationsCalculationService.js';
test('Operações consulta base histórica mas não habilita cálculo por default legado', async () => {
  const values = new Map([['ciclo_simples_config:a', { enabled: false, fontes: ['NFSE'] }]]);
  const db = {
    portalClient: { findUnique: async () => ({ id: 'a', companyId: 'legacy', cnpj: '12345678000199', status: 'ATIVA' }) },
    company: { findUnique: async () => ({ regimeTributario: 'SIMPLES' }) },
    regimeHistorico: { findMany: async () => [{ regime: 'SIMPLES', vigenciaInicio: '2020-01-01' }] },
    cadastroFiscal: { findUnique: async () => ({ regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA' }) },
    apuracaoSnapshot: { findUnique: async () => null }, portalInvoice: { count: async () => 0 },
    appSetting: { findUnique: async ({ where }) => values.has(where.key) ? { value: values.get(where.key) } : null },
  }; db.$transaction = f => f(db);
  const dependencies = { audit: async () => ({ empresa: { portalClientId: 'a' }, competencia: '2026-10', totalAchados: 0, foraDaConferencia: { total: 0 }, manutencao: { notasNaoLidas: 0 }, perguntas: [1,2,3].map(id => ({ id: String(id), situacao: 'CONFERIDA', achados: [], naoAvaliadas: [] })) }),
    context: async () => ({ hash: 'synthetic' }), getDados: async () => ({ faturamento: { total: 123 }, rbt12: 456, rbt12Origem: 'EXTRATO_PGDAS' }) };
  const antes = await prepararCalculoOperacoes(db, 'a', '2026-10', dependencies);
  expect(antes.canCalculate).toBe(false);
  expect(antes.baseAtual.receita).toBe(123);
  values.set('opcao_apuracao:a:2026-10', { portalClientId: 'a', competencia: '2026-10', valor: 'COMPETENCIA', revisao: 1, referencia: 'Documento sintético', autorId: 'contador', pedidoHash: 'prova-1' });
  const depois = await prepararCalculoOperacoes(db, 'a', '2026-10', dependencies);
  expect(depois.revision).not.toBe(antes.revision);
  expect(depois.canCalculate).toBe(true);
});

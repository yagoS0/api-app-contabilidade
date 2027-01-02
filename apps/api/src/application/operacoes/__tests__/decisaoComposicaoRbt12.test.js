const mockDownloadRbt = jest.fn();
const mockParseRbt = jest.fn();
jest.mock('../../guides/GuideStorageService.js', () => ({ GuideStorageService: { create: () => ({ downloadBuffer: (...args) => mockDownloadRbt(...args) }) } }));
jest.mock('pdf-parse/lib/pdf-parse.js', () => (...args) => mockParseRbt(...args));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
import { consultarComposicaoRbt12 } from '../../../composition/composicaoRbt12.js';
import { getRbt12 } from '../../notas/apuracao/v2/RbtExtratoService.js';
import { contextoOrigemCalculo } from '../../notas/apuracao/v2/RecuperacaoCalculo.js';
import { prepararCalculoOperacoes } from '../OperationsCalculationService.js';
import { conferirExecucao } from '../OperationsExecution.js';

const args = { portalClientId: 'empresa-sintetica', competencia: '2026-11' };
const procurador = '99888777000166';
function fixture() {
  const model = value => ({ findUnique: jest.fn(async () => value), findMany: jest.fn(async () => Array.isArray(value) ? value : []) });
  const history = [{ id: 'regime', companyId: 'company', regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), vigenciaFim: null, updatedAt: new Date('2026-01-01') }];
  const pas = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 7));
  const linhas = valor => pas.map(pa => `${pa.slice(5)}/${pa.slice(0, 4)} ${valor}`).join(' ');
  const documento = (id, pa, numero) => ({ id, competencia: pa, serproSyncStatus: 'SUCCESS', pgdasNumeroDeclaracao: numero,
    metadata: { parsedPgdas: { rawText: `CNPJ da Matriz: 11.222.333/0001-81 Número da Declaração: ${numero} Período de Apuração: ${pa.slice(5)}/${pa.slice(0, 4)} 2.2.1) Mercado Interno ${linhas('10,00')} 2.2.2) Mercado Externo ${linhas('2,00')} 2.3)` } } });
  const documentos = [documento('doc-out', '2026-10', '11222333000181202610001'), documento('doc-set', '2026-09', '11222333000181202609001')];
  documentos[1].metadata.parsedPgdas.rawText = documentos[1].metadata.parsedPgdas.rawText.replace('05/2026 10,00', '05/2026 93,17').replace('05/2026 2,00', '05/2026 7,00');
  let decisao = null;
  const settings = new Map([
    [`ciclo_simples_config:${args.portalClientId}`, { enabled: false, fontes: ['NFSE'] }],
    [`opcao_apuracao:${args.portalClientId}:${args.competencia}`, { ...args, valor: 'COMPETENCIA', versao: 1, revisao: 1, autorId: 'contador', referencia: 'Documento sintético', pedidoHash: 'opcao-1' }],
    [`serpro_procuration_status:${args.portalClientId}`, { status: 'ATIVA', systems: ['PGDAS-D'], checkedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 86400000).toISOString(), cnpj: '11222333000181', procuradorCnpj: procurador }],
  ]);
  const tx = {
    user: model({ id: 'contador', role: 'contador', accountType: 'FIRM', status: 'active' }),
    companyFirmAccess: model({ status: "ACTIVE", role: "ACCOUNTANT" }),
    portalClient: model({ id: args.portalClientId, companyId: 'company', cnpj: '11222333000181', status: 'ATIVA' }),
    company: model({ id: 'company', dataAbertura: new Date('2020-01-01'), regimeTributario: 'SIMPLES', regimeHistorico: history }),
    regimeHistorico: model(history), cadastroFiscal: model({ regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA' }),
    companyMonthlyCircular: model(documentos), apuracaoSnapshot: model(null), accountingEntry: model([]),
    apuracaoFs12Revisao: { findFirst: jest.fn(async () => null) },
    portalInvoice: { ...model([]), count: jest.fn(async () => 0) }, pendenciaPosFechamento: { count: jest.fn(async () => 0) },
    rbtExtratoCache: { upsert: jest.fn() },
    appSetting: { findUnique: jest.fn(async ({ where }) => settings.has(where.key) ? { value: settings.get(where.key) } : null),
      findMany: jest.fn(async ({ where }) => decisao && where.key?.startsWith === `decisao_rbt12:${args.portalClientId}:${args.competencia}:`
        ? [{ key: `${where.key.startsWith}2026-05`, value: decisao }] : []), upsert: jest.fn() },
  };
  const db = { ...tx, $transaction: jest.fn(async run => run(tx)) };
  const audit = { empresa: { portalClientId: args.portalClientId }, competencia: args.competencia, totalAchados: 0,
    foraDaConferencia: { total: 0 }, manutencao: { notasNaoLidas: 0 }, perguntas: [1, 2, 3].map(id => ({ id: String(id), situacao: 'CONFERIDA', achados: [], naoAvaliadas: [] })) };
  const deps = { context: contextoOrigemCalculo, audit: jest.fn(async () => audit),
    fiscal: jest.fn(async () => ({ capacidades: { calcular: true }, impedimentos: [], preparacao: { itens: [] } })),
    getDados: jest.fn(async entrada => {
      const base = await getRbt12({ ...entrada, persistir: false });
      return { faturamento: { total: 100 }, rbt12: base.rbt12, rbt12Origem: base.origem, rbt12Base: base, semClassificacao: 0, disparidades: [] };
    }), prepareRbt: jest.fn(), collect: jest.fn(), calculate: jest.fn() };
  return { db, deps, documentos, get decisao() { return decisao; }, async conferir() {
    const consulta = await consultarComposicaoRbt12(args, db);
    decisao = { ...args, versao: 1, mesHistorico: '2026-05', fonteId: 'doc-set', fonteCompetencia: '2026-09',
      valorInterno: 93.17, valorExterno: 7, manifesto: consulta.manifestoFontes, revisao: 1,
      autorId: 'contador', confirmadoEm: '2026-12-07T12:00:00Z', motivo: 'Conferência documental sintética', referencia: 'Página sintética 3' };
  } };
}
const previa = f => prepararCalculoOperacoes(f.db, args.portalClientId, args.competencia, f.deps);
const guardar = (f, contextHash) => conferirExecucao(f.db, { companyId: args.portalClientId, competencia: args.competencia, userId: 'contador', isAdmin: true, contextHash }, procurador);
function semEfeitos(f) {
  for (const call of [f.db.appSetting.upsert, f.db.rbtExtratoCache.upsert, f.deps.prepareRbt, f.deps.collect, f.deps.calculate, mockDownloadRbt, mockParseRbt]) expect(call).not.toHaveBeenCalled();
}
beforeEach(() => jest.clearAllMocks());

test('Operações consome a composição reconciliada, conserva o par interno/externo e não confirma nem executa', async () => {
  const f = fixture(), originais = JSON.stringify(f.documentos);
  const antes = await previa(f);
  expect(antes.baseAtual.rbt12).toBeNull();
  expect(antes.preparacao.itens).toContainEqual(expect.objectContaining({ codigo: 'RBT12_A_RECUPERAR' }));
  await f.conferir();
  const depois = await previa(f), consulta = await consultarComposicaoRbt12(args, f.db);
  expect(depois.baseAtual.rbt12).toBe(232.17);
  expect(depois.preparacao.itens.some(i => i.codigo === 'RBT12_A_RECUPERAR')).toBe(false);
  expect(depois.revision).not.toBe(antes.revision);
  expect(consulta.meses.find(m => m.pa === '2026-05')).toMatchObject({ declarada: { valorInterno: 93.17, valorExterno: 7, total: 100.17 }, decisao: { situacao: 'VIGENTE' } });
  expect(JSON.stringify(f.documentos)).toBe(originais);
  semEfeitos(f);
});

test.each(['conteudo', 'versao documental', 'revisao da decisao'])('%s altera a revisão da prévia e bloqueia execução com contexto anterior', async alteracao => {
  const f = fixture(); await f.conferir();
  const antes = await previa(f), contexto = await contextoOrigemCalculo(args, f.db);
  await expect(guardar(f, contexto.hash)).resolves.toBeUndefined();
  const documento = f.documentos[1];
  if (alteracao === 'conteudo') documento.metadata.parsedPgdas.rawText = documento.metadata.parsedPgdas.rawText.replace('05/2026 93,17', '05/2026 94,17');
  else if (alteracao === 'versao documental') {
    documento.metadata.parsedPgdas.rawText = documento.metadata.parsedPgdas.rawText.replaceAll(documento.pgdasNumeroDeclaracao, '11222333000181202609002');
    documento.pgdasNumeroDeclaracao = '11222333000181202609002';
  } else { f.decisao.revisao = 2; f.decisao.motivo = 'Nova conferência documentada'; }
  const depois = await previa(f), atual = await contextoOrigemCalculo(args, f.db);
  expect(depois.revision).not.toBe(antes.revision);
  expect(atual.hash).not.toBe(contexto.hash);
  expect(atual.manifestoRbt12).not.toBe(contexto.manifestoRbt12);
  await expect(guardar(f, contexto.hash)).rejects.toThrow('Os dados fiscais mudaram após a confirmação');
  if (alteracao === 'revisao da decisao') expect(depois.baseAtual.rbt12).toBe(232.17);
  else {
    expect(depois.baseAtual.rbt12).toBeNull();
    const consulta = await consultarComposicaoRbt12(args, f.db);
    expect(consulta.meses.find(m => m.pa === '2026-05').decisao.situacao).toBe('OBSOLETA');
    expect(consulta.coberturaCompleta).toBe(false);
  }
  semEfeitos(f);
});

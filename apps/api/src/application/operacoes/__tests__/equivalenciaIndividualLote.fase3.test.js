// Integração de serviços, não homologação tributária: banco, coleta, credencial e
// transporte são sintéticos. Fechamento, montagem do payload, validações,
// coordenação, retomada e prova do snapshot continuam sendo código de produção.
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
// Stable ports also serve the dependencies captured at module import. Outside
// the November fixture they retain their real implementations.
jest.mock('../../../composition/execucaoFs12.js', () => {
  const actual = jest.requireActual('../../../composition/execucaoFs12.js');
  return { __esModule: true, ...actual, avaliarAptidaoFiscalOperacoes: jest.fn(actual.avaliarAptidaoFiscalOperacoes) };
});
jest.mock('../../notas/auditoria/AuditoriaNotasService.js', () => {
  const actual = jest.requireActual('../../notas/auditoria/AuditoriaNotasService.js');
  return { __esModule: true, ...actual, auditarCompetencia: jest.fn(actual.auditarCompetencia) };
});
const mockTransport = jest.fn();
jest.mock('../../fiscal/serpro/SerproPgdasdService.js', () => ({
  SerproPgdasdService: jest.fn().mockImplementation(options => options?.client
    ? new (jest.requireActual('../../fiscal/serpro/SerproPgdasdService.js').SerproPgdasdService)(options)
    : { transmitirDeclaracao: mockTransport }),
}));
jest.mock('../../fiscal/serpro/SerproRuntimeSettings.js', () => ({
  getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { hasCertificate: true, document: '11111111000191' } })),
}));
jest.mock('../../guides/GuideLockService.js', () => ({ acquireGuideLease: jest.fn(async () => ({ assertActive: jest.fn(), release: jest.fn() })) }));
jest.mock('../../notas/apuracao/v2/RecuperacaoCalculo.js', () => ({
  ...jest.requireActual('../../notas/apuracao/v2/RecuperacaoCalculo.js'), contextoOrigemCalculo: jest.fn(),
}));
jest.mock('../../notas/apuracao/v2/RbtExtratoService.js', () => ({
  ...jest.requireActual('../../notas/apuracao/v2/RbtExtratoService.js'), getRbt12: jest.fn(),
  lerPeriodosAceitos: jest.fn(async () => null), gravarPeriodosAceitos: jest.fn(async () => null),
}));
jest.mock('../../notas/apuracao/v2/ApuracaoConfigMemoryService.js', () => ({
  ...jest.requireActual('../../notas/apuracao/v2/ApuracaoConfigMemoryService.js'), salvarConfigMemory: jest.fn(async () => null),
}));
import { prisma } from '../../../infrastructure/db/prisma.js';
import { calcularFechamento, transmitirFechamento } from '../../notas/apuracao/v2/FechamentoService.js';
import { validarCalculoConfirmado } from '../../notas/apuracao/v2/CalculoConfirmado.js';
import { contextoOrigemCalculo } from '../../notas/apuracao/v2/RecuperacaoCalculo.js';
import { getRbt12 } from '../../notas/apuracao/v2/RbtExtratoService.js';
import { prepararCalculoOperacoes, executarCalculoOperacoes, conferirCalculoManualOperacoes } from '../OperationsCalculationService.js';
import { confirmarGrupoEstabelecimentos, consultarGrupoEstabelecimentos } from '../../../composition/grupoEstabelecimentosPgdas.js';
import { selecionarSerieDeclaratoriaFs12 } from '../../../modules/fiscal/domain/selecionarSerieDeclaratoriaFs12.js';
import * as execucaoFs12 from '../../../composition/execucaoFs12.js';
import * as auditoriaNotas from '../../notas/auditoria/AuditoriaNotasService.js';
import * as fs12DoCalculo from '../../../composition/fs12DoCalculo.js';
import * as fontesFs12 from '../../../composition/fontesConferenciaFs12.js';
import * as documentosRbt12 from '../../../composition/composicaoRbt12.js';
import { salvarFechamento } from '../../notas/apuracao/v2/FechamentoService.js';
import { buildDeclaracaoPayload } from '../../fiscal/serpro/PgdasSimulacaoService.js';
import { executarOperacao } from '../OperationsExecution.js';
import { lerOperacao, salvarOperacao } from '../OperationsService.js';

const cnpj = '11222333000181', pa = '2026-10';
const origem = { versao: 1, hash: 'a'.repeat(64), manifestoRbt12: 'd'.repeat(64), contribuinteCnpj: cnpj, regimeApuracao: 'COMPETENCIA' };
const linha = (idAtividade, extra = {}) => ({ idAtividade, valorInterno: 100, valorExterno: 0, sujeitoFatorR: false, ...extra });
// Catálogo sintético coerente com os IDs de domínio PGDAS-D: 11 usa Fator R;
// 14/15 são serviços do Anexo III próprio (15 com ISS retido); 17 é Anexo IV.
const catalogo = [
  { idAtividade: 1, anexoImplicito: 'I', sujeitoFatorR: false },
  { idAtividade: 2, anexoImplicito: 'I', sujeitoFatorR: false },
  { idAtividade: 4, anexoImplicito: 'II', sujeitoFatorR: false },
  { idAtividade: 5, anexoImplicito: 'II', sujeitoFatorR: false },
  { idAtividade: 11, sujeitoFatorR: true },
  { idAtividade: 14, anexoImplicito: 'III', sujeitoFatorR: false },
  { idAtividade: 15, anexoImplicito: 'III', sujeitoFatorR: false },
  { idAtividade: 17, anexoImplicito: 'IV', sujeitoFatorR: false },
].map(a => ({ ...a, mercado: 'INTERNO' }));
const cenarios = [
  { nome: 'sem movimento explícito', atividades: [], zero: true },
  { nome: 'serviços III próprio sem Fator R', atividades: [linha(14)] },
  { nome: 'serviços IV', atividades: [linha(17)] },
  { nome: 'serviços III próprio com ISS retido', atividades: [linha(15, { qualificacoesTributarias: [{ codigoTributo: 1010, id: 11 }] })] },
  { nome: 'RBT12 manual sem documento', atividades: [linha(14)], manual: true },
];
function fixture({ atividades = [linha(14)], zero = false, manual = false, fontes = ['NFSE'] } = {}) {
  let snapshot = null;
  const rows = [{ id: 'a', companyId: 'ca', cnpj, status: 'ATIVA', razao: 'Sintética' }];
  const settings = new Map([['ciclo_simples_config:a', { enabled: false, fontes }]]);
  for (const competencia of [pa, '2026-11']) settings.set(`opcao_apuracao:a:${competencia}`, {
    portalClientId: 'a', competencia, valor: 'COMPETENCIA', revisao: 1, autorId: 'user', referencia: 'Confirmação sintética',
  });
  const base = { rbt12: 1200, origem: manual ? 'COMPOSICAO_MANUAL' : 'EXTRATO_PGDAS', elegivelCalculo: true,
    manifesto: origem.manifestoRbt12, detalhePorMes: Array.from({ length: 12 }, (_, i) => ({
      pa: new Date(Date.UTC(2025, 9 + i, 1)).toISOString().slice(0, 7), valorInterno: 100, valorExterno: 0,
    })) };
  const model = () => ({ findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []),
    upsert: jest.fn(async ({ create }) => create), create: jest.fn(async ({ data }) => data), updateMany: jest.fn(async () => ({ count: 1 })) });
  const db = {
    companyFirmAccess: { findUnique: jest.fn(async () => ({ role: 'FIRM_ADMIN', status: 'ACTIVE' })), findMany: jest.fn(async () => rows.map(r => ({ companyId: r.id, status: "ACTIVE", role: "FIRM_ADMIN" }))) },
    user: { findUnique: jest.fn(async () => ({ id: 'user', role: 'admin', accountType: 'FIRM', status: 'active' })) },
    portalClient: { findUnique: jest.fn(async ({ where }) => rows.find(r => r.id === where.id)), findMany: jest.fn(async () => rows) },
    company: { findUnique: jest.fn(async () => ({ id: 'ca', regimeTributario: 'SIMPLES' })),
      findMany: jest.fn(async () => rows.map(r => ({ id: r.companyId, cnpj: r.cnpj }))) },
    regimeHistorico: { findMany: jest.fn(async () => [{ regime: 'SIMPLES', vigenciaInicio: '2020-01-01' }]) },
    cadastroFiscal: { findUnique: jest.fn(async () => ({ regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA' })) },
    atividadePgdasd: { findMany: jest.fn(async ({ where } = {}) => catalogo.filter(a =>
      (!where?.idAtividade?.in || where.idAtividade.in.includes(a.idAtividade))
      && (where?.sujeitoFatorR === undefined || a.sujeitoFatorR === where.sujeitoFatorR))) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => snapshot), findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }) => (snapshot = { id: 'snapshot', ...data })),
      updateMany: jest.fn(async ({ data }) => { snapshot = { ...snapshot, ...data }; return { count: 1 }; }) },
    portalInvoice: { count: jest.fn(async () => 0),
      findMany: jest.fn(async () => zero ? [] : [{ total: 100, itens: [{ valor: 100, tipoReceita: 'SERVICO', flagExportacao: false }] }]),
      aggregate: jest.fn(async () => ({ _sum: { total: zero ? 0 : 100 } })) },
    apuracaoFs12Revisao: { findFirst: jest.fn(async () => null) },
    apuracaoPeriodoRecusado: model(), serproChamada: model(), guideIngestionLock: model(), companyMonthlyCircular: model(),
    appSetting: { findUnique: jest.fn(async ({ where }) => settings.has(where.key) ? { value: settings.get(where.key) } : null),
      findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null),
      upsert: jest.fn(async ({ where, create, update }) => { const value = settings.has(where.key) ? update.value : create.value; settings.set(where.key, value); return { value }; }),
      create: jest.fn(async ({ data }) => { settings.set(data.key, data.value); return data; }) },
    $queryRaw: jest.fn(async () => [{ value: { v: 1, revision: 1 } }]),
  };
  db.$transaction = async run => run(db);
  Object.assign(prisma, db);
  getRbt12.mockResolvedValue(base); contextoOrigemCalculo.mockResolvedValue(origem);
  // Resposta fixa do provedor: não reproduz fórmula fiscal no teste.
  mockTransport.mockResolvedValue({ status: 200, dados: { valoresDevidos: [{ codigoTributo: 1001, valor: zero ? 0 : 6 }] } });
  const audit = { empresa: { portalClientId: 'a' }, competencia: pa, totalAchados: 0, foraDaConferencia: { total: 0 },
    manutencao: { notasNaoLidas: 0 }, perguntas: [1, 2, 3].map(id => ({ id: String(id), situacao: 'CONFERIDA', achados: [], naoAvaliadas: [] })) };
  const deps = { autorId: 'user', audit: jest.fn(async () => audit), context: contextoOrigemCalculo, prepareRbt: getRbt12,
    collect: jest.fn(async () => ({ ok: true, complete: true, partial: false, cnpj })),
    getDados: jest.fn(async () => ({ atividades, faturamento: { total: zero ? 0 : 100 }, semMovimentoDisponivel: zero,
      rbt12: base.rbt12, rbt12Origem: base.origem })) };
  // calculate deliberadamente omitido: o default importa calcularFechamento real.
  return { db, deps, settings, rows, audit, base, getSnapshot: () => snapshot, setSnapshot: s => { snapshot = s; } };
}
async function comando(f, competencia = pa, zero = false) {
  return { companyId: 'a', competencia, userId: 'user', requestId: 'equivalencia-fase3', confirmCompetencia: competencia,
    confirmSemMovimento: zero, expectedRevision: (await prepararCalculoOperacoes(f.db, 'a', competencia, f.deps)).revision };
}
const individual = (atividades, extra = {}) => calcularFechamento({ portalClientId: 'a', competencia: pa,
  autorId: 'user', regimeApuracao: 'COMPETENCIA', atividades, folhaMensal12: [], ...extra });
beforeEach(() => jest.clearAllMocks());

test.each(cenarios)('$nome: entrada individual e executor em lote chegam ao mesmo payload e snapshot fiscal', async caso => {
  for (const atividade of caso.atividades) {
    expect([14, 15, 17]).toContain(atividade.idAtividade);
    expect(atividade.sujeitoFatorR).toBe(false);
    expect(catalogo.find(a => a.idAtividade === atividade.idAtividade)).toMatchObject({ sujeitoFatorR: false });
  }
  const f1 = fixture(caso);
  const direto = await individual(caso.atividades, { semMovimento: Boolean(caso.zero) });
  expect(direto.ok).toBe(true); expect(mockTransport).toHaveBeenCalledTimes(1);
  const payloadDireto = structuredClone(mockTransport.mock.calls[0][0].declaracao);
  const snapshotDireto = structuredClone(f1.getSnapshot());
  mockTransport.mockClear();
  const f2 = fixture(caso);
  const lote = await executarCalculoOperacoes(f2.db, await comando(f2, pa, caso.zero), f2.deps);
  expect(lote).toMatchObject({ status: 'CALCULATED', calculation: { imposto: direto.dasValor, receita: caso.zero ? 0 : 100 } });
  expect(mockTransport).toHaveBeenCalledTimes(1);
  expect(mockTransport.mock.calls[0][0].declaracao).toEqual(payloadDireto);
  expect(payloadDireto).toMatchObject({ cnpjCompleto: cnpj, pa: 202610, indicadorTransmissao: false,
    declaracao: { receitaPaCompetenciaInterno: caso.zero ? 0 : 100 } });
  if (caso.zero) expect(payloadDireto.declaracao.estabelecimentos).toEqual([{ cnpjCompleto: cnpj }]);
  else {
    const atividadesPayload = payloadDireto.declaracao.estabelecimentos[0].atividades;
    expect(atividadesPayload.map(a => a.idAtividade)).toEqual(caso.atividades.map(a => a.idAtividade));
    if (caso.atividades[0].idAtividade === 15) {
      expect(atividadesPayload[0].receitasAtividade).toEqual([
        { valor: 100, qualificacoesTributarias: [{ codigoTributo: 1010, id: 11 }] },
      ]);
    }
  }
  expect(payloadDireto.declaracao).not.toHaveProperty('folhasSalario');
  for (const key of ['rbt12', 'rbt12Extrato', 'atividadesEscolhidas', 'folhaMensal12', 'receitaInterna', 'receitaExterna', 'dasSimuladoSerpro']) {
    expect(f2.getSnapshot()[key]).toEqual(snapshotDireto[key]);
  }
  for (const snapshot of [snapshotDireto, f2.getSnapshot()]) {
    const prova = validarCalculoConfirmado(snapshot, { portalClientId: 'a', competencia: pa, calculoId: snapshot.idempotencyKey });
    expect(prova.formulario.atividades).toEqual(caso.atividades);
    expect(prova.receitasBrutasAnteriores).toEqual(f2.base.detalhePorMes);
    expect(snapshot.estado).toBe('calculada'); expect(snapshot.numeroDeclaracao).toBeUndefined();
    expect(() => validarCalculoConfirmado({ ...snapshot, folhaMensal12: [{ pa: '2026-09', valor: 999 }] },
      { portalClientId: 'a', competencia: pa, calculoId: snapshot.idempotencyKey })).toThrow();
  }
});

test.each([linha(1), linha(2, { qualificacoesTributarias: [{ codigoTributo: 1004, id: 9 }] })])(
  'comércio/tratamento %j: individual preserva segregação, atalho NF-e bloqueia sem inventar paridade', async atividade => {
    const f = fixture({ atividades: [atividade], fontes: ['NFE'] });
    expect((await individual([atividade])).ok).toBe(true);
    const payload = mockTransport.mock.calls[0][0].declaracao;
    expect(payload.declaracao.estabelecimentos[0].atividades[0].idAtividade).toBe(atividade.idAtividade);
    mockTransport.mockClear();
    await expect(executarCalculoOperacoes(f.db, await comando(f), f.deps)).rejects.toThrow('fora de NFS-e');
    await expect(conferirCalculoManualOperacoes(f.db, 'a', pa, f.deps)).resolves.toBeUndefined();
    expect(f.deps.collect).not.toHaveBeenCalled(); expect(mockTransport).not.toHaveBeenCalled();
  });

test('Fator R legado exige conferência individual, sem impedir uso posterior do cálculo manual', async () => {
  const atividades = [linha(11, { sujeitoFatorR: true })]; const f = fixture({ atividades });
  expect(atividades[0]).toMatchObject({ idAtividade: 11, sujeitoFatorR: true });
  expect(await f.db.atividadePgdasd.findMany({ where: { idAtividade: { in: [11] }, sujeitoFatorR: true } }))
    .toEqual([expect.objectContaining({ idAtividade: 11, sujeitoFatorR: true })]);
  const lote = await executarCalculoOperacoes(f.db, await comando(f), f.deps);
  expect(lote).toMatchObject({ status: 'REVIEW', reason: expect.stringContaining('Fator R') });
  expect(mockTransport).not.toHaveBeenCalled();
  const direto = await individual(atividades, { folhaMensal12: [{ pa: '2026-09', valor: 28 }] });
  expect(direto.ok).toBe(true);
  expect(mockTransport).toHaveBeenCalledTimes(1);
  expect(mockTransport.mock.calls[0][0].declaracao.indicadorTransmissao).toBe(false);
  expect(mockTransport.mock.calls[0][0].declaracao.declaracao.estabelecimentos[0].atividades[0].idAtividade).toBe(11);
  expect(mockTransport.mock.calls[0][0].declaracao.declaracao.folhasSalario).toEqual([{ pa: 202609, valor: 28 }]);
  await expect(conferirCalculoManualOperacoes(f.db, 'a', pa, f.deps)).resolves.toBeUndefined();
});

test('FS12 alterada invalida a prévia em lote e a seleção declaratória individual da revisão antiga', async () => {
  const f = fixture(); f.audit.competencia = '2026-11';
  const fs12 = { revisao: 1, contextoRevisao: 'ctx1', serie: [{ mes: '2026-10', valorCentavos: 100 }] };
  f.deps.fiscal = jest.fn(async () => ({ fs12, capacidades: { calcular: true }, impedimentos: [] }));
  const cmd = await comando(f, '2026-11'); fs12.revisao = 2; fs12.contextoRevisao = 'ctx2';
  await expect(executarCalculoOperacoes(f.db, cmd, f.deps)).rejects.toThrow('prévia mudou');
  expect(() => selecionarSerieDeclaratoriaFs12({ competencia: '2026-11', revisaoEsperada: 1, contextoHash: 'ctx1',
    prova: { competencia: '2026-11', revisaoFs12: 2, contextoHash: 'ctx2', serie: fs12.serie } })).toThrow('revisão atual');
  expect(f.deps.collect).not.toHaveBeenCalled(); expect(mockTransport).not.toHaveBeenCalled();
});

test('matriz e filial: distribuição manual comprovada; atalho sem composição recusa antes de coleta', async () => {
  const f = fixture(); const filial = '11222333000262';
  f.rows.push({ id: 'b', companyId: 'cb', cnpj: filial, status: 'ATIVA', razao: 'Filial' });
  const entrada = { portalClientId: 'a', competencia: pa, autorId: 'user' };
  const previa = await consultarGrupoEstabelecimentos(entrada, f.db);
  const grupo = await confirmarGrupoEstabelecimentos({ ...entrada, matrizPortalClientId: 'a', estabelecimentos: ['a', 'b'],
    revisaoEsperada: previa.revisao, manifestoEsperado: previa.manifesto }, f.db);
  const atividades = [linha(14, { cnpjEstabelecimento: cnpj, valorInterno: 60 }), linha(14, { cnpjEstabelecimento: filial, valorInterno: 40 })];
  const r = await individual(atividades, { grupoEstabelecimentos: grupo,
    totaisEstabelecimentos: [{ cnpj, valorInterno: 60, valorExterno: 0 }, { cnpj: filial, valorInterno: 40, valorExterno: 0 }],
    totaisConsolidados: { valorInterno: 100, valorExterno: 0 } });
  expect(r.ok).toBe(true);
  expect(mockTransport.mock.calls[0][0].declaracao.declaracao.estabelecimentos.map(e => e.atividades[0].valorAtividade)).toEqual([60, 40]);
  mockTransport.mockClear();
  await expect(executarCalculoOperacoes(f.db, await comando(f), f.deps)).rejects.toMatchObject({ code: 'GRUPO_CONFIRMACAO_NECESSARIA' });
  expect(f.deps.collect).not.toHaveBeenCalled(); expect(mockTransport).not.toHaveBeenCalled();
});

test('retificação/documentos: ambos recusam recalcular transmitida e prova antiga não transmite outra revisão', async () => {
  const f = fixture(); const calculado = await individual([linha(14)]);
  const original = { ...f.getSnapshot(), estado: 'transmitida', numeroDeclaracao: 'declaracao-original', documento: 'pdf-original' };
  f.setSnapshot(original); mockTransport.mockClear();
  await expect(individual([linha(14)])).rejects.toMatchObject({ code: 'ESTADO_INVALIDO' });
  await expect(executarCalculoOperacoes(f.db, await comando(f), f.deps)).rejects.toThrow('transmitida');
  f.setSnapshot({ ...original, estado: 'aberta', idempotencyKey: 'reaberta:revisao-2' });
  await expect(transmitirFechamento({ portalClientId: 'a', competencia: pa, userId: 'user', calculoId: calculado.calculoId, retificar: true }))
    .rejects.toMatchObject({ code: 'CALCULO_DESATUALIZADO' });
  expect(f.getSnapshot()).toMatchObject({ numeroDeclaracao: 'declaracao-original', documento: 'pdf-original' });
  expect(mockTransport).not.toHaveBeenCalled();
});

// Valores deliberadamente sintéticos: prova de preservação por código, não de
// alíquotas ou equivalência com resposta oficial. Nenhum motor local é substituído.
test.each([
  { nome: 'serviço III', atividade: linha(14), anexo: 'III' },
  { nome: 'serviço IV sem CPP', atividade: linha(17), anexo: 'IV' },
  { nome: 'ISS retido', atividade: linha(15, { qualificacoesTributarias: [{ codigoTributo: 1010, id: 11 }] }), anexo: 'III' },
])('$nome: duas portas preservam meses, mercados, tratamento e tributos discriminados no snapshot', async ({ atividade, anexo }) => {
  const valoresDevidos = [{ codigoTributo: 1001, valor: 1.23 }, { codigoTributo: 1002, valor: 2.34 },
    { codigoTributo: 1010, valor: atividade.idAtividade === 15 ? 0 : 3.45 }];
  const esperadoCentavos = atividade.idAtividade === 15 ? 357 : 702;
  const provas = [];
  for (const via of ['individual', 'operacoes']) {
    const f = fixture({ atividades: [atividade], manual: true });
    mockTransport.mockClear();
    mockTransport.mockResolvedValue({ status: 200, dados: { valoresDevidos } });
    const result = via === 'individual' ? await individual([atividade])
      : await executarCalculoOperacoes(f.db, await comando(f), f.deps);
    if (via === 'individual') expect(result.ok).toBe(true);
    else expect(result.status).toBe('CALCULATED');
    expect(mockTransport).toHaveBeenCalledTimes(1);
    const payload = structuredClone(mockTransport.mock.calls[0][0].declaracao);
    const snapshot = structuredClone(f.getSnapshot());
    const prova = validarCalculoConfirmado(snapshot, { portalClientId: 'a', competencia: pa, calculoId: snapshot.idempotencyKey });
    expect(await f.db.atividadePgdasd.findMany({ where: { idAtividade: { in: [atividade.idAtividade] } } }))
      .toEqual([expect.objectContaining({ anexoImplicito: anexo, sujeitoFatorR: false, mercado: 'INTERNO' })]);
    expect(prova.receitasBrutasAnteriores).toEqual(f.base.detalhePorMes);
    expect(prova.receitasBrutasAnteriores).toHaveLength(12);
    expect(payload.declaracao.receitasBrutasAnteriores).toEqual(f.base.detalhePorMes.map(m => ({ ...m, pa: Number(m.pa.replace('-', '')) })));
    expect(payload.declaracao.estabelecimentos).toEqual([{ cnpjCompleto: cnpj, atividades: [{
      idAtividade: atividade.idAtividade, valorAtividade: 100,
      receitasAtividade: [{ valor: 100, ...(atividade.qualificacoesTributarias ? { qualificacoesTributarias: atividade.qualificacoesTributarias } : {}) }],
    }] }]);
    expect(snapshot).toMatchObject({ rbt12: 1200, rbt12Extrato: null, receitaInterna: 100, receitaExterna: 0, estado: 'calculada' });
    expect(snapshot.simulacaoSerpro._rbt12Base.origem).toBe('COMPOSICAO_MANUAL');
    expect(snapshot.simulacaoSerpro.raw.valoresDevidos).toEqual(valoresDevidos);
    expect(Math.round(snapshot.dasSimuladoSerpro * 100)).toBe(esperadoCentavos);
    expect(prova.formulario.atividades).toEqual([atividade]);
    expect(prova.formulario.folhaMensal12).toEqual([]);
    const antes = structuredClone(f.getSnapshot());
    await expect(conferirCalculoManualOperacoes(f.db, 'a', pa, f.deps)).resolves.toBeUndefined();
    expect(f.getSnapshot()).toEqual(antes);
    expect(mockTransport).toHaveBeenCalledTimes(1);
    provas.push({ payload, formulario: prova.formulario, meses: prova.receitasBrutasAnteriores,
      tributos: snapshot.simulacaoSerpro.raw.valoresDevidos, das: snapshot.dasSimuladoSerpro });
  }
  expect(provas[0]).toEqual(provas[1]);
});

test.each([
  { nome: 'indústria II', atividade: linha(4) },
  { nome: 'indústria II com tratamento COFINS', atividade: linha(5, { qualificacoesTributarias: [{ codigoTributo: 1004, id: 9 }] }) },
])('$nome: prova individual preservada em Operações, coleta NF-e permanece bloqueada', async ({ atividade }) => {
  const f = fixture({ atividades: [atividade], fontes: ['NFE'] });
  const result = await individual([atividade]);
  expect(result.ok).toBe(true);
  expect(mockTransport).toHaveBeenCalledTimes(1);
  const payload = mockTransport.mock.calls[0][0].declaracao;
  expect(payload).toMatchObject({ indicadorTransmissao: false, pa: 202610 });
  expect(payload.declaracao.estabelecimentos[0].atividades).toEqual([{
    idAtividade: atividade.idAtividade, valorAtividade: 100,
    receitasAtividade: [{ valor: 100, ...(atividade.qualificacoesTributarias ? { qualificacoesTributarias: atividade.qualificacoesTributarias } : {}) }],
  }]);
  expect(await f.db.atividadePgdasd.findMany({ where: { idAtividade: { in: [atividade.idAtividade] } } }))
    .toEqual([expect.objectContaining({ anexoImplicito: 'II', sujeitoFatorR: false })]);
  const antes = structuredClone(f.getSnapshot());
  expect(validarCalculoConfirmado(antes, { portalClientId: 'a', competencia: pa, calculoId: result.calculoId }).formulario.atividades).toEqual([atividade]);
  mockTransport.mockClear();
  await expect(executarCalculoOperacoes(f.db, await comando(f), f.deps)).rejects.toThrow('fora de NFS-e');
  await expect(conferirCalculoManualOperacoes(f.db, 'a', pa, f.deps)).resolves.toBeUndefined();
  expect(f.getSnapshot()).toEqual(antes);
  expect(f.deps.collect).not.toHaveBeenCalled();
  expect(mockTransport).not.toHaveBeenCalled();
});

test('matriz positiva e filial declarada zero: composição confirmada não substitui distribuição completa', async () => {
  const f = fixture();
  const filial = '11222333000262';
  f.rows.push({ id: 'b', companyId: 'cb', cnpj: filial, status: 'ATIVA', razao: 'Filial sem movimento' });
  const entrada = { portalClientId: 'a', competencia: pa, autorId: 'user' };
  const previa = await consultarGrupoEstabelecimentos(entrada, f.db);
  expect(previa.exigeConfirmacao).toBe(true);
  await expect(individual([linha(14)])).rejects.toMatchObject({ code: 'GRUPO_CONFIRMACAO_NECESSARIA' });
  expect(mockTransport).not.toHaveBeenCalled();
  const grupo = await confirmarGrupoEstabelecimentos({ ...entrada, matrizPortalClientId: 'a', estabelecimentos: ['a', 'b'],
    revisaoEsperada: previa.revisao, manifestoEsperado: previa.manifesto }, f.db);
  expect(grupo).toMatchObject({ competencia: pa, autorId: 'user', revisao: previa.revisao + 1 });
  expect(grupo.estabelecimentos.map(e => e.portalClientId)).toEqual(['a', 'b']);
  const atividades = [linha(14, { cnpjEstabelecimento: cnpj })];
  const totais = [{ cnpj, valorInterno: 100, valorExterno: 0 },
    { cnpj: filial, valorInterno: 0, valorExterno: 0, semMovimento: true }];
  const extra = { grupoEstabelecimentos: grupo, totaisEstabelecimentos: totais,
    totaisConsolidados: { valorInterno: 100, valorExterno: 0 } };
  await expect(individual(atividades, { ...extra, totaisEstabelecimentos: totais.slice(0, 1) }))
    .rejects.toMatchObject({ code: 'GRUPO_TOTAIS_INVALIDOS' });
  expect(mockTransport).not.toHaveBeenCalled();
  const result = await individual(atividades, extra);
  expect(result.ok).toBe(true);
  const snapshot = structuredClone(f.getSnapshot());
  const prova = validarCalculoConfirmado(snapshot, { portalClientId: 'a', competencia: pa, calculoId: result.calculoId });
  expect(prova.formulario).toMatchObject(extra);
  expect(mockTransport.mock.calls[0][0].declaracao.declaracao.estabelecimentos).toEqual([
    { cnpjCompleto: cnpj, atividades: [{ idAtividade: 14, valorAtividade: 100, receitasAtividade: [{ valor: 100 }] }] },
    { cnpjCompleto: filial },
  ]);
  mockTransport.mockClear();
  await expect(executarCalculoOperacoes(f.db, await comando(f), f.deps)).rejects.toMatchObject({ code: 'GRUPO_CONFIRMACAO_NECESSARIA' });
  expect(f.getSnapshot()).toEqual(snapshot);
  expect(f.deps.collect).not.toHaveBeenCalled();
  expect(mockTransport).not.toHaveBeenCalled();
});

test.each([28, 27.99, 0])('FS12 manual legada %s por mês: série preservada, lote exige conferência e aceita prova individual vigente', async mensal => {
  const atividades = [linha(11, { sujeitoFatorR: true })];
  const f = fixture({ atividades });
  const folhaMensal12 = f.base.detalhePorMes.map(m => ({ pa: m.pa, valor: mensal }));
  // Referência dos insumos, sem atribuir III/V ao retorno sintético do provedor.
  const resultadoLote = await executarCalculoOperacoes(f.db, await comando(f), f.deps);
  expect(resultadoLote).toMatchObject({ status: 'REVIEW', reason: expect.stringContaining('Fator R') });
  expect(mockTransport).not.toHaveBeenCalled();
  const direto = await individual(atividades, { folhaMensal12 });
  expect(direto.ok).toBe(true);
  const snapshot = structuredClone(f.getSnapshot());
  const prova = validarCalculoConfirmado(snapshot, { portalClientId: 'a', competencia: pa, calculoId: direto.calculoId });
  expect(prova.formulario.folhaMensal12).toEqual(folhaMensal12);
  expect(prova.folhasSalario).toEqual(folhaMensal12);
  expect(prova.receitasBrutasAnteriores).toEqual(f.base.detalhePorMes);
  expect(mockTransport.mock.calls[0][0].declaracao.declaracao.folhasSalario)
    .toEqual(folhaMensal12.map(m => ({ pa: Number(m.pa.replace('-', '')), valor: m.valor })));
  await expect(conferirCalculoManualOperacoes(f.db, 'a', pa, f.deps)).resolves.toBeUndefined();
  expect(f.getSnapshot()).toEqual(snapshot);
  expect(mockTransport).toHaveBeenCalledTimes(1);
});

// Complemento ao ensaio externo: preparação real, até a fronteira de custódia.
// A confirmação FS12 e a persistência abaixo são sintéticas. Não atesta B32,
// transporte, alíquota nem determinação oficial III/V pela razão dos insumos.
let executarRuntimeDaFixture;
beforeAll(() => execucaoFs12.registrarRuntimeFs12({
 buscarReplay: async () => null,
 executar: entrada => {
  if (!executarRuntimeDaFixture) throw new Error('Runtime fora da fixture FS12');
  return executarRuntimeDaFixture(entrada);
 },
 recuperar: async () => { throw new Error('Recuperação fora do escopo da prova'); },
 projetar: async () => { throw new Error('Projeção fora do escopo da prova'); },
}));
test.each([2800,2799,0])('FS12 vigente %s centavos/mês: individual e OperationsExecution preservam a mesma preparação original', async mensal => {
 const resultados=[];
 for(const via of ['individual','operacoes']){
  const atividades=[linha(11,{sujeitoFatorR:true})], competencia='2026-11';
  const f=fixture({atividades});f.audit.competencia=competencia;
  f.base.detalhePorMes=Array.from({length:12},(_,i)=>({pa:new Date(Date.UTC(2025,10+i,1)).toISOString().slice(0,7),valorInterno:100,valorExterno:0}));
  const proof={competencia,revisaoFs12:2,revisaoFs12Id:'fs12-sintetica-2',contextoHash:'c'.repeat(64),politicaVersao:'2026',
   serie:f.base.detalhePorMes.map(m=>({mes:m.pa,valorCentavos:mensal}))};
  const folha=proof.serie.map(m=>({pa:m.mes,valor:m.valorCentavos/100}));
  let simulacao,entrega;
  const stop=new Error('Limite da prova: antes do despacho fiscal');
  const spies=[];
  const spy=(mod,key,impl)=>{const s=jest.spyOn(mod,key).mockImplementation(impl);spies.push(s);return s;};
  try {
   const fiscalOriginal = execucaoFs12.avaliarAptidaoFiscalOperacoes.getMockImplementation();
   const auditoriaOriginal = auditoriaNotas.auditarCompetencia.getMockImplementation();
   spies.push({mockRestore:()=>execucaoFs12.avaliarAptidaoFiscalOperacoes.mockImplementation(fiscalOriginal)},
    {mockRestore:()=>auditoriaNotas.auditarCompetencia.mockImplementation(auditoriaOriginal)});
   auditoriaNotas.auditarCompetencia.mockImplementation(async()=>f.audit);
   spy(fontesFs12,'comFontesDaRevisaoFs12',(_e,_o,run)=>run());
   spy(documentosRbt12,'comDocumentosAutomaticosRbt12',(_db,_ids,_pa,run)=>run());
   spy(fs12DoCalculo,'validarFs12ParaNovoCalculo',async()=>proof);
   spy(fs12DoCalculo,'validarUsoFs12DoCalculo',async e=>{
    expect(e.calculoId).toBe(simulacao.calculoId);return {vinculo:proof};
   });
   f.deps.fiscal=execucaoFs12.avaliarAptidaoFiscalOperacoes.mockImplementation(async()=>({fs12:{exigida:true,situacao:'CONFIRMADA',revisao:2,contextoRevisao:proof.contextoHash,serie:proof.serie},capacidades:{calcular:true,transmitir:true},impedimentos:[]}));
   const executar=jest.fn(async e=>{
    expect(e).toMatchObject({portalClientId:'a',competencia,autorId:'user',fs12RevisaoEsperada:2,fs12ContextoRevisao:proof.contextoHash});
    if(e.intencao!=='SIMULAR'){expect(e.intencao).toBe('TRANSMITIR');entrega=structuredClone(e.provaPreparacao);throw stop;}
    expect(simulacao).toBeUndefined();simulacao=structuredClone(e.provaPreparacao);
    f.setSnapshot({...simulacao.snapshotDados,id:'snapshot',portalClientId:'a',competencia,estado:'calculada',
     idempotencyKey:simulacao.calculoId,dasSimuladoSerpro:6,simulacaoSerpro:{_portalCalculo:simulacao.calculoConfirmado}});
    return {ok:true,calculoId:simulacao.calculoId,dasValor:6};
   });
   executarRuntimeDaFixture=executar;
   f.db.apuracaoSnapshot.update=jest.fn(async({data})=>{f.setSnapshot({...f.getSnapshot(),...data});return f.getSnapshot();});
   f.db.pendenciaPosFechamento={findMany:async()=>[],count:async()=>0};
   f.db.appSetting.update=jest.fn(async({where,data})=>{f.settings.set(where.key,data.value);return data;});
   f.settings.set('serpro_procuration_status:a',{status:'ATIVA',systems:['PGDAS-D'],checkedAt:new Date().toISOString(),validUntil:new Date(Date.now()+86400000).toISOString(),cnpj,procuradorCnpj:'11111111000191'});
   const args={portalClientId:'a',competencia,userId:'user',autorId:'user',regimeApuracao:'COMPETENCIA',atividades};
   if(via==='individual') expect((await calcularFechamento({...args,folhaMensal12:[],fs12RevisaoEsperada:2,fs12ContextoRevisao:proof.contextoHash})).ok).toBe(true);
   else expect(await executarCalculoOperacoes(f.db,await comando(f,competencia),f.deps)).toMatchObject({status:'CALCULATED',calculation:{receita:100,imposto:6}});
   const calculoId=simulacao.calculoId;
   expect(simulacao.calculoConfirmado.folhasSalario).toEqual(folha);
   expect(simulacao.calculoConfirmado.fs12).toMatchObject({revisao:2,contextoHash:proof.contextoHash});
   expect(simulacao.parametros.receitasBrutasAnteriores).toEqual(f.base.detalhePorMes);
   await salvarFechamento({...args,calculoId});expect(f.getSnapshot().estado).toBe('fechada');
   if(via==='operacoes'){
    let state=await lerOperacao(f.db,'a',competencia,{autorId:'user'});
    for(const action of ['confirm','release']) state=await salvarOperacao(f.db,'a',competencia,'user',
     {action,expectedRevision:state.revision,requestId:`qa-fs12-${action}`},{isAdmin:true});
    expect(state.status).toBe('RELEASED');
    await expect(executarOperacao(f.db,{companyId:'a',competencia,userId:'user',revision:state.revision,isAdmin:true})).rejects.toBe(stop);
   }else await expect(transmitirFechamento({...args,calculoId})).rejects.toBe(stop);
   expect(executar).toHaveBeenCalledTimes(2);
   expect(entrega.calculoId).toBe(calculoId);expect(entrega.calculoConfirmado).toEqual(simulacao.calculoConfirmado);
   const payload=buildDeclaracaoPayload({...entrega.parametros,indicadorTransmissao:true});
   expect(payload).toMatchObject({cnpjCompleto:cnpj,pa:202611,indicadorTransmissao:true,declaracao:{tipoDeclaracao:1,receitaPaCompetenciaInterno:100}});
   expect(payload.declaracao.folhasSalario).toEqual(folha.map(m=>({pa:Number(m.pa.replace('-','')),valor:m.valor})));
   expect(payload.declaracao.estabelecimentos[0].atividades[0]).toMatchObject({idAtividade:11,valorAtividade:100});
   resultados.push({payload,parametros:entrega.parametros,fs12:entrega.fs12,snapshotDados:simulacao.snapshotDados});
   expect(mockTransport).not.toHaveBeenCalled();
  }finally{executarRuntimeDaFixture=undefined;spies.reverse().forEach(s=>s.mockRestore());}
 }
 expect(resultados[0]).toEqual(resultados[1]);
});

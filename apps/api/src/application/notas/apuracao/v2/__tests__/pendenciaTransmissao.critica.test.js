// Fixtures sintéticas de recuperacaoFechamento.test.js; sem rede ou worker.
jest.mock("../../../../../infrastructure/db/prisma.js", () => {
  const model = () => ({
    findUnique: jest.fn(async () => null),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async () => []),
    aggregate: jest.fn(async () => ({ _sum: { total: 0 } })),
    count: jest.fn(async () => 0),
    upsert: jest.fn(async ({ create }) => create),
    create: jest.fn(async (args) => ({ id: "novo", ...(args?.data || {}) })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    update: jest.fn(async (args) => ({ id: "existente", ...(args?.data || {}) })),
  });
  return {
    prisma: {
      portalClient: model(),
      apuracaoPeriodoRecusado: model(),
      serproChamada: model(),
      entregaObrigacaoArquivo: model(),
      portalInvoice: model(),
      apuracaoSnapshot: model(),
      apuracaoFs12Revisao: model(),
      cadastroFiscal: model(),
      filaPendencia: model(),
      companyMonthlyCircular: model(),
      logDecisaoFatorR: model(),
      aliquotaSimplesNacional: model(),
      relatorioFaturamento: model(),
      company: model(),
      appSetting: model(),
    },
  };
});

const mockSimular = jest.fn();
const mockTransmitir = jest.fn();
const mockIndice = jest.fn();
jest.mock("../../../../fiscal/serpro/PgdasSimulacaoService.js", () => ({
  PgdasSimulacaoService: jest.fn().mockImplementation(() => ({ simular: mockSimular, transmitir: mockTransmitir })),
  parseRetornoSimulacao: jest.requireActual("../../../../fiscal/serpro/PgdasSimulacaoService.js").parseRetornoSimulacao,
  buildDeclaracaoPayload: jest.requireActual("../../../../fiscal/serpro/PgdasSimulacaoService.js").buildDeclaracaoPayload,
}));
jest.mock("../../../../fiscal/serpro/SerproPgdasdService.js", () => ({ SerproPgdasdService: jest.fn().mockImplementation((options) => options?.client ? new (jest.requireActual("../../../../fiscal/serpro/SerproPgdasdService.js").SerproPgdasdService)(options) : ({consultarDeclaracaoIndice: mockIndice})) }));
jest.mock("../../../../fiscal/serpro/SerproRuntimeSettings.js", () => ({
  getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { hasCertificate: true, document: "11111111111111" } })),
}));
// Contrato sintético do leitor: janela completa, valores explícitos e a mesma
// identidade material fornecida pelo double de contexto. As guardas reais permanecem ativas.
function mockBaseRbt({ competencia = '2026-10' } = {}, recusa = false) {
  const [ano, mes] = competencia.split('-').map(Number);
  const detalhePorMes = Array.from({ length: 12 }, (_, i) => {
    const pa = new Date(Date.UTC(ano, mes - 13 + i, 1)).toISOString().slice(0, 7);
    return { pa, valorInterno: recusa && pa === '2026-09' ? 10 : 40000, valorExterno: 0 };
  });
  return { rbt12: detalhePorMes.reduce((total, row) => total + row.valorInterno + row.valorExterno, 0),
    origem: 'EXTRATO_PGDAS', elegivelCalculo: true, manifesto: 'd'.repeat(64), detalhePorMes };
}
jest.mock("../RbtExtratoService.js", () => ({
  comprovarReceitaAtual: jest.requireActual("../RbtExtratoService.js").comprovarReceitaAtual,
  getRbt12: jest.fn(async input => mockBaseRbt(input)),
  lerPeriodosAceitos: jest.fn(async () => null),
  gravarPeriodosAceitos: jest.fn(async () => null),
}));
jest.mock("../ApuracaoConfigMemoryService.js", () => ({
  lerConfigMemory: jest.fn(async () => null),
  salvarConfigMemory: jest.fn(async () => null),
  normalizarFormaAtividades: jest.fn((x) => x),
}));
jest.mock("../AtividadeResolver.js", () => ({ montarAtividadesDefault: jest.fn(), carregarAtividades: jest.fn() }));
jest.mock("../DisparidadeService.js", () => ({ detectarDisparidades: jest.fn(async () => []) }));
jest.mock("../FolhaDerivadaService.js", () => ({ derivarFolha12m: jest.fn(async () => null) }));
// A tabela de alíquotas é regra fiscal versionada e tem teste próprio — aqui só precisa devolver
// UMA faixa para o motor chegar até a escrita do snapshot.
jest.mock("../AliquotaResolver.js", () => ({
  resolverAliquota: jest.fn(async () => ({
    aliquotaNominal: 0.113, parcelaDeduzir: 22500, faixa: 3, vigenciaInicio: new Date("2018-01-01T00:00:00Z"),
  })),
  calcularAliquotaEfetiva: jest.fn(() => 0.0754),
  AliquotaResolverError: class extends Error {},
}));

jest.mock("../../../../operacoes/OperationsDocuments.js", () => ({ completarDocumentosOperacao: jest.fn(async () => ({ status: "documentos-ficticios" })) }));
jest.mock("../../../../guides/GuideLockService.js", () => ({ acquireGuideLease: jest.fn() }));
jest.mock("../RecuperacaoCalculo.js", () => ({ ...jest.requireActual("../RecuperacaoCalculo.js"), contextoOrigemCalculo: jest.fn() }));
jest.mock("../PeriodosRecusadosService.js", () => ({ ...jest.requireActual("../PeriodosRecusadosService.js"), executarComRetomada: jest.fn((run, params, { ajustarPeriodos }) => ajustarPeriodos(run, params)) }));
import { prisma } from "../../../../../infrastructure/db/prisma.js";
import { calcularFechamento, salvarFechamento, transmitirFechamento, getDadosFechamento, reabrirFechamento, conferirTransmissaoFechamento } from "../FechamentoService.js";
import { criarVinculoCalculo } from "../CalculoConfirmado.js";
import { contextoOrigemCalculo } from "../RecuperacaoCalculo.js";
import { acquireGuideLease } from "../../../../guides/GuideLockService.js";
import { montarAtividadesDefault } from "../AtividadeResolver.js";
import { executarCicloSimples } from '../CicloSimplesService.js';
import { getRbt12 } from '../RbtExtratoService.js';
import { comporHistoricoRbt12, prepararConsumoRbt12 } from '../../../../../modules/fiscal/domain/composicaoHistoricaRbt12.js';
import { getResolvedSerproCredentials } from '../../../../fiscal/serpro/SerproRuntimeSettings.js';
import * as automaticContext from '../../../../fiscal/automacaoCicloFiscalContext.js';
const args = { portalClientId: "p1", competencia: "2026-10", userId: 'contador-ficticio', autorId: 'contador-ficticio' };
const opcaoSintetica = { portalClientId: 'p1', competencia: '2026-10', valor: 'COMPETENCIA', revisao: 1, autorId: 'contador-ficticio', referencia: 'Documento sintético conferido', pedidoHash: 'opcao-sintetica-1' };
const form = { atividades: [{ idAtividade: 1, valorInterno: 100, sujeitoFatorR: false }], folhaMensal12: [], regimeApuracao: "COMPETENCIA" };
const origem = { versao: 1, hash: "a".repeat(64), manifestoRbt12: "d".repeat(64), contribuinteCnpj: "12345678000190", regimeApuracao: "COMPETENCIA" };
const lease = { assertActive: jest.fn(), release: jest.fn(async () => {}) };

function snapshot(withContext = true) {
  const v = criarVinculoCalculo({ ...args, formulario: form, receitasBrutasAnteriores: [], folhasSalario: [], contribuinteCnpj: origem.contribuinteCnpj, contratanteCnpj: "11111111111111", ...(withContext ? { contextoOrigem: origem } : {}) });
  return { id: "s1", estado: "calculada", atividadesEscolhidas: form.atividades, folhaMensal12: [], idempotencyKey: v.calculoId, dasSimuladoSerpro: 6, rbt12: 100, simulacaoSerpro: { _portalCalculo: v } };
}
beforeEach(() => {
  jest.clearAllMocks();
  getRbt12.mockReset().mockImplementation(async input => mockBaseRbt(input));
  lease.assertActive.mockReset();
  prisma.appSetting = { findUnique: jest.fn(async ({ where }) => where.key === 'opcao_apuracao:p1:2026-10' ? { value: opcaoSintetica } : null) };
  prisma.$transaction = run => run(prisma);
  prisma.$queryRaw = jest.fn(async () => [{ value: { v: 1, revision: 1 } }]);
  acquireGuideLease.mockResolvedValue(lease);
  contextoOrigemCalculo.mockResolvedValue(origem);
  prisma.portalClient.findUnique.mockResolvedValue({ cnpj: origem.contribuinteCnpj, razao: "Empresa", companyId: null });
  prisma.cadastroFiscal.findUnique.mockResolvedValue({ regimeApuracao: "COMPETENCIA" });
  prisma.apuracaoSnapshot.findUnique.mockResolvedValue(snapshot());
  prisma.portalInvoice.findMany.mockResolvedValue([]);
  montarAtividadesDefault.mockResolvedValue({ atividades: [{ idAtividade: 999, valorInterno: 999 }], semMapeamento: [] });
  mockSimular.mockResolvedValue({ dasValor: 6, raw: {} });
});

let current, failCommit, failUncertainty;
beforeEach(() => {
  current = { ...snapshot(), ...args, estado: 'fechada' };
  failCommit = false; failUncertainty = false;
  prisma.apuracaoSnapshot.findUnique.mockImplementation(async () => structuredClone(current));
  prisma.apuracaoSnapshot.updateMany.mockImplementation(async ({ where, data }) => {
    if (failUncertainty && data.estado === 'erro_transmissao') throw Error('banco interrompido');
    if (where.id !== current.id || where.idempotencyKey !== current.idempotencyKey || where.estado !== current.estado) return { count: 0 };
    current = { ...current, ...structuredClone(data) }; return { count: 1 };
  });
  prisma.apuracaoSnapshot.update.mockImplementation(async ({ where, data }) => {
    if (failCommit && data.estado === 'transmitida') throw Error('queda antes do commit');
    if (where.id !== current.id || where.estado !== current.estado || where.idempotencyKey !== current.idempotencyKey) throw Error('conflito');
    current = { ...current, ...structuredClone(data) }; return structuredClone(current);
  });
  mockIndice.mockReset().mockResolvedValue({ dados: [] }); mockTransmitir.mockReset();
});
const enviar = (extra = {}) => transmitirFechamento({ ...args, calculoId: current.idempotencyKey, somenteDocumentosFaltantes: true, ...extra });
const sucesso = { indicadorTransmissao: true, numeroDeclaracao: 'DECLARACAO-FICTICIA', dasValor: 6,
  desfecho: { confirmada: true, evidencia: { origem: 'ALTAN', numeroDeclaracao: 'DECLARACAO-FICTICIA' } } };

test.each(['202', 'conexao', 'commit', 'queda'])('pendência durável e único envio após %s', async scenario => {
  failCommit = ['commit', 'queda'].includes(scenario); failUncertainty = scenario === 'queda';
  if (scenario === 'conexao') mockTransmitir.mockRejectedValue(Object.assign(Error('conexão perdida'), { code: 'ECONNRESET' }));
  else mockTransmitir.mockResolvedValue(scenario === '202' ? { status: 202, indicadorTransmissao: false, desfecho: { confirmada: false, estado: 'EM_PROCESSAMENTO' } } : sucesso);
  await expect(enviar()).rejects.toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
  expect(current.estado).toBe(scenario === 'queda' ? 'transmitindo' : 'erro_transmissao');
  current = JSON.parse(JSON.stringify(current));
  await expect(enviar({ userId: 'outro-contador' })).rejects.toMatchObject({ code: 'TRANSMISSAO_PENDENTE_CONFERENCIA' });
  const before = structuredClone(current);
  expect((await conferirTransmissaoFechamento({ ...args, autorId: 'outro-contador' })).confirmada).toBe(false);
  expect(current).toEqual(before);
  expect(mockIndice).toHaveBeenCalledTimes(2); expect(mockTransmitir).toHaveBeenCalledTimes(1);
});

test('duas requisições concorrentes reservam somente um envio', async () => {
  let started, release;
  const entrou = new Promise(resolve => { started = resolve; });
  const resposta = new Promise(resolve => { release = resolve; });
  mockTransmitir.mockImplementation(async () => { started(); return resposta; });
  const first = enviar().catch(error => error);
  await entrou;
  await expect(enviar({ userId: 'outro-contador' })).rejects.toMatchObject({ code: 'TRANSMISSAO_PENDENTE_CONFERENCIA' });
  release({ status: 202, indicadorTransmissao: false });
  expect(await first).toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
  expect(mockTransmitir).toHaveBeenCalledTimes(1);
});

test.each(['transmitindo', 'erro_transmissao'])('declaração anterior não confirma retificação em %s', async estado => {
  current.estado = estado; current.numeroDeclaracao = 'ANTERIOR';
  current.simulacaoSerpro._portalTransmissao = { retificar: true };
  mockIndice.mockResolvedValue({ dados: { numeroDeclaracao: 'ANTERIOR', periodoApuracao: '202610' } });
  const before = structuredClone(current);
  const resultado = await conferirTransmissaoFechamento(args);
  expect(resultado).toMatchObject({ confirmada: false, mensagem: expect.stringContaining('Transmissão aguardando confirmação') });
  expect(resultado).not.toHaveProperty('declaracaoLocalizada');
  expect(current).toEqual(before); expect(mockIndice).not.toHaveBeenCalled(); expect(mockTransmitir).not.toHaveBeenCalled();
  expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
  expect(mockSimular).not.toHaveBeenCalled();
});

test('consulta inconclusiva preserva reserva', async () => {
  current.estado = 'transmitindo'; mockIndice.mockResolvedValue({ status: 202 });
  await expect(conferirTransmissaoFechamento(args)).rejects.toMatchObject({ code: 'CONSULTA_DECLARACAO_FALHOU' });
  expect(current.estado).toBe('transmitindo'); expect(mockTransmitir).not.toHaveBeenCalled();
});

test('recusa comprovada restaura estado anterior e sucesso conclusivo persiste', async () => {
  mockTransmitir.mockRejectedValueOnce(Object.assign(Error('recusa definitiva'), { desfecho: { estado: 'ERRO_VALIDACAO', recusaComprovada: true } }));
  await expect(enviar()).rejects.toThrow('recusa definitiva'); expect(current.estado).toBe('fechada');
  expect(current.simulacaoSerpro._portalTransmissao.resultado).toBe('ERRO_VALIDACAO');
  mockTransmitir.mockResolvedValueOnce(sucesso);
  await expect(enviar()).resolves.toMatchObject({ ok: true, snapshot: { estado: 'transmitida' } });
  expect(mockTransmitir).toHaveBeenCalledTimes(2);
});

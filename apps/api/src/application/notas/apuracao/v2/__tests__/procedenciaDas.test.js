// Infraestrutura da nova recuperação tem suítes próprias; estes testes conservam
// o ajuste real dos períodos e o transporte mockado, sem lease/banco/provedor externos.
jest.mock("../../../../guides/GuideLockService.js", () => ({
  acquireGuideLease: jest.fn(async () => ({ assertActive: jest.fn(), release: jest.fn(async () => {}) })),
}));
jest.mock("../RecuperacaoCalculo.js", () => ({
  ...jest.requireActual("../RecuperacaoCalculo.js"),
  contextoOrigemCalculo: jest.fn(async ({ portalClientId, competencia }) => ({
    versao: 1, hash: "a".repeat(64), portalClientId, competencia,
    contribuinteCnpj: "34627370000175", regimeApuracao: "COMPETENCIA",
  })),
}));
jest.mock("../PeriodosRecusadosService.js", () => ({
  executarComRetomada: jest.fn((executar, params, { ajustarPeriodos }) => ajustarPeriodos(executar, params)),
}));

// CADA NÚMERO DE DAS NA SUA COLUNA — e o que não tem dono continua dizendo que não tem.
//
// O defeito: `FechamentoService.calcularFechamento` gravava o valor da SIMULAÇÃO OFICIAL da RFB
// (`TRANSDECLARACAO11`, `indicadorTransmissao:false`) dentro de `ApuracaoSnapshot.dasCalculadoLocal`
// — a coluna do NOSSO motor, que também escreve nela. A coluna passou a guardar ora um número, ora
// o outro, sem NADA na linha que os distinguisse; e na mesma escrita zerava `receitaPorTipo` e
// `receitaPorAnexo`, apagando do snapshot a segregação por tipo daquele mês.
//
// O que estes testes travam:
//   1. o valor da simulação NÃO entra em `dasCalculadoLocal` — vai para `dasSimuladoSerpro`;
//   2. `calcularFechamento` não encosta no grupo de colunas do motor (nem para zerar);
//   3. `receitaPorTipo` deixa de ser zerada e passa a ser gravada de verdade;
//   4. o motor marca o que escreve (`dasCalculadoLocalProcedencia: MOTOR_LOCAL`);
//   5. o snapshot ANTIGO, sem marca, continua saindo como AMBÍGUO — o estado que a tela mostra.
//
// ⚠ O item 5 é o que impede a "correção" de virar mentira nova: apagar a ambiguidade dos dados
// velhos seria afirmar procedência que ninguém pode provar.

jest.mock("../../../../../infrastructure/db/prisma.js", () => {
  const model = () => ({
    findUnique: jest.fn(async () => null),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async () => []),
    aggregate: jest.fn(async () => ({ _sum: { total: 0 } })),
    count: jest.fn(async () => 0),
    create: jest.fn(async (args) => ({ id: "novo", ...(args?.data || {}) })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    update: jest.fn(async (args) => ({ id: "existente", ...(args?.data || {}) })),
  });
  const prisma = {
      portalClient: model(),
      entregaObrigacaoArquivo: model(),
      guide: model(),
      portalInvoice: model(),
      apuracaoSnapshot: model(),
      cadastroFiscal: model(),
      filaPendencia: model(),
      companyMonthlyCircular: model(),
      logDecisaoFatorR: model(),
      aliquotaSimplesNacional: model(),
      relatorioFaturamento: model(),
      company: model(),
      appSetting: model(),
  };
  prisma.$transaction = jest.fn(fn => fn(prisma));
  return { prisma };
});

const mockSimular = jest.fn();
const mockTransmitir = jest.fn();
const mockIndice = jest.fn();
jest.mock("../../../../fiscal/serpro/PgdasSimulacaoService.js", () => ({
  PgdasSimulacaoService: jest.fn().mockImplementation(() => ({ simular: mockSimular, transmitir: mockTransmitir })),
  parseRetornoSimulacao: jest.fn(),
}));
jest.mock("../../../../fiscal/serpro/SerproPgdasdService.js", () => ({ SerproPgdasdService: jest.fn().mockImplementation(() => ({consultarDeclaracaoIndice: mockIndice})) }));
jest.mock("../../../../fiscal/serpro/SerproRuntimeSettings.js", () => ({
  getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { hasCertificate: true, document: "11111111111111" } })),
}));
jest.mock("../RbtExtratoService.js", () => ({
  comprovarReceitaAtual: jest.requireActual("../RbtExtratoService.js").comprovarReceitaAtual,
  getRbt12: jest.fn(async () => ({ rbt12: 480000, origem: "EXTRATO_PGDAS", elegivelCalculo: true, detalhePorMes: Array.from({ length: 12 }, (_, i) => ({ pa: `2025-${String(i + 1).padStart(2, "0")}`, valorInterno: 40000, valorExterno: 0 })) })),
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

import { prisma } from "../../../../../infrastructure/db/prisma.js";
import { calcularFechamento, salvarFechamento, transmitirFechamento, reabrirFechamento, conferirTransmissaoFechamento, conferirReferenciaRetificacao } from "../FechamentoService.js";
import { calcularApuracaoLocal } from "../MotorApuracaoService.js";
import { montarRelatorioFaturamento } from "../RelatorioFaturamentoService.js";
import { salvarConfigMemory } from "../ApuracaoConfigMemoryService.js";
import { getRbt12, lerPeriodosAceitos } from "../RbtExtratoService.js";
import { PROCEDENCIA_DAS, ehCalculoNosso } from "../procedenciaDas.js";

const PORTAL_ID = "portal-1";
const COMPETENCIA = "2026-06";
const BASE = { portalClientId: PORTAL_ID, competencia: COMPETENCIA, autorId: 'contador-sintetico', userId: 'contador-sintetico' };
const opcoesSinteticas = new Map();
function semearOpcao(portalClientId, competencia, valor = 'COMPETENCIA') {
  opcoesSinteticas.set(`opcao_apuracao:${portalClientId}:${competencia}`, { portalClientId, competencia, valor, revisao: 1, autorId: 'contador-sintetico', referencia: `Documento sintético conferido ${competencia}`, pedidoHash: `opcao-${portalClientId}-${competencia}` });
}
const ATIVIDADES = [{ idAtividade: 11, valorInterno: 10000, valorExterno: 0 }];

/** Uma nota EMIT autorizada com dois itens classificados — a segregação por tipo do mês. */
const NOTAS = [{
  id: "nota-1", type: "NFSE", numero: "1", serie: "1", chaveAcesso: null,
  issueDate: new Date("2026-06-15T12:00:00Z"), competencia: new Date("2026-06-01T00:00:00Z"),
  total: "10000.00", tomadorNome: "CLIENTE", tomadorDoc: "11222333000181",
  itens: [
    { id: "i1", valor: "6000.00", descricao: "Revenda", cfop: "5102", codigoServico: null, ncm: "1", tipoReceita: "REVENDA_MERCADORIA", flagST: false, flagMonofasico: false, flagExportacao: false },
    { id: "i2", valor: "4000.00", descricao: "Serviço", cfop: null, codigoServico: "1.01", ncm: null, tipoReceita: "SERVICO_ANEXO_III", flagST: false, flagMonofasico: false, flagExportacao: false },
  ],
}];

beforeEach(() => {
  jest.clearAllMocks();
  prisma.$queryRaw = jest.fn(async () => [{ value: { v: 1, revision: 1 } }]);
  opcoesSinteticas.clear(); semearOpcao(PORTAL_ID, COMPETENCIA);
  prisma.appSetting.findUnique.mockImplementation(async ({ where }) => opcoesSinteticas.has(where.key) ? { value: opcoesSinteticas.get(where.key) } : null);
  prisma.apuracaoSnapshot.updateMany.mockResolvedValue({count: 1});
  mockIndice.mockResolvedValue({dados: []});
  mockTransmitir.mockResolvedValue({dasValor: 812, numeroDeclaracao: "D1", indicadorTransmissao: true,
    desfecho: { confirmada: true, evidencia: { origem: 'ALTAN', numeroDeclaracao: 'D1' } } });
  prisma.portalClient.findUnique.mockResolvedValue({
    id: PORTAL_ID, razao: "EMPRESA TESTE LTDA", cnpj: "34627370000175", municipio: "São Paulo", uf: "SP",
  });
  prisma.portalInvoice.findMany.mockResolvedValue(NOTAS);
  prisma.portalInvoice.aggregate.mockResolvedValue({ _sum: { total: 10000 } });
  prisma.apuracaoSnapshot.findUnique.mockResolvedValue(null);
  prisma.cadastroFiscal.findUnique.mockResolvedValue({ portalClientId: PORTAL_ID, regime: "SIMPLES_NACIONAL", sublimiteICMSISS: false });
  prisma.filaPendencia.count.mockResolvedValue(0);
  mockSimular.mockResolvedValue({ dasValor: 812.34, rbt12: null, mensagens: [], raw: { simulado: true } });
});

/** O objeto que foi de fato para o banco no [Calcular]. */
function dadosGravadosNoCalcular() {
  const create = prisma.apuracaoSnapshot.create.mock.calls[0];
  const update = prisma.apuracaoSnapshot.updateMany.mock.calls[0];
  return create ? create[0].data : update[0].data;
}

describe("[Calcular] — a simulação da RFB não mora na coluna do motor", () => {
  it("⚠ o valor da simulação vai para `dasSimuladoSerpro`, NUNCA para `dasCalculadoLocal`", async () => {
    await calcularFechamento({ ...BASE, atividades: ATIVIDADES });
    const data = dadosGravadosNoCalcular();

    expect(data.dasSimuladoSerpro).toBe(812.34);
    // Este é o defeito, escrito como asserção: o número da Receita dentro da coluna "local".
    expect(data.dasCalculadoLocal).toBeUndefined();
  });

  it("⚠ não é `dasRetornadoSerpro` tampouco — simular não é transmitir", async () => {
    // A coluna do transmitido é escrita só em `transmitirFechamento`, junto de `numeroDeclaracao`
    // e `transmitidoEm`. Preenchê-la aqui faria uma competência apenas calculada parecer entregue.
    await calcularFechamento({ ...BASE, atividades: ATIVIDADES });
    const data = dadosGravadosNoCalcular();

    expect(data.dasRetornadoSerpro).toBeUndefined();
    expect(data.numeroDeclaracao).toBeUndefined();
    expect(data.transmitidoEm).toBeUndefined();
    expect(data.estado).toBe("calculada");
  });

  it("⚠ NÃO ZERA `receitaPorTipo` — grava a segregação do mês, de verdade", async () => {
    await calcularFechamento({ ...BASE, atividades: ATIVIDADES });
    const data = dadosGravadosNoCalcular();

    // Era `{}`. Uma competência que passasse pelo Calcular perdia a segregação por tipo.
    expect(data.receitaPorTipo).toEqual({ REVENDA_MERCADORIA: 6000, SERVICO_ANEXO_III: 4000 });
  });

  it("⚠ não encosta no grupo de colunas do MOTOR — nem para zerar", async () => {
    // `receitaPorAnexo: {}` afirmaria "calculei e não achei anexo nenhum". Este caminho não decide
    // anexo: quem decide, a partir das atividades, é a RFB. Ausente = intocado; no `create` a
    // coluna nasce NULA = "o motor nunca rodou aqui".
    await calcularFechamento({ ...BASE, atividades: ATIVIDADES });
    const data = dadosGravadosNoCalcular();

    for (const coluna of ["receitaPorAnexo", "dasCalculadoLocal", "dasCalculadoLocalProcedencia",
      "aliquotaEfetivaPorAnexo", "vigenciaAliquota"]) {
      expect(Object.prototype.hasOwnProperty.call(data, coluna)).toBe(false);
    }
  });

  it("o retorno cru da simulação continua guardado em `simulacaoSerpro`", async () => {
    // É o campo que PROVA a procedência do valor — e é dele que o backfill da migration se serve.
    await calcularFechamento({ ...BASE, atividades: ATIVIDADES });
    expect(dadosGravadosNoCalcular().simulacaoSerpro.raw).toEqual({ simulado: true });
  });
});

describe("[Motor local] — a marca de procedência viaja com o número", () => {
  it("⚠ grava `dasCalculadoLocalProcedencia: MOTOR_LOCAL` junto do DAS", async () => {
    const r = await calcularApuracaoLocal({ ...BASE });
    expect(r.ok).toBe(true);

    const data = prisma.apuracaoSnapshot.create.mock.calls[0][0].data;
    expect(data.dasCalculadoLocalProcedencia).toBe(PROCEDENCIA_DAS.MOTOR_LOCAL);
    expect(data.dasCalculadoLocal).toBeGreaterThan(0);
    // E a decomposição que sustenta o número vai junto — é ela que o [Calcular] apagava.
    expect(data.receitaPorAnexo).toEqual(expect.any(Object));
    expect(Object.keys(data.receitaPorAnexo).length).toBeGreaterThan(0);
  });

  it("`ehCalculoNosso` só aceita a marca explícita — ausência não é prova", async () => {
    expect(ehCalculoNosso(PROCEDENCIA_DAS.MOTOR_LOCAL)).toBe(true);
    expect(ehCalculoNosso(PROCEDENCIA_DAS.AMBIGUO)).toBe(false);
    // ⚠ O default NÃO é "nosso": linha com valor e sem marca é linha velha, e velha é ambígua.
    expect(ehCalculoNosso(null)).toBe(false);
    expect(ehCalculoNosso(undefined)).toBe(false);
  });
});

describe("[Relatório] — o que a tela recebe sobre a procedência", () => {
  async function oficialDoRelatorio(snapshot) {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue(snapshot);
    const dados = await montarRelatorioFaturamento({ ...BASE });
    return dados.preApurado.oficial;
  }

  it("⚠ snapshot ANTIGO (valor sem marca) continua AMBÍGUO — a tela não pode afirmar de quem é", async () => {
    const oficial = await oficialDoRelatorio({
      estado: "calculada", dasRetornadoSerpro: null, dasSimuladoSerpro: null,
      dasCalculadoLocal: "1234.56", dasCalculadoLocalProcedencia: null,
    });

    expect(oficial.dasCalculadoLocalNoSnapshot).toMatchObject({ valor: 1234.56, procedenciaAmbigua: true });
    expect(oficial.dasSimuladoSerpro).toBeNull();
  });

  it("valor marcado MOTOR_LOCAL NÃO sai no bloco oficial — ele é nosso", async () => {
    // Sair aqui o faria ser lido como "o número da Receita", que é o defeito original pelo avesso.
    const oficial = await oficialDoRelatorio({
      estado: "calculada", dasRetornadoSerpro: null, dasSimuladoSerpro: null,
      dasCalculadoLocal: "999.00", dasCalculadoLocalProcedencia: PROCEDENCIA_DAS.MOTOR_LOCAL,
    });

    expect(oficial.dasCalculadoLocalNoSnapshot).toBeNull();
  });

  it("a simulação chega nomeada, e sem ambiguidade", async () => {
    const oficial = await oficialDoRelatorio({
      estado: "calculada", dasRetornadoSerpro: null, dasSimuladoSerpro: "812.34",
      dasCalculadoLocal: null, dasCalculadoLocalProcedencia: null,
    });

    expect(oficial.dasSimuladoSerpro).toBe(812.34);
    expect(oficial.dasRetornadoSerpro).toBeNull();
    expect(oficial.dasCalculadoLocalNoSnapshot).toBeNull();
  });

  it("marcado AMBIGUO explicitamente também segue ambíguo", async () => {
    const oficial = await oficialDoRelatorio({
      estado: "calculada", dasRetornadoSerpro: null, dasSimuladoSerpro: null,
      dasCalculadoLocal: "77.00", dasCalculadoLocalProcedencia: PROCEDENCIA_DAS.AMBIGUO,
    });

    expect(oficial.dasCalculadoLocalNoSnapshot).toMatchObject({ valor: 77, procedenciaAmbigua: true });
  });
});

async function simulacaoSalva() {
  const out = await calcularFechamento({ ...BASE, atividades: ATIVIDADES });
  const snapshot = { id: 's1', ...out.snapshot };
  prisma.apuracaoSnapshot.findUnique.mockResolvedValue(snapshot);
  return { snapshot, calculoId: out.calculoId };
}

describe('Referência de retificação recuperada do servidor', () => {
  const contexto = { portalClientId: 'sintetica', competencia: '2026-10', retificar: true,
    snapshot: { id: 'snapshot', numeroDeclaracao: 'original' },
    vinculo: { reaberturaReferencia: 'reaberta:teste', contribuinteCnpj: '12345678000199' } };
  const prova = { evento: 'APURACAO_REABERTA', portalClientId: 'sintetica', competencia: '2026-10', snapshotId: 'snapshot', novaRevisao: 'reaberta:teste', estadoAnterior: 'transmitida', numeroDeclaracaoAnterior: 'original', snapshotAnterior: { numeroDeclaracao: 'original' } };
  const banco = () => ({ appSetting: { findMany: jest.fn(async ({ where }) => where.key.startsWith === 'apuracao_reabertura:' ? [{ value: prova }] : []) }, companyMonthlyCircular: { findUnique: jest.fn(async () => null) } });
  it('recusa intenção sem vínculo de reabertura', async () => {
    await expect(conferirReferenciaRetificacao({ ...contexto, vinculo: {} }, banco())).rejects.toMatchObject({ code: 'FS12_INTENCAO_DIVERGENTE' });
  });
  it('recusa referência sem auditoria comprovada', async () => {
    const db = banco(); db.appSetting.findMany.mockResolvedValue([]);
    await expect(conferirReferenciaRetificacao(contexto, db)).rejects.toMatchObject({ code: 'PGDAS_REFERENCIA_RETIFICACAO_INVALIDA' });
  });
  it('aceita somente índice da declaração reaberta, sem ordenar identificadores', async () => {
    await expect(conferirReferenciaRetificacao({ ...contexto, indice: { dados: [{ numeroDeclaracao: 'original' }] } }, banco())).resolves.toBeUndefined();
    for (const numeroDeclaracao of ['0001', '9999']) {
      await expect(conferirReferenciaRetificacao({ ...contexto, indice: { dados: [{ numeroDeclaracao }] } }, banco())).rejects.toMatchObject({ code: 'PGDAS_VERSAO_DIVERGENTE' });
    }
  });
  it('evidência documental divergente impede despacho mesmo com índice anterior igual', async () => {
    const db = banco(); db.companyMonthlyCircular.findUnique.mockResolvedValue({ pgdasNumeroDeclaracao: 'externa' });
    await expect(conferirReferenciaRetificacao({ ...contexto, indice: { dados: [{ numeroDeclaracao: 'original' }] } }, db)).rejects.toMatchObject({ code: 'PGDAS_VERSAO_DIVERGENTE' });
  });
});
describe('Retificações sucessivas com consulta histórica', () => {
  function fixture() {
    const contexto = { portalClientId: 'sintetica', competencia: '2026-10', retificar: true,
      snapshot: { id: 'snapshot', numeroDeclaracao: 'B' },
      vinculo: { reaberturaReferencia: 'reaberta:B', contribuinteCnpj: '12345678000199' } };
    const anterior = { id: 'snapshot', portalClientId: 'sintetica', competencia: '2026-10', estado: 'transmitida',
      numeroDeclaracao: 'B', idempotencyKey: 'calculo-B', transmitidoEm: '2026-11-12T12:00:00Z',
      simulacaoSerpro: { _portalCalculo: { calculoId: 'calculo-B', portalClientId: 'sintetica', competencia: '2026-10', contribuinteCnpj: '12345678000199' },
        _portalTransmissao: { resultado: 'TRANSMITIDA', evidencia: { origem: 'ALTAN', numeroDeclaracao: 'B', competencia: '2026-10', contribuinteCnpj: '12345678000199' } } } };
    const prova = { evento: 'APURACAO_REABERTA', userId: 'contador', portalClientId: 'sintetica', competencia: '2026-10', snapshotId: 'snapshot', novaRevisao: 'reaberta:B', revisaoAnterior: 'calculo-B', estadoAnterior: 'transmitida', numeroDeclaracaoAnterior: 'B', snapshotAnterior: anterior };
    const consulta = { versao: 1, portalClientId: 'sintetica', competencia: '2026-10', cnpj: '12345678000199', servico: 'CONSDECLARACAO13', atorId: 'contador', numeroDeclaracao: 'A', consultadoEm: '2026-11-11T12:00:00Z' };
    const db = { appSetting: { findMany: jest.fn(async ({ where }) => [{ value: where.key.startsWith === 'apuracao_reabertura:' ? prova : consulta }]) },
      companyMonthlyCircular: { findUnique: jest.fn(async () => ({ pgdasNumeroDeclaracao: 'B' })) } };
    return { contexto, anterior, prova, consulta, db };
  }
  it('permite B para C após A para B comprovada, sem ordenar números', async () => {
    const f = fixture(); f.consulta.numeroDeclaracao = '9999';
    await expect(conferirReferenciaRetificacao(f.contexto, f.db)).resolves.toBeUndefined();
  });
  it.each(['tempo ausente', 'tempo igual', 'consulta posterior', 'autoria', 'calculo', 'empresa', 'pa', 'cnpj', 'resultado', 'numero', 'revisao'])('mantém bloqueio com %s', async caso => {
    const f = fixture();
    if (caso === 'tempo ausente') { delete f.anterior.transmitidoEm; f.anterior.updatedAt = '2026-11-20T12:00:00Z'; }
    if (caso === 'tempo igual') f.consulta.consultadoEm = f.anterior.transmitidoEm;
    if (caso === 'consulta posterior') { f.consulta.numeroDeclaracao = 'C'; f.consulta.consultadoEm = '2026-11-13T12:00:00Z'; }
    if (caso === 'autoria') delete f.prova.userId;
    if (caso === 'calculo') f.anterior.simulacaoSerpro._portalCalculo.calculoId = 'outro';
    if (caso === 'empresa') f.anterior.portalClientId = 'outra';
    if (caso === 'pa') f.anterior.simulacaoSerpro._portalTransmissao.evidencia.competencia = '2026-09';
    if (caso === 'cnpj') f.anterior.simulacaoSerpro._portalTransmissao.evidencia.contribuinteCnpj = '00000000000100';
    if (caso === 'resultado') f.anterior.simulacaoSerpro._portalTransmissao.resultado = 'RESULTADO_INCERTO';
    if (caso === 'numero') f.anterior.simulacaoSerpro._portalTransmissao.evidencia.numeroDeclaracao = 'A';
    if (caso === 'revisao') f.prova.revisaoAnterior = 'outra';
    await expect(conferirReferenciaRetificacao(f.contexto, f.db)).rejects.toMatchObject({ code: 'PGDAS_VERSAO_DIVERGENTE' });
  });
  it.each(['circular', 'indice'])('consulta antiga superada não dispensa %s atual', async fonte => {
    const f = fixture();
    if (fonte === 'circular') f.db.companyMonthlyCircular.findUnique.mockResolvedValue({ pgdasNumeroDeclaracao: 'C' });
    else f.contexto.indice = { dados: [{ numeroDeclaracao: 'C' }] };
    await expect(conferirReferenciaRetificacao(f.contexto, f.db)).rejects.toMatchObject({ code: 'PGDAS_VERSAO_DIVERGENTE' });
  });
});

describe('Vínculo entre simulação e fechamento', () => {
  it('transmissão interativa recusa cálculo ainda não confirmado antes de consultar', async () => {
    const { calculoId } = await simulacaoSalva();
    await expect(transmitirFechamento({ ...BASE, calculoId, transmissaoInterativa: true })).rejects.toMatchObject({ code: 'ESTADO_INVALIDO' });
    expect(mockIndice).not.toHaveBeenCalled(); expect(mockTransmitir).not.toHaveBeenCalled();
  });
  it('recusa caixa antes de qualquer consulta externa', async () => {
    await expect(calcularFechamento({...BASE, atividades: ATIVIDADES, regimeApuracao:'CAIXA'})).rejects.toMatchObject({code:'REGIME_APURACAO_NAO_SUPORTADO'});
    expect(mockSimular).not.toHaveBeenCalled(); expect(mockIndice).not.toHaveBeenCalled();
  });
  it('não fecha valores editados e preserva o snapshot', async () => {
    const {calculoId} = await simulacaoSalva();
    await expect(salvarFechamento({...BASE, calculoId, atividades:[{...ATIVIDADES[0],valorInterno:20000}]})).rejects.toMatchObject({code:'CALCULO_DESATUALIZADO'});
    expect(prisma.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();
  });
  it('recusa token de outra empresa, antigo ou ausente antes de consultar', async () => {
    const {calculoId} = await simulacaoSalva();
    semearOpcao('outra', COMPETENCIA);
    for (const args of [{...BASE},{...BASE,calculoId:'antigo'},{...BASE,calculoId,portalClientId:'outra'}]) {
      await expect(transmitirFechamento(args)).rejects.toMatchObject({code:'CALCULO_DESATUALIZADO'});
    }
    expect(mockIndice).not.toHaveBeenCalled(); expect(mockTransmitir).not.toHaveBeenCalled();
  });
  it.each([{}, {dados:'invalido'}, {dados:{}}])('não confunde índice inválido com ausência: %j', async indice => {
    const {calculoId} = await simulacaoSalva(); mockIndice.mockResolvedValue(indice);
    await expect(transmitirFechamento({...BASE,calculoId})).rejects.toMatchObject({code:'CONSULTA_DECLARACAO_FALHOU'});
    expect(mockTransmitir).not.toHaveBeenCalled();
    expect(prisma.apuracaoSnapshot.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({estado:'calculada'})}));
  });
  it('aceita negativa oficial HTTP 400 antes da transmissão explicitamente solicitada', async () => {
    const {calculoId} = await simulacaoSalva();
    mockIndice.mockRejectedValueOnce(Object.assign(new Error('Negativa'), {
      code: 'SERPRO_BUSINESS_ERROR', status: 400,
      details: { dados: '', mensagens: [{ codigo: '[EntradaIncorreta-PGDASD-MSG_ISN_005]' }] },
    }));
    await transmitirFechamento({...BASE, calculoId});
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
  });
  it('não transforma outra recusa HTTP em permissão para transmitir', async () => {
    const {calculoId} = await simulacaoSalva();
    const erro = Object.assign(new Error('Recusa'), { code: 'SERPRO_BUSINESS_ERROR', status: 400, details: { dados: '' } });
    mockIndice.mockRejectedValueOnce(erro);
    await expect(transmitirFechamento({...BASE, calculoId})).rejects.toBe(erro);
    expect(mockTransmitir).not.toHaveBeenCalled();
  });
  it('reserva exclusiva impede duas transmissões concorrentes', async () => {
    const {calculoId} = await simulacaoSalva();
    prisma.apuracaoSnapshot.updateMany.mockResolvedValueOnce({count:1}).mockResolvedValueOnce({count:0});
    const results = await Promise.allSettled([transmitirFechamento({...BASE,calculoId}),transmitirFechamento({...BASE,calculoId})]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
  });
  it('timeout após envio mantém incerteza e impede novo envio', async () => {
    const {snapshot,calculoId} = await simulacaoSalva(); mockTransmitir.mockRejectedValueOnce(new Error('timeout'));
    await expect(transmitirFechamento({...BASE,calculoId})).rejects.toMatchObject({code:'TRANSMISSAO_RESULTADO_INCERTO'});
    expect(prisma.apuracaoSnapshot.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({estado:'erro_transmissao'})}));
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({...snapshot,estado:'erro_transmissao'});
    await expect(transmitirFechamento({...BASE,calculoId})).rejects.toMatchObject({code:'TRANSMISSAO_PENDENTE_CONFERENCIA'});
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
  });
  it('simulação que perde CAS não grava suas premissas na memória', async () => {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({id:'s1',estado:'calculada',idempotencyKey:'old'});
    prisma.apuracaoSnapshot.updateMany.mockResolvedValueOnce({count:0});
    await expect(calcularFechamento({...BASE,atividades:ATIVIDADES})).rejects.toMatchObject({code:'CALCULO_DESATUALIZADO'});
    expect(salvarConfigMemory).not.toHaveBeenCalled();
  });
  it('motor local não sobrescreve transmissão reservada', async () => {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({id:'s1',estado:'transmitindo',idempotencyKey:'reservado'});
    await expect(calcularApuracaoLocal({...BASE})).rejects.toMatchObject({code:'TRANSMISSAO_PENDENTE_CONFERENCIA'});
    expect(prisma.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();
  });
  it('reabertura invalida token da declaração anterior', async () => {
    const {snapshot} = await simulacaoSalva(); prisma.apuracaoSnapshot.findUnique.mockResolvedValue({...snapshot,estado:'transmitida'});
    const out = await reabrirFechamento(BASE);
    expect(out.snapshot.estado).toBe('aberta');
    expect(prisma.apuracaoSnapshot.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({estado:'aberta',idempotencyKey:expect.stringMatching(/^reaberta:/)})}));
    expect(prisma.appSetting.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ value: expect.objectContaining({ evento: 'APURACAO_REABERTA', estadoAnterior: 'transmitida', estadoAtual: 'aberta', motivo: null }) }) }));
  });
  it('reabertura registra motivo e autoria na mesma transação', async () => {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({ id: 's1', estado: 'transmitida', idempotencyKey: 'anterior', numeroDeclaracao: 'declaracao-1' });
    await reabrirFechamento({ ...BASE, userId: 'contador-1', motivo: '  Receita posterior  ' });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.appSetting.create).toHaveBeenCalledWith({ data: expect.objectContaining({ value: expect.objectContaining({ userId: 'contador-1', motivo: 'Receita posterior', revisaoAnterior: 'anterior', numeroDeclaracaoAnterior: 'declaracao-1' }) }) });
  });
  it('recálculo legado conserva reabertura no vínculo e recusa comando original', async () => {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({ id: 's1', portalClientId: BASE.portalClientId,
      competencia: BASE.competencia, estado: 'aberta', idempotencyKey: 'reaberta:referencia-persistida' });
    const { snapshot, calculoId } = await simulacaoSalva();
    expect(snapshot.simulacaoSerpro._portalCalculo.reaberturaReferencia).toBe('reaberta:referencia-persistida');
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue(snapshot);
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'FS12_INTENCAO_DIVERGENTE' });
    expect(mockTransmitir).not.toHaveBeenCalled();
  });
  it('conflito de revisão impede auditoria e segunda transição', async () => {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({ id: 's1', estado: 'transmitida', idempotencyKey: 'anterior' });
    prisma.apuracaoSnapshot.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(reabrirFechamento(BASE)).rejects.toMatchObject({ code: 'CALCULO_DESATUALIZADO' });
    expect(prisma.appSetting.create).not.toHaveBeenCalled();
  });
  it('falha da auditoria rejeita a transação, sem anunciar reabertura', async () => {
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({ id: 's1', estado: 'transmitida', idempotencyKey: 'anterior' });
    prisma.appSetting.create.mockRejectedValueOnce(new Error('auditoria indisponível'));
    await expect(reabrirFechamento(BASE)).rejects.toThrow('auditoria indisponível');
  });
  it('transmissão reutiliza listas vazias aceitas, sem consultar RBT novamente', async () => {
    lerPeriodosAceitos.mockResolvedValueOnce({receitas:[],folhas:[]});
    const {calculoId} = await simulacaoSalva(); getRbt12.mockClear();
    await transmitirFechamento({...BASE,calculoId});
    expect(mockTransmitir).toHaveBeenCalledWith(expect.objectContaining({receitasBrutasAnteriores:[],folhasSalario:[],regimeApuracao:'COMPETENCIA'}));
    expect(getRbt12).not.toHaveBeenCalled();
  });
  it.each(['retorno textual', [{id:1}]])('preserva retorno cru sem converter forma: %j', async raw => {
    mockSimular.mockResolvedValueOnce({dasValor:812,raw});
    await calcularFechamento({...BASE,atividades:ATIVIDADES});
    expect(dadosGravadosNoCalcular().simulacaoSerpro.raw).toEqual(raw);
  });
});

describe('Resultados fiscais e autoria da declaração', () => {
  it('falha de leitura documental posterior não muda transmissão comprovada para incerta', async () => {
    const { calculoId } = await simulacaoSalva();
    prisma.guide.findFirst.mockRejectedValueOnce(new Error('SYNTHETIC_DOCUMENT_READ_FAILURE'));
    const out = await transmitirFechamento({ ...BASE, calculoId, somenteDocumentosFaltantes: true });
    expect(out).toMatchObject({ ok: true, transmissao: { confirmada: true }, snapshot: { estado: 'transmitida' },
      posTransmissao: { extrato: { ok: false }, guia: { ok: false } } });
    expect(prisma.apuracaoSnapshot.updateMany.mock.calls.some(([a]) => a.data.estado === 'erro_transmissao')).toBe(false);
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
  });
  it('índice externo não atribui a declaração ao cálculo local nem retransmite', async () => {
    const { snapshot, calculoId } = await simulacaoSalva();
    mockIndice.mockResolvedValue({ dados: { declaracoes: [{ numeroDeclaracao: 'EXTERNA-FIXTURE' }] } });
    const out = await transmitirFechamento({ ...BASE, calculoId });
    expect(out).toMatchObject({ ok: true, jaDeclarado: true, origem: 'EXTERNA', snapshot: { estado: snapshot.estado } });
    expect(mockTransmitir).not.toHaveBeenCalled();
    const write = prisma.apuracaoSnapshot.update.mock.calls.at(-1)[0];
    expect(write.where).toMatchObject({ idempotencyKey: calculoId, estado: 'transmitindo' });
    expect(write.data).not.toHaveProperty('numeroDeclaracao');
    expect(write.data).not.toHaveProperty('transmitidoEm');
    expect(write.data.simulacaoSerpro).toEqual(snapshot.simulacaoSerpro);
  });
  it.each([{ numeroDeclaracao: null }, { indicadorTransmissao: false }, { desfecho: { confirmada: false } }])('resposta não comprovada permanece incerta: %j', async alteracao => {
    const { calculoId } = await simulacaoSalva();
    mockTransmitir.mockResolvedValueOnce({ numeroDeclaracao: 'D1', indicadorTransmissao: true, desfecho: { confirmada: true }, ...alteracao });
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
    expect(prisma.apuracaoSnapshot.updateMany.mock.calls.at(-1)[0].data.estado).toBe('erro_transmissao');
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
  });
  it('resposta comprovada e falha na gravação não repetem transmissão', async () => {
    const { calculoId } = await simulacaoSalva();
    prisma.apuracaoSnapshot.update.mockRejectedValueOnce(new Error('SYNTHETIC_PERSISTENCE_FAILURE'));
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
    expect(prisma.apuracaoSnapshot.updateMany.mock.calls.at(-1)[0].data.estado).toBe('erro_transmissao');
  });
  it('marca externa manual impede despacho sem se tornar prova oficial', async () => {
    const { calculoId } = await simulacaoSalva();
    prisma.entregaObrigacaoArquivo.findUnique.mockResolvedValueOnce({ transmitidaEm: new Date() });
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'PGDAS_APURACAO_EXTERNA' });
    expect(mockTransmitir).not.toHaveBeenCalled();
  });
});

describe('Conferência explícita de transmissão incerta',()=>{
 it('índice vazio mantém bloqueio e não transmite',async()=>{
  const {snapshot}=await simulacaoSalva();prisma.apuracaoSnapshot.findUnique.mockResolvedValue({...snapshot,estado:'erro_transmissao'});
  expect(await conferirTransmissaoFechamento(BASE)).toMatchObject({ok:true,confirmada:false});
  expect(prisma.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();expect(mockTransmitir).not.toHaveBeenCalled();
 });
 it('índice localizado não prova autoria do cálculo nem libera tentativa incerta',async()=>{
  const {snapshot}=await simulacaoSalva();prisma.apuracaoSnapshot.findUnique.mockResolvedValue({...snapshot,estado:'erro_transmissao'});mockIndice.mockResolvedValue({dados:{declaracoes:[{numeroDeclaracao:'D1'}]}});
  expect(await conferirTransmissaoFechamento(BASE)).toMatchObject({ok:true,confirmada:false,declaracaoLocalizada:true});
  expect(prisma.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();
  expect(mockTransmitir).not.toHaveBeenCalled();
 });
});

it('declaração anterior nunca comprova a entrega de retificadora incerta',async()=>{
 const {snapshot}=await simulacaoSalva();prisma.apuracaoSnapshot.findUnique.mockResolvedValue({...snapshot,estado:'erro_transmissao',simulacaoSerpro:{...snapshot.simulacaoSerpro,_portalTransmissao:{retificar:true}}});mockIndice.mockResolvedValue({dados:[{numeroDeclaracao:'original'}]});
 expect(await conferirTransmissaoFechamento(BASE)).toMatchObject({confirmada:false});expect(prisma.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();expect(mockIndice).not.toHaveBeenCalled();
});

it('opção comprovada CAIXA não é contornada omitindo regime no formulário',async()=>{
 prisma.cadastroFiscal.findUnique.mockResolvedValue({regimeApuracao:'CAIXA'});
 semearOpcao(PORTAL_ID, COMPETENCIA, 'CAIXA');
 await expect(calcularFechamento({...BASE,atividades:ATIVIDADES})).rejects.toMatchObject({code:'REGIME_APURACAO_NAO_SUPORTADO'});expect(mockSimular).not.toHaveBeenCalled();
});

// O caminho posterior à transmissão também é simulado: nenhum PDF ou extrato fiscal real.
jest.mock("../../../../fiscal/serpro/SerproPgdasDeclaracaoService.js", () => ({
  syncPgdasByCompetencia: jest.fn(async () => { throw new Error("Extrato indisponível no transporte simulado"); }),
}));
jest.mock("../../../../fiscal/serpro/CaptureSerproGuidesService.js", () => ({
  capturePgdasGuideForCompany: jest.fn(async () => { throw new Error("Guia indisponível no transporte simulado"); }),
}));
import { recuperarCalculo } from "../RecuperacaoCalculo.js";

describe('E1: contrato do fechamento com transporte sintético, sem homologação numérica fiscal', () => {
  it.each([false, true])('segregações III/IV, ISS retido e folha aplicável=%s chegam ao payload e à prova salva', async sujeitoFatorR => {
    // IDs do catálogo versionado AtividadePgdasdSeeds: 15/12 = retenção III,
    // 17 = IV interno e 30 = III exterior. Nenhuma alíquota é definida aqui.
    const atividades = [
      { idAtividade:sujeitoFatorR ? 12 : 15, anexoImplicito:'III', sujeitoFatorR, valorInterno:4000, valorExterno:0 },
      { idAtividade:17, anexoImplicito:'IV', sujeitoFatorR:false, valorInterno:5000, valorExterno:0 },
      { idAtividade:30, anexoImplicito:'III', sujeitoFatorR:false, valorInterno:0, valorExterno:1000 },
    ];
    const folhaMensal12 = Array.from({ length:12 }, (_, i) => ({
      pa:new Date(Date.UTC(2025, 5 + i, 1)).toISOString().slice(0, 7), valor:i === 0 ? 0 : 2000,
    }));
    const payloads = [];
    const { buildDeclaracaoPayload } = jest.requireActual('../../../../fiscal/serpro/PgdasSimulacaoService.js');
    mockSimular.mockImplementationOnce(async args => {
      payloads.push(buildDeclaracaoPayload({ ...args, indicadorTransmissao:false }));
      return { dasValor:812.34, raw:{ synthetic:true } };
    });
    const result = await calcularFechamento({ ...BASE, atividades, folhaMensal12 });
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ pa:202606, indicadorTransmissao:false,
      declaracao:{ receitaPaCompetenciaInterno:9000, receitaPaCompetenciaExterno:1000,
        estabelecimentos:[{ atividades:[
          { idAtividade:sujeitoFatorR ? 12 : 15, valorAtividade:4000 },
          { idAtividade:17, valorAtividade:5000 },
          { idAtividade:30, valorAtividade:1000 },
        ] }] } });
    if (sujeitoFatorR) {
      expect(payloads[0].declaracao.folhasSalario).toEqual(folhaMensal12.map(f => ({ pa:Number(f.pa.replace('-', '')), valor:f.valor })));
    } else {
      expect(payloads[0].declaracao).not.toHaveProperty('folhasSalario');
    }
    expect(result.snapshot.atividadesEscolhidas).toEqual(atividades);
    expect(result.snapshot.simulacaoSerpro._portalCalculo.formulario.folhaMensal12).toEqual(folhaMensal12);
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({ id:'segregacao', ...result.snapshot });
    const saved = await salvarFechamento({ ...BASE, atividades, folhaMensal12, calculoId:result.calculoId, userId:'contador-test' });
    expect(saved.snapshot.estado).toBe('fechada');
    // Trocar só a segregação, mesmo mantendo o total, exige novo cálculo.
    await expect(salvarFechamento({ ...BASE, folhaMensal12, calculoId:result.calculoId,
      atividades:atividades.map((a, i) => i === 0 ? { ...a, idAtividade:14 } : a),
    })).rejects.toMatchObject({ code:'CALCULO_DESATUALIZADO' });
    expect(mockTransmitir).not.toHaveBeenCalled();
  });

  it('ausência de atividades não autoriza zero; declaração explícita sem receita salva zero sem transmitir', async () => {
    prisma.portalInvoice.findMany.mockResolvedValue([]);
    prisma.portalInvoice.aggregate.mockResolvedValue({ _sum:{ total:0 } });
    await expect(calcularFechamento({ ...BASE, atividades:[] })).rejects.toMatchObject({ code:'NO_ATIVIDADES' });
    expect(mockSimular).not.toHaveBeenCalled();
    mockSimular.mockResolvedValueOnce({ dasValor:0, raw:{ synthetic:true } });
    const result = await calcularFechamento({ ...BASE, atividades:[], semMovimento:true });
    expect(result).toMatchObject({ ok:true, dasValor:0, snapshot:{ estado:'calculada', receitaInterna:0, receitaExterna:0, dasSimuladoSerpro:0 } });
    expect(mockSimular).toHaveBeenCalledWith(expect.objectContaining({ permitirSemMovimento:true }));
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue({ id:'zero', ...result.snapshot });
    expect((await salvarFechamento({ ...BASE, atividades:[], calculoId:result.calculoId })).snapshot.estado).toBe('fechada');
    expect(mockTransmitir).not.toHaveBeenCalled();
  });

  it('cálculo de junho não fecha nem transmite julho e não modifica o snapshot', async () => {
    const { calculoId } = await simulacaoSalva();
    semearOpcao(PORTAL_ID, '2026-07');
    await expect(salvarFechamento({ ...BASE, competencia:'2026-07', atividades:ATIVIDADES, calculoId })).rejects.toMatchObject({ code:'CALCULO_DESATUALIZADO' });
    await expect(transmitirFechamento({ ...BASE, competencia:'2026-07', calculoId })).rejects.toMatchObject({ code:'CALCULO_DESATUALIZADO' });
    expect(prisma.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();
    expect(mockIndice).not.toHaveBeenCalled();
    expect(mockTransmitir).not.toHaveBeenCalled();
  });
});
const indice027 = { status: 200, dados: '', mensagens: [{ codigo: '[Aviso-PGDASD-MSG_ISN_027]', texto: 'Não há declarações transmitidas para os parâmetros informados.' }] };

describe('Fluxo completo de transmissão com negativa MSG_ISN_027 (provedores simulados)', () => {
  it('consulta índice, transmite uma única vez e conserva confirmação mesmo se guia/extrato falharem', async () => {
    const { snapshot, calculoId } = await simulacaoSalva();
    mockIndice.mockResolvedValueOnce(indice027);
    const result = await transmitirFechamento({ ...BASE, calculoId });
    expect(mockIndice).toHaveBeenCalledTimes(1);
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
    expect(mockTransmitir).toHaveBeenCalledWith(expect.objectContaining({ competencia: COMPETENCIA, atividades: snapshot.atividadesEscolhidas, tipoDeclaracao: 1 }));
    expect(result).toMatchObject({ ok: true, jaDeclarado: false, numeroDeclaracao: 'D1', dasValor: 812, snapshot: { estado: 'transmitida', numeroDeclaracao: 'D1' }, posTransmissao: { extrato: { skipped: true }, guia: { skipped: true } } });
    expect(prisma.apuracaoSnapshot.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ estado: 'transmitida', dasRetornadoSerpro: 812, numeroDeclaracao: 'D1' }) }));
  });
  it.each([
    { ...indice027, dados: '{}' },
    { ...indice027, mensagens: [...indice027.mensagens, { codigo: 'Erro-PGDASD' }] },
    { ...indice027, status: 503 },
  ])('índice ambíguo não transmite e mantém cálculo recuperável %#', async indice => {
    const { snapshot, calculoId } = await simulacaoSalva();
    mockIndice.mockResolvedValueOnce(indice);
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'CONSULTA_DECLARACAO_FALHOU' });
    expect(mockTransmitir).not.toHaveBeenCalled();
    // Reconstitui as escritas realmente solicitadas pelo serviço, inclusive reserva e rollback.
    let persistido = { ...snapshot };
    for (const [arg] of prisma.apuracaoSnapshot.updateMany.mock.calls) persistido = { ...persistido, ...arg.data };
    const out = recuperarCalculo(persistido, { ...BASE, cnpj: '34627370000175', regimeApuracao: 'COMPETENCIA', contextoOrigem: snapshot.simulacaoSerpro._portalCalculo.contextoOrigem });
    expect(out.calculoRecuperavel).toMatchObject({ calculoId, dasValor: 812.34, formulario: snapshot.simulacaoSerpro._portalCalculo.formulario });
    expect(persistido.estado).toBe('calculada');
  });
  it('timeout após a transmissão mockada nunca libera o cálculo para repetir envio', async () => {
    const { snapshot, calculoId } = await simulacaoSalva();
    mockIndice.mockResolvedValueOnce(indice027);
    mockTransmitir.mockRejectedValueOnce(new Error('timeout simulado após envio'));
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'TRANSMISSAO_RESULTADO_INCERTO' });
    let persistido = { ...snapshot };
    for (const [arg] of prisma.apuracaoSnapshot.updateMany.mock.calls) persistido = { ...persistido, ...arg.data };
    expect(persistido.estado).toBe('erro_transmissao');
    expect(recuperarCalculo(persistido, { ...BASE, cnpj: '34627370000175', regimeApuracao: 'COMPETENCIA', contextoOrigem: snapshot.simulacaoSerpro._portalCalculo.contextoOrigem }).calculoRecuperavel).toBeNull();
    prisma.apuracaoSnapshot.findUnique.mockResolvedValue(persistido);
    await expect(transmitirFechamento({ ...BASE, calculoId })).rejects.toMatchObject({ code: 'TRANSMISSAO_PENDENTE_CONFERENCIA' });
    expect(mockTransmitir).toHaveBeenCalledTimes(1);
  });
});

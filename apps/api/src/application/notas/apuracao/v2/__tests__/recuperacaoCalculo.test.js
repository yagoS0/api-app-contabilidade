jest.mock("../../../../../infrastructure/db/prisma.js", () => ({ prisma: {} }));
jest.mock('../../../../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js', () => ({ lerFontesRbt12: jest.fn(async (db) => {
  const { rbt12, detalhePorMes, evidencia } = await db.historicoRbt();
  return { manifesto: JSON.stringify({ rbt12, detalhePorMes, evidencia }) };
}) }));
import { lerFontesRbt12 } from '../../../../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { recuperarCalculo, contextoOrigemCalculo } from "../RecuperacaoCalculo.js";
import { criarVinculoCalculo, hashCalculo } from "../CalculoConfirmado.js";
const contexto = { versao: 1, hash: "a".repeat(64), contribuinteCnpj: "12345678000190", regimeApuracao: "COMPETENCIA" };
const formulario = { atividades: [{ idAtividade: 1, valorInterno: 100 }], folhaMensal12: [{ pa: 202609, valor: 800 }], regimeApuracao: "COMPETENCIA" };
function fixture(comOrigem = true) {
  let vinculo = criarVinculoCalculo({ portalClientId: "p1", competencia: "2026-10", formulario, receitasBrutasAnteriores: [], folhasSalario: [], contribuinteCnpj: contexto.contribuinteCnpj, contratanteCnpj: "87654321000190" });
  if (comOrigem) {
    const { calculoId, ...dados } = vinculo;
    dados.contextoOrigem = contexto;
    vinculo = { ...dados, calculoId: `fech:v1:test:${hashCalculo(dados)}` };
  }
  return { estado: "calculada", idempotencyKey: vinculo.calculoId, atividadesEscolhidas: formulario.atividades, folhaMensal12: formulario.folhaMensal12, dasSimuladoSerpro: "6.00", rbt12: "100.00", simulacaoSerpro: { _portalCalculo: vinculo } };
}
const atuais = { portalClientId: "p1", competencia: "2026-10", cnpj: contexto.contribuinteCnpj, regimeApuracao: "COMPETENCIA", contextoOrigem: contexto };
function transmitida(valor = 100) {
  const form = { ...formulario, atividades: [{ idAtividade: 1, valorInterno: valor, valorExterno: 0 }] };
  const vinculo = criarVinculoCalculo({ ...atuais, contribuinteCnpj: atuais.cnpj, formulario: form });
  return { ...fixture(), portalClientId: 'p1', competencia: '2026-10', estado: 'transmitida',
    numeroDeclaracao: 'declaracao-1', idempotencyKey: vinculo.calculoId, atividadesEscolhidas: form.atividades,
    simulacaoSerpro: { _portalCalculo: vinculo, _portalTransmissao: { resultado: 'TRANSMITIDA',
      evidencia: { origem: 'ALTAN', contribuinteCnpj: atuais.cnpj, competencia: atuais.competencia, numeroDeclaracao: 'declaracao-1' } } } };
}
test.each([0, 123.45])('formulário transmitido %s é somente leitura da revisão comprovada', valor => {
  const s = transmitida(valor);
  const r = recuperarCalculo(s, { ...atuais, contextoOrigem: { ...contexto, hash: 'b'.repeat(64) } });
  expect(r.calculoRecuperavel).toBeNull();
  expect(r.formularioTransmitido).toMatchObject({ portalClientId: 'p1', competencia: '2026-10',
    revisao: s.idempotencyKey, numeroDeclaracao: 'declaracao-1', formulario: { atividades: [{ valorInterno: valor, valorExterno: 0 }] } });
  expect(r.formularioTransmitido).not.toHaveProperty('calculoId');
  r.formularioTransmitido.formulario.atividades[0].valorInterno = 999;
  expect(s.atividadesEscolhidas[0].valorInterno).toBe(valor);
});
test.each(['empresa', 'pa', 'calculo', 'formulario', 'numero', 'cnpj', 'resultado', 'evidencia'])('não projeta formulário transmitido divergente: %s', campo => {
  const s = transmitida();
  if (campo === 'empresa') s.portalClientId = 'p2';
  if (campo === 'pa') s.competencia = '2026-09';
  if (campo === 'calculo') s.idempotencyKey = 'outra-revisao';
  if (campo === 'formulario') s.atividadesEscolhidas = [{ valorInterno: 999 }];
  if (campo === 'numero') s.numeroDeclaracao = 'outra';
  if (campo === 'cnpj') s.simulacaoSerpro._portalTransmissao.evidencia.contribuinteCnpj = '99999999000199';
  if (campo === 'resultado') s.simulacaoSerpro._portalTransmissao.resultado = 'RESULTADO_INCERTO';
  if (campo === 'evidencia') delete s.simulacaoSerpro._portalTransmissao.evidencia;
  expect(recuperarCalculo(s, atuais)).toMatchObject({ calculoRecuperavel: null, formularioTransmitido: null,
    calculoRecuperacaoMotivo: expect.stringMatching(/indisponível/) });
});
test("recupera resultado e formulário confirmado sem substituir pela sugestão atual", () => {
  const snapshot = fixture();
  const r = recuperarCalculo(snapshot, { ...atuais, atividades: [{ idAtividade: 999 }] });
  expect(r.calculoRecuperavel).toEqual({ calculoId: snapshot.idempotencyKey, dasValor: 6, rbt12: 100, formulario, estado: "calculada", intencao: 'ORIGINAL', tributos: null });
  r.calculoRecuperavel.formulario.atividades[0].valorInterno = 999;
  expect(snapshot.atividadesEscolhidas[0].valorInterno).toBe(100);
});
test("legado íntegro conserva resultado visual sem token fiscal", () => {
  const r = recuperarCalculo(fixture(false), atuais);
  expect(r.calculoRecuperavel).toBeNull();
  expect(r.calculoSalvo).toMatchObject({ dasValor: 6, formulario });
  expect(r.calculoSalvo).not.toHaveProperty("calculoId");
  expect(r.calculoRecuperacaoMotivo).toMatch(/Não pode fechar ou transmitir/);
});

test('repartição recuperada exige soma íntegra do cálculo validado', () => {
  const snapshot = fixture();
  snapshot.simulacaoSerpro.raw = { valoresDevidos: [{ codigoTributo: 1001, valor: 2 }, { codigoTributo: 1010, valor: 4 }] };
  expect(recuperarCalculo(snapshot, atuais).calculoRecuperavel.tributos).toEqual([
    { codigo: 1001, nome: 'IRPJ', valor: 2 }, { codigo: 1010, nome: 'ISS', valor: 4 },
  ]);
  snapshot.simulacaoSerpro.raw.valoresDevidos[0].valor = 3;
  expect(recuperarCalculo(snapshot, atuais).calculoRecuperavel.tributos).toBeNull();
});

test('reabertura íntegra recupera intenção retificadora sem liberar estado incerto ou transmitido', () => {
  const snapshot = fixture();
  const { calculoId, ...vinculo } = snapshot.simulacaoSerpro._portalCalculo;
  vinculo.reaberturaReferencia = 'reaberta:revisao-anterior';
  snapshot.idempotencyKey = `fech:v1:test:${hashCalculo(vinculo)}`;
  snapshot.simulacaoSerpro._portalCalculo = { ...vinculo, calculoId: snapshot.idempotencyKey };
  expect(recuperarCalculo(snapshot, atuais).calculoRecuperavel.intencao).toBe('RETIFICACAO');
  for (const estado of ['transmitida', 'transmitindo', 'erro_transmissao'])
    expect(recuperarCalculo({ ...snapshot, estado }, atuais).calculoRecuperavel).toBeNull();
});
test.each(["transmitindo", "erro_transmissao", "transmitida", "aberta"])("não recupera estado %s", estado => {
  expect(recuperarCalculo({ ...fixture(), estado }, atuais).calculoRecuperavel).toBeNull();
});
test.each([null, undefined, "", NaN, Infinity, -1])("não promove DAS inválido %s", dasSimuladoSerpro => {
  expect(recuperarCalculo({ ...fixture(), dasSimuladoSerpro }, atuais).calculoRecuperavel).toBeNull();
});
test.each([
  { cnpj: "00000000000000" }, { regimeApuracao: "CAIXA" }, { contextoOrigem: null },
  { contextoOrigem: { ...contexto, hash: "b".repeat(64) } }, { competencia: "2026-09" }, { portalClientId: "p2" },
])("não recupera dados fiscais divergentes %#", alteracao => {
  expect(recuperarCalculo(fixture(), { ...atuais, ...alteracao }).calculoRecuperavel).toBeNull();
});
test("vínculo adulterado não oferece nem resultado validado readonly", () => {
  const snapshot = fixture();
  snapshot.simulacaoSerpro._portalCalculo.contextoOrigem = { ...contexto, hash: "b".repeat(64) };
  expect(recuperarCalculo(snapshot, atuais)).not.toHaveProperty("calculoSalvo");
});
function banco() {
  const notas = [{ id: "n1", competencia: new Date("2026-10-01"), total: "100.00", itens: [{ id: "i1", valor: "100.00", tipoReceita: "SERVICO", flagExportacao: false }] }];
  const cadastro = { regime: "SIMPLES_NACIONAL", regimeApuracao: "COMPETENCIA", cnaesSecundarios: ["2", "1"] };
  const db = {
    historicoRbt: jest.fn(async () => ({ rbt12: 100, detalhePorMes: [{ pa: "2026-09", valorInterno: 100, valorExterno: 0 }], origem: "EXTRATO_PGDAS" })),
    portalClient: { findUnique: jest.fn(async () => ({ cnpj: contexto.contribuinteCnpj, companyId: "c1" })) },
    cadastroFiscal: { findUnique: jest.fn(async () => cadastro) },
    appSetting: { findUnique: jest.fn(async () => null) }, // Consulta de legado não fabrica comprovação.
    company: { findUnique: jest.fn(async () => ({ cnpj: contexto.contribuinteCnpj, regimeTributario: "SIMPLES_NACIONAL", cnaesSecundarios: [] })) },
    portalInvoice: { findMany: jest.fn(async () => notas) },
    rbtExtratoCache: { findUnique: jest.fn(async () => ({ rbt12: "100.00", detalhePorMes: [], origem: "PARCIAL_LOCAL" })) },
    accountingEntry: { findMany: jest.fn(async () => []) },
  };
  db.$transaction = jest.fn(async fn => fn(db));
  return { db, notas, cadastro };
}
test("fingerprint estável, somente leitura e isolado por empresa/competência", async () => {
  const { db, notas } = banco();
  const input = { portalClientId: "p1", competencia: "2026-10" };
  const a = await contextoOrigemCalculo(input, db);
  expect(await contextoOrigemCalculo(input, db)).toEqual(a);
  expect(lerFontesRbt12).toHaveBeenCalledWith(db, input);
  expect(db.rbtExtratoCache.findUnique).not.toHaveBeenCalled();
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead" });
  expect(db.portalInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { clientId: "p1", papel: "EMIT", statusEfetivo: "autorizada", competencia: { gte: new Date("2025-10-01"), lt: new Date("2026-11-01") } } }));
  notas[0].itens[0].tipoReceita = "OUTRA_CLASSIFICACAO";
  expect((await contextoOrigemCalculo(input, db)).hash).not.toBe(a.hash);
});
test("mudança de data, receita histórica, cadastro ou folha invalida contexto", async () => {
  for (const change of [
    ({ notas }) => { notas[0].competencia = new Date("2026-09-01"); },
    ({ cadastro }) => { cadastro.regime = "LUCRO_PRESUMIDO"; },
    ({ db }) => db.historicoRbt.mockResolvedValue({ rbt12: 200, detalhePorMes: [{ pa: "2026-09", valorInterno: 200, valorExterno: 0 }], origem: "EXTRATO_PGDAS" }),
    ({ db }) => db.accountingEntry.findMany.mockResolvedValue([{ id: "folha1", competencia: "2026-09", lines: [{ tipo: "D", valor: "500", conta: "salary" }] }]),
  ]) {
    const b = banco(); const args = { portalClientId: "p1", competencia: "2026-10" };
    const before = await contextoOrigemCalculo(args, b.db); change(b);
    expect((await contextoOrigemCalculo(args, b.db)).hash).not.toBe(before.hash);
  }
});
test("falha de banco não produz origem fictícia", async () => {
  const { db } = banco(); db.historicoRbt.mockRejectedValue(new Error("offline"));
  await expect(contextoOrigemCalculo({ portalClientId: "p1", competencia: "2026-10" }, db)).rejects.toThrow("offline");
});

test('mesmos valores com outra fonte vigente invalidam; instante e erro transitório não entram no fingerprint', async () => {
  const { db } = banco();
  const base = await db.historicoRbt();
  const input = { portalClientId: 'p1', competencia: '2026-10' };
  db.historicoRbt.mockResolvedValue({ ...base, evidencia: { fontes: [{ id: 'vigente-1' }] } });
  const antes = await contextoOrigemCalculo(input, db);
  db.historicoRbt.mockResolvedValue({ ...base, capturadoEm: '2026-12-06', erro: 'temporario', evidencia: { fontes: [{ id: 'vigente-1' }] } });
  expect(await contextoOrigemCalculo(input, db)).toEqual(antes);
  db.historicoRbt.mockResolvedValue({ ...base, evidencia: { fontes: [{ id: 'vigente-2' }] } });
  expect((await contextoOrigemCalculo(input, db)).hash).not.toBe(antes.hash);
});

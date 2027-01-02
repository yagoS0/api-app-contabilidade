import { pdfPgdasSintetico } from "./fixtures/pgdasDocumentalSintetico.js";
jest.mock("../../../../config.js", () => ({ INTEGRACAO_SERPRO_PAGTOWEB: true, SERPRO_PAGTOWEB_SYSTEM: "PAGTOWEB", SERPRO_PAGTOWEB_SERVICE_COMPROVANTE: "COMPARRECADACAO72" }));
jest.mock("../SerproRuntimeSettings.js", () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { document: "11111111000191" } })) }));
jest.mock("../SerproHttpClient.js", () => ({ SerproHttpClient: jest.fn() }));
import { SerproHttpClient } from "../SerproHttpClient.js";
import { confirmarPagamento } from "../SerproPagtoWebService.js";
const post = jest.fn();
const run = () => confirmarPagamento({ contribuinteCnpj: "22222222000191", numeroDocumento: "123" });
beforeEach(() => { jest.clearAllMocks(); SerproHttpClient.mockImplementation(() => ({ post })); });

test.each([[401, 'Credencial recusada', 'SERPRO_PAGTOWEB_AUTENTICACAO'],
  [403, 'Sem procuração', 'SERPRO_PAGTOWEB_SEM_AUTORIZACAO'],
  [400, 'EntradaIncorreta-PAGTOWEB-00001: parâmetro inválido', 'SERPRO_PAGTOWEB_DOCUMENTO_INVALIDO'],
  [200, '', 'SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA']])('diagnóstico diferencia HTTP %s / %s', async (status, texto, code) => {
  post.mockResolvedValue({ status, data: { mensagens: [{ texto }] } });
  await expect(run()).rejects.toMatchObject({ code, details: { httpStatus: status } });
});
test.each([[401, "Não autorizado"], [403, "Sem procuração"], [400, "Certificado inexistente"], [400, "Nenhum serviço encontrado"], [200, ""], [500, "Comprovante não localizado"]])("retorno técnico %s %s nunca é negativa de pagamento", async (status, texto) => {
  post.mockResolvedValue({ status, data: { mensagens: [{ texto }] } });
  await expect(run()).rejects.toHaveProperty("code"); expect(post).toHaveBeenCalledTimes(1);
});
test("resposta explícita correlacionada não localizada é negativa concluída", async () => {
  post.mockResolvedValue({ status: 200, data: { status: 200, numeroDocumento: "123", cnpj: "22222222000191", mensagens: [{ texto: "Comprovante de pagamento não localizado." }] } });
  expect(await run()).toMatchObject({ pago: false, mensagem: "Comprovante de pagamento não localizado." });
});
test.each([200, 500])("texto base64 em arquivo não confirma pagamento HTTP%s", async status => {
  post.mockResolvedValue({ status, data: { dados: { arquivo: Buffer.from("x".repeat(150)).toString("base64") } } });
  await expect(run()).rejects.toHaveProperty("code");
});

const guia = {
  tipo: "INSS", valor: "193.03", cnpj: "22222222000191", competencia: "2026-06",
  extracted: { numeroDocumento: "07.16.26194.4441233-6" },
};
const consulta = (guide = guia) => confirmarPagamento({
  contribuinteCnpj: guia.cnpj, numeroDocumento: "07162619444412336", guide,
});
const texto = [
  "Comprovante de Arrecadação", "CNPJ: 22.222.222/0001-91", "Número do Documento: 07.16.26194.4441233-6",
  "Período de Apuração: 06/2026", "BancoData de Arrecadação", "04/08/2026Documento pago via INTERNET",
  "Composição do Documento de Arrecadação", "1082CP-SEGURADO178,3112,941,78193,03", "Totais", "178,3112,941,78193,03",
].join("\n");
const retorno = (pdf, extra = {}) => post.mockResolvedValue({
  status: 200, data: { dados: JSON.stringify({ pdf: pdf.toString("base64") }), ...extra },
});
const inconclusivo = { code: "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA" };

test("HTTP 200 com cabeçalho PDF sem documento legível não comprova pagamento", async () => {
  retorno(Buffer.from("%PDF-1.4\n" + "x".repeat(500)));
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
});

test("comprovante integral corresponde ao documento, empresa, período, código e valor", async () => {
  const pdf = await pdfPgdasSintetico(texto);
  retorno(pdf);
  const result = await consulta();
  expect(result).toMatchObject({ pago: true, comprovantePdfBuffer: pdf,
    comprovante: { total: 193.03, principal: 178.31, multa: 12.94, juros: 1.78, confiavel: true } });
});

test.each([
  ["Comprovante de Arrecadação", "Documento de Arrecadação"],
  ["22.222.222", "11.111.111"],
  ["4441233", "4441234"],
  ["06/2026", "07/2026"],
  ["06/2026", "06/2026\nCompetência: 05/2026"],
  ["CNPJ:", "CNPJ: 11.111.111/0001-91\nCNPJ:"],
  ["Número do Documento:", "Número do Documento: 999999\nNúmero do Documento:"],
  ["04/08/2026", "31/02/2026"],
  ["1082", "8109"],
  ["CP-SEGURADO", "COFINS"],
  ["178,31", "177,31"],
  ["178,31", "-178,31"],
  ["178,31", "1,00178,31"],
  ["193,03", "193,02"],
  ["04/08/2026", "04/08/2026\n07/08/2026"],
  ["Totais", "Totais\n0,00"],
  ["Totais", "Totais\nTotais"],
  ["Data de Arrecadação", "Data de Emissão"],
])("recusa prova incompatível ou incompleta %s → %s", async (antes, depois) => {
  retorno(await pdfPgdasSintetico(texto.replace(antes, depois)));
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
});

test("prova ambígua, truncada ou acompanhada de negativa explícita é inconclusiva", async () => {
  const pdf = await pdfPgdasSintetico(texto);
  retorno(pdf.subarray(0, pdf.length - 10));
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
  retorno(pdf, { mensagem: "Comprovante não localizado" });
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
  retorno(pdf, { numeroDocumento: "123456789" });
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
  retorno(pdf, { pdf: pdf.toString("base64") });
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
  retorno(await pdfPgdasSintetico(texto + "\n" + texto));
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
});

test.each([{ valor: 190 }, { valor: null }, { tipo: "DARF" }, { cnpj: "11111111000191" },
  { competencia: "2026-07" }, { extracted: {} }, { numeroParcela: 2 }])("a guia deve corresponder integralmente ao comprovante %j", async patch => {
  retorno(await pdfPgdasSintetico(texto));
  await expect(consulta({ ...guia, ...patch })).rejects.toMatchObject(inconclusivo);
});

test("traços posicionais de encargos nulos conservam a leitura e o total", async () => {
  retorno(await pdfPgdasSintetico(texto.replaceAll("178,3112,941,78193,03", "193,03--193,03")));
  await expect(consulta()).resolves.toMatchObject({ pago: true,
    comprovante: { principal: 193.03, multa: 0, juros: 0, total: 193.03 } });
});

test("DARF LP exige vincular composição e encargos por código à versão emitida", async () => {
  retorno(await pdfPgdasSintetico(texto.replace("1082CP-SEGURADO", "8109PIS - Faturamento")));
  const item = { codigo: "8109", principal: 178.31, multa: 12.94, juros: 1.78, total: 193.03 };
  const darf = { ...guia, tipo: "OUTRA", extracted: { ...guia.extracted, darfComposicao: { itens: [item] } } };
  await expect(consulta(darf)).resolves.toMatchObject({ pago: true });
  item.codigo = "2172";
  await expect(consulta(darf)).rejects.toMatchObject(inconclusivo);
});

const itemInss = { codigo: '1082', principal: 178.31, multa: 12.94, juros: 1.78, total: 193.03 };
const comEmissao = (tipo, composicao, composicaoTotais) => ({
  ...guia, tipo, extracted: { ...guia.extracted, composicao, composicaoTotais },
});

test.each([
  ['código previdenciário diferente', { codigo: '1138' }],
  ['redistribuição de multa e juros', { multa: 1.78, juros: 12.94 }],
  ['redução do principal compensada na multa', { principal: 177.31, multa: 13.94 }],
  ['encargo ausente', { multa: null }],
])('INSS com o mesmo total não substitui a composição emitida — %s', async (_, alteracao) => {
  retorno(await pdfPgdasSintetico(texto));
  await expect(consulta(comEmissao('INSS', [{ ...itemInss, ...alteracao }]))).rejects.toMatchObject(inconclusivo);
});

test('INSS exige concordância dos itens e dos totais informados', async () => {
  retorno(await pdfPgdasSintetico(texto));
  await expect(consulta(comEmissao('INSS', [itemInss], itemInss))).resolves.toMatchObject({ pago: true });
  await expect(consulta(comEmissao('INSS', [itemInss], { ...itemInss, multa: 0 }))).rejects.toMatchObject(inconclusivo);
  await expect(consulta(comEmissao('INSS', [itemInss, itemInss]))).rejects.toMatchObject(inconclusivo);
});

test('DAS mensal aceita o código PGDAS coerente e a mesma identidade documental', async () => {
  retorno(await pdfPgdasSintetico(texto.replace('1082CP-SEGURADO','1001IRPJ - SIMPLES NACIONAL')));
  await expect(consulta(comEmissao('SIMPLES', undefined))).resolves.toMatchObject({ pago:true });
});

test.each(['1001CSLL','1001IRPJ COFINS','8109PIS','1082CP-SEGURADO','9999IRPJ','1001IRPJ PARCELAMENTO'])(
  'DAS recusa linha de arrecadação contraditória ou sem vínculo — %s', async linha => {
    retorno(await pdfPgdasSintetico(texto.replace('1082CP-SEGURADO', linha)));
    await expect(consulta(comEmissao('SIMPLES', undefined))).rejects.toMatchObject(inconclusivo);
  });

const negativa = {
  contribuinte: { numero: guia.cnpj }, numeroDocumento: guia.extracted.numeroDocumento,
  competencia: guia.competencia, mensagem: "Comprovante não localizado.",
};
test.each([200, 400, 404])("negativa inequívoca HTTP %s exige identidade", async status => {
  post.mockResolvedValue({ status, data: { ...negativa, status } });
  await expect(consulta()).resolves.toMatchObject({ pago: false });
});
test.each([
  [200, { numeroDocumento: undefined }], [400, { contribuinte: undefined }],
  [200, { numeroDocumento: "123456" }], [404, { cnpj: "11111111000191" }],
  [404, { contribuinte: { numero: "11111111000191" } }], [400, { competencia: "2026-05" }],
  [200, { periodoApuracao: "202605" }], [200, { status: 202 }],
  [200, { dados: {}, Dados: {} }], [400, { dados: "ilegível" }],
  [404, { dados: '{"pdf":"x"}' }], [400, { pdf: "x" }],
  [404, { dados: { numeroDocumentoArrecadacao: "998877" } }],
  [200, { mensagens: [{ texto: "Falha interna" }] }],
  [200, { mensagem: "Comprovante não localizado. Pagamento confirmado." }],
  [400, { pago: true }], [200, { erro: "erro" }], [400, { tributo: "IRPJ" }],
])("negativa contraditória HTTP %s %j preserva conferência", async (status, patch) => {
  post.mockResolvedValue({ status, data: { ...negativa, ...patch } });
  await expect(consulta()).rejects.toHaveProperty("code");
  expect(post).toHaveBeenCalledTimes(1);
});

test.each([
  { contribuinte: { numero: "11111111000191" } }, { periodoApuracao: 202605 },
  { total: 0 }, { pago: false }, { numeroDocumento: ["07162619444412336"] },
  { mensagens: [{ texto: "Sucesso" }], Mensagens: [{ texto: "Falha interna" }] },
])("PDF válido com envelope divergente %j é inconclusivo", async patch => {
  retorno(await pdfPgdasSintetico(texto), patch);
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
});

test("recusa itens iguais duplicados mesmo com soma fechada", async () => {
  retorno(await pdfPgdasSintetico(texto.replace("Totais\n178,3112,941,78193,03",
    "1082CP-SEGURADO178,3112,941,78193,03\nTotais\n356,6225,883,56386,06")));
  await expect(consulta({ ...guia, valor: 386.06 })).rejects.toMatchObject(inconclusivo);
});
test.each([
  { extracted: { ...guia.extracted, numeroDoc: "888888" } },
  { valor: [193.03] }, { extracted: { ...guia.extracted, composicao: [{ ...itemInss, juros: [1.78] }] } },
])("preserva conferência para guia conflitante %j", async patch => {
  retorno(await pdfPgdasSintetico(texto));
  await expect(consulta({ ...guia, ...patch })).rejects.toMatchObject(inconclusivo);
});

test("chave repetida na resposta serializada não apaga identidade incompatível", async () => {
  post.mockResolvedValue({ status: 404, data: { ...negativa,
    dados: '{"cnpj":"11111111000191","cnpj":"22222222000191"}' } });
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
});
test("PDF e código de sucesso concordantes admitem valor decimal local", async () => {
  retorno(await pdfPgdasSintetico(texto), { mensagens: [
    { codigo: "Sucesso-PAGTOWEB-00000", texto: "Operação realizada com sucesso." },
  ] });
  await expect(consulta({ ...guia, valor: { toFixed: () => "193.03" } })).resolves.toMatchObject({ pago: true });
});
test("data civil futura em São Paulo não confirma mesmo após meia-noite UTC", async () => {
  const pdf = await pdfPgdasSintetico(texto);
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout"] });
  try {
    jest.setSystemTime(new Date("2026-08-04T01:00:00Z"));
    retorno(pdf);
    await expect(consulta()).rejects.toMatchObject(inconclusivo);
  } finally {
    jest.useRealTimers();
  }
});

test("identidade encontrada apenas no contratante e no pedido não comprova negativa", async () => {
  post.mockResolvedValue({ status: 404, data: {
    contratante: { cnpj: guia.cnpj }, pedido: { numeroDocumento: guia.extracted.numeroDocumento },
    mensagem: negativa.mensagem,
  } });
  await expect(consulta()).rejects.toMatchObject(inconclusivo);
});

test("negativa com segundo CNPJ conflitante não encerra consulta",async()=>{
  post.mockResolvedValue({ status: 200, data: { status: 200, numeroDocumento: "123", cnpj: "22222222000191", numeroCnpj:"11111111000191", mensagens: [{ texto: "Comprovante de pagamento não localizado." }] } });
  await expect(run()).rejects.toHaveProperty("code");
});

import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LotePlanilhaPage } from "../LotePlanilhaPage";
import { baixarBlob } from "../../../lib/baixarBlob";

jest.mock("../../../lib/baixarBlob", () => ({ baixarBlob: jest.fn() }));

// Transporte HTTP substituído; parsing, ApiError e métodos de realApi são reais.
jest.mock("../../../api", () => ({ api: require("../../../api/real/realApi").createRealApi() }));
jest.mock("../../../api/sessionStore", () => ({
  lerSessao: jest.fn(() => ({ accessToken: "token-isolado" })),
  definirTokens: jest.fn(), limparSessao: jest.fn(),
}));

const empresa = { companyId: "portal-a", razao: "Empresa A", legacyCompany: {} };
const motivo = "Confira a numeração reservada com o contador antes de reenviar.";
const responder = (status, corpo) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(corpo) });
const pendente = () => { let resolver; const promessa = new Promise(r => { resolver = r; }); return { promessa, resolver }; };
const antigo = (id = "lote-a", status = "concluido") => ({
  id, status, criadoEm: "2026-10-01T13:50:00.000Z",
  linhas: Array.from({ length: 11 }, (_, i) => ({ numeroLinha: i + 2, desfecho: "recusada_receita",
    tomadorNome: `Tomador ${i}`, valorServicos: 100, codigo: "E1235", mensagem: "Recusa histórica",
    tentadaEm: "2026-10-01T13:50:00.000Z", rpsSerie: "1", rpsNumero: String(i + 1) })),
});
const recusa = (lote = antigo()) => ({
  error: "nada_a_retentar", lote,
  retentativa: { quantas: 0, retentaveis: [], bloqueadas: lote.linhas.map(l => ({
    numeroLinha: l.numeroLinha, desfecho: l.desfecho, motivo,
  })) },
});
const leitura = { linhas: [{ numero: 2, estado: "pronta", dados: { servico: { valorServicos: 100 }, tomador: { nome: "Tomador" } } }] };
let loteInicial, planoInicial, respostaRetry, respostaPolling, poll;
const fetchOriginal = global.fetch;

beforeEach(() => {
  baixarBlob.mockClear();
  loteInicial = antigo(); planoInicial = undefined; respostaRetry = responder(422, recusa()); poll = null;
  respostaPolling = responder(200, { lote: antigo() });
  jest.spyOn(global, "setInterval").mockImplementation(fn => { poll = fn; return 123; });
  jest.spyOn(global, "clearInterval").mockImplementation(() => {});
  global.fetch = jest.fn(async (url, init) => {
    // Nenhum fetch sai do processo, e qualquer endpoint inesperado falha o teste.
    if (url.endsWith("/leitura") && init.method === "POST") return responder(200, leitura);
    if (url.endsWith("/emissao") && init.method === "POST") return responder(200, { reconhecido: true, lote: loteInicial, retentativa: planoInicial });
    if (url.endsWith("/retentar") && init.method === "POST") return respostaRetry;
    if (url.endsWith("/retomar") && init.method === "POST") return respostaRetry;
    if (/\/emissao\/lote-[ab]$/.test(url) && init.method === "GET") return respostaPolling;
    throw new Error(`Endpoint inesperado: ${url}`);
  });
});
afterEach(() => { global.fetch = fetchOriginal; jest.restoreAllMocks(); });

function montar() {
  return render(<StrictMode><LotePlanilhaPage empresa={empresa} /></StrictMode>);
}
async function subir({ bloqueado = false } = {}) {
  fireEvent.change(screen.getByLabelText(/Planilha \(.xlsx\)/), { target: { files: [new File(["fixture"], "atual.xlsx")] } });
  fireEvent.click(await screen.findByRole("button", { name: "Emitir 1 nota" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar e emitir" }));
  if (bloqueado) await screen.findByText("Tomador 0", { selector: "td" });
  else await screen.findByRole("button", { name: "Tentar emitir 11 notas de novo" });
}
const retentar = () => fireEvent.click(screen.getByRole("button", { name: "Tentar emitir 11 notas de novo" }));
const chamadasRetry = () => global.fetch.mock.calls.filter(([url]) => url.endsWith("/retentar"));

function parado(desfecho) {
  const lote = antigo("lote-a", "parado_indeterminado");
  lote.linhaIndeterminada = 2;
  lote.linhas = lote.linhas.slice(0, 10).map(l => ({
    ...l, desfecho: l.numeroLinha === 2 ? "indeterminada" : desfecho,
    codigo: null, mensagem: null, rpsSerie: null, rpsNumero: null,
  }));
  return lote;
}

async function consultar(lote) {
  respostaPolling = responder(200, { lote });
  await act(async () => { await poll(); });
}

test.each([[401, null], [403, 403], [403, 503], [403, 200]])("primeira emissão %i com releitura %s exige prova de acesso", async (status, acesso) => {
  montar();
  fireEvent.change(screen.getByLabelText(/Planilha \(.xlsx\)/), { target: { files: [new File(["fixture"], "atual.xlsx")] } });
  fireEvent.click(await screen.findByRole("button", { name: "Emitir 1 nota" }));
  global.fetch.mockResolvedValueOnce(responder(status, { error: "forbidden" }));
  if (acesso) global.fetch.mockResolvedValueOnce(responder(acesso, leitura));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirmar e emitir" })));
  expect(screen.getByRole("alert")).toHaveTextContent(acesso === 200 ? /Emissão não autorizada/ : /acesso ao lote interrompido/i);
  expect(Boolean(screen.queryByText(/Confira, linha a linha/))).toBe(acesso === 200);
  expect(screen.queryByRole("button", { name: /Emitir 1 nota|Confirmar e emitir/ })).toBeNull();
  expect(global.fetch.mock.calls.filter(([url]) => url.endsWith("/emissao"))).toHaveLength(1);
  expect(global.fetch.mock.calls.filter(([url]) => url.endsWith("/leitura"))).toHaveLength(acesso ? 2 : 1);
});

test.each(["consulta", "reclassificação"])("%s tardia não restaura dados após 403 no acompanhamento", async etapa => {
  loteInicial = { ...antigo(), ativo: true };
  const espera = pendente();
  global.fetch.mockResolvedValueOnce(responder(200, { ...leitura, aConsultar: ["39254243000191"] }));
  montar(); await subir({ bloqueado: true });
  if (etapa === "reclassificação") global.fetch.mockResolvedValueOnce(responder(200, {}));
  global.fetch.mockImplementationOnce(() => espera.promessa);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /Consultar 1 CNPJ/ })));
  expect(global.fetch.mock.calls.at(-1)[0].endsWith("/leitura")).toBe(etapa === "reclassificação");
  respostaPolling = responder(403, { error: "forbidden" });
  await act(async () => { await poll(); });
  const chamadas = global.fetch.mock.calls.length;
  await act(async () => { espera.resolver(responder(200, leitura)); });
  expect(screen.getByRole("alert")).toHaveTextContent(/acesso ao lote interrompido/i);
  expect(screen.queryByText(/Confira, linha a linha/)).toBeNull();
  expect(global.fetch.mock.calls).toHaveLength(chamadas);
});

test("202 parado acompanha GET antigo, parcial e final sem novo POST e só oferece a linha 6", async () => {
  loteInicial = parado("recusada_nossa");
  respostaRetry = responder(202, { lote: loteInicial, retentativa: { retentaveis: loteInicial.linhas.slice(1) } });
  montar(); await subir({ bloqueado: true });
  expect(chamadasRetry()).toHaveLength(0);
  const botao = screen.getByRole("button", { name: "Tentar emitir 9 notas de novo" });
  await act(async () => { fireEvent.click(botao); });
  await consultar(loteInicial);
  expect(botao).toBeDisabled();
  fireEvent.click(botao);
  const parcial = parado("recusada_nossa");
  parcial.linhas[1].desfecho = "emitida";
  parcial.linhas[2].desfecho = "enviando";
  await consultar(parcial);
  expect(botao).toBeDisabled();
  expect(document.querySelector('[data-emissao-conta="emitidas"]')).toHaveTextContent("1");
  const final = parado("emitida");
  final.status = "concluido";
  Object.assign(final.linhas[4], { desfecho: "recusada_receita", codigo: "E0008", mensagem: "E0008" });
  await consultar(final);
  expect(screen.getByRole("status")).toHaveTextContent(/8 emitidas, 1 recusada, 0 não tentadas e 1 com desfecho desconhecido/);
  expect(screen.queryByText(/número já foi reservado/)).toBeNull();
  expect(screen.getByText(/confira o resultado e não reenvie/)).toBeInTheDocument();
  expect(document.querySelectorAll('tr[data-desfecho="emitida"]')).toHaveLength(8);
  expect(screen.getByText("Tomador 0", { selector: "td" }).closest("tr")).toHaveAttribute("data-desfecho", "indeterminada");
  expect(screen.getByText("Tomador 4").closest("tr")).toHaveTextContent("E0008");
  expect(screen.getByRole("button", { name: "Tentar emitir 1 nota de novo" })).toBeEnabled();
  expect(chamadasRetry()).toHaveLength(1);
});

test("reabertura acompanha envio mesmo com status antigo e preserva recuperação manual se estagnar", async () => {
  loteInicial = parado("recusada_nossa");
  loteInicial.linhas[1].desfecho = "enviando";
  montar(); await subir({ bloqueado: true });
  const botao = document.querySelector('[data-emissao="retentar-botao"]');
  expect(botao).toBeDisabled();
  for (let i = 0; i < 29; i++) await consultar(loteInicial);
  expect(botao).toBeDisabled();
  await consultar(loteInicial);
  expect(botao).toBeEnabled();
  const parcial = parado("recusada_nossa");
  parcial.linhas[1].desfecho = "emitida";
  parcial.linhas[2].desfecho = "enviando";
  await consultar(parcial);
  expect(botao).toBeDisabled();
  expect(chamadasRetry()).toHaveLength(0);
});

test.each(["concluido", "erro"])("202 com status anterior %s acompanha novas recusas iguais pelo horário de cada tentativa", async status => {
  loteInicial = antigo("lote-a", status);
  respostaRetry = responder(202, { lote: loteInicial });
  montar(); await subir();
  await act(async () => { retentar(); });
  await consultar(loteInicial);
  expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeDisabled();
  const final = antigo();
  final.linhas.forEach(l => { l.tentadaEm = "2026-10-01T14:00:00.000Z"; });
  await consultar(final);
  expect(screen.getByRole("button", { name: "Tentar emitir 11 notas de novo" })).toBeEnabled();
  expect(chamadasRetry()).toHaveLength(1);
});

test("retomar para em outra indeterminada mesmo com linhas ainda não tentadas", async () => {
  loteInicial = parado("nao_tentada");
  respostaRetry = responder(202, { lote: loteInicial });
  montar(); await subir({ bloqueado: true });
  const botao = screen.getByRole("button", { name: "Emitir as 9 linhas seguintes" });
  await act(async () => { fireEvent.click(botao); });
  await consultar(loteInicial);
  expect(botao).toBeDisabled();
  expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeDisabled();
  const final = parado("nao_tentada");
  final.linhas[1].desfecho = "indeterminada";
  final.linhaIndeterminada = 3;
  await consultar(final);
  expect(screen.getByRole("button", { name: "Emitir as 8 linhas seguintes" })).toBeEnabled();
  expect(global.fetch.mock.calls.filter(([url]) => url.endsWith("/retomar"))).toHaveLength(1);
  expect(chamadasRetry()).toHaveLength(0);
});

test("422 real substitui snapshot, preserva histórico e mostra motivos sem continuar oferecendo 11 notas", async () => {
  const atual = antigo(); atual.linhas[0].tomadorNome = "Tomador atualizado";
  respostaRetry = responder(422, recusa(atual));
  montar(); await subir(); retentar();
  await screen.findByText("Tomador atualizado");
  expect(screen.queryByRole("button", { name: /Tentar emitir/ })).not.toBeInTheDocument();
  expect(screen.getAllByText(`Recusa histórica · ${motivo}`)).toHaveLength(11);
  expect(document.querySelector('[data-emissao-conta="emitidas"]')).toHaveTextContent("0");
  expect(document.querySelector('[data-emissao-conta="recusadas"]')).toHaveTextContent("11");
  expect(document.querySelector('[data-emissao="reconhecido"]')).toHaveTextContent("nada foi emitido agora");
  expect(document.querySelector('[data-emissao="quando-lote"]')).toHaveTextContent("2026");
  expect(chamadasRetry()).toHaveLength(1);
  expect(chamadasRetry()[0][0]).toMatch(/\/companies\/portal-a\/nfse\/lote\/emissao\/lote-a\/retentar$/);
  expect(chamadasRetry()[0][1].headers.Authorization).toBe("Bearer token-isolado");
});

const consultasLote = () => global.fetch.mock.calls.filter(([url, init]) => url.endsWith("/emissao/lote-a") && init.method === "GET");

async function recusarComando(acao, status = 403) {
  if (acao === "retomar") loteInicial = parado("nao_tentada");
  respostaRetry = responder(status, { error: "forbidden" });
  const tela = montar();
  await subir({ bloqueado: true });
  const nome = acao === "retomar" ? "Emitir as 9 linhas seguintes" : "Tentar emitir 11 notas de novo";
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: nome })); });
  return tela;
}

test.each(["retentar", "retomar"])("403 ao %s mantém só a consulta após GET autorizado", async acao => {
  const atual = acao === "retomar" ? parado("nao_tentada") : antigo();
  atual.linhas[1].tomadorNome = "Nome atualizado";
  respostaPolling = responder(200, { lote: atual });
  await recusarComando(acao);
  expect(consultasLote()).toHaveLength(1);
  expect(screen.getByText("Tomador 0", { selector: "td" })).toBeInTheDocument();
  expect(screen.getByText("Nome atualizado")).toBeInTheDocument();
  expect(screen.getByText(/Emissão não autorizada/)).toHaveAttribute("role", "alert");
  expect(screen.queryByRole("button", { name: /Tentar emitir|Emitir as|Conferir envio/ })).toBeNull();
  expect(global.fetch.mock.calls.filter(([u]) => /\/(retentar|retomar)$/.test(u))).toHaveLength(1);
  expect(screen.queryByText(motivo)).toBeNull();
});

test.each([
  ["retentar", 403, 403], ["retomar", 403, 503], ["retentar", 403, 200],
  ["retomar", 401, null], ["retentar", 401, null],
])("%s com POST %s e leitura não comprovada (%s) limpa o relatório", async (acao, status, leituraStatus) => {
  respostaPolling = responder(leituraStatus, { lote: antigo("lote-b") });
  await recusarComando(acao, status);
  expect(consultasLote()).toHaveLength(status === 401 ? 0 : 1);
  expect(screen.getByRole("alert")).toHaveTextContent(/acesso ao lote interrompido/i);
  expect(screen.queryByText("Tomador 0")).toBeNull();
  expect(screen.queryByText(/Confira, linha a linha/)).toBeNull();
  expect(screen.queryByRole("button", { name: /emitir/i })).toBeNull();
});

test.each([200, 403])("GET tardio %s após negativa não altera o relatório da outra empresa", async status => {
  const espera = pendente();
  respostaPolling = espera.promessa;
  const tela = await recusarComando("retentar");
  expect(consultasLote()).toHaveLength(1);
  expect(screen.queryByText("Tomador 0")).toBeNull();
  tela.rerender(<StrictMode><LotePlanilhaPage empresa={{ ...empresa, companyId: "portal-b" }} /></StrictMode>);
  loteInicial = antigo("lote-b");
  loteInicial.linhas[0].tomadorNome = "Outro tomador";
  await subir();
  await act(async () => espera.resolver(responder(status, { lote: antigo() })));
  expect(screen.getByText("Outro tomador")).toBeInTheDocument();
  expect(screen.queryByText("Tomador 0")).toBeNull();
  expect(screen.getByRole("button", { name: /Tentar emitir 11/ })).toBeEnabled();
});

test("rede e 503 preservam o relatório, avisam e recuperam por GET sem nova emissão", async () => {
  loteInicial = { ...antigo(), ativo: true };
  montar(); await subir({ bloqueado: true });
  const posts = () => global.fetch.mock.calls.filter(([, init]) => init.method === "POST").length;
  const antes = posts();
  global.fetch.mockRejectedValueOnce(new Error("rede"));
  respostaPolling = responder(503, {});
  for (let i = 0; i < 2; i++) {
    await act(async () => { await poll(); });
    expect(screen.getByText(/Relatório desatualizado/)).toHaveAttribute("role", "alert");
    expect(screen.queryByText(/será atualizado automaticamente/)).toBeNull();
    expect(screen.getByText("Tomador 0")).toBeInTheDocument();
  }
  await consultar({ ...antigo(), ativo: false });
  expect(screen.queryByText(/Relatório desatualizado/)).toBeNull();
  expect(screen.getByRole("button", { name: /Tentar emitir 11/ })).toBeEnabled();
  expect(consultasLote()).toHaveLength(3);
  expect(posts()).toBe(antes);
});

test.each([[1, 1], [2, 4]])("%i canceladas em %i linhas mostram novo número antes do clique", async (quantas, total) => {
  loteInicial.linhas = loteInicial.linhas.slice(0, total);
  loteInicial.linhas.slice(0, quantas).forEach(l => Object.assign(l, { desfecho: "emitida", notaCancelada: true }));
  if (total > quantas) loteInicial.linhas[total - 1].desfecho = "emitida";
  montar(); await subir({ bloqueado: true });
  expect(screen.getAllByText("Nota cancelada")).toHaveLength(quantas);
  const convite = document.querySelector('[data-emissao="retentar"]');
  expect(convite).toHaveTextContent(quantas === 1 ? /1 nota cancelada.*novo número/ : /2 notas canceladas.*novo número/);
  expect(convite).not.toHaveTextContent(/não ger(ou|aram) nota/);
  expect(convite.querySelector("button")).toHaveTextContent(quantas === 1 ? /1 nota/ : /3 notas/);
  expect(chamadasRetry()).toHaveLength(0);
});

test.each([
  [500, recusa()],
])("recusa %s sem snapshot válido preserva evidência anterior", async (status, corpo) => {
  respostaRetry = responder(status, corpo);
  montar(); await subir(); retentar();
  await waitFor(() => expect(screen.getByRole("button", { name: /Tentar emitir 11/ })).toBeEnabled());
  expect(screen.getByText("Tomador 0")).toBeInTheDocument();
  expect(screen.queryByText(motivo)).not.toBeInTheDocument();
  expect(chamadasRetry()).toHaveLength(1);
});

test.each([
  { error: "nada_a_retentar" },
  recusa(antigo("outro-lote")),
  { ...recusa(), lote: { id: "lote-a" } },
])("422 sem detalhes válidos preserva histórico, mas suspende oferta contraditória", async corpo => {
  respostaRetry = responder(422, corpo);
  montar(); await subir(); retentar();
  await screen.findByText(/os detalhes atualizados não foram recebidos/);
  expect(screen.queryByRole("button", { name: /Tentar emitir/ })).not.toBeInTheDocument();
  expect(screen.getByText("Tomador 0")).toBeInTheDocument();
  expect(screen.queryByText(motivo)).not.toBeInTheDocument();
  expect(document.querySelector('[data-emissao-conta="recusadas"]')).toHaveTextContent("11");
  expect(chamadasRetry()).toHaveLength(1);
});

test("reimportação reconhecida aplica plano bloqueado sem chamar retentativa", async () => {
  planoInicial = recusa().retentativa;
  montar(); await subir({ bloqueado: true });
  expect(screen.queryByRole("button", { name: /Tentar emitir/ })).not.toBeInTheDocument();
  expect(screen.getAllByText(`Recusa histórica · ${motivo}`)).toHaveLength(11);
  expect(document.querySelector('[data-emissao="reconhecido"]')).toHaveTextContent("nada foi emitido agora");
  expect(chamadasRetry()).toHaveLength(0);
});

test("polling iniciado depois do 422 atualiza relatório sem revogar restrição", async () => {
  loteInicial = antigo("lote-a", "emitindo");
  respostaRetry = responder(422, recusa(loteInicial));
  montar(); await subir(); retentar();
  await waitFor(() => expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeNull());
  const atualizado = antigo("lote-a", "emitindo");
  atualizado.linhas[0].tomadorNome = "Nome recebido no polling";
  respostaPolling = responder(200, { lote: atualizado });
  await act(async () => { await poll(); });
  expect(screen.getByText("Nome recebido no polling")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Tentar emitir/ })).not.toBeInTheDocument();
  expect(screen.getAllByText(`Recusa histórica · ${motivo}`)).toHaveLength(11);
  expect(chamadasRetry()).toHaveLength(1);
});

test("falha de rede não apaga relatório nem fabrica conclusão", async () => {
  montar(); await subir();
  global.fetch.mockRejectedValueOnce(new Error("offline"));
  retentar();
  await waitFor(() => expect(screen.getByRole("button", { name: /Tentar emitir 11/ })).toBeEnabled());
  expect(document.querySelector('[data-emissao-conta="recusadas"]')).toHaveTextContent("11");
  expect(document.querySelector('[data-emissao="reconhecido"]')).toBeInTheDocument();
});

test("duplo clique faz um POST e sucesso mantém o fluxo existente", async () => {
  const aguardar = pendente(); respostaRetry = aguardar.promessa;
  montar(); await subir();
  const botao = screen.getByRole("button", { name: /Tentar emitir 11/ });
  act(() => { fireEvent.click(botao); fireEvent.click(botao); });
  expect(chamadasRetry()).toHaveLength(1);
  const novo = antigo(); novo.linhas = novo.linhas.map(l => ({ ...l, desfecho: "emitida" }));
  await act(async () => aguardar.resolver(responder(202, { lote: novo })));
  expect(document.querySelector('[data-emissao-conta="emitidas"]')).toHaveTextContent("11");
  expect(document.querySelector('[data-emissao="reconhecido"]')).toBeNull();
});

test.each([422, 202])("resposta tardia %s não atravessa troca de empresa e retorno", async status => {
  const aguardar = pendente(); respostaRetry = aguardar.promessa;
  const tela = montar(); await subir(); retentar();
  tela.rerender(<StrictMode><LotePlanilhaPage empresa={{ ...empresa, companyId: "portal-b" }} /></StrictMode>);
  tela.rerender(<StrictMode><LotePlanilhaPage empresa={empresa} /></StrictMode>);
  await act(async () => aguardar.resolver(responder(status, status === 422 ? recusa() : { lote: antigo() })));
  expect(document.querySelector('[data-emissao="relatorio"]')).toBeNull();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

function selecionarArquivo(nome) {
  const campo = screen.getByLabelText(/Planilha \(.xlsx\)/);
  campo.focus();
  fireEvent.change(campo, { target: { files: [new File(["fixture"], nome)] } });
}

test("a confirmação por teclado da planilha A não passa para a B", async () => {
  montar();
  for (const nome of ["a.xlsx", "b.xlsx"]) {
    selecionarArquivo(nome);
    const convite = await screen.findByRole("button", { name: "Emitir 1 nota" });
    expect(screen.queryByRole("button", { name: "Confirmar e emitir" })).toBeNull();
    convite.focus();
    fireEvent.keyDown(convite, { key: "Enter" });
    fireEvent.click(convite, { detail: 0 });
    expect(screen.getByRole("region", { name: "Confirmar emissão do lote" })).toHaveFocus();
  }
  expect(global.fetch.mock.calls.every(([url]) => url.endsWith("/leitura"))).toBe(true);
});

async function abrirComDanfse(ativo = false) {
  loteInicial = { ...antigo(), ativo };
  Object.assign(loteInicial.linhas[0], { desfecho: "emitida", serviceInvoiceId: "nota-1", codigo: null });
  const tela = montar();
  await subir({ bloqueado: true });
  return tela;
}
const baixar = () => fireEvent.click(screen.getByRole("button", { name: /Baixar$/ }));
const pdf = { ok: true, status: 200, blob: async () => new Blob(["%PDF"]) };

test.each([false, true])("download pendente após renovação de token (nova sessão=%s)", async novaSessao => {
  const { lerSessao } = require("../../../api/sessionStore");
  const user = { id: "usuario" };
  await abrirComDanfse();
  lerSessao.mockReturnValueOnce({ user, accessToken: "inicial" })
    .mockReturnValueOnce({ user: novaSessao ? { ...user } : user, accessToken: "renovado" });
  global.fetch.mockResolvedValueOnce(pdf);
  await act(async () => { baixar(); });
  expect(baixarBlob).toHaveBeenCalledTimes(novaSessao ? 0 : 1);
  if (novaSessao) expect(screen.queryByText("Tomador 0")).toBeNull();
});

test("PDF de uma autorizada é entregue no mesmo contexto", async () => {
  await abrirComDanfse();
  global.fetch.mockResolvedValueOnce(pdf);
  await act(async () => { baixar(); });
  expect(baixarBlob).toHaveBeenCalledTimes(1);
  expect(global.fetch.mock.calls.at(-1)[0]).toMatch(/portal-a\/notas\/nota-1\/danfse$/);
});

test.each(["empresa", "arquivo", "revogação"])("PDF tardio é descartado após mudança de %s", async motivo => {
  const tela = await abrirComDanfse(true);
  const espera = pendente();
  global.fetch.mockImplementationOnce(() => espera.promessa);
  baixar();
  if (motivo === "empresa") {
    tela.rerender(<StrictMode><LotePlanilhaPage empresa={{ ...empresa, companyId: "portal-b" }} /></StrictMode>);
    tela.rerender(<StrictMode><LotePlanilhaPage empresa={empresa} /></StrictMode>);
  } else if (motivo === "arquivo") {
    await act(async () => selecionarArquivo("b.xlsx"));
  } else {
    respostaPolling = responder(403, { error: "forbidden" });
    await act(async () => { await poll(); });
    expect(screen.getByRole("alert")).toHaveTextContent(/acesso ao lote interrompido/i);
  }
  await act(async () => espera.resolver(pdf));
  expect(baixarBlob).not.toHaveBeenCalled();
});

test.each([[401, null], [403, 403], [403, 503], [403, 200]])("DANFSe %i com leitura %s trata o acesso ao relatório", async (status, acesso) => {
  await abrirComDanfse();
  respostaPolling = responder(acesso, { lote: loteInicial });
  global.fetch.mockResolvedValueOnce(responder(status, { error: "forbidden" }));
  await act(async () => { baixar(); });
  expect(baixarBlob).not.toHaveBeenCalled();
  expect(consultasLote()).toHaveLength(acesso ? 1 : 0);
  expect(Boolean(screen.queryByText("Tomador 0"))).toBe(acesso === 200);
  if (acesso === 200) {
    expect(screen.getByRole("alert")).toHaveTextContent("Download do DANFSe não autorizado");
    expect(screen.queryByRole("button", { name: /Tentar emitir/ })).toBeNull();
  }
  expect(chamadasRetry()).toHaveLength(0);
});

test("troca de planilha e operação nova descartam catch e finally antigos", async () => {
  const velha = pendente(); respostaRetry = velha.promessa;
  montar(); await subir(); retentar();
  loteInicial = antigo("lote-b"); await subir();
  const nova = pendente(); respostaRetry = nova.promessa; retentar();
  await act(async () => velha.resolver(responder(422, recusa())));
  expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeDisabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await act(async () => nova.resolver(responder(422, recusa(antigo("lote-b")))));
  expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeNull();
  expect(screen.getAllByText(`Recusa histórica · ${motivo}`)).toHaveLength(11);
});

test("polling iniciado antes da retentativa não restaura oferta obsoleta após 422", async () => {
  loteInicial = antigo("lote-a", "emitindo");
  const consulta = pendente(); respostaPolling = consulta.promessa;
  montar(); await subir();
  let consultaEmVoo;
  act(() => { consultaEmVoo = poll(); });
  retentar();
  await waitFor(() => expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeNull());
  await act(async () => { consulta.resolver(responder(200, { lote: loteInicial })); await consultaEmVoo; });
  expect(document.querySelector('[data-emissao="retentar-botao"]')).toBeNull();
  expect(screen.getAllByText(`Recusa histórica · ${motivo}`)).toHaveLength(11);
});

test.each([401, 403])("GET %s encerra acompanhamento e remove os dados do lote", async status => {
  loteInicial = { ...antigo(), ativo: true };
  montar(); await subir({ bloqueado: true });
  respostaPolling = responder(status, { error: "forbidden" });
  await act(async () => { await poll(); });
  expect(screen.getByRole("alert")).toHaveTextContent(/acesso ao lote interrompido/i);
  expect(screen.queryByText("Tomador 0")).not.toBeInTheDocument();
  expect(document.querySelector('[data-emissao="relatorio"]')).toBeNull();
  expect(chamadasRetry()).toHaveLength(0);
});

test("envio interrompido na última linha oferece apenas a retomada protegida", async () => {
  const linha = { ...antigo().linhas[0], desfecho: "enviando" };
  loteInicial = { ...antigo(), linhas: [linha], ativo: false, versao: "atual" };
  montar(); await subir({ bloqueado: true });
  expect(screen.queryByText(/NENHUMA nota foi emitida/i)).toBeNull();
  expect(document.querySelector('[data-emissao-conta="enviando"]')).toHaveTextContent("1 com envio interrompido");
  expect(screen.getByText("Tomador 0").closest("tr")).toHaveTextContent("Envio interrompido");
  expect(screen.queryByText("Enviando…")).toBeNull();
  respostaRetry = responder(202, { lote: { ...loteInicial, ativo: true } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Conferir envio interrompido" })); });
  expect(document.querySelector('[data-emissao="reconhecido"]')).toBeNull();
  expect(document.querySelector('[data-emissao-conta="enviando"]')).toHaveTextContent("1 em envio");
  await consultar({ ...loteInicial, status: "parado_indeterminado", linhaIndeterminada: 2,
    linhas: [{ ...linha, desfecho: "indeterminada" }] });
  expect(document.querySelector('[data-emissao-conta="indeterminadas"]')).toHaveTextContent("1");
  expect(chamadasRetry()).toHaveLength(0);
  const comandos = global.fetch.mock.calls.filter(([u]) => u.endsWith("/retomar"));
  expect(comandos).toHaveLength(1);
  expect(JSON.parse(comandos[0][1].body)).toEqual({ versao: "atual" });
});

test("parada sem reserva comunica o motivo e mantém o relatório", async () => {
  loteInicial = { ...antigo(), ativo: true };
  montar(); await subir({ bloqueado: true });
  await consultar({ ...loteInicial, ativo: false, status: "erro", paradoMotivo: "Linha 2 interrompida" });
  expect(screen.getByRole("alert")).toHaveTextContent("Linha 2 interrompida");
  expect(screen.getByText("Tomador 0", { selector: "td" })).toBeInTheDocument();
});

test("atividade entre reservas prevalece sobre 30 leituras e o clique leva a versão consultada", async () => {
  loteInicial = { ...antigo(), ativo: true, versao: "anterior" };
  montar(); await subir({ bloqueado: true });
  const botao = document.querySelector('[data-emissao="retentar-botao"]');
  for (let i = 0; i < 31; i++) await consultar(loteInicial);
  expect(botao).toBeDisabled();
  expect(chamadasRetry()).toHaveLength(0);
  await consultar({ ...antigo(), ativo: false, versao: "atual" });
  expect(botao).toBeEnabled();
  respostaRetry = responder(409, { error: "lote_em_execucao", lote: loteInicial });
  await act(async () => { retentar(); });
  expect(JSON.parse(chamadasRetry()[0][1].body)).toEqual({ versao: "atual" });
  expect(botao).toBeDisabled();
  expect(chamadasRetry()).toHaveLength(1);
});

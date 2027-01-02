// A BARRA DE AÇÕES DA GUIA SELECIONADA — a ligação entre o vínculo de parcelamento e o que a
// tela oferece.
//
// ⚠ Existe por causa do Recalcular. A PARCELA de parcelamento é `tipo:"SIMPLES"`, idêntica ao DAS
// do mês, e a barra escolhia a ação pelo `tipo` — então a parcela ganhava um "Recalcular" que
// dispara o PGDAS-D DO MÊS por cima dela (o backend não recusa: `canGuideRecalculate` só olha
// source/tipo/pago). Quem separa as duas é o `parcelamentoId`, e a leitura é uma só:
// `ehGuiaDeParcelamento` (`lib/rotuloGuia.js`), com teste próprio.
//
// Aqui se testa a LIGAÇÃO: que o botão certo aparece, desabilitado, com o motivo à vista, e que
// clicar nele não chama endpoint nenhum — e que Confirmar pagamento / Liberar ao cliente
// continuam valendo para a parcela, porque agem sobre a própria guia.
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { CompanyGuidesTable } from "../renderCompanyGuidesTable.jsx";
import { deslocarCompetencia } from "../../../../../lib/competencia";

// O componente instancia o client no topo do módulo (dropdown "Marcar vazio" é auto-contido).
jest.mock("../../../../../api/client", () => ({
  createApiClient: () => ({
    getExpectedGuides: jest.fn(async (_id, competencia) => ({ competencia, compliance: { coberturaParcelamentoMes: [] } })),
    getFechamentoContabil: jest.fn().mockResolvedValue({ fechado: false }),
    markGuideVazio: jest.fn(),
    undoGuideVazio: jest.fn(),
    preverCorrecaoCompetenciaGuia: jest.fn(),
    corrigirCompetenciaGuia: jest.fn(),
  }),
}));
jest.mock("../../../capture/components/renderGuideCaptureModal", () => ({
  GuideCaptureModal: () => null,
}));
// ⚠ O modal de anexo trocou de casa e de desenho (R4): era `ParcelamentoIngestaoModal` +
// `ParcelamentoEntradaModal`, os dois do fluxo guia-first. Hoje é o `GuiaDeParcelamentoModal`, com o
// parcelamento no primeiro campo.
jest.mock("../GuiaDeParcelamentoModal", () => ({
  GuiaDeParcelamentoModal: () => null,
}));

const COMP = "2026-03";

// Molde do DTO de `toGuideResponse`: a parcela chega com `tipo:"SIMPLES"` e `canRecalculate:true`
// — é exatamente essa combinação que fazia o botão aparecer habilitado.
function guiaDoDas(over = {}) {
  return {
    guideId: "g-das",
    tipo: "SIMPLES",
    competencia: COMP,
    vencimento: `${deslocarCompetencia(COMP, 1)}-20T00:00:00.000Z`,
    status: "PROCESSED",
    paymentStatus: "OPEN",
    emailStatus: "PENDING",
    canRecalculate: true,
    canConfirmPayment: true,
    parcelamentoId: null,
    ...over,
  };
}

function guiaDaParcela(over = {}) {
  return guiaDoDas({
    guideId: "g-parc", updatedAt: "2026-12-29T15:00:00.000Z", hash: "pdf-parcela",
    parcelamentoId: "p1",
    parcelamentoTipo: "PARCSN",
    parcelamentoNumero: "1234567",
    numeroParcela: 3,
    quantidadeParcelas: 10,
    ...over,
  });
}

function renderTabela(guides, handlers = {}) {
  const props = {
    companyId: "c1",
    competencia: COMP,
    companyRegime: "SIMPLES",
    guides,
    loadingGuides: false,
    onConfirmGuidePayment: jest.fn(),
    onRecalculateGuide: jest.fn(),
    onRecalcularInss: jest.fn(),
    onLiberarGuia: jest.fn(),
    onResendGuide: jest.fn(),
    onDeleteGuide: jest.fn(),
    ...handlers,
  };
  render(<CompanyGuidesTable {...props} />);
  return props;
}

function selecionar(guide) {
  // A seleção é por checkbox; o aria-label carrega o rótulo, que na parcela não é "SIMPLES".
  fireEvent.click(screen.getByRole("checkbox", { name: /^Selecionar guia/ }));
  return guide;
}

test("correção de competência abre apenas para uma guia selecionada", async () => {
  renderTabela([guiaDoDas(), guiaDaParcela()]);
  expect(screen.queryByRole("button", { name: "Corrigir competência" })).not.toBeInTheDocument();
  const caixas = screen.getAllByRole("checkbox", { name: /^Selecionar guia/ });
  fireEvent.click(caixas[0]);
  fireEvent.click(screen.getByRole("button", { name: "Corrigir competência" }));
  expect(screen.getByRole("dialog", { name: "Corrigir competência" })).toBeInTheDocument();
  fireEvent.click(screen.getByText("Fechar", { exact: true }));
  fireEvent.click(caixas[1]);
  expect(screen.queryByRole("button", { name: "Corrigir competência" })).not.toBeInTheDocument();
});

describe("envio das guias selecionadas", () => {
  it("envia somente os IDs escolhidos e mantém selecionada a guia que falhou", async () => {
    const enviar = jest.fn().mockResolvedValue([{ guideId: "g-das", ok: true }, { guideId: "g-parc", ok: false }]);
    renderTabela([guiaDoDas(), guiaDaParcela(), guiaDoDas({ guideId: "fora", tipo: "INSS" })], { onLiberarGuias: enviar, onConfigurarEnvio: jest.fn() });
    expect(screen.queryByRole("button", { name: /Configuração de envio/ })).not.toBeInTheDocument();
    const caixas = screen.getAllByRole("checkbox", { name: /^Selecionar guia/ });
    fireEvent.click(caixas[0]); fireEvent.click(caixas[1]);
    fireEvent.click(screen.getByRole("button", { name: "Enviar selecionadas (2)" }));
    await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
    expect(enviar.mock.calls[0][0].map((g) => g.guideId)).toEqual(["g-das", "g-parc"]);
    await waitFor(() => expect(caixas[0]).not.toBeChecked());
    expect(caixas[1]).toBeChecked(); expect(caixas[2]).not.toBeChecked();
  });

  it("confirma uma única vez as guias já enviadas por qualquer canal", async () => {
    const confirmar = jest.spyOn(window, "confirm").mockReturnValue(false);
    const enviar = jest.fn().mockResolvedValue([]);
    renderTabela([guiaDoDas(), guiaDaParcela({ envio: { jaEnviada: true, canais: [] } })], { onLiberarGuias: enviar });
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas" }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar selecionadas (2)" }));
    expect(confirmar).toHaveBeenCalledTimes(1); expect(enviar).not.toHaveBeenCalled();
    confirmar.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Enviar selecionadas (2)" }));
    await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
    expect(enviar.mock.calls[0][0].map((g) => g.reenviarConfirmado)).toEqual([false, true]);
    confirmar.mockRestore();
  });

  it.each([
    [{ status: "VAZIO" }, "marcada como vazia"],
    [{ status: "ERROR" }, "revise o documento"],
    [{ status: "PROCESSING" }, "aguardando processamento"],
    [{ emailStatus: "SENDING" }, "envio já em andamento"],
  ])("envia as disponíveis sem bloquear o lote por %j", async (indisponivel, motivo) => {
    const enviar = jest.fn().mockResolvedValue([{ guideId: "g-das", ok: true }]);
    renderTabela([guiaDoDas(), guiaDaParcela(indisponivel)], { onLiberarGuias: enviar });
    fireEvent.click(screen.getByRole("button", { name: "Histórico completo" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas" }));
    expect(screen.getByText(new RegExp(motivo))).toBeInTheDocument();
    const botao = screen.getByRole("button", { name: "Enviar disponíveis (1)" });
    expect(botao).toBeEnabled();
    fireEvent.click(botao);
    await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
    expect(enviar.mock.calls[0][0].map((g) => g.guideId)).toEqual(["g-das"]);
    await waitFor(() => expect(screen.getAllByRole("checkbox", { name: /^Selecionar guia/ })[0]).not.toBeChecked());
    expect(screen.getAllByRole("checkbox", { name: /^Selecionar guia/ })[1]).toBeChecked();
  });

  it("explica o bloqueio quando as duas guias precisam de revisão", () => {
    const enviar = jest.fn();
    renderTabela([guiaDoDas({ status: "ERROR" }), guiaDaParcela({ status: "ERROR" })], { onLiberarGuias: enviar });
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas" }));
    expect(screen.getByRole("button", { name: "Enviar selecionadas" })).toBeDisabled();
    expect(screen.getAllByText(/revise o documento antes de enviar/)).toHaveLength(2);
    expect(screen.queryByText(/demais ações|Selecione apenas uma/)).not.toBeInTheDocument();
    expect(enviar).not.toHaveBeenCalled();
  });

  it("impede novo lote e mudança na seleção enquanto envia", async () => {
    let concluir;
    const enviar = jest.fn(() => new Promise((resolve) => { concluir = resolve; }));
    renderTabela([guiaDoDas(), guiaDaParcela()], { onLiberarGuias: enviar });
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas" }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar selecionadas (2)" }));
    const botao = screen.getByRole("button", { name: "Enviando selecionadas..." });
    expect(botao).toBeDisabled(); fireEvent.click(botao);
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas" }));
    expect(screen.getByRole("checkbox", { name: "Selecionar todas" })).toBeChecked();
    expect(enviar).toHaveBeenCalledTimes(1);
    await act(async () => concluir([]));
  });
});

describe("Recalcular × parcela de parcelamento", () => {
  it("⚠ na PARCELA o botão aparece DESABILITADO — o mesmo tipo do DAS não o habilita", () => {
    renderTabela([guiaDaParcela()]);
    selecionar();

    const btn = screen.getByRole("button", { name: "Recalcular" });
    expect(btn).toBeDisabled();
  });

  it("o motivo viaja com o botão: diz que Recalcular emite o DAS DO MÊS, outro documento", () => {
    renderTabela([guiaDaParcela()]);
    selecionar();

    const titulo = screen.getByRole("button", { name: "Recalcular" }).getAttribute("title");
    expect(titulo).toMatch(/parcelamento/i);
    expect(titulo).toMatch(/DAS do MÊS/);
    expect(titulo).toMatch(/PGDAS-D/);
  });

  it("⚠ clicar não dispara o recálculo do PGDAS-D — nem por INSS, nem por DAS", () => {
    const props = renderTabela([guiaDaParcela()]);
    selecionar();

    fireEvent.click(screen.getByRole("button", { name: "Recalcular" }));
    expect(props.onRecalculateGuide).not.toHaveBeenCalled();
    expect(props.onRecalcularInss).not.toHaveBeenCalled();
  });

  it("⚠ vale para a parcela de INSS parcelado também — o vínculo vence o tipo nos dois", () => {
    const props = renderTabela([guiaDaParcela({ tipo: "INSS", canRecalculate: false })]);
    selecionar();

    fireEvent.click(screen.getByRole("button", { name: "Recalcular" }));
    expect(screen.getByRole("button", { name: "Recalcular" })).toBeDisabled();
    expect(props.onRecalcularInss).not.toHaveBeenCalled();
  });

  it("o DAS do mês (sem vínculo) continua recalculando — a guarda não pegou quem devia trabalhar", () => {
    const props = renderTabela([guiaDoDas()]);
    selecionar();

    const btn = screen.getByRole("button", { name: "Recalcular" });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(props.onRecalculateGuide).toHaveBeenCalledWith("g-das");
  });

  it("o INSS do mês (sem vínculo) continua indo para o DCTFweb, pela competência", () => {
    const props = renderTabela([guiaDoDas({ guideId: "g-inss", tipo: "INSS", canRecalculate: false })]);
    selecionar();

    fireEvent.click(screen.getByRole("button", { name: "Recalcular" }));
    expect(props.onRecalcularInss).toHaveBeenCalledWith(COMP);
    expect(props.onRecalculateGuide).not.toHaveBeenCalled();
  });
});

describe("As outras ações da barra seguem valendo para a parcela", () => {
  it("Confirmar pagamento age sobre a própria guia — parcela paga é fato real", () => {
    const props = renderTabela([guiaDaParcela()]);
    selecionar();

    const btn = screen.getByRole("button", { name: "Confirmar pagamento" });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(props.onConfirmGuidePayment).toHaveBeenCalledWith("g-parc", { updatedAt: "2026-12-29T15:00:00.000Z", hash: "pdf-parcela" });
  });

  it("Liberar ao cliente envia o PDF DESTA linha — numa parcela, o DAS da parcela", () => {
    const props = renderTabela([guiaDaParcela()]);
    selecionar();

    fireEvent.click(screen.getByRole("button", { name: "Liberar ao cliente" }));
    expect(props.onLiberarGuia).toHaveBeenCalledWith("g-parc");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// R4/R1 — a guia de parcelamento virou ANEXO, e o desenho guia-first saiu do menu.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe("+ Subir Guia → PARCELAMENTO", () => {
  const parcelamentosFake = () => ({
    parcelamentos: [{ id: "p1", status: "ATIVO", tipo: "PARCSN", numeroParcelamento: "1234567" }],
    ingest: jest.fn().mockResolvedValue({ ok: true }),
    saving: false,
  });

  it("PARCELAMENTO é um TIPO NORMAL do menu — não um item à parte", () => {
    renderTabela([], { onUploadGuide: jest.fn(), parcelamentos: parcelamentosFake() });
    fireEvent.click(screen.getByRole("button", { name: /Subir Guia/ }));

    expect(screen.getByRole("button", { name: "PARCELAMENTO" })).toBeEnabled();
    // ⚠ O item antigo (âmbar, fora da lista de tipos) abria o modal de três opções que CRIAVA
    // parcelamento a partir da guia.
    expect(screen.queryByRole("button", { name: "Parcelamento…" })).toBeNull();
  });

  it("PARCELAMENTO vale em QUALQUER regime — parcelamento de INSS existe no Presumido também", () => {
    renderTabela([], { onUploadGuide: jest.fn(), companyRegime: "LUCRO_PRESUMIDO", parcelamentos: parcelamentosFake() });
    fireEvent.click(screen.getByRole("button", { name: /Subir Guia/ }));
    expect(screen.getByRole("button", { name: "PARCELAMENTO" })).toBeInTheDocument();
  });

  it("permite subir parcela mesmo sem parcelamento cadastrado", () => {
    renderTabela([], { onUploadGuide: jest.fn(), parcelamentos: null });
    fireEvent.click(screen.getByRole("button", { name: /Subir Guia/ }));

    const item = screen.getByRole("button", { name: "PARCELAMENTO" });
    expect(item).toBeEnabled();
    expect(item.getAttribute("title")).toMatch(/contabilizar depois/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// A COLUNA DE VENCIMENTO — data civil, não instante.
//
// ⚠ Isto é ligação, não regra: a regra vive em `src/lib/dataCivil.js`, com teste próprio. O que se
// trava aqui é a ESCOLHA do formatador nesta célula. Ela usava `fmtDate` (fuso do navegador), e a
// guia que vence 01/09 era impressa como 31/08 — mudando de dia E de mês. O `process.env.TZ` é
// forçado num fuso NEGATIVO de propósito: sem isso o teste passa numa máquina em UTC e continua
// quebrado em produção.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe("coluna Vencimento", () => {
  const TZ_ORIGINAL = process.env.TZ;
  beforeAll(() => { process.env.TZ = "America/Sao_Paulo"; });
  afterAll(() => { process.env.TZ = TZ_ORIGINAL; });

  it("⚠ imprime o DIA gravado — o 1º de setembro não vira 31 de agosto", () => {
    renderTabela([guiaDoDas({ competencia: "2026-08", vencimento: "2026-09-01T00:00:00.000Z" })], { competencia: "2026-08" });
    expect(screen.getByText("01/09/2026")).toBeInTheDocument();
    expect(screen.queryByText("31/08/2026")).toBeNull();
  });

  it("o vencimento comum do DAS (dia 20) também não anda", () => {
    renderTabela([guiaDoDas({ competencia: "2026-02", vencimento: "2026-03-20T00:00:00.000Z" })], { competencia: "2026-02" });
    expect(screen.getByText("20/03/2026")).toBeInTheDocument();
  });
});


test.each(['RETIFICACAO_PENDENTE','ATUALIZAR_DAS'])('disponibilidade DAS %s impede envio individual e lote sem atingir INSS', async estado => {
  const das = guiaDoDas({envioDas:{estado,origem:'MANUAL'}});
  const inss = guiaDoDas({guideId:'inss',tipo:'INSS'});
  const onLiberarGuias = jest.fn(async () => []);
  const props = renderTabela([das,inss], {onLiberarGuias});
  const caixas = screen.getAllByRole('checkbox',{name:/^Selecionar guia/});
  fireEvent.click(caixas[0]);
  expect(screen.getByRole('button',{name:estado === 'RETIFICACAO_PENDENTE' ? 'Retificação pendente' : 'Atualizar DAS'})).toBeDisabled();
  fireEvent.click(caixas[1]);
  fireEvent.click(screen.getByRole('button',{name:'Enviar disponíveis (1)'}));
  await waitFor(() => expect(onLiberarGuias).toHaveBeenCalledWith([expect.objectContaining({guideId:'inss'})]));
  expect(props.onLiberarGuia).not.toHaveBeenCalled();
});

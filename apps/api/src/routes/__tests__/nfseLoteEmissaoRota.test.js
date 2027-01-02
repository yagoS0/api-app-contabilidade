// A PORTA DA EMISSÃO EM LOTE — a flag, o portão, a reconferência no servidor e a idempotência.
//
// ⚠⚠ NADA AQUI EMITE. `NfseService.issue` é MOCKADO em todos os casos, e vários testes medem
// justamente que ele **NÃO foi chamado**. Nenhuma linha deste arquivo toca o sistema nacional.

// ⚠ `var` e não `const`: os `jest.mock` são içados para cima das declarações, e o getter da flag
// precisa de um nome que já exista quando a fábrica for avaliada.
jest.mock("../../application/nfse/lote/emissaoLote.js", () => ({
  ...jest.requireActual("../../application/nfse/lote/emissaoLote.js"),
  adquirirExclusao: jest.fn(), loteAtivo: jest.fn(),
}));
import { adquirirExclusao, loteAtivo } from "../../application/nfse/lote/emissaoLote.js";
const sessao = jest.fn();
var mockFlagLigada = true;

jest.mock("../../config.js", () => ({
  get INTEGRACAO_NFSE_LOTE() {
    return mockFlagLigada;
  },
}));
jest.mock("../../application/nfse/NfseService.js", () => ({
  NfseService: { issue: jest.fn() },
}));
jest.mock("../middlewares/emissaoNfseGate.js", () => ({
  ensureEmissaoNfseAutorizada: jest.fn(),
}));
jest.mock("../../infrastructure/db/prisma.js", () => ({
  prisma: {
    portalClient: { findUnique: jest.fn() },
    companyClientUser: { findUnique: jest.fn() },
    companyFirmAccess: { findUnique: jest.fn() },
    tomadorEmitido: { findMany: jest.fn(async () => []) },
    loteEmissaoNfse: {
      create: jest.fn(),
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async () => null),
      update: jest.fn(async () => ({})),
    },
    loteEmissaoNfseLinha: {
      findMany: jest.fn(async () => []),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
  },
}));

import express from "express";
import request from "supertest";
import * as XLSX from "xlsx";
import { prisma } from "../../infrastructure/db/prisma.js";
import { NfseService } from "../../application/nfse/NfseService.js";
import { ensureEmissaoNfseAutorizada } from "../middlewares/emissaoNfseGate.js";
import { createNfseLoteRouter } from "../nfseLoteRoutes.js";
import { COLUNAS_LOTE } from "../../application/nfse/lote/colunasLote.js";

const mockIssue = NfseService.issue;
const mockGate = ensureEmissaoNfseAutorizada;
const mockPrisma = prisma;
const mockBancoLotes = new Map();

const CABECALHOS = COLUNAS_LOTE.map((c) => c.rotulo);
const CNPJ = "39254243000191";
const BASE = "/client/companies/pc-1/nfse/lote";

/**
 * ⚠ A planilha tem QUATRO colunas desde 20/08/2026 — nome e endereço do tomador não cabem nela.
 * Para a linha chegar a `PRONTA` (que é o que estes testes precisam), quem os fornece é a MEMÓRIA
 * de tomadores, exatamente como no fluxo real do *"se já teve antes, só preencher"*.
 */
const LINHA_OK = {
  documento: CNPJ,
  descricao: "Consultoria",
  valor: "1500,00",
  competencia: "31/07/2026",
};

const TOMADOR_CONHECIDO = {
  documento: CNPJ,
  nome: "TOMADOR LTDA",
  cMun: "3304557",
  cep: "20031005",
  xLgr: "Av. Rio Branco",
  nro: "100",
  xBairro: "Centro",
};

function planilha(linhas) {
  const wb = XLSX.utils.book_new();
  const matriz = [CABECALHOS, ...linhas.map((v) => COLUNAS_LOTE.map((c) => v[c.chave] ?? ""))];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(matriz), "Notas");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

function app({ mestre = false, visita = false, log = null, resolverCompanyId = async () => "company-legada-1" } = {}) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    req.auth = { user: { id: "u-1", role: mestre ? "admin" : "client", podeAbrirPortalDoCliente: visita } };
    req.access = { visitaDoEscritorio: visita };
    next();
  });
  a.use(
    "/client/companies/:companyId/nfse/lote",
    createNfseLoteRouter({ log, ensureAuthorized: sessao, resolverCompanyId })
  );
  return a;
}

beforeEach(() => {
  jest.clearAllMocks();
  sessao.mockImplementation(async req => { req.auth = { user: { id: "u-1" } }; return true; });
  mockPrisma.portalClient.findUnique.mockResolvedValue({ companyId: "company-legada-1", emissaoClienteLiberada: true });
  mockPrisma.companyClientUser.findUnique.mockResolvedValue({ status: "ACTIVE", role: "CLIENT_ADMIN" });
  adquirirExclusao.mockResolvedValue({ conferir: jest.fn(), liberar: jest.fn() });
  loteAtivo.mockResolvedValue(false);
  mockBancoLotes.clear();
  mockFlagLigada = true;
  mockGate.mockResolvedValue({ ok: true, via: "CLIENTE" });
  // ⚠ A memória conhece o tomador — sem ela a linha de quatro colunas cairia em `consultar`.
  mockPrisma.tomadorEmitido.findMany.mockResolvedValue([TOMADOR_CONHECIDO]);
  mockPrisma.loteEmissaoNfse.findFirst.mockResolvedValue(null);
  mockPrisma.loteEmissaoNfseLinha.findMany.mockResolvedValue([]);
  mockPrisma.loteEmissaoNfse.create.mockImplementation(async ({ data }) => {
    const lote = { ...data, status: "emitindo", emitidas: 0, recusadas: 0, criadoEm: new Date() };
    mockBancoLotes.set(lote.id, lote);
    return lote;
  });
  mockPrisma.loteEmissaoNfse.findUnique.mockImplementation(async ({ where }) => mockBancoLotes.get(where.id) || null);
  mockPrisma.loteEmissaoNfse.update.mockImplementation(async ({ where, data }) => {
    const atual = { ...(mockBancoLotes.get(where.id) || {}), ...data };
    mockBancoLotes.set(where.id, atual);
    return atual;
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════
describe("⚠⚠ a flag — o SERVIDOR recusa, não a tela", () => {
  const casos = [
    ["POST", `${BASE}/emissao`],
    ["GET", `${BASE}/emissao/lote-1`],
    ["POST", `${BASE}/emissao/lote-1/retomar`],
  ];

  it.each(casos)("%s %s responde 503 nomeado com a flag OFF", async (metodo, url) => {
    mockFlagLigada = false;
    const r = metodo === "GET" ? await request(app()).get(url) : await request(app()).post(url);
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("emissao_lote_desligada");
    expect(r.body.message).toContain("INTEGRACAO_NFSE_LOTE");
  });

  it("⚠⚠ com a flag OFF NADA é emitido e o portão nem é consultado", async () => {
    mockFlagLigada = false;
    await request(app())
      .post(`${BASE}/emissao`)
      .attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");
    expect(mockIssue).not.toHaveBeenCalled();
    expect(mockGate).not.toHaveBeenCalled();
    expect(mockPrisma.loteEmissaoNfse.create).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════
describe("⚠ o portão vale ANTES DA PRIMEIRA linha", () => {
  it("empresa não liberada não emite NENHUMA — e o arquivo nem é lido", async () => {
    mockGate.mockImplementation(async (_req, res) => {
      res.status(403).json({ error: "emissao_cliente_nao_liberada" });
      return { ok: false };
    });
    const r = await request(app())
      .post(`${BASE}/emissao`)
      .attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");

    expect(r.status).toBe(403);
    expect(mockIssue).not.toHaveBeenCalled();
    expect(mockPrisma.loteEmissaoNfse.create).not.toHaveBeenCalled();
  });

  it("⚠ o portão recebe o id da Company LEGADA, nunca o do path", async () => {
    await request(app()).post(`${BASE}/emissao`).attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");
    expect(mockGate.mock.calls[0][2]).toBe("company-legada-1");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════
describe("⚠⚠ a conferência é REFEITA no servidor", () => {
  it("linha com pendência não vira lote — e nada é emitido", async () => {
    // ⚠ Sem memória e sem consulta, o CNPJ fica em `consultar` — nunca `pronta`. É o estado normal
    // de uma planilha de quatro colunas cujo tomador ainda não é conhecido.
    mockPrisma.tomadorEmitido.findMany.mockResolvedValue([]);
    const r = await request(app())
      .post(`${BASE}/emissao`)
      .attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");

    expect(r.status).toBe(422);
    expect(r.body.error).toBe("nenhuma_linha_pronta");
    expect(mockIssue).not.toHaveBeenCalled();
    expect(mockPrisma.loteEmissaoNfse.create).not.toHaveBeenCalled();
  });

  it("⚠⚠ o corpo NÃO escolhe o que emitir — só o arquivo reclassificado decide", async () => {
    const r = await request(app())
      .post(`${BASE}/emissao`)
      // uma tentativa de mandar "as linhas a emitir" prontas: tem de ser ignorada
      .field("linhas", JSON.stringify([{ numero: 2, estado: "pronta" }]))
      .field("prontas", JSON.stringify([2]))
      .attach("arquivo", planilha([{ ...LINHA_OK, valor: "" }]), "notas.xlsx");

    expect(r.status).toBe(422);
    expect(r.body.error).toBe("nenhuma_linha_pronta");
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("arquivo ausente é 400 — e nada é criado", async () => {
    const r = await request(app()).post(`${BASE}/emissao`);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("arquivo_ausente");
    expect(mockPrisma.loteEmissaoNfse.create).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════
describe("o lote nasce e é reconhecido", () => {
  it("linha pronta cria o lote e responde 202", async () => {
    mockIssue.mockResolvedValue({ status: "issued", nfse: { id: "si-1", rpsSerie: "00001", rpsNumero: "1" } });
    const r = await request(app())
      .post(`${BASE}/emissao`)
      .attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");

    expect(r.status).toBe(202);
    expect(r.body.reconhecido).toBe(false);
    expect(mockPrisma.loteEmissaoNfse.create).toHaveBeenCalled();
    const criado = mockPrisma.loteEmissaoNfse.create.mock.calls[0][0].data;
    expect(criado.companyId).toBe("company-legada-1");
    expect(criado.totalLinhas).toBe(1);
    expect(criado.impressaoDigital).toMatch(/^[0-9a-f]{64}$/);
  });

  it("⚠⚠ a MESMA planilha de novo RECONHECE o lote e NÃO reemite", async () => {
    mockPrisma.loteEmissaoNfse.findFirst.mockResolvedValue({
      id: "lote-ja-existe",
      companyId: "company-legada-1",
      status: "concluido",
      totalLinhas: 1,
      emitidas: 1,
      recusadas: 0,
      naoTentadas: 0,
    });
    mockBancoLotes.set("lote-ja-existe", {
      id: "lote-ja-existe", companyId: "company-legada-1", status: "concluido",
      totalLinhas: 1, emitidas: 1, recusadas: 0, naoTentadas: 0,
    });

    const r = await request(app())
      .post(`${BASE}/emissao`)
      .attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");

    expect(r.status).toBe(200);
    expect(r.body.reconhecido).toBe(true);
    expect(r.body.lote.id).toBe("lote-ja-existe");
    expect(mockPrisma.loteEmissaoNfse.create).not.toHaveBeenCalled();
    expect(mockIssue).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════
describe("⚠ escopo por empresa", () => {
  it("lote de outra empresa responde 404 — nunca 403 (confirmar a existência já vaza)", async () => {
    mockBancoLotes.set("lote-alheio", { id: "lote-alheio", companyId: "OUTRA-EMPRESA" });
    const r = await request(app()).get(`${BASE}/emissao/lote-alheio`);
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("lote_nao_encontrado");
  });

  it("retomar lote de outra empresa não emite nada", async () => {
    mockBancoLotes.set("lote-alheio", { id: "lote-alheio", companyId: "OUTRA-EMPRESA" });
    const r = await request(app()).post(`${BASE}/emissao/lote-alheio/retomar`);
    expect(r.status).toBe(404);
    expect(mockIssue).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════════════
// ⚠⚠ A PORTA DA RETENTATIVA — `POST /emissao/:loteId/retentar`
// ═══════════════════════════════════════════════════════════════════════════════════════════════
//
// > Caso real, 21/08/2026: lote de 3 notas RECUSADO pela Receita (`E1235`), erro do XML consertado
// > e em produção, e a tela respondendo "esta planilha já havia sido emitida" — com **0 emitidas**.
//
// ⚠⚠ **A METADE MAIS IMPORTANTE DESTE BLOCO É A QUE MEDE QUE `NfseService.issue` NÃO FOI CHAMADO.**
// Não basta a tela não oferecer: um `curl` chega aqui direto, e é o SERVIDOR que tem de recusar
// reemitir linha `emitida` ou `indeterminada`.

/** Uma linha do lote como o banco a guarda. */
function linhaDoLote(numeroLinha, desfecho, extra = {}) {
  return {
    id: `linha-${numeroLinha}`,
    loteId: "lote-1",
    numeroLinha,
    desfecho,
    dados: {
      tomador: { doc: CNPJ, nome: `TOMADOR ${numeroLinha}`, email: null, endereco: {} },
      servico: { descricao: "Consultoria", valorServicos: 1500 },
      competencia: null,
    },
    tomadorDoc: CNPJ,
    tomadorNome: `TOMADOR ${numeroLinha}`,
    valorServicos: 1500,
    serviceInvoiceId: null,
    rpsSerie: null,
    rpsNumero: null,
    camada: null,
    codigo: null,
    mensagem: null,
    correcao: null,
    tentadaEm: null,
    ...extra,
  };
}

/**
 * Semeia um lote com linhas de verdade e liga um `where` que FUNCIONA.
 *
 * ⚠ O `where` precisa ser honrado de verdade — é ele que carrega a regra (`desfecho: { in: [...] }`
 * na seleção e na reserva atômica). Um dublê que devolvesse a lista inteira faria estes testes
 * passarem com a trava desligada, que é exatamente o contrário do que eles existem para provar.
 */
function semear(lote, linhas) {
  mockBancoLotes.set(lote.id, lote);
  const banco = new Map(linhas.map((l) => [l.id, { ...l, loteId: lote.id }]));

  const casa = (l, where) => {
    if (where.id !== undefined && l.id !== where.id) return false;
    if (where.loteId !== undefined && l.loteId !== where.loteId) return false;
    if (where.desfecho?.in !== undefined) return where.desfecho.in.includes(l.desfecho);
    if (where.desfecho !== undefined && l.desfecho !== where.desfecho) return false;
    if (where.numeroLinha?.gt !== undefined && !(l.numeroLinha > where.numeroLinha.gt)) return false;
    if (where.numeroLinha?.not !== undefined && l.numeroLinha === where.numeroLinha.not) return false;
    return true;
  };

  mockPrisma.loteEmissaoNfseLinha.findMany.mockImplementation(async ({ where = {}, orderBy }) => {
    const out = [...banco.values()].filter((l) => casa(l, where));
    if (orderBy?.numeroLinha === "asc") out.sort((a, b) => a.numeroLinha - b.numeroLinha);
    return out.map((l) => ({ ...l }));
  });
  mockPrisma.loteEmissaoNfseLinha.updateMany.mockImplementation(async ({ where = {}, data }) => {
    let n = 0;
    for (const l of banco.values()) {
      if (!casa(l, where)) continue;
      Object.assign(l, data);
      n += 1;
    }
    return { count: n };
  });
  mockPrisma.loteEmissaoNfseLinha.update.mockImplementation(async ({ where, data }) => {
    const l = banco.get(where.id);
    Object.assign(l, data);
    return { ...l };
  });
  return banco;
}

/** O laço é DESTACADO (a rota responde 202 e segue). Isto drena as tarefas dele. */
async function tentarAtual() {
  const { body } = await request(app()).get(BASE + "/emissao/lote-1");
  return request(app()).post(BASE + "/emissao/lote-1/retentar").send({ versao: body.lote?.versao });
}

async function drenar() {
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
}

const LOTE_BASE = {
  id: "lote-1",
  companyId: "company-legada-1",
  status: "concluido",
  totalLinhas: 3,
  emitidas: 0,
  recusadas: 3,
  naoTentadas: 0,
  linhaIndeterminada: null,
  criadoEm: new Date("2026-08-21T14:41:00.000Z"),
};

describe("⚠⚠ retentar — o servidor recusa reemitir o que já virou nota", () => {
  test.each(["", "/lote-1/retentar", "/inexistente/retentar", "/lote-1/retomar", "/inexistente/retomar"])(
    "mestre sem vínculo recebe o mesmo 403 antes de classificar ou localizar o lote (%s)", async caminho => {
      mockGate.mockResolvedValue({ ok: true, via: "ESCRITORIO" });
      mockPrisma.companyClientUser.findUnique.mockResolvedValue(null);
      semear(LOTE_BASE, [linhaDoLote(2, "nao_tentada")]);
      const log = { warn: jest.fn() };
      const envio = request(app({ mestre: true, log })).post(BASE + "/emissao" + caminho);
      const r = await (caminho ? envio.send({ versao: "anterior" }) : envio.attach("arquivo", planilha([LINHA_OK]), "notas.xlsx"));
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ error: "emissao_cliente_nao_autorizada" });
      expect(log.warn).toHaveBeenCalledWith({ usuarioId: "u-1", empresaPortalId: "pc-1",
        acao: "/emissao" + caminho.replace(/^\/[^/]+/, "/:loteId"), motivo: "emissao_cliente_nao_autorizada" }, expect.any(String));
      expect(mockPrisma.tomadorEmitido.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.loteEmissaoNfse.findUnique).not.toHaveBeenCalled();
      expect(adquirirExclusao).not.toHaveBeenCalled();
      expect(mockIssue).not.toHaveBeenCalled();
    });

  test.each(["", "/lote-1/retomar", "/lote-1/retentar"])("empresa existente e ausente têm a mesma negativa auditada antes da resolução (%s)", async caminho => {
    const log = { warn: jest.fn() };
    const resolverCompanyId = jest.fn(async id => id === "pc-1" ? "company-legada-1" : null);
    mockPrisma.companyClientUser.findUnique.mockResolvedValue(null);
    for (const empresaPortalId of ["pc-1", "ausente"]) {
      const envio = request(app({ mestre: true, log, resolverCompanyId }))
        .post(BASE.replace("pc-1", empresaPortalId) + "/emissao" + caminho);
      const resposta = await (caminho ? envio.send({ versao: "anterior" }) : envio.attach("arquivo", planilha([LINHA_OK]), "teste.xlsx"));
      expect(resposta.status).toBe(403);
      expect(resposta.body).toEqual({ error: "emissao_cliente_nao_autorizada" });
      expect(log.warn).toHaveBeenCalledWith({ usuarioId: "u-1", empresaPortalId,
        acao: "/emissao" + caminho.replace("/lote-1", "/:loteId"), motivo: "emissao_cliente_nao_autorizada" }, expect.any(String));
    }
    expect(resolverCompanyId).not.toHaveBeenCalled();
    expect(mockGate).not.toHaveBeenCalled();
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("a última linha já foi emitida — 409 para versão antiga e 422 para a atual", async () => {
    const banco = semear({ ...LOTE_BASE, totalLinhas: 1 }, [linhaDoLote(2, "nao_tentada")]);
    const url = BASE + "/emissao/lote-1";
    const { body: { lote } } = await request(app()).get(url);
    banco.get("linha-2").desfecho = "emitida";
    const postar = versao => request(app()).post(url + "/retentar").send({ versao });
    const conflito = await postar(lote.versao);
    expect(conflito.status).toBe(409);
    expect(conflito.body.error).toBe("lote_alterado");
    expect(conflito.body.retentativa.quantas).toBe(0);
    expect((await postar(conflito.body.lote.versao)).status).toBe(422);
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("⚠⚠ lote inteiramente EMITIDO responde 422 `nada_a_retentar` e NÃO emite nada", async () => {
    semear({ ...LOTE_BASE, emitidas: 3, recusadas: 0 }, [
      linhaDoLote(2, "emitida", { serviceInvoiceId: "si-2", rpsNumero: "2", rpsSerie: "00001" }),
      linhaDoLote(3, "emitida", { serviceInvoiceId: "si-3", rpsNumero: "3", rpsSerie: "00001" }),
      linhaDoLote(4, "emitida", { serviceInvoiceId: "si-4", rpsNumero: "4", rpsSerie: "00001" }),
    ]);

    const r = await tentarAtual();
    await drenar();

    expect(r.status).toBe(422);
    expect(r.body.error).toBe("nada_a_retentar");
    expect(r.body.retentativa.quantas).toBe(0);
    expect(r.body.retentativa.emitidas).toBe(3);
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("⚠⚠ lote parado na INDETERMINADA, sem mais nada, responde 422 e NÃO emite", async () => {
    semear({ ...LOTE_BASE, status: "parado_indeterminado", linhaIndeterminada: 3, emitidas: 1, recusadas: 0 }, [
      linhaDoLote(2, "emitida", { serviceInvoiceId: "si-2" }),
      linhaDoLote(3, "indeterminada", { camada: "TRANSPORTE", rpsNumero: "3", rpsSerie: "00001" }),
    ]);

    const r = await tentarAtual();
    await drenar();

    expect(r.status).toBe(422);
    expect(r.body.retentativa.indeterminadas).toBe(1);
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("⚠⚠ O CASO PARCIAL PELA ROTA: 2 emitidas + 1 recusada emite UMA nota, e é a da linha recusada", async () => {
    mockIssue.mockResolvedValue({ status: "issued", nfse: { id: "si-novo", rpsSerie: "00001", rpsNumero: "9" } });
    semear({ ...LOTE_BASE, emitidas: 2, recusadas: 1 }, [
      linhaDoLote(2, "emitida", { serviceInvoiceId: "si-2", rpsNumero: "2", rpsSerie: "00001" }),
      linhaDoLote(3, "emitida", { serviceInvoiceId: "si-3", rpsNumero: "3", rpsSerie: "00001" }),
      linhaDoLote(4, "recusada_receita", {
        camada: "RECEITA", codigo: "E1235", serviceInvoiceId: "si-4", rpsNumero: "4", rpsSerie: "00001",
      }),
    ]);

    const r = await tentarAtual();
    await drenar();

    expect(r.status).toBe(202);
    expect(r.body.retentativa.quantas).toBe(1);
    expect(r.body.retentativa.retentaveis.map((l) => l.numeroLinha)).toEqual([4]);
    expect(r.body.retentativa.bloqueadas.map((b) => b.numeroLinha)).toEqual([2, 3]);

    // ⚠⚠ UMA emissão, e é a do tomador da linha 4. Duas seriam duas notas duplicadas.
    expect(mockIssue).toHaveBeenCalledTimes(1);
    expect(mockIssue.mock.calls[0][0].data.tomador.nome).toBe("TOMADOR 4");
  });

  it("o lote do caso real — 3 recusadas, 0 emitidas — reemite as três", async () => {
    mockIssue.mockResolvedValue({ status: "issued", nfse: { id: "si-novo", rpsSerie: "00001", rpsNumero: "9" } });
    semear({ ...LOTE_BASE }, [
      linhaDoLote(2, "recusada_receita", { camada: "RECEITA", codigo: "E1235", serviceInvoiceId: "si-2" }),
      linhaDoLote(3, "recusada_receita", { camada: "RECEITA", codigo: "E1235", serviceInvoiceId: "si-3" }),
      linhaDoLote(4, "recusada_receita", { camada: "RECEITA", codigo: "E1235", serviceInvoiceId: "si-4" }),
    ]);

    const r = await tentarAtual();
    await drenar();

    expect(r.status).toBe(202);
    expect(r.body.retentativa.quantas).toBe(3);
    expect(mockIssue).toHaveBeenCalledTimes(3);
    // ⚠ E o número anterior é OFERECIDO de volta — não existe inutilização na NFS-e.
    expect(mockIssue.mock.calls.map((c) => c[0].retryInvoiceId)).toEqual(["si-2", "si-3", "si-4"]);
  });

  it("⚠⚠ com a flag OFF a retentativa é recusada pelo SERVIDOR, e o portão nem é consultado", async () => {
    mockFlagLigada = false;
    semear({ ...LOTE_BASE }, [linhaDoLote(2, "recusada_receita")]);

    const r = await tentarAtual();
    await drenar();

    expect(r.status).toBe(503);
    expect(r.body.error).toBe("emissao_lote_desligada");
    expect(mockGate).not.toHaveBeenCalled();
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("⚠ empresa não liberada não retenta NADA — o portão vale antes da primeira linha", async () => {
    mockGate.mockImplementation(async (_req, res) => {
      res.status(403).json({ error: "emissao_cliente_nao_liberada" });
      return { ok: false };
    });
    semear({ ...LOTE_BASE }, [linhaDoLote(2, "recusada_receita")]);

    const r = await tentarAtual();
    await drenar();

    expect(r.status).toBe(403);
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("retentar lote de outra empresa responde 404 e não emite nada", async () => {
    mockBancoLotes.set("lote-alheio", { id: "lote-alheio", companyId: "OUTRA-EMPRESA" });
    const r = await request(app()).post(`${BASE}/emissao/lote-alheio/retentar`);
    await drenar();
    expect(r.status).toBe(404);
    expect(mockIssue).not.toHaveBeenCalled();
  });
});

describe("⚠⚠ o RECONHECIDO diz o que dá para fazer — e a data e hora chegam à tela", () => {
  it("a resposta do reconhecido traz o plano de retentativa", async () => {
    mockPrisma.loteEmissaoNfse.findFirst.mockResolvedValue({ ...LOTE_BASE });
    semear({ ...LOTE_BASE }, [
      linhaDoLote(2, "recusada_receita", { camada: "RECEITA", codigo: "E1235" }),
    ]);

    const r = await request(app())
      .post(`${BASE}/emissao`)
      .attach("arquivo", planilha([LINHA_OK]), "notas.xlsx");

    expect(r.status).toBe(200);
    expect(r.body.reconhecido).toBe(true);
    expect(r.body.retentativa.quantas).toBe(1);
    expect(mockIssue).not.toHaveBeenCalled();
  });

  it("⚠⚠ `tentadaEm` viaja por LINHA — desfecho sem carimbo é ambíguo assim que há 2ª tentativa", async () => {
    const quando = new Date("2026-08-21T14:41:00.000Z");
    semear({ ...LOTE_BASE }, [
      linhaDoLote(2, "recusada_receita", { tentadaEm: quando }),
      linhaDoLote(3, "nao_tentada"),
    ]);

    const r = await request(app()).get(`${BASE}/emissao/lote-1`);

    expect(r.status).toBe(200);
    expect(r.body.lote.linhas[0].tentadaEm).toBe(quando.toISOString());
    // ⚠ NULO na não tentada — ninguém encostou nela. A data do LOTE no lugar carimbaria de fato o
    // que nunca aconteceu.
    expect(r.body.lote.linhas[1].tentadaEm).toBeNull();
    expect(r.body.lote.criadoEm).toBe(LOTE_BASE.criadoEm.toISOString());
  });
});

describe("exclusão e autorização vigente do lote", () => {
  test("mestre precisa de vínculo ativo e visita depende da carteira atual para consultar", async () => {
    semear(LOTE_BASE, [linhaDoLote(2, "emitida")]);
    const url = BASE + "/emissao/lote-1";
    mockPrisma.companyClientUser.findUnique.mockResolvedValueOnce(null);
    const negada = await request(app({ mestre: true })).get(url);
    expect(negada.status).toBe(403);
    expect(negada.body.lote).toBeUndefined();
    mockPrisma.companyClientUser.findUnique.mockResolvedValueOnce({ status: "ACTIVE", role: "FINANCEIRO" });
    expect((await request(app({ mestre: true })).get(url)).status).toBe(200);
    mockPrisma.companyFirmAccess.findUnique.mockResolvedValueOnce({ status: "ACTIVE" }).mockResolvedValueOnce(null);
    expect((await request(app({ visita: true })).get(url)).status).toBe(200);
    expect((await request(app({ visita: true })).get(url)).status).toBe(403);
  });

  test.each(["retomar", "retentar"])("%s com envio interrompido na única linha protege a reserva sem emitir", async acao => {
    const banco = semear({ ...LOTE_BASE, totalLinhas: 1 }, [linhaDoLote(2, "enviando", { rpsNumero: "70", serviceInvoiceId: "si-70" })]);
    const url = BASE + "/emissao/lote-1";
    const { body: { lote } } = await request(app()).get(url);
    expect(lote.ativo).toBe(false);
    expect((await request(app()).post(url + "/" + acao).send({ versao: lote.versao })).status).toBe(202);
    await drenar();
    expect(banco.get("linha-2")).toMatchObject({ desfecho: "indeterminada", rpsNumero: "70", serviceInvoiceId: "si-70" });
    expect(mockIssue).not.toHaveBeenCalled();
  });
  test.each(["retomar", "retentar"])("%s não promove envio ativo nem aceita versão anterior", async acao => {
    const banco = semear(LOTE_BASE, [linhaDoLote(2, "recusada_nossa"), linhaDoLote(3, "nao_tentada")]);
    const url = BASE + "/emissao/lote-1";
    const { body: { lote } } = await request(app()).get(url);
    banco.get("linha-2").desfecho = "enviando";
    adquirirExclusao.mockResolvedValueOnce(null);
    loteAtivo.mockResolvedValueOnce(true);
    const disputa = await request(app()).post(url + "/" + acao).send({ versao: lote.versao });
    expect(disputa.status).toBe(409);
    expect(disputa.body.lote.ativo).toBe(true);
    expect(banco.get("linha-2").desfecho).toBe("enviando");
    Object.assign(banco.get("linha-2"), { desfecho: "recusada_nossa", tentadaEm: new Date(1000) });
    const antiga = await request(app()).post(url + "/" + acao).send({ versao: lote.versao });
    expect(antiga.status).toBe(409);
    expect(antiga.body.error).toBe("lote_alterado");
    expect(mockIssue).not.toHaveBeenCalled();
    expect(mockPrisma.loteEmissaoNfseLinha.updateMany).not.toHaveBeenCalled();
  });

  test.each(["revogada", "visita"])("sessão %s após 202 não recebe outra resposta nem emite", async caso => {
    const banco = semear(LOTE_BASE, [linhaDoLote(2, "nao_tentada"), linhaDoLote(3, "nao_tentada")]);
    const liberar = jest.fn();
    adquirirExclusao.mockResolvedValueOnce({ conferir: jest.fn(), liberar });
    mockIssue.mockImplementationOnce(async ({ autorizarEnvioFinal }) => {
      sessao.mockImplementationOnce(async (req, res) => {
        if (caso === "visita") {
          req.auth = { user: { id: "u-1", podeAbrirPortalDoCliente: true } };
          return true;
        }
        res.status(401).json({});
        return false;
      });
      await autorizarEnvioFinal();
      throw new Error("não deveria chegar ao transporte");
    });
    expect((await tentarAtual()).status).toBe(202);
    await drenar();
    expect(sessao.mock.calls.map(c => c[2])).toEqual(Array(4).fill({ allowApiKeyFallback: false }));
    expect(mockIssue).toHaveBeenCalledTimes(1);
    expect(banco.get("linha-2").desfecho).toBe("recusada_nossa");
    expect(banco.get("linha-3").desfecho).toBe("nao_tentada");
    expect(liberar).toHaveBeenCalledTimes(1);
  });

  test.each(["inativo", "papel", "empresa", "usuario", "liberacao"])("sem bypass de escritório: %s", async caso => {
    mockGate.mockResolvedValue({ ok: true, via: "ESCRITORIO" });
    semear(LOTE_BASE, [linhaDoLote(2, "nao_tentada")]);
    if (caso === "inativo") mockPrisma.companyClientUser.findUnique.mockResolvedValue({ status: "INACTIVE", role: "OWNER" });
    if (caso === "papel") mockPrisma.companyClientUser.findUnique.mockResolvedValue({ status: "ACTIVE", role: "CLIENT_USER" });
    if (caso === "empresa") mockPrisma.portalClient.findUnique.mockResolvedValue({ companyId: "outra", emissaoClienteLiberada: true });
    if (caso === "usuario") sessao.mockImplementation(async req => { req.auth = { user: { id: "outro" } }; return true; });
    if (caso === "liberacao") mockPrisma.portalClient.findUnique.mockResolvedValue({ companyId: LOTE_BASE.companyId, emissaoClienteLiberada: false });
    expect((await tentarAtual()).status).toBe(403);
    expect(mockIssue).not.toHaveBeenCalled();
  });
});

test("retomada mantém a exclusão após 202 e para antes da segunda linha se o vínculo cair", async () => {
  const banco = semear(LOTE_BASE, [linhaDoLote(2, "nao_tentada"), linhaDoLote(3, "nao_tentada")]);
  const liberar = jest.fn();
  adquirirExclusao.mockResolvedValueOnce({ conferir: jest.fn(), liberar });
  let terminar;
  const emCurso = new Promise(resolve => { terminar = resolve; });
  mockIssue.mockReturnValueOnce(emCurso);
  const url = BASE + "/emissao/lote-1";
  const { body: { lote } } = await request(app()).get(url);
  const aceite = await request(app()).post(url + "/retomar").send({ versao: lote.versao });
  expect(aceite.status).toBe(202);
  expect(aceite.body.lote.ativo).toBe(true);
  expect(liberar).not.toHaveBeenCalled();
  mockPrisma.companyClientUser.findUnique.mockRejectedValueOnce(new Error("indisponível"));
  terminar({ status: "issued", nfse: { id: "si-2" } });
  await drenar();
  expect(mockIssue).toHaveBeenCalledTimes(1);
  expect(banco.get("linha-2").desfecho).toBe("emitida");
  expect(banco.get("linha-3").desfecho).toBe("nao_tentada");
  expect(liberar).toHaveBeenCalledTimes(1);
});

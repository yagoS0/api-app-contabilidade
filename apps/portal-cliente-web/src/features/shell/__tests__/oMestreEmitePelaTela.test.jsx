import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import fs from "node:fs";
import path from "node:path";
import { NotasPage } from "../../notas/NotasPage";
import { lerPortaoEmissao } from "../../emitir/lib/portaoEmissao";
import { somenteVisita } from "../../../api/accountGate";

// ⚠ `__dirname`, não `import.meta` — o jest desta casa transpila para CJS.
const CASCA = fs.readFileSync(path.join(__dirname, "../AppShell.jsx"), "utf8");

const MESTRE = { accountType: "FIRM", podeAbrirPortalDoCliente: true, role: "admin" };
const VISITA = { accountType: "FIRM", podeAbrirPortalDoCliente: true, role: "contador" };
const CLIENTE = { accountType: "CLIENT", podeAbrirPortalDoCliente: false, role: "user" };

const EMPRESA = {
  companyId: "pc-1",
  razao: "EMPRESA TESTE LTDA",
  cnpj: "11222333000181",
  myRole: "CLIENT_ADMIN",
  visitaDoEscritorio: false,
  emissaoNfseLiberada: true,
};

function montar(visitaDoEscritorio) {
  return render(
    <NotasPage
      empresa={EMPRESA}
      competencia="2026-09"
      aoTrocarCompetencia={jest.fn()}
      aoReaproveitar={jest.fn()}
      aoEmitir={jest.fn()}
      aoPrepararLote={jest.fn()}
      visitaDoEscritorio={visitaDoEscritorio}
    />
  );
}

describe("PV02/PV04/PV05 — autorização da empresa selecionada", () => {
  it("não herda poderes do usuário global na troca", () => {
    expect(somenteVisita(MESTRE, EMPRESA)).toBe(false);
    expect(somenteVisita(MESTRE, { companyId: "pc-2", visitaDoEscritorio: true })).toBe(true);
    expect(somenteVisita(MESTRE, {})).toBe(true);
    expect(somenteVisita(VISITA, {})).toBe(true);
    expect(somenteVisita(CLIENTE, {})).toBe(false);
    expect(CASCA).toContain("visitaDoEscritorio={visitaSemEmissao}");
    expect(CASCA).toContain("somenteLeitura={visita}");
  });
  it.each([{ myRole: "FINANCEIRO" }, { emissaoNfseLiberada: false }])("bloqueia %j", mudanca => {
    const empresa = { ...EMPRESA, ...mudanca };
    montar(somenteVisita(MESTRE, empresa) || !lerPortaoEmissao(empresa).podeEmitir);
    expect(screen.getByRole("button", { name: /Emitir nota/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Emissão em Lote/i })).toBeDisabled();
  });
  it("⚠ e a marca da topbar NÃO foi mexida — o mestre continua sabendo que está no portal do cliente", () => {
    // Ele lê os números de UMA empresa; sem a marca, conclui coisas erradas sobre a carteira.
    expect(CASCA).toMatch(/ehVisitaDoEscritorio\(user\) \? " · visita do escritório"/);
  });
});

describe("os botões da tela de Notas", () => {
  it("⚠⚠ MESTRE: «Emitir nota» e «Emissão em Lote» HABILITADOS", () => {
    montar(somenteVisita(MESTRE, EMPRESA) || !lerPortaoEmissao(EMPRESA).podeEmitir);
    expect(screen.getByRole("button", { name: /Emitir nota/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Emissão em Lote/i })).toBeEnabled();
  });

  it("⚠ VISITA comum: os dois continuam desabilitados, com o motivo no `title`", () => {
    montar(true);
    const emitir = screen.getByRole("button", { name: /Emitir nota/i });
    const lote = screen.getByRole("button", { name: /Emissão em Lote/i });
    expect(emitir).toBeDisabled();
    expect(lote).toBeDisabled();
    // ⚠ Botão desabilitado e MUDO é pior que botão ausente: ninguém sabe o que fazer.
    expect(emitir.getAttribute("title")).toMatch(/visita do escritório/i);
    expect(lote.getAttribute("title")).toMatch(/visita do escritório/i);
  });
});

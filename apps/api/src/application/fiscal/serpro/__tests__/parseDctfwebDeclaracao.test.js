// O PARSER DA DECLARAÇÃO COMPLETA — é ele que decide em que linha cada imposto cai.
//
// A CONSDECCOMPLETA33 só devolve PDF: os débitos saem de regex sobre o texto extraído. Não há campo
// estruturado para conferir, então um erro aqui é silencioso e vira lançamento contábil errado —
// foi assim que o IRRF do código 3208 acabou dentro de "outros tributos" e debitando INSS.
//
// O texto abaixo reproduz a estrutura confirmada no spike (cada célula numa linha) com os três
// débitos reais que o dono mostrou na tela oficial da DCTFWeb, em MAIO/2026.

import { parseDctfwebDeclaracao, identificarTributoDctfweb } from "../parseDctfwebDeclaracao.js";

const TEXTO = `
Relatório da Declaração Completa - DCTFWeb
CNPJ
55.387.580/0001-03
Período apuração
05/2026
Número do Recibo
1234567890
Forma de tributação
LUCRO PRESUMIDO
Regime PIS/COFINS
CUMULATIVO
Código da Receita
3208-06
Descrição
IRRF - ALUG E ROYALTIES PAGOS A PF
Débito Apurado
526,78
Saldo a Pagar
526,78
Código da Receita
2172-01
Descrição
COFINS - FATURAMENTO/PJ EM GERAL
Débito Apurado
16.759,22
Saldo a Pagar
16.759,22
Código da Receita
8109-02
Descrição
PIS - FATURAMENTO - PJ EM GERAL
Débito Apurado
3.631,16
Saldo a Pagar
3.631,16
`;

describe("parseDctfwebDeclaracao", () => {
  const r = parseDctfwebDeclaracao(TEXTO);

  it("lê o cabeçalho", () => {
    expect(r.cabecalho.cnpj).toBe("55387580000103");
    expect(r.cabecalho.competencia).toBe("05/2026");
    expect(r.cabecalho.formaTributacao).toBe("LUCRO PRESUMIDO");
  });

  it("encontra os três débitos", () => {
    expect(r.debitos).toHaveLength(3);
  });

  it("o 3208 é IRRF — nunca mais 'outros tributos'", () => {
    const irrf = r.debitos.find((d) => d.codigoReceita.startsWith("3208"));
    expect(irrf.tributo).toBe("IRRF");
    expect(irrf.debitoApurado).toBe(526.78);
  });

  it("COFINS e PIS são identificados SEPARADAMENTE", () => {
    expect(r.debitos.find((d) => d.codigoReceita.startsWith("2172")).tributo).toBe("COFINS");
    expect(r.debitos.find((d) => d.codigoReceita.startsWith("8109")).tributo).toBe("PIS");
  });

  it("nenhum débito fica sem tributo identificado", () => {
    // Débito sem tributo cai em OUTROS_TRIBUTOS e herda a conta memorizada daquele balde — que foi
    // exatamente o caminho pelo qual o IRRF saiu debitando INSS A PAGAR.
    expect(r.debitos.filter((d) => !d.tributo)).toHaveLength(0);
  });

  it("os totais batem com o relatório oficial (R$ 20.917,16)", () => {
    expect(r.totais.debitoApurado).toBe(20917.16);
    expect(r.totais.porTributo).toEqual({ IRRF: 526.78, COFINS: 16759.22, PIS: 3631.16 });
  });

  it("texto vazio não quebra — devolve estrutura vazia", () => {
    const vazio = parseDctfwebDeclaracao("");
    expect(vazio.debitos).toEqual([]);
    expect(vazio.totais.debitoApurado).toBe(0);
  });
});

describe("LP72 identidade antes da soma de débitos DCTFWeb", () => {
  const bloco = (codigo, nome) => [
    "Código da Receita", codigo, "Descrição", nome, "Débito Apurado", "100,00", "Saldo a Pagar", "20,00",
  ].join("\n");

  it.each([
    ["8109", "COFINS"], ["2172-01", "PIS"], ["2089", "CSLL"], ["2372", "IRPJ"],
    ["3208-06", "IRPJ"], ["2089", "IMPOSTO DE RENDA RETIDO NA FONTE"],
    ["1099", "PIS"], ["8109", "CP SEGURADOS"], ["2172", "PIS/COFINS"],
    ["8109", "PIS e IMPOSTO DE RENDA"], ["8109", "PIS e CSLL"], ["3208", "IRRF e IRPJ"], ["1099", "CP SEGURADOS / IRRF"],
    ["8109", "PIS\nCOFINS"], ["2172", "COFINS / ISS"], ["3208", "IRRF + IRPJ"],
    ["8109", "DESCONHECIDO"], ["8109", "XPIS"], ["2089", "IMPOSTO DE RENDA"],
    ["9999", "DESCONHECIDO"], ["9999", "COFINS"], ["8109xx", "PIS"],
    ["8109-2", "PIS"], ["8109-02-08", "PIS"], ["", "PIS"], ["8109", ""],
    ["2362", "PIS"], ["2456", "CSLL"], ["0220", "CSLL"], ["2484", "COFINS"], ["6012", "IRPJ"],
  ])("recusa documento misto se %s / %s não identifica um único tributo", (codigo, nome) => {
    expect(() => parseDctfwebDeclaracao(TEXTO + bloco(codigo, nome))).toThrow(/tributo/i);
  });

  it.each([
    "PIS\n2172COFINS", "PIS2172COFINS", "PIS 2172-01COFINS", "PIS 2172PIS",
    "PIS\n2172", "PIS\n2172 OUTRO", "PIS\n8109PIS", "PIS 2172 COFINS",
    "PIS 9999PIS", "PIS+9999-01PIS", "PIS 0220IRPJ", "PIS123", "PIS 2172",
    "PIS / COFINS2172", "PIS / 2172IRRF", "PIS + 3208-06IRRF",
  ])("LP72 recusa código ou nome de tributo incorporado à descrição %s", nome => {
    expect(identificarTributoDctfweb("8109", nome)).toBeNull();
    expect(() => parseDctfwebDeclaracao(bloco("8109", nome))).toThrow(/tributo/i);
  });

  it.each(["PIS - ART 7º L12.546/2011", "PIS - LEI 2172/1998", "PIS - ART. 2172", "PIS LEI 9.718/1998", "PIS - LEI Nº 12.546/2011 ART. 7º"])(
    "LP72 referência legal sem outro tributo é permitida (%s)", nome => {
      expect(identificarTributoDctfweb("8109", nome)).toBe("PIS");
    },
  );

  it("preserva linhas legítimas do mesmo tributo, identifica retenção e previdência sem somá-las ao IRPJ", () => {
    const linhas = [
      ["8109", "PIS/PASEP"], ["8109-02", "PIS"], ["2172", "COFINS"],
      ["2372-01", "CONTRIBUIÇÃO SOCIAL SOBRE O LUCRO LÍQUIDO"],
      ["2089", "IMPOSTO DE RENDA PESSOA JURÍDICA"], ["3208", "IMPOSTO DE RENDA RETIDO NA FONTE"],
      ["1082", "CP-SEGURADO"], ["1099-01", "CP SEGURADOS"], ["1138", "CONTRIB PREVIDENCIÁRIA EMPRESA"],
      ["2362", "IRPJ"], ["2456", "IRPJ"], ["0220", "IRPJ"], ["2484", "CSLL"], ["6012", "CSLL"],
      ["1646", "CONTRIB PREV RISCO AMBIENTAL/APOSENT ESPECIAL"], ["2985", "CONT PREV SOBRE REC BRUTA-ART 7º L12.546/2011"],
      ["1082", "CONTR PREV DESCONTA SEGURADO-EMPREGADO/AVULSO"], ["1099", "CP DESCONTADA SEGURADO - CONTRIB INDIVIDUAL"],
    ];
    const r = parseDctfwebDeclaracao(linhas.map(([cod, nome]) => bloco(cod, nome)).join("\n"));
    expect(r.debitos).toHaveLength(linhas.length);
    expect(r.totais.porTributo).toEqual({ PIS: 200, COFINS: 100, CSLL: 300, IRPJ: 400, IRRF: 100, INSS: 700 });
  });
});

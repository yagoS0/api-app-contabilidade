// Módulo Fiscal M2 — parser do texto do "Relatório da Declaração Completa - DCTFWeb"
// (a CONSDECCOMPLETA33 só devolve PDF; extraímos o texto via pdf-parse e parseamos aqui).
//
// Estrutura confirmada em produção (spike): blocos regulares
//   Código da Receita → Descrição → ... → Débito Apurado → Saldo a Pagar
// Códigos reais: PIS 8109, COFINS 2172 (mensal); IRPJ 2089, CSLL 2372 (trimestral).
//
// Função PURA (sem I/O) — fácil de testar. NÃO decide nada fiscal; só estrutura o dado.

import { CODIGOS_RECEITA_NAO_PREVIDENCIARIOS, composicaoSomentePrevidenciaria } from "./parseArrecadacao.js";

// Além do mapa de arrecadação, os códigos de IRPJ/CSLL já reconhecidos por
// guideCompliance e GuideToProvisionService. Identificar não decide elegibilidade.
const CODIGO_TRIBUTO = Object.freeze({
  ...CODIGOS_RECEITA_NAO_PREVIDENCIARIOS,
  "2362": "IRPJ", "2456": "IRPJ", "0220": "IRPJ",
  "2484": "CSLL", "6012": "CSLL",
  "3208": "IRRF",
});

export function tributoPorCodigoDctfweb(codigoReceita) {
  if (typeof codigoReceita !== "string" && !Number.isInteger(codigoReceita)) return null;
  const codigo = /^(\d{4})(?:[-./]\d{2})?$/.exec(String(codigoReceita).trim())?.[1];
  if (!codigo) return null;
  return CODIGO_TRIBUTO[codigo] || (composicaoSomentePrevidenciaria([{ codigo }]) ? "INSS" : null);
}

// A declaração é prova automática. Detectar todas as identidades, inclusive
// quando uma delas é incompatível com a primeira. Evitar termos genéricos como
// "imposto de renda", que não distingue IRPJ de retenção, ou "contribuição social".
const IDENTIDADES = [
  ["PIS", /\b(?:PIS|PASEP)\b/],
  ["COFINS", /\b(?:COFINS|FINANCIAMENTO DA SEGURIDADE)\b/],
  ["CSLL", /\b(?:CSLL|SOBRE O LUCRO LIQUIDO)\b/],
  ["IRRF", /\b(?:IRRF|RETIDO NA FONTE|RETENCAO NA FONTE)\b/],
  ["IRPJ", /\b(?:IRPJ|RENDA (?:DA |DAS |DE )?PESSOAS? JUR(?:IDICAS?)?)\b/],
  ["INSS", /\b(?:INSS|CP[- ](?:DESCONTADA )?(?:SEGUR(?:ADOS?)?|PATRONAL|TERCEIROS)|(?:CONT|CONTR|CONTRIB|CONTRIBUICAO)\.? PREV(?:IDENCIARIA)?)\b/],
];

export function identificarTributoDctfweb(codigoReceita, descricao) {
  const tributo = tributoPorCodigoDctfweb(codigoReceita);
  if (!tributo || typeof descricao !== "string") return null;
  // O PDF pode juntar as células de outra linha ("2172COFINS"). Não
  // deixar a fronteira entre dígito e letra ocultar o segundo tributo.
  const texto = descricao.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  const nome = texto.replace(/\s+/g, " ");
  const separado = nome.replace(/(?<=\d)(?=[A-Z])|(?<=[A-Z])(?=\d)/g, " ");
  // Um código extra, mesmo seguido do mesmo nome, não prova um débito único.
  // Preservar números de leis e artigos, sem retirar nomes da análise abaixo.
  const semReferencias = texto.replace(/\b(?:ART(?:IGO)?|LEI|L|MP|DECRETO|IN)\.?\s*(?:N[º°.]?\s*)?\d[\d./-]*/g, "");
  if (/(?<![\d./])\d{4}(?:[-./]\d{2})?[A-Z]/.test(semReferencias)) return null;
  if (/^\s*\d{4}(?:[-./]\d{2})?(?=[A-Z]|\s|$)/m.test(semReferencias)) return null;
  for (const [, codigo] of semReferencias.matchAll(/(?<![\d./])(\d{4})(?!\d)/g)) {
    if (tributoPorCodigoDctfweb(codigo)) return null;
  }
  if (/\b(?:ISS(?:QN)?|FGTS|SIMPLES|IPI|IOF|ICMS)\b/.test(separado)) return null;
  if (tributo !== "IRRF" && tributo !== "IRPJ" && /\bIMPOSTO (?:DE |SOBRE A )?RENDA\b/.test(separado)) return null;
  const identificados = IDENTIDADES.filter(([, padrao]) => padrao.test(separado));
  if (identificados.length !== 1 || identificados[0][0] !== tributo) return null;
  // Separar células coladas só serve para detectar conflito, nunca para criar prova.
  return identificados[0][1].test(nome) ? tributo : null;
}

function erroIdentidadeTributaria() {
  return Object.assign(new Error("Não foi possível comprovar o tributo de cada débito. Confira o código da receita e a descrição da declaração."), {
    code: "DCTFWEB_TRIBUTO_NAO_COMPROVADO",
  });
}

// O recibo de parcelamento usa a sugestão pelo nome, sujeita à conferência
// manual. Preservar esse contrato fora da prova automática da declaração.
export function tributoDaDescricao(descricao) {
  const s = String(descricao || "").toUpperCase();
  if (/COFINS|FINANCIAMENTO DA SEGURIDADE/.test(s)) return "COFINS";
  if (/\bPIS\b|PIS\/PASEP|PASEP/.test(s)) return "PIS";
  if (/CSLL|SOBRE O LUCRO L[IÍ]QUIDO|CONTRIBUI[CÇ][AÃ]O SOCIAL/.test(s)) return "CSLL";
  // ⚠ IRRF ANTES DE IRPJ, e a ordem aqui é a regra inteira.
  //
  // A linha do IRPJ casa `IMPOSTO.*RENDA`. Uma descrição de IRRF escrita por extenso — "IMPOSTO DE
  // RENDA RETIDO NA FONTE" — cairia nela e o IRRF viraria IRPJ. Isso é pior que cair em "outros":
  // o valor entraria na linha de um tributo que a empresa pode nem dever, com aparência de certo.
  // Testar o mais específico primeiro é o que impede o genérico de capturá-lo.
  if (/\bIRRF\b|RETIDO NA FONTE|RETEN[CÇ][AÃ]O NA FONTE/.test(s)) return "IRRF";
  if (/IRPJ|IMPOSTO.*RENDA|RENDA.*PESSOA(S)? JUR/.test(s)) return "IRPJ";
  return null;
}

function parseValorBR(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  // "1.234,56" → 1234.56 ; "114,89" → 114.89
  const n = Number(s.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function campoDepoisDe(texto, rotulo) {
  // Pega o primeiro valor não-vazio na linha seguinte ao rótulo.
  const re = new RegExp(rotulo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\n\\s*([^\\n]+)", "i");
  const m = texto.match(re);
  return m ? m[1].trim() : null;
}

/**
 * Faz o parse do texto do relatório da DCTFWeb.
 * @returns {{
 *   cabecalho: { cnpj, competencia, numeroRecibo, reciboRetificada, dataTransmissao,
 *               formaTributacao, regimePisCofins, ausenciaFatosGeradores },
 *   debitos: Array<{ codigoReceita, tributo, descricao, debitoApurado, saldoAPagar }>,
 *   totais: { debitoApurado, saldoAPagar, porTributo }
 * }}
 */
export function parseDctfwebDeclaracao(pdfTexto) {
  const texto = String(pdfTexto || "");

  const cabecalho = {
    cnpj: (campoDepoisDe(texto, "CNPJ") || "").replace(/\D+/g, "") || null,
    competencia: campoDepoisDe(texto, "Período apuração"),
    numeroRecibo: campoDepoisDe(texto, "Número do Recibo"),
    reciboRetificada: campoDepoisDe(texto, "Número do Recibo da Declaração Retificada"),
    dataTransmissao: campoDepoisDe(texto, "Transmissão"),
    formaTributacao: campoDepoisDe(texto, "Forma de tributação"),
    regimePisCofins: campoDepoisDe(texto, "Regime PIS/COFINS"),
    ausenciaFatosGeradores: campoDepoisDe(texto, "Ausência de Fatos Geradores"),
  };

  // Blocos de débito: "Código da Receita\n<cod>\nDescrição\n<desc>\n...\nDébito Apurado\n<v>\nSaldo a Pagar\n<v>"
  const re = /Código da Receita\s*\n\s*([0-9A-Za-z.\-/]+)\s*\n\s*Descrição\s*\n\s*([^\n]+)([\s\S]*?)Débito Apurado\s*\n\s*([\d.]*,\d{2})\s*\n\s*Saldo a Pagar\s*\n\s*([\d.]*,\d{2})/g;

  const debitos = [];
  let m;
  while ((m = re.exec(texto)) !== null) {
    const codigoReceita = m[1].trim();
    const descricao = m[2].trim();
    const tributo = identificarTributoDctfweb(codigoReceita, descricao);
    // Texto adicional até o valor não pode ocultar um segundo nome de tributo.
    if (!tributo || (m[3].trim() && identificarTributoDctfweb(codigoReceita, descricao + m[3]) !== tributo)) {
      throw erroIdentidadeTributaria();
    }
    debitos.push({
      codigoReceita,
      tributo,
      descricao,
      debitoApurado: parseValorBR(m[4]),
      saldoAPagar: parseValorBR(m[5]),
    });
  }

  // Uma linha incompleta não pode desaparecer silenciosamente na expressão de extração.
  if (debitos.length !== (texto.match(/^[ \t]*Código da Receita[ \t]*$/gmi) || []).length) {
    throw erroIdentidadeTributaria();
  }

  const porTributo = {};
  let totDeb = 0;
  let totSaldo = 0;
  for (const d of debitos) {
    totDeb += d.debitoApurado || 0;
    totSaldo += d.saldoAPagar || 0;
    const key = d.tributo;
    porTributo[key] = round2((porTributo[key] || 0) + (d.debitoApurado || 0));
  }

  return {
    cabecalho,
    debitos,
    totais: { debitoApurado: round2(totDeb), saldoAPagar: round2(totSaldo), porTributo },
  };
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

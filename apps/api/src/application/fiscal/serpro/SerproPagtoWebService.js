import { identidadePagamento, jsonPagamento } from "./validacaoPagamento.js";
import { conferirComprovante, numeroArrecadacao, referenciaComprovante } from "./conferirComprovante.js";
import { Buffer } from "node:buffer";
import {
  INTEGRACAO_SERPRO_PAGTOWEB,
  SERPRO_PAGTOWEB_SYSTEM,
  SERPRO_PAGTOWEB_SERVICE_COMPROVANTE,
} from "../../../config.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { SerproHttpClient } from "./SerproHttpClient.js";

const VERIFICADO_TRIAL = false;

function onlyDigits(value) {
  return String(value || "").replace(/\D+/g, "");
}

// PAGTOWEB só documentou dados.pdf. Um arquivo arbitrário ou uma lista de
// documentos não identifica qual comprovante corresponde à consulta.
async function validarPdf(base64, referencia) {
  if (typeof base64 !== "string") return null;
  const raw = base64.trim();
  const bytes = Buffer.from(raw, "base64");
  if (bytes.toString("base64") !== raw || bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return null;
  // pdf.js pode reconstruir um arquivo truncado. Não aceitar essa recuperação
  // silenciosa como prova nem combinar texto de páginas/documentos distintos.
  const fim = bytes.subarray(-128).toString("latin1").match(/startxref\s+(\d+)\s+%%EOF\s*$/);
  if (!fim || bytes.lastIndexOf("%PDF-") !== 0) return null;
  const offset = Number(fim[1]);
  if (!/^(?:xref\b|\d+\s+\d+\s+obj\b)/.test(bytes.subarray(offset, offset + 40).toString("latin1"))) return null;
  const pdfParse = (await import("pdf-parse")).default;
  const { text, numpages } = await pdfParse(new Uint8Array(bytes));
  if (numpages !== 1 || !text?.trim()) return null;
  const prova = conferirComprovante(text, referencia);
  return prova && { ...prova, comprovantePdfBuffer: bytes };
}

// Só uma negativa explícita com ambas as identidades pode encerrar o acompanhamento.
// No sucesso, dados.pdf identifica a emissão. Todo eco adicional deve concordar.
const ausencia = /^(?:(?:comprovante(?: de (?:pagamento|arrecadação))?|pagamento|documento) (?:n[aã]o (?:foi )?(?:localizado|encontrado)|inexistente|sem registro)|nenhum (?:comprovante|pagamento|documento)(?: (?:localizado|encontrado))?|sem pagamento)\.?$/i;
const sucesso = /^(?:Sucesso-PAGTOWEB-00000(?::\s*)?)?(?:sucesso|(?:requisi[cç][aã]o|opera[cç][aã]o|solicita[cç][aã]o|consulta) (?:realizada|efetuada|processada) com sucesso)?\.?$/i;

function conferirEnvelope(data, httpStatus, referencia, positivo) {
  const { contribuinte, numeroDocumento, guide } = referencia;
  if (!data || typeof data !== "object" || Array.isArray(data)
      || (Object.hasOwn(data, "dados") && Object.hasOwn(data, "Dados"))) return null;
  let cnpj = false, documento = false, negativa = null;
  const visitar = (obj, mensagem = false, origem = false) => {
    if (Array.isArray(obj)) return mensagem && obj.every(v => visitar(v, true));
    if (typeof obj === "string" && mensagem) {
      const texto = obj.trim();
      if (positivo) return Boolean(texto) && sucesso.test(texto);
      if (!ausencia.test(texto)) return false;
      negativa = texto;
      return true;
    }
    if (!obj || typeof obj !== "object") return false;
    return Object.entries(obj).every(([key, valor]) => {
      const k = key.toLowerCase();
      if (k === "dados") {
        if (positivo) return obj === data && ["dados", "Dados"].includes(key);
        if (valor === null) return true;
        return obj === data && visitar(jsonPagamento(valor), false, true);
      }
      if (k === "contribuinte") {
        cnpj ||= origem;
        return identidadePagamento(valor, ["numero"], contribuinte, true) && visitar(valor);
      }
      if (["cnpj", "contribuintecnpj", "cnpjcontribuinte", "numerocnpj"].includes(k)) {
        cnpj ||= origem;
        return identidadePagamento(obj, [key], contribuinte, true);
      }
      if (["numerodocumento", "numerodocumentoarrecadacao", "numerodoc", "numerodas"].includes(k)) {
        documento ||= origem;
        return numeroArrecadacao(valor) === numeroArrecadacao(numeroDocumento);
      }
      if (["competencia", "periodoapuracao", "pa"].includes(k))
        return identidadePagamento(obj, [key], guide?.competencia, true);
      if (["tributo", "tipoguia", "tipotributo"].includes(k)) return valor === guide?.tipo;
      if (["status", "httpstatus", "statuscode"].includes(k)) return valor === httpStatus || valor === String(httpStatus);
      if (/^(mensagens|mensagem|texto|descricao|descrição)$/.test(k)) return (origem || mensagem) && visitar(valor, true);
      if (k === "codigo") return positivo && ["Sucesso-PAGTOWEB-00000", "[Sucesso-PAGTOWEB-00000]"].includes(valor);
      if (/autoriz|credencial|certificado|recusa|invalido|pdf|arquivo|comprovante|erro|falha|pago|pagamento|arrecadacao|parcela|saldo|valor|total|situac|multa|juros|principal/.test(k)) return false;
      if (typeof valor === "string" && /^\s*[\[{]/.test(valor)) return visitar(jsonPagamento(valor));
      if (typeof valor === "string" && /falha|erro|n[aã]o autorizad|sem procura[cç][aã]o/i.test(valor)) return false;
      return valor === null || typeof valor !== "object" || visitar(valor);
    });
  };
  if (!visitar(data, false, true)) return null;
  return positivo ? true : cnpj && documento && negativa;
}

// ✅ VALIDADO em produção (27/07/2026) com o probe `scripts/probe-pagtoweb.mjs`:
//   {"numeroDocumento":"07162619444412336"} → HTTP 200 · Sucesso-PAGTOWEB-00000 + comprovante.
// Duas coisas confirmadas na prática:
//   • o campo é `numeroDocumento` — `numeroDocumentoArrecadacao` devolve
//     "EntradaIncorreta-PAGTOWEB-00001: Parâmetro de entrada ... inválido";
//   • o valor tem que ser SÓ DÍGITOS. Com a máscara do documento (07.16.26194.4441233-6) o
//     serviço responde 500 / Erro-PAGTOWEB-00099 (erro interno genérico) — era isso que fazia a
//     confirmação de pagamento nunca funcionar.
function buildPagtoWebPayload({ numeroDocumento }) {
  const doc = numeroArrecadacao(numeroDocumento);
  if (!doc) {
    const err = new Error("numero_documento_required");
    err.code = "SERPRO_PAGTOWEB_NUMERO_DOCUMENTO_REQUIRED";
    throw err;
  }
  return {
    pedidoDados: {
      idSistema: SERPRO_PAGTOWEB_SYSTEM,
      idServico: SERPRO_PAGTOWEB_SERVICE_COMPROVANTE,
      versaoSistema: "1.0",
      dados: JSON.stringify({ numeroDocumento: doc }),
    },
  };
}

function extractMensagensTexto(payload) {
  if (payload == null) return "";
  let obj = payload;
  if (typeof payload === "string") obj = jsonPagamento(payload) || {};
  if (typeof obj !== "object") return String(payload);
  const bag = [];
  const m = obj.mensagens || obj.Mensagens || obj.mensagem || obj.Mensagem;
  const push = (x) => {
    if (x == null) return;
    if (typeof x === "string") bag.push(x);
    else if (typeof x === "object") bag.push(String(x.texto || x.mensagem || x.descricao || JSON.stringify(x)));
  };
  if (Array.isArray(m)) m.forEach(push); else push(m);
  return bag.filter(Boolean).join(" | ");
}

export async function confirmarPagamento({ contratanteCnpj, contribuinteCnpj, numeroDocumento, guide, logger = null }) {
  if (!INTEGRACAO_SERPRO_PAGTOWEB) {
    const err = new Error("serpro_pagtoweb_disabled");
    err.code = "SERPRO_PAGTOWEB_DISABLED";
    throw err;
  }

  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(contratanteCnpj || runtime.certificate.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }
  const contribuinte = onlyDigits(contribuinteCnpj);
  if (contribuinte.length !== 14 || !identidadePagamento({ contribuinteCnpj }, ["contribuinteCnpj"], contribuinte)) {
    const err = new Error("serpro_contribuinte_cnpj_invalid");
    err.code = "SERPRO_CONTRIBUINTE_CNPJ_INVALID";
    throw err;
  }

  const referencia = { contribuinte, numeroDocumento, guide };
  if (guide && !referenciaComprovante(guide, contribuinte, numeroDocumento)) {
    throw Object.assign(new Error("Não foi possível identificar a guia."), { code: "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA" });
  }
  const client = new SerproHttpClient();
  // raw + validateStatus: não estoura em 4xx (documento não pago/não localizado é resposta de negócio,
  // não erro de rede). versaoSistema "1.0" (COMPARRECADACAO72) — NÃO reusar o 2.0 do SITFIS.
  const resp = await client.post("/Emitir", {
    contratante: { numero: procuradorCnpj, tipo: 2 },
    autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
    contribuinte: { numero: contribuinte, tipo: 2 },
    ...buildPagtoWebPayload({ numeroDocumento }),
  }, { raw: true, validateStatus: () => true });

  const httpStatus = resp.status;
  const data = resp.data;
  const mensagem = extractMensagensTexto(data);

  const dados = data?.dados ?? data?.Dados;
  const documento = jsonPagamento(dados);
  if (httpStatus === 200 && documento?.pdf != null) {
    const contradicao = !conferirEnvelope(data, httpStatus, referencia, true)
      || Object.keys(documento).length !== 1;
    let prova = null;
    if (!contradicao) {
      try {
        prova = await validarPdf(documento.pdf, referencia);
      } catch {
        // O erro do leitor pode conter texto do contribuinte.
      }
    }
    if (!prova) {
      const code = "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA";
      logger?.warn?.({ httpStatus, code }, "PAGTOWEB: comprovante inconclusivo");
      throw Object.assign(new Error("Não foi possível validar o comprovante de pagamento."), {
        code, details: { httpStatus },
      });
    }
    return { pago: true, ...prova, mensagem: null, verificadoTrial: VERIFICADO_TRIAL, rawPayload: data };
  }

  // 5xx = indisponibilidade transitória → erro (cliente re-tenta depois).
  if (httpStatus >= 500) {
    const err = new Error("serpro_pagtoweb_indisponivel");
    err.code = "SERPRO_PAGTOWEB_INDISPONIVEL";
    err.details = { httpStatus };
    throw err;
  }

  // Falta de autorização/entrada inválida/retorno vazio não é resposta sobre pagamento.
  const negativa = conferirEnvelope(data, httpStatus, referencia, false);
  if (![200, 400, 404].includes(httpStatus) || !negativa
      || /autoriza|autentica|certificado|cadastro|servi[cç]o.*(?:inexist|encontrad)|procura[cç][aã]o|credencial|par[aâ]metro|entrada.*incorreta/i.test(mensagem)) {
    const codigoSerpro = mensagem.match(/\b[A-Za-z]+-PAGTOWEB-\d+\b/)?.[0] || null;
    const code = httpStatus === 401 || /autentica|credencial|certificado/i.test(mensagem)
      ? "SERPRO_PAGTOWEB_AUTENTICACAO"
      : httpStatus === 403 || /procura[cç][aã]o|n[aã]o autorizad|sem autoriza/i.test(mensagem)
        ? "SERPRO_PAGTOWEB_SEM_AUTORIZACAO"
        : /par[aâ]metro|entrada.*incorreta|documento.*inv[aá]lid/i.test(mensagem)
          ? "SERPRO_PAGTOWEB_DOCUMENTO_INVALIDO" : "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA";
    throw Object.assign(new Error("Retorno de pagamento não reconhecido."), {
      code, details: { httpStatus, codigoSerpro },
    });
  }
  // Uma resposta negativa explícita significa apenas que o comprovante não foi localizado.
  return {
    pago: false,
    comprovantePdfBuffer: null,
    mensagem: negativa,
    verificadoTrial: VERIFICADO_TRIAL,
    rawPayload: data,
  };
}

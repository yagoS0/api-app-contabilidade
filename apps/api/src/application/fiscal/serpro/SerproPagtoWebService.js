import { conferirComprovante } from "./conferirComprovante.js";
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

function parseNestedJsonString(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (!(raw.startsWith("{") || raw.startsWith("["))) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function searchValueDeep(input, matcher) {
  if (input == null) return null;
  if (Array.isArray(input)) {
    for (const item of input) {
      const found = searchValueDeep(item, matcher);
      if (found != null) return found;
    }
    return null;
  }
  if (typeof input === "string") {
    const parsed = parseNestedJsonString(input);
    if (parsed) return searchValueDeep(parsed, matcher);
    return null;
  }
  if (typeof input !== "object") return null;
  for (const [key, value] of Object.entries(input)) {
    if (matcher(key, value)) return value;
    if (typeof value === "string") {
      const parsed = parseNestedJsonString(value);
      if (parsed != null) {
        const nested = searchValueDeep(parsed, matcher);
        if (nested != null) return nested;
      }
    }
    const found = searchValueDeep(value, matcher);
    if (found != null) return found;
  }
  return null;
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

function extractNotFoundMessage(payload) {
  const value = searchValueDeep(payload, (key, val) => {
    const normalized = String(key || "").toLowerCase();
    if (!/(mensagem|status|texto|erro|situac)/.test(normalized)) return false;
    if (typeof val !== "string" || /certificado|cadastro|servi[cç]o|autentica|autoriza|credencial|procura[cç][aã]o|par[aâ]metro/i.test(val)) return false;
    return /(?:comprovante|pagamento|documento).{0,100}(?:n[aã]o (?:localiz|encontrad)|inexist|sem registro)|(?:nenhum|n[aã]o (?:foi )?(?:localiz|encontrad)).{0,80}(?:comprovante|pagamento|documento)|sem pagamento/i.test(val);
  });
  if (value == null) return null;
  const text = String(value);
  if (/nao localiz|não localiz|inexist|nenhum|sem pagamento|nao encontrad|não encontrad|sem documento/i.test(text)) {
    return text;
  }
  return null;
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
  const doc = String(numeroDocumento || "").replace(/\D+/g, "");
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
  if (typeof payload === "string") obj = parseNestedJsonString(payload) || {};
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
  if (!contribuinte || contribuinte.length !== 14) {
    const err = new Error("serpro_contribuinte_cnpj_invalid");
    err.code = "SERPRO_CONTRIBUINTE_CNPJ_INVALID";
    throw err;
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
  const documento = typeof dados === "string" ? parseNestedJsonString(dados) : dados;
  if (httpStatus === 200 && documento?.pdf != null) {
    const envelope = { ...data, dados: undefined, Dados: undefined };
    const erroEnvelope = searchValueDeep(envelope, (key, value) =>
      (/pdf|arquivo|comprovante|erro/i.test(key) && Boolean(value))
      || (/^(?:numeroDocumento|numeroDocumentoArrecadacao)$/i.test(key) && onlyDigits(value) !== onlyDigits(numeroDocumento))
      || (/^(?:cnpj|contribuinteCnpj)$/i.test(key) && onlyDigits(value) !== contribuinte)
      || (/^competencia$/i.test(key) && value !== guide?.competencia));
    const contradicao = extractNotFoundMessage(data) || (data.dados != null && data.Dados != null)
      || (data.status != null && Number(data.status) !== 200)
      || /erro|incorret|inv[aá]lid|negad|autoriza|autentica|falha|recusad/i.test(mensagem)
      || erroEnvelope != null
      || Object.keys(documento).length !== 1;
    let prova = null;
    if (!contradicao) {
      try {
        prova = await validarPdf(documento.pdf, { contribuinte, numeroDocumento, guide });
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
    const err = new Error(mensagem || "serpro_pagtoweb_indisponivel");
    err.code = "SERPRO_PAGTOWEB_INDISPONIVEL";
    err.details = { httpStatus, mensagem };
    throw err;
  }

  // Falta de autorização/entrada inválida/retorno vazio não é resposta sobre pagamento.
  const negativa = extractNotFoundMessage(data);
  if (![200, 400, 404].includes(httpStatus) || !negativa
      || /autoriza|autentica|certificado|cadastro|servi[cç]o.*(?:inexist|encontrad)|procura[cç][aã]o|credencial|par[aâ]metro|entrada.*incorreta/i.test(mensagem)) {
    const codigoSerpro = mensagem.match(/\b[A-Za-z]+-PAGTOWEB-\d+\b/)?.[0] || null;
    const code = httpStatus === 401 || /autentica|credencial|certificado/i.test(mensagem)
      ? "SERPRO_PAGTOWEB_AUTENTICACAO"
      : httpStatus === 403 || /procura[cç][aã]o|n[aã]o autorizad|sem autoriza/i.test(mensagem)
        ? "SERPRO_PAGTOWEB_SEM_AUTORIZACAO"
        : /par[aâ]metro|entrada.*incorreta|documento.*inv[aá]lid/i.test(mensagem)
          ? "SERPRO_PAGTOWEB_DOCUMENTO_INVALIDO" : "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA";
    throw Object.assign(new Error(mensagem || "Retorno de pagamento não reconhecido."), {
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

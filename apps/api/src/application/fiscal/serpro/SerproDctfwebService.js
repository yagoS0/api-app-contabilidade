import { evidenciaDeclaracaoLp, conferirDeclaracaoLp, erroDeclaracaoLp } from '../lp/provaDeclaracaoLp.js';
import { validarDocumentoIdentificacao, identidadeDarf, exigirIdentidadeInss, exigirVinculoInss } from '../../guides/validarDocumentoIdentificacao.js';
import { bloquearCicloFiscal } from '../AutomacaoCicloFiscalService.js';
import { bloquearPoliticaEmpresa } from './CompanySerproPolicy.js';
import { autorizarEscritaUpload } from '../../guides/autorizarEscritaUpload.js';
import { conferirContextoCicloFiscal } from '../automacaoCicloFiscalContext.js';
import { bloquearFechamentoContabil, isMonthClosed, avisosCompetenciaEncerrada } from '../../accounting/fechamentoContabil.js';
import { reutilizarGuia } from "./reutilizarGuia.js";
import { comContextoSerpro, contextoSerproAtual } from "./serproCallContext.js";
import { Buffer } from "node:buffer";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { GuideStorageService } from "../../guides/GuideStorageService.js";
import { createOrUpdateGuideFromProcessing, toGuideResponse, PUBLICO } from "../../guides/GuideService.js";
import { normalizeCompetencia } from "../../guides/guideContract.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { SerproHttpClient } from "./SerproHttpClient.js";
import { parseArrecadacaoComposicao, tributosSeNaoForPrevidenciario } from "./parseArrecadacao.js";
import { gravarAcrescimoCircular } from "../circularAcrescimos.js";
import { parseDctfwebDeclaracao } from "./parseDctfwebDeclaracao.js";

const SERPRO_DCTFWEB_SYSTEM = "DCTFWEB";
const SERPRO_DCTFWEB_SERVICE_RECEIPT = "CONSRECIBO32";
const SERPRO_DCTFWEB_SERVICE_GUIDE = "GERARGUIA31";
// Módulo Fiscal M2 (spike, NÃO VALIDADO): consulta da declaração completa DCTFWeb.
// [CONFIRMAR] idServico/payload no catálogo SERPRO — por isso o probe retorna cru.
const SERPRO_DCTFWEB_SERVICE_DECL_COMPLETA = "CONSDECCOMPLETA33";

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
        const nestedFound = searchValueDeep(parsed, matcher);
        if (nestedFound != null) return nestedFound;
      }
    }
    const found = searchValueDeep(value, matcher);
    if (found != null) return found;
  }
  return null;
}

function parseDecimal(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = String(value).trim();
  if (!raw) return null;
  const normalized = raw.includes(",") ? Number(raw.replace(/\./g, "").replace(",", ".")) : Number(raw);
  return Number.isFinite(normalized) ? normalized : null;
}

function parsePossibleDate(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return new Date(raw);
  const br = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return new Date(`${br[3]}-${br[2]}-${br[1]}T00:00:00.000Z`);
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function extractPdfBase64(payload) {
  const raw = searchValueDeep(payload, (key, value) => {
    const normalized = String(key || "").toLowerCase();
    if (!/pdf|arquivo|documento/.test(normalized)) return false;
    return typeof value === "string" && value.length > 100;
  });
  return raw ? String(raw).trim() : null;
}

function isDefinitelyNotTransmitted(payload) {
  const value = searchValueDeep(payload, (key, val) => {
    const normalized = String(key || "").toLowerCase();
    if (!/(recib|protoc|transmiss|declar)/.test(normalized)) return false;
    return typeof val === "string" || typeof val === "number";
  });
  if (value == null) return false;
  return /nao|não|inexist|ausente|pendente|nao transmit|não transmit/i.test(String(value));
}

function extractAmount(payload) {
  const raw = searchValueDeep(payload, (key, value) => {
    const normalized = String(key || "").toLowerCase();
    return /(valor.*total|valortotal|total|vlr|valor)/.test(normalized) && parseDecimal(value) != null;
  });
  return parseDecimal(raw);
}

function extractDueDate(payload) {
  const raw = searchValueDeep(payload, (key, value) => {
    const normalized = String(key || "").toLowerCase();
    return /venc/.test(normalized) && typeof value === "string";
  });
  return parsePossibleDate(raw);
}

// Q40: número do documento (DARF/guia) para confirmar o pagamento via PAGTOWEB depois.
function extractDocumentNumber(payload, rawText = "") {
  const raw = searchValueDeep(payload, (key, value) => {
    const normalized = String(key || "").toLowerCase();
    if (!/(numerodocumento|numerodarf|numeroguia|nrodocumento|numero.*documento|documento.*arrecad)/.test(normalized)) {
      return false;
    }
    return typeof value === "string" || typeof value === "number";
  });
  if (raw != null && String(raw).trim()) return String(raw).trim();
  // Fallback: procura no texto do PDF um "Número do Documento" seguido de dígitos.
  const fromText = String(rawText || "").match(/n[uú]mero\s+do\s+documento\D{0,10}([0-9.\-/]{6,})/i)?.[1];
  return fromText ? fromText.replace(/\s+/g, "").trim() : null;
}

function buildDctfwebPayload({ competencia, idServico }) {
  const normalized = normalizeCompetencia(competencia);
  if (!normalized) {
    const err = new Error("competencia_invalida");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }
  const [year, month] = normalized.split("-");
  return {
    pedidoDados: {
      idSistema: SERPRO_DCTFWEB_SYSTEM,
      idServico,
      versaoSistema: "1.0",
      dados: JSON.stringify({ categoria: "GERAL_MENSAL", anoPA: year, mesPA: month }),
    },
  };
}

/**
 * SPIKE M2 (read-only, NÃO VALIDADO) — probe da Consultar Declaração Completa (CONSDECCOMPLETA33).
 *
 * Serviço de /Consultar (leitura): NÃO transmite, NÃO confessa, NÃO emite. Só lê o que já
 * está na Receita. Objetivo: descobrir se os débitos vêm como DADO ESTRUTURADO ou só PDF.
 * NÃO persiste nada — devolve a resposta CRUA + um resumo pra inspeção.
 *
 * @param {Object} opts
 * @param {string} opts.contribuinteCnpj — CNPJ da empresa (contribuinte)
 * @param {string} opts.competencia — YYYY-MM
 * @param {string} [opts.categoria="GERAL_MENSAL"]
 * @param {string} [opts.idServico=CONSDECCOMPLETA33]
 * @param {Object} [opts.dadosOverride] — sobrescreve o objeto `dados` (pra iterar no spike)
 */
export async function probeConsultarDeclaracaoCompleta({
  contribuinteCnpj,
  competencia,
  categoria = "GERAL_MENSAL",
  idServico = SERPRO_DCTFWEB_SERVICE_DECL_COMPLETA,
  dadosOverride,
} = {}) {
  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(runtime?.certificate?.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }
  const cnpj = onlyDigits(contribuinteCnpj);
  const normalized = normalizeCompetencia(competencia);
  const [year, month] = String(normalized || "-").split("-");
  const dados = dadosOverride ?? { categoria, anoPA: year, mesPA: month };

  const client = new SerproHttpClient();
  const res = await client.post(
    "/Consultar",
    {
      contratante: { numero: procuradorCnpj, tipo: 2 },
      autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
      contribuinte: { numero: cnpj, tipo: 2 },
      pedidoDados: { idSistema: SERPRO_DCTFWEB_SYSTEM, idServico, versaoSistema: "1.0", dados: JSON.stringify(dados) },
    },
    { raw: true, validateStatus: () => true }
  );

  const envelope = res?.data ?? res ?? null;
  const pdf = extractPdfBase64(envelope);
  const dadosBruto = envelope && typeof envelope === "object" ? envelope.dados ?? null : null;
  const dadosParsed = parseNestedJsonString(dadosBruto);

  // "Estruturado" de verdade = parsed tem chave que NÃO é PDF/arquivo/documento.
  const nonPdfKeys = dadosParsed && typeof dadosParsed === "object"
    ? Object.keys(dadosParsed).filter((k) => !/pdf|arquivo|documento|base64/i.test(k))
    : [];
  const temDadosEstruturados = nonPdfKeys.length > 0;

  // Extrai o TEXTO do PDF pra avaliarmos se os débitos são parseáveis.
  let pdfTexto = null;
  let pdfTextoErro = null;
  if (pdf) {
    try {
      const pdfParse = (await import("pdf-parse")).default;
      const parsed = await pdfParse(Buffer.from(String(pdf), "base64"));
      pdfTexto = String(parsed?.text || "").slice(0, 6000);
    } catch (e) {
      pdfTextoErro = e?.message || "falha ao extrair texto do PDF";
    }
  }

  return {
    verificadoTrial: false, // spike — contrato NÃO validado no catálogo SERPRO
    idServico,
    httpStatus: res?.status ?? null,
    enviado: { idSistema: SERPRO_DCTFWEB_SYSTEM, idServico, dados },
    temPdf: Boolean(pdf),
    pdfLength: pdf ? String(pdf).length : 0,
    temDadosEstruturados,
    dadosKeys: dadosParsed && typeof dadosParsed === "object" ? Object.keys(dadosParsed) : [],
    nonPdfKeys,
    pdfTexto,
    pdfTextoErro,
    mensagens: envelope && typeof envelope === "object" ? envelope.mensagens ?? null : null,
    envelopeKeys: envelope && typeof envelope === "object" ? Object.keys(envelope) : [],
    // dadosParsed omitido do retorno quando só tem PDF (base64 gigante) — ver pdfTexto.
    dadosParsed: temDadosEstruturados ? dadosParsed : "[só PDF — omitido; ver pdfTexto]",
  };
}

/**
 * Módulo Fiscal M2 — consulta a Declaração Completa DCTFWeb (Lucro Presumido) e devolve os
 * débitos parseados (principal por código). /Consultar (leitura, sem ato fiscal).
 * Apenas ausência explícita de transmissão é tratável. Resposta incompleta não comprova ausência.
 */
export async function consultarDeclaracaoCompletaLp({ contribuinteCnpj, competencia }) {
  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(runtime?.certificate?.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }
  const cnpj = onlyDigits(contribuinteCnpj);
  const normalized = normalizeCompetencia(competencia);
  if (!normalized) {
    const err = new Error("competencia_invalida");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }
  const [year, month] = normalized.split("-");

  const client = new SerproHttpClient();
  const res = await client.post(
    "/Consultar",
    {
      contratante: { numero: procuradorCnpj, tipo: 2 },
      autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
      contribuinte: { numero: cnpj, tipo: 2 },
      pedidoDados: {
        idSistema: SERPRO_DCTFWEB_SYSTEM,
        idServico: SERPRO_DCTFWEB_SERVICE_DECL_COMPLETA,
        versaoSistema: "1.0",
        dados: JSON.stringify({ categoria: "GERAL_MENSAL", anoPA: year, mesPA: month }),
      },
    },
    { raw: true, validateStatus: () => true }
  );

  const envelope = res?.data ?? res ?? null;
  if (res?.status != null && !(Number(res.status) >= 200 && Number(res.status) < 300)) throw erroDeclaracaoLp();

  // A resposta pode conter "dados" serializado e cópias do mesmo PDF.
  // Buscar só o primeiro documento ocultaria uma segunda declaração.
  const documentos = new Set();
  let ausente = false;
  let anexos = 0;
  function conferirResposta(valor, chave = '') {
    // Campos de metadados (nomeArquivo, tipoDocumento etc.) não anunciam anexos.
    const documental = /^(?:pdfs?|arquivos?|documentos?|arquivoPdf|documentoPdf|pdfBase64|arquivoBase64|documentoBase64)$/i.test(chave);
    const antes = anexos;
    if (Array.isArray(valor)) {
      for (const item of valor) conferirResposta(item, chave);
    } else if (valor && typeof valor === 'object') {
      for (const [nome, item] of Object.entries(valor)) conferirResposta(item, nome);
    } else if (typeof valor === 'string') {
      const texto = valor.trim();
      if (texto.startsWith('{') || texto.startsWith('[')) {
        const dados = parseNestedJsonString(texto);
        if (!dados) throw erroDeclaracaoLp();
        conferirResposta(dados, chave);
      } else if (/^(?:declara[cç][aã]o|DCTFWeb) (?:ainda )?n[aã]o transmitida\.?$/i.test(texto)) {
        ausente = true;
      } else if (texto.startsWith('JVBER') || documental) {
        const base64 = texto.replace(/\s/g, '');
        const canonico = Buffer.from(base64, 'base64').toString('base64');
        if (!canonico.startsWith('JVBER') || (base64 !== canonico && base64 !== canonico.replace(/=+$/, ''))) {
          throw erroDeclaracaoLp();
        }
        documentos.add(canonico);
        anexos++;
      }
    }
    if (documental && anexos === antes) throw erroDeclaracaoLp();
  }
  conferirResposta(envelope);
  if (ausente && !documentos.size) {
    const err = new Error("dctfweb_declaracao_nao_transmitida");
    err.code = "SERPRO_DCTFWEB_LP_NAO_TRANSMITIDA";
    err.mensagens = envelope && typeof envelope === "object" ? envelope.mensagens : null;
    throw err;
  }
  if (ausente || documentos.size !== 1) throw erroDeclaracaoLp();
  const [pdf] = documentos;
  const evidencia = evidenciaDeclaracaoLp(Buffer.from(pdf, 'base64'));
  const parsed = await conferirDeclaracaoLp(evidencia, {cnpj,competencia:normalized});
  return { ...parsed, competencia: normalized, cnpj, evidencia };
}

/**
 * Módulo Fiscal M2 — emite o DARF DCTFWeb (GERARGUIA31) e devolve valor/vencimento/nº documento
 * + a composição (principal/multa/juros por código). Deriva da declaração já transmitida
 * (não confessa, não paga). Usado na captura do Lucro Presumido pra gerar a guia a pagar.
 */
export async function emitirDarfDctfweb({ contribuinteCnpj, competencia, categoria = "GERAL_MENSAL" }) {
  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(runtime?.certificate?.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }
  const cnpj = onlyDigits(contribuinteCnpj);
  const normalized = normalizeCompetencia(competencia);
  const [year, month] = String(normalized || "-").split("-");
  const client = new SerproHttpClient();
  const res = await client.post("/Emitir", {
    contratante: { numero: procuradorCnpj, tipo: 2 },
    autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
    contribuinte: { numero: cnpj, tipo: 2 },
    pedidoDados: { idSistema: SERPRO_DCTFWEB_SYSTEM, idServico: SERPRO_DCTFWEB_SERVICE_GUIDE, versaoSistema: "1.0", dados: JSON.stringify({ categoria, anoPA: year, mesPA: month }) },
  });
  const mapped = await parsePdfResponse(res, { estritoLp: true });
  conferirPdfUnico(res, mapped.pdfBuffer);
  return {
    valor: mapped.parsed?.inssTotal ?? null,
    vencimento: mapped.parsed?.inssVencimento ?? null,
    numeroDocumento: mapped.numeroDocumento ?? null,
    composicao: mapped.composicao || { itens: [], totais: null },
    pdfBuffer: mapped.pdfBuffer,
    ...identidadeDarf(mapped.rawText),
  };
}

/**
 * SPIKE M2 (read-adjacent, NÃO persiste) — probe do Emitir DARF DCTFWeb (GERARGUIA31).
 *
 * /Emitir gera a guia a partir da declaração JÁ TRANSMITIDA — não envia info nova, não
 * confessa, não paga. É a MESMA operação que o app já faz em produção pro INSS. O probe
 * NÃO cria Guide nem salva PDF: só emite, extrai valor/vencimento/nº documento e devolve.
 *
 * Objetivo: descobrir a `categoria`/params certos pros débitos de LP (PIS/COFINS/IRPJ/CSLL).
 */
export async function probeEmitirDarfDctfweb({
  contribuinteCnpj,
  competencia,
  categoria = "GERAL_MENSAL",
  idServico = SERPRO_DCTFWEB_SERVICE_GUIDE,
  dadosOverride,
} = {}) {
  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(runtime?.certificate?.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }
  const cnpj = onlyDigits(contribuinteCnpj);
  const normalized = normalizeCompetencia(competencia);
  const [year, month] = String(normalized || "-").split("-");
  const dados = dadosOverride ?? { categoria, anoPA: year, mesPA: month };

  const client = new SerproHttpClient();
  const res = await client.post(
    "/Emitir",
    {
      contratante: { numero: procuradorCnpj, tipo: 2 },
      autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
      contribuinte: { numero: cnpj, tipo: 2 },
      pedidoDados: { idSistema: SERPRO_DCTFWEB_SYSTEM, idServico, versaoSistema: "1.0", dados: JSON.stringify(dados) },
    },
    { raw: true, validateStatus: () => true }
  );

  const envelope = res?.data ?? res ?? null;
  const pdf = extractPdfBase64(envelope);
  let parsed = null;
  let pdfTexto = null;
  let pdfTextoErro = null;
  let composicao = null;
  if (pdf) {
    try {
      const r = await parsePdfResponse(envelope); // parse puro (não salva no storage)
      parsed = { valor: r.parsed?.inssTotal ?? null, vencimento: r.parsed?.inssVencimento ?? null, numeroDocumento: r.numeroDocumento ?? null };
      composicao = r.composicao ?? null; // principal/multa/juros por código (do texto do DARF)
      pdfTexto = String(r.rawText || "").slice(0, 4000);
    } catch (e) {
      pdfTextoErro = e?.message || "falha ao parsear PDF do DARF";
    }
  }

  return {
    verificadoTrial: false,
    idServico,
    httpStatus: res?.status ?? null,
    enviado: { idSistema: SERPRO_DCTFWEB_SYSTEM, idServico, dados },
    temPdf: Boolean(pdf),
    pdfLength: pdf ? String(pdf).length : 0,
    parsed, // { valor, vencimento, numeroDocumento }
    composicao, // { itens: [{ codigo, principal, multa, juros, total, denominacao }], totais }
    pdfTexto,
    pdfTextoErro,
    mensagens: envelope && typeof envelope === "object" ? envelope.mensagens ?? null : null,
    envelopeKeys: envelope && typeof envelope === "object" ? Object.keys(envelope) : [],
  };
}

async function parsePdfResponse(response, { estritoLp = false } = {}) {
  const pdfBase64 = extractPdfBase64(response);
  if (!pdfBase64) {
    const err = new Error("serpro_dctfweb_pdf_not_found");
    err.code = "SERPRO_DCTFWEB_PDF_NOT_FOUND";
    err.details = response;
    throw err;
  }

  const pdfBuffer = Buffer.from(pdfBase64, "base64");
  if (!pdfBuffer.length) {
    const err = new Error("serpro_dctfweb_pdf_invalid");
    err.code = "SERPRO_DCTFWEB_PDF_INVALID";
    err.details = response;
    throw err;
  }

  const pdfParse = (await import("pdf-parse")).default;
  // Isole os bytes do DARF do restante do pool usado pelo Buffer de origem.
  const pdfData = await pdfParse(Uint8Array.from(pdfBuffer));
  const rawText = String(pdfData?.text || "");

  const amountCandidates = [
    rawText.match(/(?:valor\s+total|total\s+a\s+pagar|valor\s+do\s+documento|valor)\D{0,20}(\d+[\d.]*,\d{2})/i)?.[1],
    rawText.match(/(?:r\$\s*)?(\d+[\d.]*,\d{2})/i)?.[1],
  ].filter(Boolean);

  const dueCandidates = [
    rawText.match(/(?:vencimento|data\s+de\s+vencimento)\D{0,20}(\d{2}\/\d{2}\/\d{4})/i)?.[1],
    rawText.match(/(\d{4}-\d{2}-\d{2})/i)?.[1],
  ].filter(Boolean);

  const composicao = parseArrecadacaoComposicao(rawText, { estritoLp });
  const valorResposta = extractAmount(response);
  let inssTotal = valorResposta ?? parseDecimal(amountCandidates[0]) ?? 0;
  if (estritoLp && composicao.itens.length) {
    // O primeiro valor encontrado no PDF pode ser só o principal do primeiro item.
    const totais = [...rawText.matchAll(/(?:valor\s+total|total\s+a\s+pagar|valor\s+do\s+documento)\s*:?\s*(?:R\$\s*)?(\d[\d.]*,\d{2})/gi)];
    const confirmado = composicao.totais.total;
    if ([valorResposta, ...totais.map(m => parseDecimal(m[1]))].some(v => v != null && Math.round(v * 100) !== Math.round(confirmado * 100))) {
      throw Object.assign(new Error('O total informado não corresponde à composição do DARF.'), {
        code: 'LP_DARF_DOCUMENTO_INVALIDO', status: 409,
      });
    }
    inssTotal = confirmado;
  }
  const inssVencimento = extractDueDate(response) || parsePossibleDate(dueCandidates[0]);
  const numeroDocumento = extractDocumentNumber(response, rawText);

  return {
    pdfBuffer,
    rawText,
    numeroDocumento,
    // Frente B: composição principal/multa/juros por código (dado do PDF, antes descartado).
    composicao,
    parsed: {
      inssTotal,
      inssVencimento: inssVencimento ? inssVencimento.toISOString() : null,
    },
    rawPayload: response,
  };
}


export async function autorizarCustodiaInss(db, portalClientId, nomeRotina = 'inss') {
  if (!['inss','presumido'].includes(nomeRotina)) throw new Error('Rotina inválida');
  const contexto = contextoSerproAtual();
  if (contexto.userId) return autorizarEscritaUpload(db, null, contexto.userId, portalClientId);
  await bloquearCicloFiscal(db);
  await bloquearPoliticaEmpresa(db, portalClientId);
  const politica = await conferirContextoCicloFiscal(db, {requireCompany:true,portalClientId});
  if (!politica) throw Object.assign(new Error('Autorização da recuperação não comprovada.'),{code:'forbidden',status:403});
  await db.$queryRaw`SELECT "key" FROM "AppSetting" WHERE "key" = 'serpro_runtime_settings' FOR SHARE`;
  await db.$queryRaw`SELECT "id" FROM "company_rotinas" WHERE "portalClientId" = ${portalClientId} AND "rotina" = ${nomeRotina} FOR SHARE`;
  const runtime = await db.appSetting.findUnique({where:{key:'serpro_runtime_settings'}});
  const rotina = await db.companyRotina.findUnique({where:{portalClientId_rotina:{portalClientId,rotina:nomeRotina}}});
  if (runtime?.value?.enabled !== true || runtime.value.rotinas?.[nomeRotina]?.enabled !== true || rotina?.enabled !== true)
    throw Object.assign(new Error('A rotina INSS não está autorizada atualmente.'),{code:'forbidden',status:403});
}

async function revalidarEmpresaInss(tx, empresa) {
  await autorizarCustodiaInss(tx, empresa.id);
  await bloquearFechamentoContabil(tx, empresa.id);
  const [atual] = await tx.$queryRaw`SELECT "cnpj" FROM "PortalClient" WHERE "id" = ${empresa.id} FOR SHARE`;
  if (onlyDigits(empresa.cnpj).length !== 14 || onlyDigits(atual?.cnpj) !== onlyDigits(empresa.cnpj))
    throw Object.assign(new Error('Empresa alterada durante a captura.'), {code:'GUIA_ALTERADA',status:409});
}

// Uma resposta pode conter listas ou JSON serializado. O primeiro PDF encontrado
// não identifica uma guia única se houver outro documento no mesmo envelope.
function conferirPdfUnico(envelope, bytes) {
  const pendentes = [envelope];
  while (pendentes.length) {
    const item = pendentes.pop();
    if (item && typeof item === 'object') {
      for (const valor of Object.values(item)) pendentes.push(valor);
    } else if (typeof item === 'string') {
      const json = parseNestedJsonString(item);
      if (json) pendentes.push(json);
      else {
        const base64 = item.trim().replace(/^data:application\/pdf;base64,/i, '').replace(/\s/g, '');
        if (base64.startsWith('JVBERi') && !Buffer.from(base64, 'base64').equals(bytes))
          throw Object.assign(new Error('Resposta com documentos divergentes.'), { code:'GUIA_DOCUMENTO_INVALIDO', status:409 });
      }
    }
  }
}

// A rota devolve o resultado integral. A Circular pode conter um envelope antigo
// ou links de outra captura. A única referência para o PDF novo está em inss.
function circularParaRespostaInss(circular) {
  if (!circular) return circular;
  const { metadata, inssPdfFileId, inssPdfUrl, ...dados } = circular;
  return dados;
}

export async function syncSerproInssForCompany({ portalClientId, competencia, contratanteCnpj, emailStatusOverride, atualizar = false, recalculo }) {
  if (atualizar && !contextoSerproAtual().atualizar) return comContextoSerpro({ ...contextoSerproAtual(), atualizar: true }, () => syncSerproInssForCompany({ portalClientId, competencia, contratanteCnpj, emailStatusOverride, atualizar, recalculo }));
  const normalizedCompanyId = String(portalClientId || "").trim();
  const normalizedCompetencia = normalizeCompetencia(competencia);
  if (!normalizedCompanyId) {
    const err = new Error("portal_company_id_required");
    err.code = "PORTAL_COMPANY_ID_REQUIRED";
    throw err;
  }
  if (!normalizedCompetencia) {
    const err = new Error("competencia_required");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }

  const portalClient = await prisma.portalClient.findUnique({
    where: { id: normalizedCompanyId },
    select: { id: true, cnpj: true, razao: true, companyId: true },
  });
  if (!portalClient) {
    const err = new Error("portal_company_not_found");
    err.code = "PORTAL_COMPANY_NOT_FOUND";
    throw err;
  }

  await autorizarCustodiaInss(prisma, normalizedCompanyId);
  const validarRecalculo = async (db, guia) => {
    if (!recalculo) return;
    const { protegerRecalculo } = await import('../../guides/protegerRecalculo.js');
    await protegerRecalculo(db, guia, recalculo);
  };
  if (recalculo) await validarRecalculo(prisma, recalculo.apresentada);
  if (!contextoSerproAtual().atualizar) {
    const salva = await reutilizarGuia({ portalClientId: normalizedCompanyId, cnpj: portalClient.cnpj, competencia: normalizedCompetencia, tipo: "INSS" });
    if (salva) {
      await autorizarCustodiaInss(prisma, normalizedCompanyId);
      return { ...salva, circular: circularParaRespostaInss(salva.circular), company: portalClient, inss: { status: "REUSED", competencia: normalizedCompetencia } };
    }
  }
  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(contratanteCnpj || runtime.certificate.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }

  const client = new SerproHttpClient();
  const receiptResponse = await client.post("/Consultar", {
    contratante: { numero: procuradorCnpj, tipo: 2 },
    autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
    contribuinte: { numero: portalClient.cnpj, tipo: 2 },
    ...buildDctfwebPayload({ competencia: normalizedCompetencia, idServico: SERPRO_DCTFWEB_SERVICE_RECEIPT }),
  });


  if (isDefinitelyNotTransmitted(receiptResponse)) {
    return prisma.$transaction(async tx => {
    await revalidarEmpresaInss(tx, portalClient);
    const fechada = await isMonthClosed(normalizedCompanyId, normalizedCompetencia, tx);
    const circular = fechada ? await tx.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia}}}) : await tx.companyMonthlyCircular.upsert({
      where: {
        portalClientId_competencia: {
          portalClientId: portalClient.id,
          competencia: normalizedCompetencia,
        },
      },
      create: {
        portalClientId: portalClient.id,
        competencia: normalizedCompetencia,
        receitaBruta: 0,
        receitaServicos: 0,
        receitaVendas: 0,
        dasTotal: 0,
        inssTotal: 0,
        inssStatus: "NOT_TRANSMITTED",
        metadata: {
          integrationSource: "SERPRO_DCTFWEB",
          sistema: SERPRO_DCTFWEB_SYSTEM,
          servico: SERPRO_DCTFWEB_SERVICE_RECEIPT,
          contratanteCnpj: procuradorCnpj,
          contribuinteCnpj: portalClient.cnpj,
        },
      },
      update: {
        inssStatus: "NOT_TRANSMITTED",
        metadata: {
          integrationSource: "SERPRO_DCTFWEB",
          sistema: SERPRO_DCTFWEB_SYSTEM,
          servico: SERPRO_DCTFWEB_SERVICE_RECEIPT,
          contratanteCnpj: procuradorCnpj,
          contribuinteCnpj: portalClient.cnpj,
        },
      },
    });

    return {
      company: { id: portalClient.id, razao: portalClient.razao, cnpj: portalClient.cnpj },
      circular: circularParaRespostaInss(circular),
      accounting: { ok: true, generatedEntries: [] },
      inss: { status: "NOT_TRANSMITTED", competencia: normalizedCompetencia },
    };
    },{isolationLevel:'ReadCommitted'});
  }

  const guideResponse = await client.post("/Emitir", {
    contratante: { numero: procuradorCnpj, tipo: 2 },
    autorPedidoDados: { numero: procuradorCnpj, tipo: 2 },
    contribuinte: { numero: portalClient.cnpj, tipo: 2 },
    ...buildDctfwebPayload({ competencia: normalizedCompetencia, idServico: SERPRO_DCTFWEB_SERVICE_GUIDE }),
  });

  const mapped = await parsePdfResponse(guideResponse);
  conferirPdfUnico(guideResponse, mapped.pdfBuffer);

  // ⚠ O DOCUMENTO DIZ O QUE ELE É — e até 21/08/2026 ninguém perguntava.
  //
  // GERARGUIA31 é o MESMO serviço que `emitirDarfDctfweb` usa na captura do Lucro Presumido:
  // "DCTFWeb / GERAL_MENSAL". Na empresa com folha ele devolve o DARF previdenciário; na empresa
  // de Lucro Presumido devolve o DARF de PIS/COFINS/IRPJ/CSLL. Esta função gravava `tipo:"INSS"`
  // nos dois casos, sem olhar o PDF que acabara de parsear — e a composição estava ali, sendo
  // usada só para a circular. Resultado medido em produção: 6 guias de PIS/COFINS rotuladas INSS
  // em 2 empresas (a que o dono viu: SINCROSAT 2026-07, R$ 1.435,49 = COFINS 1.179,85 + PIS 255,64,
  // ao lado da MESMA dívida já gravada corretamente como `tipo:"OUTRA"` pela captura do LP).
  //
  // ⚠ A recusa é pelo DOCUMENTO, nunca pelo cadastro. Testar `regimeTributario` ou `hasProlabore`
  // pareceria mais direto e estaria ERRADO: na medição, ALBATROZ (LUCRO_PRESUMIDO,
  // hasProlabore=false) tem um DARF genuinamente previdenciário em 2026-07, e 23 das 70 guias
  // legítimas estão em empresas com `hasProlabore=false`. Um filtro por cadastro apagaria guia real.
  //
  // ⚠ Recusar NÃO é o mesmo que "não há guia": não escrevemos marcador VAZIO nem mexemos na
  // circular. O que fazemos é parar de AFIRMAR "INSS" sobre um documento que diz outra coisa.
  return prisma.$transaction(async tx => {
  await revalidarEmpresaInss(tx, portalClient);
  exigirIdentidadeInss(mapped.rawText, portalClient.cnpj, normalizedCompetencia);
  const hash = await validarDocumentoIdentificacao({valor:mapped.parsed.inssTotal,vencimento:mapped.parsed.inssVencimento}, mapped.pdfBuffer);
  const tributosNaoPrevidenciarios = tributosSeNaoForPrevidenciario(mapped.composicao?.itens);
  if (tributosNaoPrevidenciarios) {
    return {
      company: { id: portalClient.id, razao: portalClient.razao, cnpj: portalClient.cnpj },
      circular: null,
      accounting: { ok: true, generatedEntries: [] },
      inss: {
        status: "NOT_INSS",
        competencia: normalizedCompetencia,
        tributosDoDocumento: tributosNaoPrevidenciarios,
        numeroDocumento: mapped.numeroDocumento ?? null,
        motivo:
          `O DARF emitido para ${normalizedCompetencia} é de ${tributosNaoPrevidenciarios.join("/")} `
          + "— não há contribuição previdenciária nele. Guia de INSS não foi gravada.",
      },
    };
  }

  const inssSourceFileId = `serpro:dctfweb:${onlyDigits(portalClient.cnpj)}:${normalizedCompetencia}`;
  const existingInssGuide = await tx.guide.findFirst({ where: { sourceFileId: inssSourceFileId } });
  await validarRecalculo(tx, existingInssGuide);
  if (existingInssGuide) exigirVinculoInss(existingInssGuide, {
    portalClientId: normalizedCompanyId, cnpj: portalClient.cnpj, competencia: normalizedCompetencia,
  });
  const circularFechada = await isMonthClosed(normalizedCompanyId, normalizedCompetencia, tx);

  const storage = GuideStorageService.create();
  const storageKey = `serpro/inss/${portalClient.id}/${normalizedCompetencia}/${Date.now()}.pdf`;
  const uploaded = await storage.upload({ key: storageKey, buffer: mapped.pdfBuffer, contentType: "application/pdf" });
  const now = new Date();

  const circular = circularFechada ? await tx.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia}}}) : await tx.companyMonthlyCircular.upsert({
    where: {
      portalClientId_competencia: {
        portalClientId: portalClient.id,
        competencia: normalizedCompetencia,
      },
    },
    create: {
      portalClientId: portalClient.id,
      competencia: normalizedCompetencia,
      receitaBruta: 0,
      receitaServicos: 0,
      receitaVendas: 0,
      dasTotal: 0,
      inssTotal: mapped.parsed.inssTotal,
      inssVencimento: mapped.parsed.inssVencimento ? new Date(mapped.parsed.inssVencimento) : null,
      inssPdfFileId: uploaded.key,
      inssPdfUrl: uploaded.url,
      inssStatus: "EMITTED",
      metadata: {
        integrationSource: "SERPRO_DCTFWEB",
        sistema: SERPRO_DCTFWEB_SYSTEM,
        servico: SERPRO_DCTFWEB_SERVICE_GUIDE,
        contratanteCnpj: procuradorCnpj,
        contribuinteCnpj: portalClient.cnpj,
        capturedAt: now.toISOString(),
      },
    },
    update: {
      inssTotal: mapped.parsed.inssTotal,
      inssVencimento: mapped.parsed.inssVencimento ? new Date(mapped.parsed.inssVencimento) : null,
      inssPdfFileId: uploaded.key,
      inssPdfUrl: uploaded.url,
      inssStatus: "EMITTED",
      metadata: {
        integrationSource: "SERPRO_DCTFWEB",
        sistema: SERPRO_DCTFWEB_SYSTEM,
        servico: SERPRO_DCTFWEB_SERVICE_GUIDE,
        contratanteCnpj: procuradorCnpj,
        contribuinteCnpj: portalClient.cnpj,
        capturedAt: now.toISOString(),
      },
    },
  });

  // Frente B: grava o split principal/juros/multa do INSS na circular (dado do PDF, antes descartado).
  // Guarda de sanidade: só grava se o total parseado bate com o total conhecido (evita split
  // errado caso o layout do PDF divirja do esperado). Se não bater, não grava (a provisão segue no total).
  const inssTot = mapped?.composicao?.totais;
  if (!circularFechada && inssTot && Math.abs((Number(inssTot.total) || 0) - (Number(mapped.parsed.inssTotal) || 0)) < 0.02) {
    await gravarAcrescimoCircular({
      client: tx,
      portalClientId: portalClient.id,
      competencia: normalizedCompetencia,
      // A composição existente pode ter sido conferida pelo contador. Recaptura atualiza
      // o documento (abaixo), sem substituir a obrigação editada na circular.
      valores: circular.acrescimos?.INSS ? {} : { INSS: { principal: inssTot.principal, juros: inssTot.juros, multa: inssTot.multa } },
    }).catch(() => {});
  }

  // Preserve existing payment status — emitir a guia no SERPRO não confirma pagamento
  const preservedPayment = existingInssGuide
    ? {
        paymentStatus: existingInssGuide.paymentStatus,
        paymentStatusSource: existingInssGuide.paymentStatusSource,
        paymentConfirmedAt: existingInssGuide.paymentConfirmedAt,
      }
    : { paymentStatus: "OPEN" };

  const guide = await createOrUpdateGuideFromProcessing({
    transactionClient:tx,
    autorizarEscrita: async (db, atual) => {
      await autorizarCustodiaInss(db, normalizedCompanyId);
      await validarRecalculo(db, atual);
    },
    existingGuideId: existingInssGuide?.id || null,
    snapshotEsperado: existingInssGuide,
    portalClientId: portalClient.id,
    legacyCompanyId: portalClient.companyId || null,
    parsed: {
      cnpj: portalClient.cnpj,
      competencia: normalizedCompetencia,
      tipo: "INSS",
      valor: mapped.parsed.inssTotal,
      vencimento: mapped.parsed.inssVencimento,
    },
    source: "SERPRO",
    sourceFileId: inssSourceFileId,
    sourcePath: `SERPRO DCTFWEB ${normalizedCompetencia}`,
    driveInboxFolderId: null,
    driveFinalFolderId: null,
    driveFinalFileId: null,
    pdfBytes: mapped.pdfBuffer,
    hash,
    status: "PROCESSED",
    errors: [],
    ...preservedPayment,
    emailStatusOverride,
    serproLastCheckedAt: now,
    serproLastCheckResult: "FOUND_INSS",
    serproLastSeenAt: now,
    serproService: SERPRO_DCTFWEB_SERVICE_GUIDE,
    extracted: {
      integrationSource: "SERPRO_DCTFWEB",
      sistema: SERPRO_DCTFWEB_SYSTEM,
      servico: SERPRO_DCTFWEB_SERVICE_GUIDE,
      numeroDocumento: mapped.numeroDocumento, // Q40: usado na confirmação de pagamento (PAGTOWEB)
      contratanteCnpj: procuradorCnpj,
      contribuinteCnpj: portalClient.cnpj,
      referencia: normalizedCompetencia,
      identidadeInss: { portalClientId: normalizedCompanyId, cnpj: onlyDigits(portalClient.cnpj), competencia: normalizedCompetencia, hash },
      composicao: mapped.composicao?.itens || [],
      composicaoTotais: mapped.composicao?.totais || null,
    },
  });


  if (recalculo) recalculo.emitida = guide;
  if (guide.status !== 'PROCESSED') throw Object.assign(new Error('O PDF da guia não pôde ser validado.'), {code:'GUIA_DOCUMENTO_INVALIDO',status:409});
  return {
    company: { id: portalClient.id, razao: portalClient.razao, cnpj: portalClient.cnpj },
    // ⚠ Resposta do ESCRITÓRIO — o aviso de recálculo dele nomeia o custo da chamada.
    guide: toGuideResponse(guide, { publico: PUBLICO.ESCRITORIO }),
    warnings: avisosCompetenciaEncerrada(guide),
    circular: circularParaRespostaInss(circular),
    accounting: { ok: true, generatedEntries: [] },
    inss: {
      status: "EMITTED",
      competencia: normalizedCompetencia,
      inssTotal: mapped.parsed.inssTotal,
      inssVencimento: mapped.parsed.inssVencimento,
      pdfFileId: uploaded.key,
      pdfUrl: uploaded.url,
    },
  };
  }, {isolationLevel:'ReadCommitted',timeout:30000});
}

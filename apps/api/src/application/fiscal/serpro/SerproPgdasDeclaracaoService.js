import { referenciaComprovante } from "./conferirComprovante.js";
import { centavosPagamento, identidadePagamento, dataCivilPagamento, jsonPagamento } from "./validacaoPagamento.js";
import { getGuideNumeroDocumento } from "../../guides/guideContract.js";
import { referenciaDeclaratoriaDas, custodiaDasConfere, documentosPgdas, parseAtividadesPgdas } from '../../../modules/fiscal/publicPgdas.js';
import { consultarDisponibilidadePgdas } from '../../../composition/documentosPgdas.js';
import { registrarCustodiaDasPgdas } from '../../../composition/custodiaSn.js';
import { validarExtratoDocumentalPgdas, identificarDeclaracaoNoIndice } from '../../../modules/fiscal/publicPgdas.js';
import { randomUUID } from "node:crypto";
import { registrarVersaoPgdas, hashDocumentoPgdas } from "./PgdasHistoricoService.js";
import { SerproProcurationService } from "./SerproProcurationService.js";
import { procuracaoPermitePgdas, whereDasSalvo, selecionarDasDisponivel } from "./pgdasDocumentos.js";
import { Buffer } from "node:buffer";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { parseTributosPgdas, tributosPorTributoParaColuna } from "./parseTributosPgdas.js";
import { GuideStorageService } from "../../guides/GuideStorageService.js";
import { generateEntriesFromCircular, FONTE_VALOR_EXTRATO } from "../../accounting/AccountingEntryGeneratorService.js";
// As duas travas de "sem faturamento" vivem no service, não na rota — é o que impede este caminho
// automático de afirmar algo que o caminho manual recusaria.
import { marcarSemFaturamento } from "../../accounting/semFaturamento.js";
import { normalizeCompetencia } from "../../guides/guideContract.js";
import { autorizarPagamentoEmpresa, autorizarPagamentoAgendado } from "../../guides/autorizarPagamentoEmpresa.js";
import { markGuideOpenBySerpro, markGuidePaidBySerpro } from "../../guides/GuidePaymentStatusService.js";
import { capturePgdasGuideForCompany } from "./CaptureSerproGuidesService.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { SerproHttpClient } from "./SerproHttpClient.js";
import { SerproPgdasdService, SERPRO_PGDASD_SERVICE_NORMAL } from "./SerproPgdasdService.js";
import { comContextoSerpro, contextoSerproAtual } from "./serproCallContext.js";

const SERPRO_PGDASD_SERVICE_DECLARACAO = "CONSULTIMADECREC14";

function onlyDigits(value) {
  return String(value || "").replace(/\D+/g, "");
}

function normalizeCompetenciaAaaamm(value) {
  const normalized = normalizeCompetencia(value);
  if (!normalized) return null;
  return normalized.replace("-", "");
}

function validateCompetenciaAaaamm(value) {
  const normalized = String(value || "").trim();
  if (!/^\d{6}$/.test(normalized)) {
    const err = new Error("Competência deve estar no formato AAAAMM.");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }
  const month = Number(normalized.slice(4, 6));
  if (month < 1 || month > 12) {
    const err = new Error("Mês da competência inválido.");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }
  return normalized;
}

function parseDecimal(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = String(value).trim();
  if (!raw) return null;
  const normalized = raw.includes(",") ? Number(raw.replace(/\./g, "").replace(",", ".")) : Number(raw);
  return Number.isFinite(normalized) ? normalized : null;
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

function buildConsultarDeclaracaoPayload({ companyCnpj, competenciaAaaamm, contratanteCnpj }) {
  return {
    contratante: { numero: contratanteCnpj, tipo: 2 },
    autorPedidoDados: { numero: contratanteCnpj, tipo: 2 },
    contribuinte: { numero: onlyDigits(companyCnpj), tipo: 2 },
    pedidoDados: {
      idSistema: "PGDASD",
      idServico: SERPRO_PGDASD_SERVICE_DECLARACAO,
      versaoSistema: "1.0",
      dados: JSON.stringify({ periodoApuracao: competenciaAaaamm }),
    },
  };
}

function parseCompactDateTime(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!match) return null;
  return new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}-03:00`);
}

function identificadorIndice(valor) {
  if (typeof valor === "string") return valor.trim();
  return Number.isSafeInteger(valor) && valor >= 0 ? String(valor) : "";
}

function sinalIndice(valor) {
  const sinal = typeof valor === "string" ? valor.trim().toLowerCase() : valor;
  return sinal === true || sinal === "true" ? true : sinal === false || sinal === "false" ? false : null;
}

// Compare o caminho inteiro. Uma declaração irmã pode ser diferente, mas um
// filho nunca corrige silenciosamente a identidade que recebeu de seu pai.
// O sinal oficial pode vir sozinho. Se houver valores, todos devem descrever a mesma baixa.
function valoresIndiceCoerentes(caminho, pago, valorGuia) {
  const aliases = [["principal","valorPrincipal"], ["multa","valorMulta"], ["juros","valorJuros"],
    ["total","valorTotal","valorPago","valorPagoArrecadacao"]];
  const valores = aliases.map(campos => caminho.flatMap(v => campos.filter(k => Object.hasOwn(v,k))
    .map(k => centavosPagamento(v[k]))));
  if (valores.every(lista => !lista.length)) return true;
  if (valores.some(lista => lista.some(v => v === null || v !== lista[0]))) return false;
  const [principal,multa,juros,total] = valores.map(lista => lista[0]);
  if (pago === false) return valores.every(lista => lista.every(v => v === 0));
  const previsto = centavosPagamento(valorGuia?.toFixed && typeof valorGuia === "object" ? valorGuia.toFixed() : valorGuia);
  if (pago !== true || !previsto || total !== previsto) return false;
  return (principal === undefined && multa === undefined && juros === undefined)
    || (principal > 0 && principal + multa + juros === total);
}

// O imposto apurado no extrato não inclui necessariamente os encargos da guia.
// O próprio índice também não serve de referência para validar seu total.
async function referenciaFinanceiraDas(company, circular, competencia, numeroDeclaracao, numeroDocumento, db = prisma) {
  const cnpj = onlyDigits(company.cnpj);
  const portalClientId = company.id;
  const pendente = await db.serproChamada.findFirst({ where: {
    cnpj, competencia, idSistema: "PGDASD", idServico: { in: ["GERARDAS12", "GERARDASCOBRANCA17"] },
    status: { in: ["reservada", "incerta"] },
  } });
  if (pendente) return null;
  const guias = await db.guide.findMany({ where: whereDasSalvo(portalClientId, competencia) });
  const candidatas = guias.filter(guia =>
    guia.portalClientId === portalClientId && guia.competencia === competencia
    && !guia.extracted?.preparacaoCustodiaDas
    && referenciaComprovante(guia, cnpj, numeroDocumento));
  if (candidatas.length !== 1 || getGuideNumeroDocumento(candidatas[0]) !== numeroDocumento) return null;
  const snapshot = await db.apuracaoSnapshot.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
  });
  const declaracao = { ...circular, portalClientId, competencia, pgdasNumeroDeclaracao: numeroDeclaracao };
  if (referenciaDeclaratoriaDas({ circular: declaracao, snapshot }) !== String(numeroDeclaracao)) return null;
  const disponibilidade = documentosPgdas(declaracao, candidatas[0], {}, {
    exigirGuia: true, estadoDas: { snapshot },
  });
  return disponibilidade.das ? candidatas[0] : null;
}

const pagamentoIndeterminado = {
  code: "DAS_PAGAMENTO_INDISPONIVEL",
  message: "Não foi possível confirmar o pagamento do DAS. Confira o documento e os valores.",
};

export function parseDasIndexResponse(responseData, esperado = null) {
  return lerIndiceDas(responseData, esperado);
}

function lerIndiceDas(responseData, esperado, solicitarReferencia, registrarAusencia) {
  const dados = jsonPagamento(responseData?.dados);
  if (!responseData || (Object.hasOwn(responseData, "dados") && !dados)
    || Object.hasOwn(responseData, "Dados") || responseData.erro || responseData.erros?.length
    || ["mensagens", "Mensagens"].some(k => Object.hasOwn(responseData, k)
      && (!Array.isArray(responseData[k]) || responseData[k].some(m =>
        !["Sucesso-PGDASD", "[Sucesso-PGDASD]"].includes(m?.codigo)
        || /erro|falha|negad|inv[aá]lid|n[aã]o autorizad/i.test(m?.texto))))
    || (responseData.status != null && ![200, "200"].includes(responseData.status))) return null;
  const alvo = identificadorIndice(esperado?.numeroDeclaracao);
  if (esperado && !alvo) return null;
  const candidatos = [];
  const visitar = (valor, pais, indice = false) => {
    if (Array.isArray(valor)) {
      for (const filho of valor) visitar(filho, pais, indice);
      return;
    }
    if (!valor || typeof valor !== "object") {
      if (indice) candidatos.push(null);
      return;
    }
    const caminho = [...pais, valor];
    if (!indice) {
      for (const [chave, filho] of Object.entries(valor))
        visitar(filho, caminho, /indice.*das/i.test(chave));
      return;
    }
    const declaracoes = caminho.flatMap(v => ["numeroDeclaracao", "idDeclaracao"]
      .filter(k => Object.hasOwn(v, k)).map(k => identificadorIndice(v[k])));
    if (esperado && declaracoes.length && declaracoes.every(n => n && n !== alvo)) return;
    const numeroDeclaracao = alvo || declaracoes[0] || null;
    const numeroDocumento = identificadorIndice(valor.numeroDas ?? valor.numeroDocumento);
    const dasPago = sinalIndice(valor.dasPago);
    const coerente = caminho.every(v =>
      (!esperado || (identidadePagamento(v, ["cnpj", "contribuinteCnpj", "cnpjContribuinte", "numeroCnpj"], esperado.cnpj)
        && identidadePagamento(v, ["periodoApuracao", "competencia"], esperado.competencia)
        && (!Object.hasOwn(v, "contribuinte") || identidadePagamento(v.contribuinte, ["numero","cnpj","numeroCnpj","cnpjContribuinte","contribuinteCnpj"], esperado.cnpj, true))))
      && ["numeroDas", "numeroDocumento", "numeroDoc", "numeroDocumentoArrecadacao"].every(k => !Object.hasOwn(v, k)
        || identificadorIndice(v[k]) === numeroDocumento)
      && (!Object.hasOwn(v, "dasPago") || sinalIndice(v.dasPago) === dasPago)
      && (!Object.hasOwn(v, "pago") || sinalIndice(v.pago) === dasPago)
      && (!Object.hasOwn(v, "pagamentoParcial") || v.pagamentoParcial === false)
      && ["saldoRemanescente","saldoDevedor"].every(k => !(k in v) || centavosPagamento(v[k]) === 0)
      && (v === responseData || !["mensagens","Mensagens","Dados"].some(k => k in v))
      && !v.erro && !v.erros?.length);
    const pagamentos = caminho.flatMap(v => ["dataPagamento", "dataArrecadacao"]
      .filter(k => Object.hasOwn(v, k)).map(k => dataCivilPagamento(v[k])?.getTime()));
    const emissao = valor.dataHoraEmissaoDas ?? valor.dataEmissaoDas;
    const data = parseCompactDateTime(identificadorIndice(emissao));
    if (!coerente || pagamentos.some(d => !dasPago || d == null || d !== pagamentos[0])
      || !numeroDocumento || declaracoes.some(n => n !== numeroDeclaracao)
      || (esperado && (!declaracoes.length || dasPago === null))
      || (emissao != null && (!data || !Number.isFinite(data.getTime())
        || !dataCivilPagamento(identificadorIndice(emissao).slice(0, 8))))) {
      candidatos.push(null);
      return;
    }
    if (!valoresIndiceCoerentes(caminho, dasPago, esperado?.valorGuia)) {
      if (dasPago) solicitarReferencia?.(numeroDocumento);
      candidatos.push(null);
      return;
    }
    candidatos.push({ numeroDocumento, numeroDeclaracao, dasPago,
      dataHoraEmissaoDas: data?.toISOString() ?? null, rawDados: dados });
  };
  visitar(dados || responseData, dados ? [responseData] : []);
  if (!candidatos.length) registrarAusencia?.();
  return candidatos.length === 1 ? candidatos[0] : null;
}

/**
 * Q46: resolve o índice do DAS de uma competência (número do documento de arrecadação + dasPago)
 * via CONSDECLARACAO13. Usado pela confirmação de pagamento para obter o numeroDocumento CORRETO
 * (não o heurístico do GERARDAS) e o sinal autoritativo de pagamento (`dasPago`). Chamada barata
 * (/Consultar); NÃO gera lançamentos. Confirmação de pagamento usa uma leitura atual.
 * @returns {Promise<{numeroDocumento: string|null, dasPago: boolean|null, dataHoraEmissaoDas: string|null}|null>}
 */
export async function consultarDasIndexPorCompetencia({ valorGuia, portalClientId, competencia, contribuinteCnpj = null, contratanteCnpj = null, numeroDeclaracao = null }) {
  const runtime = await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(contratanteCnpj || runtime.certificate.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }
  let cnpj = onlyDigits(contribuinteCnpj);
  if (cnpj.length !== 14 && portalClientId) {
    const portal = await prisma.portalClient.findUnique({
      where: { id: String(portalClientId) }, select: { cnpj: true },
    });
    cnpj = onlyDigits(portal?.cnpj);
  }
  if (cnpj.length !== 14) {
    const err = new Error("contribuinte_cnpj_invalido");
    err.code = "SERPRO_INVALID_CONTRIBUINTE_CNPJ";
    throw err;
  }
  const pgdasService = new SerproPgdasdService();
  const resp = await pgdasService.consultarDeclaracaoIndice({
    contratanteCnpj: procuradorCnpj, contribuinteCnpj: cnpj, periodoApuracao: competencia,
  });
  return parseDasIndexResponse(resp, {numeroDeclaracao,cnpj,competencia,valorGuia});
}

/**
 * Grava a repartição por tributo do extrato em `ApuracaoSnapshot.tributosPorTributo`.
 *
 * ⚠ **ATUALIZA, NUNCA CRIA — e isso não é preguiça.** `ApuracaoSnapshot` tem `rbt12` e
 * `receitaPorTipo` NOT NULL (mais `idempotencyKey` @unique): criar uma linha só para pendurar esta
 * marca exigiria inventar dado fiscal num registro auditável. É a mesma razão pela qual a marca de
 * "empresa zerada" não virou coluna de snapshot (ver `apps/api/CLAUDE.md`), e a mesma disciplina de
 * `RbtExtratoService.gravarPeriodosAceitos`: *"sem linha no cache não há o que anexar (…) não criar
 * aqui evita inventar um RBT12"*. Sem snapshot, a repartição fica só no `metadata` da circular,
 * de onde o backfill a recupera quando o snapshot passar a existir.
 *
 * ⚠ **NÃO TOCA EM NENHUMA COLUNA DO MOTOR** (`dasCalculadoLocal`, `receitaPorAnexo`,
 * `aliquotaEfetivaPorAnexo`, `vigenciaAliquota`) nem nas três colunas de DAS. Esta é uma coluna de
 * LEITURA: nada aqui declara, calcula alíquota ou parte lançamento.
 *
 * **Best-effort de propósito:** quando o código chega aqui o extrato já foi capturado e gravado.
 * Falhar em anexar um dado de auditoria não pode desfazer a captura — o backfill recupera depois.
 */
async function gravarTributosNoSnapshot({ portalClientId, competencia, tributosPorTributo, circular }) {
  // `null` = não houve repartição confiável (sem linha, contagem estranha ou soma que não fecha).
  // Não se apaga o que já estava lá por causa de um extrato que não deu para ler.
  if (!tributosPorTributo) return { gravado: false, motivo: "SEM_REPARTICAO" };
  try {
    const r = await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM company_monthly_circulars WHERE "portalClientId"=${portalClientId} AND competencia=${competencia} FOR UPDATE`;
      const atual=await tx.companyMonthlyCircular.findUnique({where:{id:circular.id}});
      if(!atual || atual.pgdasNumeroDeclaracao!==circular.pgdasNumeroDeclaracao || atual.pgdasDeclaracaoFileId!==circular.pgdasDeclaracaoFileId
        || new Date(atual.updatedAt).getTime()!==new Date(circular.updatedAt).getTime())return {count:0};
      const snapshot=await tx.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:String(portalClientId),competencia:String(competencia)}}});
      if(!snapshot || !snapshot.numeroDeclaracao || String(snapshot.numeroDeclaracao)!==String(circular.pgdasNumeroDeclaracao))return {count:0};
      return tx.apuracaoSnapshot.updateMany({where:{id:snapshot.id,updatedAt:snapshot.updatedAt,numeroDeclaracao:snapshot.numeroDeclaracao},data:{tributosPorTributo}});
    },{isolationLevel:'Serializable'});
    return r.count > 0
      ? { gravado: true, motivo: null }
      : { gravado: false, motivo: "SEM_SNAPSHOT" };
  } catch (error) {
    return { gravado: false, motivo: "ERRO", erro: error?.message || String(error) };
  }
}

async function tryEnsureDasGuideRecord(params) {
  try {
    const guide = await ensureDasGuideRecord(params);
    return { guide, error: null };
  } catch (error) {
    return {
      guide: null,
      error: {
        code: error?.code || "SERPRO_PGDASD_GUIDE_FETCH_FAILED",
        message: error?.message || "Falha ao baixar guia DAS no SERPRO.",
      },
    };
  }
}

async function ensureDasGuideRecord({ publicarIndice, referencia, arquivoEsperado, cnpjOriginal, portalClientId, competencia, contratanteCnpj, dasIndex, numeroDeclaracao, somenteDocumentos = false }) {
  if (!String(numeroDeclaracao || '').trim()) throw Object.assign(new Error('DAS sem prova da versão fiscal exata.'), {code:'SN_DAS_CUSTODIA_PENDENTE'});
  const empresaEsperada = { cnpj: cnpjOriginal };
  const cnpjEsperado = onlyDigits(cnpjOriginal);
  const autorizar = async () => {
    const empresa = await prisma.portalClient.findUnique({where:{id:portalClientId},select:{cnpj:true}});
    if(!cnpjEsperado || String(empresa?.cnpj || '').replace(/\D/g,'')!==cnpjEsperado)
      throw Object.assign(new Error('Empresa alterada durante recuperação do DAS.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
    const atual = await prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}});
    if (String(atual?.pgdasNumeroDeclaracao || '') !== String(numeroDeclaracao)
      || atual.pgdasDeclaracaoFileId !== arquivoEsperado)
      throw Object.assign(new Error('Declaração alterada durante recuperação do DAS.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
    return atual;
  };
  const vigente = await autorizar();
  if (referencia) {
    // Levar à trava de pagamento a mesma revisão usada para conferir o valor.
    return aplicarIndiceDas({ publicarIndice, guide: referencia, atual: vigente, empresaEsperada, portalClientId,
      competencia, numeroDeclaracao, somenteDocumentos, dasIndex });
  }
  {
    const [salva,company]=await Promise.all([
      prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}}),
      prisma.portalClient.findUnique({where:{id:portalClientId},select:{id:true,cnpj:true}}),
    ]);
    const pendente=await prisma.serproChamada.findFirst({where:{cnpj:cnpjEsperado,competencia,idSistema:'PGDASD',idServico:{in:['GERARDAS12','GERARDASCOBRANCA17']},status:{in:['reservada','incerta']}}});
    if(!pendente){
      const selected=await selecionarDasDisponivel({db:prisma,circular:salva,company,competencia,sources:['LOCAL','UPLOAD'],apenasGuia:true,disponibilidade:consultarDisponibilidadePgdas});
      if(selected.guide && selected.disponibilidade.das){await autorizar();return selected.guide;}
    }
  }
  let guide=await prisma.guide.findFirst({where:{portalClientId,competencia,tipo:'SIMPLES',source:'SERPRO',parcelamentoId:null,
    status:{in:['PROCESSED','PENDING']}},orderBy:{updatedAt:'desc'}});
  const versaoSalva=guide?.extracted?.custodiaDas?.numeroDeclaracao || guide?.extracted?.pgdasNumeroDeclaracao;
  if(versaoSalva && String(versaoSalva)!==String(numeroDeclaracao))guide=null;
  const reservaPendente=guide && await prisma.serproChamada.findFirst({where:{cnpj:String(guide.cnpj || '').replace(/\D/g,''),competencia,
    idSistema:'PGDASD',idServico:{in:['GERARDAS12','GERARDASCOBRANCA17']},status:{in:['reservada','incerta']}}});
  if(guide?.pdfBytes?.length && guide.status==='PROCESSED' && !guide.extracted?.preparacaoCustodiaDas && !reservaPendente) {
    // Revalidate a completed exact version without a new external operation.
    await registrarCustodiaDasPgdas({portalClientId,competencia,numeroDeclaracao,cnpj:guide.cnpj,autorId:contextoSerproAtual().userId},guide);
  } else {
    const captured=await capturePgdasGuideForCompany({portalClientId,competencia,contratanteCnpj,serviceId:SERPRO_PGDASD_SERVICE_NORMAL,somenteDocumentos,validacaoDocumental:{numeroDeclaracao:String(numeroDeclaracao),autorizar}});
    guide=await prisma.guide.findUnique({where:{id:captured.guide.guideId}});
  }
  if(!guide)return null;
  const atual = await autorizar();
  // Custódia pode atualizar a revisão da guia; congelar somente a leitura posterior.
  guide = await prisma.guide.findUnique({where:{id:guide.id}});
  if(!custodiaDasConfere(guide,numeroDeclaracao))throw Object.assign(new Error('DAS não corresponde à declaração consultada.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
  return aplicarIndiceDas({ publicarIndice, guide, atual, empresaEsperada, portalClientId,
    competencia, numeroDeclaracao, somenteDocumentos, dasIndex });
}

async function aplicarIndiceDas({ publicarIndice, guide, atual, empresaEsperada, portalClientId, competencia, numeroDeclaracao, somenteDocumentos, dasIndex }) {
  if(somenteDocumentos || !atual.pgdasDeclaracaoFileId || !dasIndex || dasIndex.numeroDeclaracao!==String(numeroDeclaracao) || typeof dasIndex.dasPago!=='boolean')return guide;
  const numeroDocumento = getGuideNumeroDocumento(guide);
  if (!numeroDocumento || numeroDocumento !== dasIndex.numeroDocumento
    || ["numeroDocumento", "numeroDoc", "numeroDas"].some(k => Object.hasOwn(guide.extracted, k)
      && !((typeof guide.extracted[k] === "string" || Number.isSafeInteger(guide.extracted[k]))
        && String(guide.extracted[k]).trim() === numeroDocumento))) return guide;
  const esperado={portalClientId,competencia,numeroDocumento,numeroDeclaracao:String(numeroDeclaracao),hash:guide.hash,updatedAt:guide.updatedAt,pgdasDeclaracaoFileId:atual.pgdasDeclaracaoFileId};
  const { userId } = contextoSerproAtual();
  const pagamento = {
    publicarIndice, guideId: guide.id, esperado, guiaEsperada: { ...guide, portalClient: empresaEsperada },
    assertActive: userId ? tx => autorizarPagamentoEmpresa(portalClientId, userId, tx)
      : tx => autorizarPagamentoAgendado(tx, portalClientId, 'das', competencia),
  };
  const confirmada = dasIndex.dasPago
    ? await markGuidePaidBySerpro(pagamento)
    : await markGuideOpenBySerpro(pagamento);
  return confirmada || guide;
}

function parseSerproDados(responseData) {
  const rawDados = typeof responseData?.dados === "string" ? responseData.dados.trim() : "";
  if (!rawDados) {
    const notFoundMessage = Array.isArray(responseData?.mensagens)
      ? responseData.mensagens.find((item) => /não há declaração transmitida para o período informado/i.test(String(item?.texto || "")))
      : null;
    if (notFoundMessage) {
      return {
        notFound: true,
        message: String(notFoundMessage.texto || "").trim(),
      };
    }
    const err = new Error("SERPRO não retornou o campo dados.");
    err.code = "SERPRO_PGDASD_DADOS_NOT_FOUND";
    throw err;
  }
  try {
    return JSON.parse(rawDados);
  } catch {
    const err = new Error("Falha ao interpretar o campo dados do SERPRO.");
    err.code = "SERPRO_PGDASD_DADOS_INVALID";
    throw err;
  }
}

function pickPdfPayload(file) {
  if (!file || typeof file !== "object") return null;
  const nomeArquivo = String(file.nomeArquivo || file.filename || file.name || "").trim() || null;
  const pdf = String(file.pdf || file.PDFByteArrayBase64 || file.base64 || "").trim() || null;
  if (!pdf) return null;
  return { nomeArquivo, pdf };
}

function decodeBase64Pdf(value, code) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const buffer = Buffer.from(raw, "base64");
  if (!buffer.length) {
    const err = new Error(code.toLowerCase());
    err.code = code;
    throw err;
  }
  return buffer;
}

async function saveBase64Pdf({ companyId, competencia, type, filename, base64 }) {
  const buffer = decodeBase64Pdf(base64, "SERPRO_PGDASD_PDF_INVALID");
  const key = `serpro/pgdas/${companyId}/${competencia}/${type}-${Date.now()}-${randomUUID()}-${String(filename || "documento.pdf").replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
  const storage = GuideStorageService.create();
  const uploaded = await storage.upload({ key, buffer, contentType: "application/pdf" });
  return {
    id: uploaded.key,
    storageKey: uploaded.key,
    url: uploaded.url,
    buffer,
  };
}

function extractMoneyFromTextByPatterns(text, patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      const parsed = parseDecimal(match[1]);
      if (parsed != null) return parsed;
    }
  }
  return null;
}

async function parsePgdasDeclarationPdf(buffer) {
  const pdfParse = (await import("pdf-parse")).default;
  // pdf.js antigo falha com Buffer em leitura fria; copiar para Uint8Array preserva os bytes.
  const pdfData = await pdfParse(new Uint8Array(buffer));
  const rawText = String(pdfData?.text || "");

  // 1) Receita Bruta total — vem do header (seção 2.1 Discriminativo de Receitas)
  const receitaBruta = extractMoneyFromTextByPatterns(rawText, [
    /Receita Bruta do PA \(RPA\) - Compet[êe]ncia\s+(\d+[\d.]*,\d{2})\s+\d+[\d.]*,\d{2}\s+\d+[\d.]*,\d{2}/i,
    /Receita\s+Bruta\s+do\s+PA[^\d]{0,40}(\d+[\d.]*,\d{2})/i,
    /Receita Bruta Informada:\s*R\$\s*(\d+[\d.]*,\d{2})/i,
    /receita\s+bruta[^\d]{0,60}(\d+[\d.]*,\d{2})/i,
    /total\s+de\s+receitas?[^\d]{0,60}(\d+[\d.]*,\d{2})/i,
    /receita\s+total[^\d]{0,60}(\d+[\d.]*,\d{2})/i,
  ]);

  // 2) Imposto apurado (total do DAS) — MESMA regra de sempre ("o último valor da linha de
  //    tributos"), agora lida por `parseTributosPgdas`, que devolve na mesma passada os OITO
  //    valores que esta função descartava (`values[values.length - 1]` jogava fora o resto).
  //
  //    ⚠ UMA LEITURA SÓ, DUAS EXIGÊNCIAS. O `total` não depende da soma fechar — é o número que já
  //    está em produção e que foi conferido contra a guia real (medido 17/08/2026: bate com o
  //    `dasTotal` gravado em 82/82 extratos). A `reparticao` exige 9 valores E a soma. Amarrar o
  //    total à autoverificação seria regressão: um extrato de leiaute novo perderia o `dasTotal`
  //    que hoje ele acerta.
  const leituraTributos = parseTributosPgdas(rawText);
  let impostoApurado = leituraTributos.total;
  if (impostoApurado == null) {
    impostoApurado = extractMoneyFromTextByPatterns(rawText, [
      /Principal\s*\d+[\d.]*,\d{2}\s*Multa\s*\d+[\d.]*,\d{2}\s*Juros\s*\d+[\d.]*,\d{2}\s*Total\s*(\d+[\d.]*,\d{2})/i,
    ]);
  }
  if (impostoApurado == null) {
    impostoApurado = extractMoneyFromTextByPatterns(rawText, [
      /Valor\s+Total\s+do\s+Documento\s*\n\s*(\d+[\d.]*,\d{2})/i,
      /Valor\s+Total\s+do\s+Documento\s+(\d+[\d.]*,\d{2})/i,
    ]);
  }
  if (impostoApurado == null) {
    const totaisMatch = rawText.match(/^Totais\s+([\d.,]+)/im);
    if (totaisMatch?.[1]) {
      const values = totaisMatch[1].match(/\d+(?:\.\d{3})*,\d{2}/g);
      if (values && values.length > 0) impostoApurado = parseDecimal(values[values.length - 1]);
    }
  }

  // 3) NOVO: iteração de blocos de atividade com classificação serviço/venda(sem_st/com_st)/outro
  const {
    receitaServicos,
    receitaVendas,
    receitaVendasSemST,
    receitaVendasComST,
    receitaOutros,
    atividades,
  } = parseAtividadesPgdas(rawText);

  // ⚠ A REPARTIÇÃO É DADO DE LEITURA/AUDITORIA — ela NÃO parte o DAS.
  // Regra escrita do dono: "a guia do Simples vem desmembrada nos impostos, porém contabilizamos
  // junto, como DAS Simples Nacional". Nada aqui vira lançamento, provisão ou alíquota; quem
  // consome é a coluna `ApuracaoSnapshot.tributosPorTributo`, que existia e estava morta.
  const tributosPorTributo = tributosPorTributoParaColuna(leituraTributos);

  return {
    receitaBruta,
    impostoApurado,
    tributosPorTributo,      // { fonte, lidoEm, total, somaConfere, ordemVerificada, tributos } | null
    tributosMotivo: leituraTributos.motivo, // por que NÃO houve repartição (vocabulário fechado)
    receitaServicos,         // agregado de todos os blocos de Prestação de Serviços
    receitaVendas,           // soma total de vendas (= semST + comST), mantido para compat
    receitaVendasSemST,      // vendas sem substituição tributária
    receitaVendasComST,      // vendas com substituição tributária (ICMS-ST)
    receitaOutros,           // locação, exportação, etc. (não vai pra serviços nem vendas)
    atividades,              // [{ descricao, receita, categoria, subcategoria }] — auditoria
    rawText,
  };
}

function revisaoCircular(circular) {
  return {id:circular.id,updatedAt:circular.updatedAt,pgdasNumeroDeclaracao:circular.pgdasNumeroDeclaracao??null,
    pgdasDeclaracaoFileId:circular.pgdasDeclaracaoFileId??null,serproSyncStatus:circular.serproSyncStatus??null};
}
async function findOrCreateCircular({ portalClientId, competencia, anterior }) {
  const now = new Date();
  if(anterior)return prisma.companyMonthlyCircular.update({where:revisaoCircular(anterior),data:{serproSyncStatus:'RUNNING',serproLastSyncAt:now,serproLastError:null}});
  const id=randomUUID();
  const created=await prisma.companyMonthlyCircular.upsert({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    create: {
      id,
      portalClientId,
      competencia,
      receitaServicos: 0,
      receitaVendas: 0,
      receitaStatus: "PENDING",
      dasStatus: "PENDING",
      serproSyncStatus: "RUNNING",
      serproLastSyncAt: now,
      serproLastError: null,
    },
    update: {},
  });
  if(created.id!==id)throw Object.assign(new Error("Circular criada por outra tentativa; confira a versão antes de retomar."),{code:"DAS_CIRCULAR_CONFLITO"});
  return created;
}

export async function syncPgdasByCompetencia({ portalClientId, competencia, contratanteCnpj, atualizar = false, indiceExistente = null, somenteDocumentos = false, validacaoDocumental = null, recuperarDas = false, antesRecuperarDas = null }) {
  if (atualizar && !contextoSerproAtual().atualizar) return comContextoSerpro({ ...contextoSerproAtual(), atualizar: true }, () => syncPgdasByCompetencia({ portalClientId, competencia, contratanteCnpj, atualizar, indiceExistente, somenteDocumentos, validacaoDocumental, recuperarDas, antesRecuperarDas }));
  const normalizedPortalClientId = String(portalClientId || "").trim();
  const competenciaStorage = normalizeCompetencia(competencia);
  const competenciaAaaamm = validateCompetenciaAaaamm(normalizeCompetenciaAaaamm(competencia));

  if (!normalizedPortalClientId) {
    const err = new Error("Empresa não encontrada.");
    err.code = "PORTAL_COMPANY_ID_REQUIRED";
    throw err;
  }
  if (!competenciaStorage) {
    const err = new Error("Competência inválida.");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }

  const company = await prisma.portalClient.findUnique({
    where: { id: normalizedPortalClientId },
    select: { id: true, cnpj: true, razao: true },
  });
  if (!company) {
    const err = new Error("Empresa não encontrada.");
    err.code = "PORTAL_COMPANY_NOT_FOUND";
    throw err;
  }
  if (!onlyDigits(company.cnpj)) {
    const err = new Error("Empresa sem CNPJ cadastrado.");
    err.code = "SERPRO_INVALID_CONTRIBUINTE_CNPJ";
    throw err;
  }

  if (validacaoDocumental) await validacaoDocumental.autorizar();

  // Ler antes de marcar RUNNING: o upsert apagaria o estado que permite reutilização.
  const salva = await prisma.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: company.id, competencia: competenciaStorage } } });

  // Uma recusa registrada na Circular é histórica, não decide o acesso do usuário atual.
  const erroAnterior = salva?.metadata?.guideFetchError;
  const pendenciaSalva = erroAnterior?.code === "forbidden"
    ? { code: "forbidden", anterior: true, message: "A conferência anterior do DAS não foi autorizada." }
    : erroAnterior || null;
  if ((!validacaoDocumental || salva?.pgdasNumeroDeclaracao === validacaoDocumental.numeroDeclaracao) && !atualizar && !contextoSerproAtual().atualizar && !indiceExistente && salva?.serproSyncStatus === "NOT_FOUND" && salva.metadata?.ultimaConsultaPgdas?.ausenciaConfirmada === true && !salva.dasNumeroDocumento && Date.now() - new Date(salva.serproLastSyncAt).getTime() < 60 * 60 * 1000) {
    return { company, circular: salva, guide: null, reutilizado: true, accounting: { ok: true, generatedEntries: [] }, dados: salva.metadata?.dados, dasIndex: null, guideFetchError: pendenciaSalva };
  }
  if ((!validacaoDocumental || salva?.pgdasNumeroDeclaracao === validacaoDocumental.numeroDeclaracao) && !atualizar && !contextoSerproAtual().atualizar && !indiceExistente && salva?.serproSyncStatus === "SUCCESS" && !salva.metadata?.declaracaoPendente && salva.pgdasNumeroDeclaracao && (await consultarDisponibilidadePgdas(salva, null, company, competenciaStorage)).extrato) {
    let {guide}=await selecionarDasDisponivel({db:prisma,circular:salva,company,competencia:competenciaStorage,apenasGuia:true,disponibilidade:consultarDisponibilidadePgdas});
    let guideFetchError = pendenciaSalva;
    const indice = salva.metadata?.dasIndex;
    const versao = salva.metadata?.guiaIndiceDas;
    if (!guideFetchError && !somenteDocumentos && indice && (
      !versao || !guide || guide.id !== versao.id || guide.hash !== versao.hash
      || +new Date(guide.updatedAt) !== +new Date(versao.updatedAt)
      || !referenciaComprovante(guide, onlyDigits(company.cnpj), indice.numeroDocumento)
      || indice.numeroDeclaracao !== String(salva.pgdasNumeroDeclaracao)
      || indice.numeroDocumento !== salva.dasNumeroDocumento || indice.dasPago !== salva.dasPago
      || !custodiaDasConfere(guide, indice.numeroDeclaracao)
    )) guideFetchError = pagamentoIndeterminado;
    if (somenteDocumentos && recuperarDas) {
      const result = await tryEnsureDasGuideRecord({portalClientId:company.id,competencia:competenciaStorage,
        arquivoEsperado:salva.pgdasDeclaracaoFileId,cnpjOriginal:company.cnpj,
        contratanteCnpj,numeroDeclaracao:salva.pgdasNumeroDeclaracao,dasIndex:salva.metadata?.dasIndex,somenteDocumentos});
      guide=result.guide; guideFetchError=result.error || guideFetchError;
    }
    { // O extrato completo basta para contabilizar; falta de PDF da guia não autoriza nova consulta paga.
      const accounting = somenteDocumentos
        ? { ok: true, generatedEntries: [], somenteDocumentos: true }
        : await generateEntriesFromCircular({ portalClientId: company.id, competencia: competenciaStorage, now: new Date(), fonteValor: FONTE_VALOR_EXTRATO, exigirExtratoCompleto: true, versaoFiscal:{numeroDeclaracao:String(salva.pgdasNumeroDeclaracao),pgdasDeclaracaoFileId:salva.pgdasDeclaracaoFileId} });
      return { company, circular: accounting.circular || salva, guide: guideFetchError && !somenteDocumentos ? null : guide, guideFetchError, reutilizado: true,
        accounting, dados: salva.metadata?.dados, dasIndex: guideFetchError || somenteDocumentos ? null : indice,
        files: { declaracaoFileId: salva.pgdasDeclaracaoFileId, reciboFileId: salva.pgdasReciboFileId } };
    }
  }
  if (validacaoDocumental) await validacaoDocumental.autorizar();
  const circular = await findOrCreateCircular({ portalClientId: company.id, competencia: competenciaStorage, anterior: salva });

  const financeiroAnterior={numeroDeclaracao:circular.pgdasNumeroDeclaracao??null,dasPago:circular.dasPago??null,dasStatus:circular.dasStatus??null,dasNumeroDocumento:circular.dasNumeroDocumento??null,dasDataEmissao:circular.dasDataEmissao?new Date(circular.dasDataEmissao).toISOString():null};
  const preservado=circular.metadata?.dasFinanceiroPreservado;
  // This records the previous persisted state, not a confirmation of the new declaration.
  if(preservado && ['dasPago','dasStatus','dasNumeroDocumento','dasDataEmissao'].every(k=>preservado[k]===financeiroAnterior[k]))financeiroAnterior.numeroDeclaracao=preservado.numeroDeclaracao;
  let tentativaConsulta = null;
  try {
    const runtime = await getResolvedSerproCredentials();
    const procuradorCnpj = onlyDigits(contratanteCnpj || runtime.certificate.document);
    if (!procuradorCnpj || procuradorCnpj.length !== 14) {
      const err = new Error("serpro_procurador_cnpj_not_configured");
      err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
      throw err;
    }

    if (somenteDocumentos) {
      const procuracao = await new SerproProcurationService().checkCompanyProcuration({ portalClientId: company.id, contratanteCnpj: procuradorCnpj, reutilizar: true });
      if (!procuracaoPermitePgdas(procuracao)) throw Object.assign(new Error("Procuração sem autorização vigente para PGDAS-D."), { code: "SERPRO_PGDAS_PROCURACAO_INSUFICIENTE" });
    }
    const pgdasService = new SerproPgdasdService();
    const declarationIndexResponse = indiceExistente ?? await pgdasService.consultarDeclaracaoIndice({
      contratanteCnpj: procuradorCnpj,
      contribuinteCnpj: company.cnpj,
      periodoApuracao: competenciaStorage,
    });


    const client = new SerproHttpClient();
    const response = await client.post(
      "/Consultar",
      buildConsultarDeclaracaoPayload({
        companyCnpj: company.cnpj,
        competenciaAaaamm,
        contratanteCnpj: procuradorCnpj,
      })
    );

    const dados = parseSerproDados(response);
    tentativaConsulta = { response, declarationIndexResponse };

    if (validacaoDocumental) {
      validarExtratoDocumentalPgdas(dados, { ...validacaoDocumental, cnpj: company.cnpj, competencia: competenciaStorage }, response);
      await validacaoDocumental.autorizar();
    }

    if (dados?.notFound) {
      // Only the provider's classified negative index is evidence of absence.
      // Missing data or a textual message alone never replaces fiscal facts.
      const identificada = identificarDeclaracaoNoIndice(declarationIndexResponse, {competencia:competenciaStorage,contribuinteCnpj:company.cnpj});
      if (identificada) throw Object.assign(new Error('Resposta de ausência contradiz o índice confirmado.'), {code:'PGDAS_DOCUMENTO_INCONCLUSIVO'});
      const updated = await prisma.companyMonthlyCircular.update({where:revisaoCircular(circular),data:{
        serproSyncStatus:'NOT_FOUND',serproLastSyncAt:new Date(),serproLastError:null,
        metadata:{...(circular.metadata || {}),ultimaConsultaPgdas:{...tentativaConsulta,ausenciaConfirmada:true,em:new Date().toISOString()}}
      }});
      return {company,circular:updated,guide:null,accounting:{ok:true,generatedEntries:[]},dados,dasIndex:null};
    }

    const declaracaoPayload = pickPdfPayload(dados?.declaracao);
    const reciboPayload = pickPdfPayload(dados?.recibo);
    if (!declaracaoPayload?.pdf || !reciboPayload?.pdf || !dados?.numeroDeclaracao)
      throw Object.assign(new Error('Documentos ou identidade da declaração incompletos.'),{code:'PGDAS_DOCUMENTO_INCONCLUSIVO'});
    const contexto = {cnpj:company.cnpj,competencia:competenciaStorage,numeroDeclaracao:String(dados.numeroDeclaracao)};
    validarExtratoDocumentalPgdas(dados,contexto,response);
    const indiceConfirmado = identificarDeclaracaoNoIndice(declarationIndexResponse,{competencia:competenciaStorage,contribuinteCnpj:company.cnpj});
    if (indiceConfirmado?.numeroDeclaracao !== contexto.numeroDeclaracao)
      throw Object.assign(new Error('O índice não confirma a declaração documental retornada.'),{code:'PGDAS_DOCUMENTO_INCONCLUSIVO'});
    await registrarVersaoPgdas({ circular: salva, companyId: company.id, competencia: competenciaStorage, legado: true });

    const declaracaoFile = await saveBase64Pdf({
      companyId: company.id,
      competencia: competenciaStorage,
      type: "PGDAS_DECLARACAO",
      filename: declaracaoPayload.nomeArquivo || `pgdas-declaracao-${competenciaAaaamm}.pdf`,
      base64: declaracaoPayload.pdf,
    });

    const reciboFile = reciboPayload?.pdf
      ? await saveBase64Pdf({
          companyId: company.id,
          competencia: competenciaStorage,
          type: "PGDAS_RECIBO",
          filename: reciboPayload.nomeArquivo || `pgdas-recibo-${competenciaAaaamm}.pdf`,
          base64: reciboPayload.pdf,
        })
      : null;

    const parsedPgdas = await parsePgdasDeclarationPdf(declaracaoFile.buffer);
    const receitaBruta = parsedPgdas.receitaBruta ?? null;
    const dasTotal = parsedPgdas.impostoApurado ?? null;
    const receitaServicos = parsedPgdas.receitaServicos || 0;
    const receitaVendas = parsedPgdas.receitaVendas || 0;
    const receitaVendasSemST = parsedPgdas.receitaVendasSemST || 0;
    const receitaVendasComST = parsedPgdas.receitaVendasComST || 0;
    const receitaOutros = parsedPgdas.receitaOutros || 0;

    // Validação de consistência: soma das atividades deve bater com o header.
    // Warn (não bloqueia) quando diverge — pode indicar bloco perdido pelo parser.
    if (receitaBruta != null) {
      const soma = receitaServicos + receitaVendas + receitaOutros;
      const diff = Math.abs(receitaBruta - soma);
      if (diff > 0.02) {
        // (log pode não estar definido no escopo deste service; usa console.warn como fallback seguro)
        // eslint-disable-next-line no-console
        console.warn("[PGDAS-D] divergência entre Receita Bruta do header e soma das atividades", {
          portalClientId: company.id, competencia: competenciaStorage,
          receitaBruta, soma, diff, atividades: parsedPgdas.atividades,
        });
      }
    }

    const sincronizarPagamento = !somenteDocumentos && !validacaoDocumental;
    const documentosSemValorDeReferencia = [];
    let indiceAusente = false;
    let dasIndex = lerIndiceDas(declarationIndexResponse, contexto,
      numero => documentosSemValorDeReferencia.push(numero), () => { indiceAusente = true; });
    let referencia = null;
    if (sincronizarPagamento && documentosSemValorDeReferencia.length === 1) {
      const guia = await referenciaFinanceiraDas(company, circular, competenciaStorage, contexto.numeroDeclaracao, documentosSemValorDeReferencia[0]);
      if (guia) {
        dasIndex = parseDasIndexResponse(declarationIndexResponse, { ...contexto, valorGuia: guia.valor });
        if (dasIndex) referencia = guia;
      }
    }
    let pendente = sincronizarPagamento && !dasIndex
      && !(receitaBruta === 0 && dasTotal === 0 && indiceAusente && !financeiroAnterior.dasPago);
    const historicoId = await registrarVersaoPgdas({ companyId: company.id, competencia: competenciaStorage,
      cnpj: company.cnpj, arquivos: { declaracao: declaracaoFile, recibo: reciboFile },
      circular: { pgdasNumeroDeclaracao: dados.numeroDeclaracao, receitaBruta, dasTotal,
        pgdasDeclaracaoFileId: declaracaoFile.id, pgdasReciboFileId: reciboFile?.id || null, serproLastSyncAt: new Date() },
      hashes: [hashDocumentoPgdas(declaracaoFile.buffer), hashDocumentoPgdas(reciboFile?.buffer)] });

    // O extrato e a provisão independem da autorização financeira. Até o
    // commit da guia, o cache conserva a origem anterior e sinaliza pendência.
    const aguardaPagamento = sincronizarPagamento && (pendente || Boolean(dasIndex));
    const gravarCircular = () => prisma.companyMonthlyCircular.update({
      where: {
        ...revisaoCircular(circular),
        portalClient: { cnpj: company.cnpj, ...(referencia ? { guides: { some: {
          id: referencia.id, hash: referencia.hash, updatedAt: referencia.updatedAt, valor: referencia.valor,
        } } } : {}) },
      },
      data: {
        ...(sincronizarPagamento && !dasIndex && !pendente ? {dasNumeroDocumento:null,dasPago:null,dasDataEmissao:null,dasStatus:'NOT_FOUND'} : {}),
        receitaBruta,
        receitaServicos,
        receitaVendas,
        receitaVendasSemST,
        receitaVendasComST,
        dasTotal,
        pgdasNumeroDeclaracao: dados.numeroDeclaracao ? String(dados.numeroDeclaracao) : null,
        pgdasDeclaracaoFileId: declaracaoFile.id,
        pgdasDeclaracaoFileUrl: declaracaoFile.url,
        pgdasReciboFileId: reciboFile?.id || null,
        pgdasReciboFileUrl: reciboFile?.url || null,
        receitaStatus: receitaBruta ? "SUCCESS" : "NOT_FOUND",
        serproSyncStatus: "SUCCESS",
        serproLastSyncAt: new Date(),
        serproLastError: null,
        metadata: {
          ...(circular.metadata && typeof circular.metadata === "object" ? circular.metadata : {}),
          ...(!sincronizarPagamento || aguardaPagamento
            ? { dasFinanceiroPreservado: financeiroAnterior }
            : { dasFinanceiroAnterior: financeiroAnterior, dasFinanceiroPreservado: null }),
          ...(sincronizarPagamento ? { guideFetchError: aguardaPagamento ? pagamentoIndeterminado : null } : {}),
          pgdasHistoricoId: historicoId,
          declaracaoConfirmadaEm: new Date().toISOString(),
          declaracaoPendente: null,
          integrationSource: "SERPRO_PGDASD_DECLARACAO",
          sistema: "PGDASD",
          servico: SERPRO_PGDASD_SERVICE_DECLARACAO,
          declarationIndexResponse,
          dasIndex: null,
          guiaIndiceDas: null,
          rawPayload: response,
          dados,
          parsedPgdas,
        },
      },
    });

    let updated;
    try {
      updated = await gravarCircular();
    } catch (erro) {
      // A troca da guia invalida a prova de valor, sem impedir o extrato.
      if (!referencia || erro.code !== "P2025") throw erro;
      referencia = null;
      dasIndex = null;
      pendente = true;
      updated = await gravarCircular();
    }

    let publicada;
    const publicarIndice = async (tx, guia) => {
      const anteriorPago = financeiroAnterior.dasPago
        && (financeiroAnterior.numeroDeclaracao === String(dados.numeroDeclaracao)
          || financeiroAnterior.dasNumeroDocumento === dasIndex.numeroDocumento);
      // A trava da guia evita a troca da linha. Conferir também se outra
      // candidata, uma reserva ou uma retificação tornou o vínculo ambíguo.
      const vigente = await referenciaFinanceiraDas(company, updated, competenciaStorage,
        dados.numeroDeclaracao, dasIndex.numeroDocumento, tx);
      if ((!dasIndex.dasPago && anteriorPago) || !vigente || vigente.id !== guia.id
        || vigente.hash !== guia.hash || (referencia && String(vigente.valor) !== String(referencia.valor)))
        throw Object.assign(new Error(pagamentoIndeterminado.message), pagamentoIndeterminado);

      publicada = await tx.companyMonthlyCircular.update({
        where: { ...revisaoCircular(updated), portalClientId: company.id, competencia: competenciaStorage,
          portalClient: { cnpj: company.cnpj } },
        data: {
          dasNumeroDocumento: dasIndex.numeroDocumento,
          dasPago: dasIndex.dasPago,
          dasDataEmissao: dasIndex.dataHoraEmissaoDas ? new Date(dasIndex.dataHoraEmissaoDas) : null,
          dasStatus: dasIndex.dasPago ? "SUCCESS_PAID" : "SUCCESS_OPEN",
          metadata: {
            ...updated.metadata, dasFinanceiroAnterior: financeiroAnterior,
            dasFinanceiroPreservado: null, guideFetchError: null, dasIndex,
            guiaIndiceDas: { id: guia.id, hash: guia.hash, updatedAt: new Date(guia.updatedAt).toISOString() },
          },
        },
      });
    };

    if (!somenteDocumentos) await gravarTributosNoSnapshot({
      portalClientId: company.id,
      competencia: competenciaStorage,
      tributosPorTributo: parsedPgdas.tributosPorTributo,
      circular: updated,
    });

    if (recuperarDas && antesRecuperarDas) await antesRecuperarDas({company,circular:updated,dados,dasIndex,files:{declaracaoFileId:declaracaoFile.id,reciboFileId:reciboFile?.id || null}});
    const guideResult = dados.numeroDeclaracao && (!somenteDocumentos || recuperarDas) && (dasIndex?.numeroDocumento || (somenteDocumentos && Number(dasTotal) > 0))
      ? await tryEnsureDasGuideRecord({
          portalClientId: company.id,
          competencia: competenciaStorage,
          numeroDeclaracao: dados.numeroDeclaracao,
          somenteDocumentos,
          contratanteCnpj: procuradorCnpj,
          arquivoEsperado: updated.pgdasDeclaracaoFileId,
          cnpjOriginal: company.cnpj,
          referencia,
          publicarIndice: sincronizarPagamento ? publicarIndice : null,
          dasIndex: sincronizarPagamento ? dasIndex : null,
        })
      : { guide: null, error: pendente ? pagamentoIndeterminado : null };

    if (aguardaPagamento && !publicada && !guideResult.error) guideResult.error = pagamentoIndeterminado;
    if (guideResult.error) {
      guideResult.guide = null;
      dasIndex = null;
      publicada = null;
    }
    const versaoFiscal={numeroDeclaracao:String(updated.pgdasNumeroDeclaracao || ''),pgdasDeclaracaoFileId:updated.pgdasDeclaracaoFileId};
    const registrarMetadata = async (dadosMetadata) => {
      const atual=await prisma.companyMonthlyCircular.findUnique({where:{id:updated.id}});
      if(!atual || String(atual.pgdasNumeroDeclaracao || '')!==versaoFiscal.numeroDeclaracao || atual.pgdasDeclaracaoFileId!==versaoFiscal.pgdasDeclaracaoFileId)return atual || updated;
      await prisma.companyMonthlyCircular.updateMany({where:{id:atual.id,updatedAt:atual.updatedAt,pgdasNumeroDeclaracao:atual.pgdasNumeroDeclaracao,pgdasDeclaracaoFileId:atual.pgdasDeclaracaoFileId},
        data:{metadata:{...(atual.metadata || {}),...dadosMetadata}}});
      return prisma.companyMonthlyCircular.findUnique({where:{id:atual.id}});
    };
    const finalCircular = guideResult.error && !pendente
      ? await registrarMetadata({guideFetchError:guideResult.error}) : publicada || updated;

    // ⚠ `fonteValor: EXTRATO` — o `dasTotal` acima saiu do PDF da DECLARAÇÃO (imposto APURADO),
    // não do documento de arrecadação. Numa RETIFICADORA é este caminho que traz o imposto novo, e
    // ele é a verdade declarada à Receita: as linhas do lançamento têm de acompanhar. Sem isto a
    // guarda de recálculo do `AccountingEntryGeneratorService` congelava o imposto no valor
    // anterior enquanto a receita — que não passa pela guarda — era atualizada.
    const accounting = somenteDocumentos ? { ok: true, generatedEntries: [], somenteDocumentos: true } : await generateEntriesFromCircular({
      portalClientId: company.id,
      competencia: competenciaStorage,
      now: new Date(),
      fonteValor: FONTE_VALOR_EXTRATO,
      exigirExtratoCompleto: true,
      versaoFiscal,
    });

    // ─── DECLARAÇÃO ZERADA MARCA O MÊS ────────────────────────────────────────────────────────
    //
    // `generateEntriesFromCircular` só gera evento quando o valor é > 0. Numa declaração zerada ele
    // devolve zero lançamento — e a aba Lançamentos fica IDÊNTICA a "ninguém buscou nada". O extrato
    // foi sincronizado, o PDF foi salvo, e a tela não sabia dizer se o mês estava zerado ou parado.
    //
    // A declaração transmitida à Receita é a prova mais forte que existe de que o mês não teve
    // receita — mais forte que o checkbox do contador. Por isso `semFaturamentoPor: null`: quem
    // afirma aqui não é uma pessoa, é a declaração.
    //
    // ⚠ Só vale para o zerado TRANSMITIDO. O caminho `NOT_FOUND` (nenhuma declaração no período)
    // não passa por aqui de propósito — ali não existe declaração, e não há o que afirmar.
    // Ausência de extração não comprova zero: ambos os valores precisam estar presentes.
    const declaracaoZerada = receitaBruta === 0 && dasTotal === 0;
    let semFaturamento = null;
    if (declaracaoZerada && !somenteDocumentos && accounting.ok) {
      // A recusa é RETORNO, não exceção: se houver nota emitida, a marcação não acontece e a
      // captura segue normal. O chip de guia já tem o estado `conflito` para essa situação — a tela
      // avisa, o sistema não afirma.
      semFaturamento = await marcarSemFaturamento({
        portalClientId: company.id,
        competencia: competenciaStorage,
        ok: true,
        userId: null,
        origem: "extrato_pgdas_zerado",
        versaoFiscal,
      }).catch((err) => ({ ok: false, error: "erro", message: err?.message }));

      if (!semFaturamento.ok) {
        // eslint-disable-next-line no-console
        console.warn("[PGDAS-D] extrato zerado NÃO marcou o mês como sem faturamento", {
          portalClientId: company.id, competencia: competenciaStorage, motivo: semFaturamento.error,
        });
        await registrarMetadata({semFaturamentoRecusado: { erro: semFaturamento.error, mensagem: semFaturamento.message, em: new Date().toISOString() }}).catch(() => null);
      }
    }

    return {
      company,
      circular: finalCircular,
      guide: guideResult.guide,
      guideFetchError: guideResult.error,
      accounting,
      semFaturamento,
      dados,
      dasIndex,
      files: {
        declaracaoFileId: declaracaoFile.id,
        reciboFileId: reciboFile?.id || null,
      },
    };
  } catch (error) {
    const mensagem = 'Não foi possível concluir a consulta. Tente novamente.';
    const detalheTecnico = error?.message || 'Erro ao sincronizar PGDAS-D.';
    await prisma.companyMonthlyCircular.updateMany({
      where: { id: circular.id, updatedAt:circular.updatedAt, pgdasNumeroDeclaracao:circular.pgdasNumeroDeclaracao, pgdasDeclaracaoFileId:circular.pgdasDeclaracaoFileId },
      data: {
        serproSyncStatus: "ERROR",
        serproLastError: mensagem,
        metadata: {...(circular.metadata || {}),ultimaConsultaPgdas:{...tentativaConsulta,em:new Date().toISOString(),erro:{code:error?.code || 'PGDAS_CONSULTA_INCONCLUSIVA',message:detalheTecnico}}},
        serproLastSyncAt: new Date(),
      },
    });
    error.message = mensagem;
    throw error;
  }
}

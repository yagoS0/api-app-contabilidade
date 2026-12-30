import { exigirDocumentoInss, inssSerproMensal } from '../../modules/guides/public.js';
import { avaliarAcessoEmpresaEscritorio } from '../../modules/identity/public.js';
import { lerConsultaIndicePgdas } from '../../modules/fiscal/infrastructure/prisma/estadoDocumentalPgdas.js';
import { disponibilidadeEnvioDas, dasMensal } from '../../modules/fiscal/publicPgdas.js';
import { impedimentoFiscalDas } from '../../modules/fiscal/domain/referenciaDeclaratoriaDas.js';
import { buildPgdasGuidePayload } from '../../modules/fiscal/domain/interpretacaoDas.js';
import { STATUS_DOCUMENTO, exigirGuiaArrecadatoria } from './lib/documentoNaoArrecadatorio.js';
import { mesmaRevisaoConfirmada, reconfirmacaoPagamentoTx, listarConfirmacoesPagamento, resumoConfirmacaoPagamento, versaoConfirmacaoCliente, versaoPagamentoGuia } from './ConfirmacaoPagamentoClienteService.js';
import crypto from "node:crypto";
import { getGuideNumeroDocumento } from "./guideContract.js";
import { erroGuiaAlterada, tipoGuiaDesconhecido, atualizarGuiaComEvidencia, preservarProvasGuia } from "./atualizarGuiaComEvidencia.js";
import { prisma } from "../../infrastructure/db/prisma.js";
import {
  enviosPorGuia,
  foiEnviadaComLegado,
  STATUS_TERMINAL,
} from "./EnvioGuiaService.js";
import { podeTentarDeNovoPeloCodigo } from "../whatsapp/errosMeta.js";
import {
  fileNameForGuide,
  normalizeCompetencia,
  normalizeGuideType,
  SELECT_PARCELAMENTO_DA_GUIA,
  whereGuiaPendenteDeEnvio,
} from "./guideContract.js";
import { isMonthClosed, bloquearFechamentoContabil } from "../accounting/fechamentoContabil.js";
import {
  canGuideConfirmPayment, canGuideRecalculate, isGuideOverdue, vencimentoDaGuia, avisoDeRecalculo,
  especieDoRecalculo,
} from "./GuidePaymentStatusService.js";

/** Para quem esta guia está sendo serializada. ⚠ Lista FECHADA, e o default é o mais estreito. */
export const PUBLICO = Object.freeze({
  CLIENTE: "CLIENTE",
  ESCRITORIO: "ESCRITORIO",
});
import { NAO_TENTADA, lerLinhaDigitavelDoPdf, situacaoDaLinhaDigitavel } from "./lerLinhaDigitavelDoPdf.js";

function normalizeCnpj(value) {
  return String(value || "").replace(/\D+/g, "");
}

export function hashPdf(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function buildStorageKey({ portalClientId, competencia, tipo, originalName }) {
  const comp = normalizeCompetencia(competencia) || "sem-competencia";
  const ext = String(originalName || "").toLowerCase().endsWith(".pdf") ? ".pdf" : ".pdf";
  return `guides/${portalClientId}/${comp}/${normalizeGuideType(tipo)}${ext}`;
}

export function buildUploadSourceFileId(hash) {
  const normalized = String(hash || "").trim();
  return normalized ? `upload:${normalized}` : null;
}

export function getFriendlyGuideMessage({ code, reason }) {
  const normalizedCode = String(code || "").trim().toUpperCase();
  const normalizedReason = String(reason || "").trim().toLowerCase();

  if (normalizedCode === "MES_FECHADO") {
    return "Esta operação altera um período contábil fechado. Reabra o período para alterar a contabilidade.";
  }
  if (normalizedCode === "GUIDE_CNPJ_MISMATCH") {
    return "O CNPJ desta guia não corresponde à empresa selecionada. Abra a empresa indicada no documento para enviá-lo.";
  }

  if (normalizedCode === "GUIDE_DUPLICATE_HASH" || normalizedReason === "duplicate_hash") {
    return "Esta guia já foi enviada anteriormente e foi identificada como duplicada.";
  }
  if (normalizedReason.includes("company_not_found_by_cnpj")) {
    return "Não encontramos uma empresa cadastrada para o CNPJ extraído desta guia.";
  }
  if (normalizedReason.includes("missing_required_parsed_fields")) {
    return "Não foi possível identificar todos os dados obrigatórios da guia, como competência, valor ou CNPJ.";
  }
  if (
    normalizedCode === "GUIDE_PARSER_NOT_CONFIGURED" ||
    normalizedCode === "PDF_READER_NOT_CONFIGURED"
  ) {
    return "O serviço de leitura de PDF (pdf-reader) não está configurado na API. Defina a variável PDF_READER_URL.";
  }
  if (normalizedCode === "PDF_READER_HTTP_ERROR") {
    return "O serviço de leitura de PDF não respondeu corretamente. Verifique se o pdf-reader está no ar e acessível pela API.";
  }
  if (normalizedCode === "GUIDE_STORAGE_KEY_REQUIRED" || normalizedCode === "GUIDE_STORAGE_BUFFER_REQUIRED") {
    return "A guia foi lida, mas houve uma falha ao preparar o arquivo para armazenamento.";
  }
  if (normalizedCode === "GUIDE_STORAGE_BUCKET_REQUIRED" || normalizedCode === "GUIDE_STORAGE_CREDENTIALS_REQUIRED") {
    return "A guia foi identificada, mas houve falha ao salvar o arquivo no storage.";
  }
  if (normalizedCode === "GUIDE_EMAIL_RECIPIENT_NOT_FOUND" || normalizedReason.includes("guide_email_recipient_not_found")) {
    return "A guia foi processada, mas não encontramos um e-mail válido para envio.";
  }
  if (normalizedCode === "GUIDE_EMAIL_SEND_ERROR" || normalizedReason.includes("smtp")) {
    return "A guia foi processada, mas o e-mail não pôde ser enviado.";
  }
  if (normalizedCode === "GUIDE_NOT_PROCESSED" || normalizedReason === "guide_not_processed") {
    return "A guia foi recebida, mas não conseguimos processá-la automaticamente.";
  }
  if (normalizedCode === "GUIDE_PROCESSING_ERROR") {
    return "Não foi possível concluir o processamento desta guia neste momento.";
  }
  return "Não foi possível salvar esta guia. Tente novamente.";
}

function getExtractedHash(extracted) {
  if (!extracted || typeof extracted !== "object") return null;
  return String(extracted.uploadHash || extracted.hash || "").trim() || null;
}

export function buildCompanyFolderName({ razao, cnpj }) {
  const cleanRazao = String(razao || "EMPRESA")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ");
  const digits = normalizeCnpj(cnpj);
  return `${cleanRazao} - ${digits}`;
}

export async function findPortalClientByCnpj(cnpj) {
  const digits = normalizeCnpj(cnpj);
  if (!digits) return null;
  return prisma.portalClient.findFirst({
    where: { cnpj: digits },
    select: { id: true, razao: true, cnpj: true, companyId: true },
  });
}

/** PDF da guia: coluna `pdfBytes` no banco ou storage legado (S3/R2/local). */
export { getGuidePdfBuffer } from "../../modules/guides/public.js";

// Marca interna da projeção do Portal, nunca persistida ou serializada.
const INSS_RECUSADO = Symbol('INSS_RECUSADO');

export async function listGuidesByCompany({
  portalClientId,
  guideId,
  competencia,
  status,
  paymentStatus,
  vencimento,
  page = 1,
  limit = 25,
  // Portal Cliente (#3.1): quando true, retorna SÓ guias liberadas ao cliente (usado pelo /client).
  apenasLiberadas = false,
  /**
   * ⚠⚠ QUEM VAI LER ESTA LISTA — e desde 30/08/2026 isso muda o VALOR mostrado.
   *
   * O default é o público MAIS ESTREITO, como em `toGuideResponse` e pelo mesmo motivo: chamador
   * novo que esquecer o parâmetro perde o enriquecimento do contador (visível e barato de
   * consertar), em vez de mostrar material de trabalho dele ao cliente.
   */
  publico = PUBLICO.CLIENTE,
}) {
  const take = Math.min(Math.max(Number(limit) || 25, 1), 200);
  const pageNum = Math.max(Number(page) || 1, 1);
  const skip = (pageNum - 1) * take;
  const where = {
    portalClientId: String(portalClientId),
    AND: [{ status: { notIn: [STATUS_DOCUMENTO, 'CANCELLED'] } }],
    ...(guideId ? { id: String(guideId) } : {}),
    ...(competencia ? { competencia: normalizeCompetencia(competencia) } : {}),
    ...(status ? { status: String(status).toUpperCase() } : {}),
    // Processamento e pagamento são estados distintos; o WhatsApp consulta o segundo.
    ...(paymentStatus ? { paymentStatus: String(paymentStatus).toUpperCase() } : {}),
    ...(vencimento ? { vencimento } : {}),
    ...(apenasLiberadas ? { liberadaCliente: true } : {}),
  };
  const [rawItems, total] = await prisma.$transaction([
    prisma.guide.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      skip,
      take,
      // Q24: traz a relação de parcelamento pra rotular a guia como parcelamento (não "DAS").
      include: { parcelamento: { select: SELECT_PARCELAMENTO_DA_GUIA } },
    }),
    prisma.guide.count({ where }),
  ]);

  /**
   * ⚠⚠ O ENRIQUECIMENTO DO DAS — e ele tem DUAS exclusões, as duas conquistadas por defeito.
   *
   * Para guias do SIMPLES, o valor MOSTRADO ao contador é o do extrato PGDAS-D
   * (`CompanyMonthlyCircular.dasTotal`, imutável após a 1ª captura), não o do PDF de cobrança —
   * que pode ter sido recalculado pelo SERPRO com juros e multa. O valor de cobrança fica em
   * `valorRecalculado`, para o badge "↻".
   *
   * ## ⚠⚠ EXCLUSÃO 1 — A PARCELA DE PARCELAMENTO NÃO É DAS (30/08/2026)
   *
   * > Dono, com o print na tela: *"há um bug entre o valor da parcela e o do Simples Nacional (…)
   * > aparece como se o parcelamento fosse uma retificada do Simples Nacional, o que não é verdade;
   * > o único valor que deveria aparecer ali é o de 323,83."*
   *
   * ⚠⚠ **A PARCELA É GRAVADA COMO `tipo: "SIMPLES"`, IDÊNTICA AO DAS** — só `parcelamentoId` as
   * separa. Sem esta exclusão ela pegava o `dasTotal` do mês e a tela mostrava o DAS no lugar da
   * parcela, com o badge "↻" e um `title` afirmando *"guia recalculada pelo SERPRO"*: uma afirmação
   * falsa sobre documento fiscal, e ela chegava ao CLIENTE.
   *
   * ⚠ Medido antes do conserto: 3 parcelas, **todas liberadas ao cliente** — ERISANGELA 06 e
   * 07/2026 (R$ 323,83 aparecendo como R$ 1.441,25 e R$ 1.437,15) e ALESSANDRO NIGRO 07/2026
   * (R$ 332,65 como R$ 1.954,87).
   *
   * ⚠ A regra JÁ EXISTIA nesta casa e este ponto é que não a seguia: `rotuloGuia` diz, com todas as
   * letras, que **o parcelamento decide ANTES do tipo** — senão a parcela apareceria como o DAS.
   *
   * ## ⚠⚠ EXCLUSÃO 2 — O CLIENTE PRECISA SABER QUANTO PAGAR
   *
   * O enriquecimento nasceu para a tela do CONTADOR (a frase original dizia isso: *"o valor mostrado
   * ao contador"*), e o cliente passou a ler a mesma lista quando a aba de guias abriu, em
   * 30/08/2026. Para ele a pergunta é outra: **quanto eu pago?** — e a resposta é o valor da GUIA,
   * não o do extrato, que numa guia recalculada é MENOR do que ele deve.
   *
   * ⚠ Mas o extrato **continua preenchendo o vazio**: guia sem valor lido do PDF (medido: 36 na
   * carteira, quase todas com `valor: 0,00`) mostraria `R$ 0,00` ao cliente, que é afirmar que ele
   * não deve nada. Ali o extrato é o único número que existe, e ele É o DAS do mês.
   * ⚠⚠ E o cliente **não recebe `valorRecalculado`**: os dois valores em conflito são material de
   * trabalho do contador. É a mesma regra que a linha digitável já segue neste projeto — *"o cliente
   * não vê os dois valores da divergência"*.
   */
  const ehParcela = (g) => Boolean(g?.parcelamentoId);
  const ehDasDoMes = (g) => String(g?.tipo || "").toUpperCase() === "SIMPLES" && !ehParcela(g);
  const paraOEscritorio = String(publico).toUpperCase() === PUBLICO.ESCRITORIO;

  const simplesCompetencias = [
    ...new Set(rawItems.filter((g) => ehDasDoMes(g) && g.competencia).map((g) => g.competencia)),
  ];
  let circularByComp = new Map();
  if (simplesCompetencias.length > 0) {
    const circulars = await prisma.companyMonthlyCircular.findMany({
      where: { portalClientId: String(portalClientId), competencia: { in: simplesCompetencias } },
      select: { portalClientId: true, competencia: true, dasTotal: true, pgdasNumeroDeclaracao: true, serproLastSyncAt: true, serproSyncStatus: true, pgdasDeclaracaoFileId: true, pgdasReciboFileId: true, metadata: true },
    });
    circularByComp = new Map(circulars.map((c) => [c.competencia, c]));
  }
  const snapshotsDas = paraOEscritorio && simplesCompetencias.length ? await prisma.apuracaoSnapshot.findMany({
    where: { portalClientId: String(portalClientId), competencia: { in: simplesCompetencias } },
  }) : [];
  const companyDas = paraOEscritorio && simplesCompetencias.length ? await prisma.portalClient.findUnique({ where: { id: String(portalClientId) }, select: { id: true, cnpj: true } }) : null;
  const consultasDas = new Map();
  if (paraOEscritorio) for (const competenciaDas of simplesCompetencias) consultasDas.set(competenciaDas,
    await lerConsultaIndicePgdas(prisma, { portalClientId: String(portalClientId), competencia: competenciaDas }, companyDas,
      circularByComp.get(competenciaDas), snapshotsDas.find(s => s.competencia === competenciaDas)));
  for (const g of rawItems) if (paraOEscritorio && dasMensal(g)) g.envioDas = disponibilidadeEnvioDas(g, {
    consulta: consultasDas.get(g.competencia),
    circular: circularByComp.get(g.competencia), snapshot: snapshotsDas.find(s => s.competencia === g.competencia),
  });
  for (const g of rawItems) g.versaoPagamento = versaoPagamentoGuia(g);
  // Preserva o registro histórico e a paginação. Um PDF não comprovado não pode
  // fornecer ao cliente dados fiscais ou pagamento de outro contribuinte.
  if (apenasLiberadas && !paraOEscritorio) for (const g of rawItems.filter(inssSerproMensal)) {
    try { await exigirDocumentoInss(g); }
    catch (e) {
      if (e.code !== 'GUIA_DOCUMENTO_INVALIDO') throw e;
      Object.assign(g, { [INSS_RECUSADO]: true, valor: null, valorOriginal: null, valorRecalculado: null,
        vencimento: null, cnpj: null, pdfBytes: null, storageKey: null, storageUrl: null, sourceFileId: null,
        linhaDigitavel: null, linhaDigitavelLidaEm: null, linhaDigitavelMotivo: null,
        linhaDigitavelValorLidoCentavos: null, extracted: null });
    }
  }
  const items = rawItems.map((g) => {
    // ⚠⚠ A PARCELA SAI AQUI, antes de qualquer conta. O valor dela é o dela.
    if (!ehDasDoMes(g)) return g;
    const circ = circularByComp.get(g.competencia);
    const extratoValor = circ?.dasTotal != null ? Number(circ.dasTotal) : null;
    const guideOriginal = g.valorOriginal != null ? Number(g.valorOriginal) : null;
    const valorOriginal = extratoValor != null ? extratoValor : guideOriginal;
    const valorAtual = g.valor != null ? Number(g.valor) : null;
    if (valorOriginal == null) return g; // sem fonte de truth; mantém o valor do PDF

    if (!paraOEscritorio) {
      // ⚠⚠ CLIENTE: o valor da GUIA vence — é o que ele paga. O extrato só preenche o VAZIO, e
      // "vazio" inclui o zero: `R$ 0,00` numa guia afirma que não se deve nada.
      // ⚠ Sem `valorRecalculado`: os dois valores em conflito são do contador.
      const temValorProprio = valorAtual != null && Math.abs(valorAtual) > 0.009;
      return temValorProprio ? g : { ...g, valor: valorOriginal };
    }

    const recalculado = valorAtual != null && Math.abs(valorAtual - valorOriginal) > 0.01;
    return {
      ...g,
      // Sobrescreve o valor exibido para o original do extrato; valorRecalculado fica disponível pra badge
      valor: valorOriginal,
      valorRecalculado: recalculado ? valorAtual : null,
    };
  });

  // ⚠⚠ O ESTADO DE ENVIO PASSA A VIAJAR (05/09/2026) — a aba Guias não recebia NADA dele.
  //
  // `envios_guia` é a fonte da verdade de "esta guia chegou ao cliente?" desde a Entrega 1, e o
  // `guideCompliance` (o chip do dashboard) e o relatório do lote já a publicavam. A rota da ABA
  // não: ela mandava só `emailStatus`, e por isso a tela dizia "Pendente" sobre uma guia entregue
  // por WhatsApp — e "Enviado" sobre uma que a Meta descartou.
  //
  // ⚠ UMA query para a página inteira (`enviosPorGuia` recebe a lista de ids), não uma por guia.
  const enviosPorId = paraOEscritorio ? await enviosPorGuia(items.map((g) => g.id)) : new Map();
  const comprovantes = paraOEscritorio && items.length ? await prisma.arquivoWhatsapp.findMany({
    where: { portalClientId: String(portalClientId), comprovanteGuiaId: { in: items.map(g => g.id) } },
    select: { id: true, analiseComprovante: true, comprovanteGuiaId: true, nomeArquivo: true, estado: true, dataPagamentoDeclarada: true },
    orderBy: [{ recebidoEm: "desc" }, { id: "desc" }],
  }) : [];
  const confirmacoes = items.some(g => g.paymentStatusSource === 'CLIENTE')
    ? await listarConfirmacoesPagamento(prisma, String(portalClientId)) : [];
  confirmacoes.sort((a, b) => String(b.confirmadoEm).localeCompare(String(a.confirmadoEm)));
  const itensComEnvio = await Promise.all(items.map(async (g) => ({ ...g,
    reconfirmacaoPagamento: await reconfirmacaoPagamentoTx(prisma, g, confirmacoes),
    confirmacaoCliente: resumoConfirmacaoPagamento(confirmacoes.find(c => c.estadoBaixa !== 'SUBSTITUIDA' && mesmaRevisaoConfirmada(g, c))), envios: enviosPorId.get(g.id) || [],
    comprovantesCliente: comprovantes
      .filter(a => a.comprovanteGuiaId === g.id && a.analiseComprovante?.versaoPagamento === versaoConfirmacaoCliente(g, g.versaoPagamento))
      .map(({ analiseComprovante, ...arquivo }) => arquivo),
  })));

  return { items: itensComEnvio, total, page: pageNum, limit: take };
}

export async function listPendingGuidesReport({
  portalClientId,
  portalClientIds,
  competencia,
  emailStatus,
  page = 1,
  limit = 25,
}) {
  const take = Math.min(Math.max(Number(limit) || 25, 1), 200);
  const pageNum = Math.max(Number(page) || 1, 1);
  const skip = (pageNum - 1) * take;
  const normalizedCompetencia = normalizeCompetencia(competencia);
  const normalizedEmailStatus = emailStatus ? String(emailStatus).toUpperCase() : null;
  // ⚠ A QUARTA CÓPIA DA MESMA PERGUNTA — e ela ficou para trás.
  //
  // `{ OR: [PENDING, ERROR, SENDING] }` tinha exatamente o defeito que o commit a61649d0 corrigiu
  // no worker e no envio em lote: **não alcança `emailStatus: null`**, e a DARF consolidada do
  // Lucro Presumido nasce NULL (`LucroPresumidoProvisaoService`, coluna `String?` sem `@default`).
  // Resultado: a única página do sistema que mostra o MOTIVO da falha de envio nunca listou as
  // guias do LP. Aqui o `IN` nem era o culpado — a lista foi escrita à mão, o que é a mesma coisa.
  //
  // A regra vem do `guideContract`. `SENDING` entra POR CIMA dela, e só nesta tela: as outras
  // consultas excluem `SENDING` de propósito (pegá-la duplicaria o e-mail em voo), mas aqui a
  // pergunta é de DIAGNÓSTICO — uma guia presa em `SENDING` por um processo morto é invisível para
  // todo o resto do sistema, e este é o único lugar onde ela pode aparecer.
  const pendingEmailFilter = normalizedEmailStatus
    ? { emailStatus: normalizedEmailStatus }
    : { OR: [...whereGuiaPendenteDeEnvio().OR, { emailStatus: "SENDING" }] };
  const where = {
    status: "PROCESSED",
    ...(portalClientId ? { portalClientId: String(portalClientId) } : {}),
    ...(Array.isArray(portalClientIds) && portalClientIds.length
      ? { portalClientId: { in: portalClientIds.map((id) => String(id)) } }
      : {}),
    ...(normalizedCompetencia ? { competencia: normalizedCompetencia } : {}),
    ...pendingEmailFilter,
  };
  const [items, total] = await prisma.$transaction([
    prisma.guide.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      skip,
      take,
      include: {
        portalClient: {
          select: {
            id: true,
            razao: true,
            cnpj: true,
          },
        },
        // A parcela é `tipo:"SIMPLES"` como o DAS do mês: sem o parcelamento, esta listagem
        // apresentava as duas com o mesmo nome.
        parcelamento: { select: SELECT_PARCELAMENTO_DA_GUIA },
      },
    }),
    prisma.guide.count({ where }),
  ]);
  return { items, total, page: pageNum, limit: take };
}

/**
 * ⚠⚠ ESTE SERIALIZER SERVE OS DOIS PORTAIS. `routes/client/index.js` o usa para a listagem do
 * CLIENTE e `routes/firm/index.js` para a do ESCRITÓRIO — e isso não é óbvio olhando qualquer um
 * dos dois arquivos.
 *
 * ⚠⚠ POR ISSO `publico` DEFAULTA PARA `"CLIENTE"`, o público MAIS ESTREITO. O aviso de recálculo
 * diz, para o escritório, *"cada recálculo é uma chamada PAGA ao SERPRO, contra o teto mensal do
 * escritório"* — orçamento interno que não é assunto do cliente. Com o default no lado largo, um
 * chamador novo que esquecesse o parâmetro VAZARIA; com o default no estreito, ele perde a frase do
 * custo, que é visível e barato de consertar. Falha para o lado seguro.
 */
export function toGuideResponse(item, { publico = PUBLICO.CLIENTE } = {}) {
  const now = new Date();
  return {
    guideId: item.id,
    ...(publico === PUBLICO.ESCRITORIO ? { envioDas: item.envioDas || null, hash: item.hash || null, updatedAt: item.updatedAt?.toISOString?.() || null } : {}),
    versaoPagamento: publico === PUBLICO.CLIENTE
      ? versaoConfirmacaoCliente(item, item.versaoPagamento)
      : item.versaoPagamento || versaoPagamentoGuia(item),
    confirmacaoCliente: item.confirmacaoCliente || null,
    reconfirmacaoPagamento: item.reconfirmacaoPagamento || null,
    companyId: item.portalClientId,
    competencia: item.competencia || null,
    tipo: item.tipo,
    valor: item.valor ? Number(item.valor) : null,
    valorRecalculado: item.valorRecalculado != null ? Number(item.valorRecalculado) : null,
    vencimento: item.vencimento ? new Date(item.vencimento).toISOString() : null,
    status: item.status,
    emailStatus: item.emailStatus || null,
    emailLastError: item.emailLastError || null,
    paymentStatus: item.paymentStatus || "OPEN",
    paymentStatusSource: item.paymentStatusSource || null,
    ...(publico === PUBLICO.ESCRITORIO ? { comprovantesCliente: item.comprovantesCliente || [] } : {}),
    paymentConfirmedAt: item.paymentConfirmedAt ? new Date(item.paymentConfirmedAt).toISOString() : null,
    serproLastCheckedAt: item.serproLastCheckedAt ? new Date(item.serproLastCheckedAt).toISOString() : null,
    serproLastCheckResult: item.serproLastCheckResult || null,
    serproService: item.serproService || null,
    canConfirmPayment: canGuideConfirmPayment(item),
    canRecalculate: canGuideRecalculate(item, now),
    // ⚠ A ESPÉCIE desce pronta: `tipo: "OUTRA"` + SERPRO é a DARF do LP **e** a guia de INSS, e
    // uma leitura por tipo na tela mandaria uma para o caminho da outra.
    especieRecalculo: especieDoRecalculo(item),
    // ⚠⚠ A TELA NÃO SABIA O QUE ERA "VENCIDA" — medido: zero ocorrências de `isGuideOverdue` no
    // front, e `OVERDUE` só num mapa de rótulo. O contador clicava em Recalcular sem saber que ia
    // receber uma guia NOVA, com juros e multa. O veredito é do BACKEND (é ele que escolhe entre
    // `GERARDASCOBRANCA17` e `GERARDAS12`) e desce pronto — a tela não o recalcula.
    // Não inferir vencimento pelo mês quando a identidade do PDF foi recusada.
    vencida: !item[INSS_RECUSADO] && isGuideOverdue(item, now),
    // ⚠⚠ E A DATA PODE SER DERIVADA: sem `Guide.vencimento`, a regra assume o dia 20 do mês
    // seguinte. Sem esta marca a tela diria "venceu em 20/07" sobre uma data que ninguém registrou.
    vencimentoEstimado: !item[INSS_RECUSADO] && vencimentoDaGuia(item, now).derivado,
    // ⚠ O texto do aviso vem PRONTO daqui, e os dois portais leem o mesmo. Escrito em cada tela,
    // eles divergiriam na primeira correção — e este é o aviso que precede um gasto e um valor maior.
    avisoDeRecalculo: item[INSS_RECUSADO] ? null : avisoDeRecalculo({ guide: item, now, ehCliente: publico !== PUBLICO.ESCRITORIO }),
    /**
     * ⚠⚠ SE O CONTADOR JÁ LIBEROU ESTA GUIA (30/08/2026).
     *
     * Ele desce porque a lista do cliente **parou de filtrar** por este campo (dono: *"INSS e
     * parcelamento não aparecem"*), enquanto **download, recálculo e confirmação continuam
     * exigindo `true`**. Sem o campo na resposta, a tela ofereceria um botão "Baixar PDF" que
     * responde 404 — e botão impossível é pior que ausência, regra escrita desta casa.
     *
     * ⚠ `Boolean(...)`, nunca o valor cru: a coluna é anulável, e `null` na tela cairia em
     * "não liberada" por coerção — que é o que se quer, mas por acidente. Aqui é por decisão.
     * ⚠ O ESCRITÓRIO já lia este estado por outro caminho; o que muda é ele existir no contrato
     * do CLIENTE.
     */
    liberadaCliente: Boolean(item.liberadaCliente),
    // Q24: vínculo de parcelamento (pra UI rotular a guia como parcelamento, não "DAS").
    parcelamentoId: item.parcelamentoId || null,
    parcelamentoAvulso: item.parcelamento ? item.parcelamento.origem === "GUIA_AVULSA" : item.extracted?.parcelamentoAvulso === true,
    numeroParcela: item.numeroParcela != null ? Number(item.numeroParcela) : null,
    // ⚠ Sem o TOTAL, "parcela 3" não diz se o acordo está no começo ou acabando — que é a única
    // leitura útil do número. O campo já era gravado (`ParcelamentoV2Service`) e só não saía daqui.
    quantidadeParcelas: item.quantidadeParcelas != null ? Number(item.quantidadeParcelas) : null,
    anoMesParcela: item.anoMesParcela || null,
    baixada: Boolean(item.baixada),
    parcelaEstado: item.parcelaEstado || null, // Q28 Fase 3
    parcelamentoLabel: item.parcelamento?.label || null,
    parcelamentoTipo: item.parcelamento?.tipo || null,
    parcelamentoNumero: item.parcelamento?.numeroParcelamento || null,
    // C5: composição por tributo. O Lucro Presumido vem como UMA DARF consolidada (`tipo:"OUTRA"`,
    // não pode ser split), e a UI rotula a guia pelos impostos contidos ("PIS · COFINS") em vez de
    // "OUTRA" — mas só consegue se a composição chegar aqui. Expomos SÓ a composição (não o
    // `extracted` inteiro, que carrega rawPayload da integração).
    extracted: Array.isArray(item.extracted?.composicao)
      ? { composicao: item.extracted.composicao }
      : null,
    // LINHA DIGITÁVEL — o número que o cliente digita no banco para pagar.
    //
    // ⚠ A AUSÊNCIA É RESPOSTA, E TEM TRÊS SIGNIFICADOS DIFERENTES. Por isso `linhaDigitavel: null`
    // sozinho não serve de contrato: `linhaDigitavelSituacao` é que diz se ninguém tentou ler, se o
    // documento não traz linha legível, ou se lemos e o número DISCORDA da guia. As três pedem
    // frases diferentes na tela, e a terceira precisa chegar com os dois valores.
    //
    // ⚠ Vai nos 48 DÍGITOS LIMPOS, sem máscara: é o que se digita no banco. A máscara é decisão de
    // apresentação e mora no front — mandá-la daqui obrigaria cada tela a desfazer a formatação
    // antes de copiar, que é exatamente onde um dígito se perde.
    linhaDigitavel: item.linhaDigitavel || null,
    linhaDigitavelSituacao: situacaoDaLinhaDigitavel(item),
    linhaDigitavelMotivo: item.linhaDigitavelMotivo || null,
    // Centavos INTEIROS, não reais: valor monetário não atravessa a rede como float.
    linhaDigitavelValorLidoCentavos:
      item.linhaDigitavelValorLidoCentavos != null ? Number(item.linhaDigitavelValorLidoCentavos) : null,
    linhaDigitavelLidaEm: item.linhaDigitavelLidaEm ? new Date(item.linhaDigitavelLidaEm).toISOString() : null,
    // Portal Cliente (#3.1): liberação ao cliente (selo no contador + gate no /client).
    liberadaCliente: Boolean(item.liberadaCliente),
    liberadaEm: item.liberadaEm ? new Date(item.liberadaEm).toISOString() : null,
    // Auditoria do "sem movimento" (status VAZIO). Sai no contrato porque a tela mostra quem
    // afirmou e quando — marcar vazio é declaração fiscal, e declaração sem autor não se audita.
    vazioEm: item.vazioEm ? new Date(item.vazioEm).toISOString() : null,
    vazioPor: item.vazioPor || null,
    vazioMotivo: item.vazioMotivo || null,
    createdAt: item.createdAt?.toISOString?.() || null,
    updatedAt: item.updatedAt?.toISOString?.() || null,
    // ⚠⚠ SÓ PARA O ESCRITÓRIO. `destino` é o telefone ou o e-mail de OUTRO destinatário (o sócio, o
    // financeiro) e `erroCodigo` é material de diagnóstico — nada disso é dado do cliente que abre o
    // portal dele. Mesmo argumento que já mantém `valorRecalculado` fora do lado do cliente.
    ...(publico === PUBLICO.ESCRITORIO ? { envio: envioDaGuia(item) } : {}),
  };
}

/**
 * O ESTADO DE ENVIO DE UMA GUIA, para a tela do escritório (05/09/2026).
 *
 * ⚠⚠ A PERGUNTA É "CHEGOU?", E ELA TEM DUAS RESPOSTAS DIFERENTES POR CANAL. `enviado` significa
 * apenas *"a Meta aceitou a chamada"* — e foi exatamente isso que a tela mostrou como sucesso no
 * dia em que a Meta aceitou e descartou a mensagem (limite de template de marketing por pessoa). No
 * WhatsApp, quem prova chegada é `entregue`/`lido`, que vêm do webhook segundos depois. No e-mail
 * não existe confirmação de entrega, então `enviado` é o terminal dele — inventar uma seria a
 * mentira invertida.
 *
 * ⚠ `jaEnviada` continua sendo a leitura ANTIGA (`foiEnviadaComLegado`, terminal em qualquer canal),
 * porque é ela que o resto do sistema usa para decidir reenvio e para fechar o card. O que nasce
 * aqui é a SEGUNDA pergunta, ao lado — não uma troca da primeira.
 */
function envioDaGuia(item) {
  const envios = Array.isArray(item.envios) ? item.envios : [];
  const canais = envios.map((e) => ({
    entregaExterna: e.entregaExterna || null,
    canal: e.canal,
    status: e.status,
    tentativaId: e.tentativaAtualId || null,
    destino: e.destino || null,
    em: e.enviadoEm?.toISOString?.() || null,
    entregueEm: e.entregueEm?.toISOString?.() || null,
    lidoEm: e.lidoEm?.toISOString?.() || null,
    erroCodigo: e.erroCodigo || null,
    erroMensagem: e.erroMensagemUsuario || null,
    // ⚠ `null` é a TERCEIRA resposta ("a Meta não diz se reenviar resolve"), e não `false`.
    podeTentarDeNovo: ["indeterminado", "enviando"].includes(e.status) ? false : e.erroCodigo ? podeTentarDeNovoPeloCodigo(e.erroCodigo) : null,
    tentativas: Number(e.tentativas || 0),
  }));
  const chegou = envios.some(
    (e) => (e.canal === "EMAIL" ? STATUS_TERMINAL.includes(e.status) : ["entregue", "lido"].includes(e.status)),
  );
  return {
    // A leitura de sempre: terminal em qualquer canal, com a tolerância do legado.
    jaEnviada: foiEnviadaComLegado(envios, item),
    entregaExterna: envios.find(e => e.entregaExterna)?.entregaExterna || null,
    // ⚠ A pergunta nova: alguém CONFIRMOU a chegada?
    chegouAoCliente: chegou,
    // WhatsApp aceito pela Meta e ainda sem confirmação — o estado que a tela pintava de verde.
    aguardandoConfirmacao: envios.some((e) => e.canal !== "EMAIL" && e.status === "enviado"),
    algumFalhou: envios.some((e) => e.status === "falhou"),
    canais,
  };
}

export function toPendingGuideReportItem(item) {
  return {
    guideId: item.id,
    companyId: item.portalClientId || null,
    companyName: item.portalClient?.razao || null,
    cnpj: item.portalClient?.cnpj || item.cnpj || null,
    tipo: item.tipo || null,
    competencia: item.competencia || null,
    valor: item.valor ? Number(item.valor) : null,
    vencimento: item.vencimento ? new Date(item.vencimento).toISOString() : null,
    status: item.status || null,
    // Mesmos campos de parcelamento do `toGuideResponse`: as duas listagens usam o MESMO helper de
    // rótulo no front, e um contrato pela metade faria a parcela voltar a se chamar "SIMPLES" aqui.
    parcelamentoId: item.parcelamentoId || null,
    parcelamentoAvulso: item.parcelamento ? item.parcelamento.origem === "GUIA_AVULSA" : item.extracted?.parcelamentoAvulso === true,
    numeroParcela: item.numeroParcela != null ? Number(item.numeroParcela) : null,
    quantidadeParcelas: item.quantidadeParcelas != null ? Number(item.quantidadeParcelas) : null,
    parcelamentoTipo: item.parcelamento?.tipo || null,
    parcelamentoNumero: item.parcelamento?.numeroParcelamento || null,
    emailStatus: item.emailStatus || null,
    emailAttempts: Number(item.emailAttempts || 0),
    emailLastError: item.emailLastError || null,
    updatedAt: item.updatedAt?.toISOString?.() || null,
  };
}

export function toUnidentifiedGuideResponse(item) {
  const extracted = item?.extracted && typeof item.extracted === "object" ? item.extracted : {};
  const firstError =
    Array.isArray(item?.errors) && item.errors.length && item.errors[0] && typeof item.errors[0] === "object"
      ? item.errors[0]
      : null;
  const code = firstError?.code || "GUIDE_NOT_PROCESSED";
  const reason = firstError?.reason || item?.status || "guide_not_processed";
  return {
    guideId: item.id,
    fileName: item.sourcePath || null,
    hash: getExtractedHash(extracted),
    cnpj: item.cnpj || null,
    competencia: item.competencia || null,
    tipo: item.tipo || null,
    valor: item.valor ? Number(item.valor) : null,
    vencimento: item.vencimento ? new Date(item.vencimento).toISOString() : null,
    status: item.status || null,
    code,
    reason,
    message: firstError?.message || getFriendlyGuideMessage({ code, reason }),
    rawTextSample: extracted.rawTextSample || null,
    fields: extracted.fields && typeof extracted.fields === "object" ? extracted.fields : {},
    createdAt: item.createdAt?.toISOString?.() || null,
    updatedAt: item.updatedAt?.toISOString?.() || null,
  };
}

export const MENSAGEM_DAS_EXISTENTE = 'Já existe um DAS para esta competência.\nExclua a guia atual antes de adicionar outra.';

export function exigirIdentidadeDaReferenciaDas(anterior, destino) {
  if (!dasMensal(anterior) || !anterior.portalClientId) return;
  if (!dasMensal(destino) || destino.portalClientId !== anterior.portalClientId
    || destino.competencia !== anterior.competencia || destino.source !== anterior.source)
    throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
}

export async function lerDasMensalParaInclusao(db, { portalClientId, competencia, autorId, existingGuideId = null }) {
  const { contextoInclusaoDasMensal } = await import('../../composition/grupoEstabelecimentosPgdas.js');
  const contexto = await contextoInclusaoDasMensal({ portalClientId, competencia, autorId }, db);
  return db.guide.findFirst({ where: {
    portalClientId: { in: contexto.portalClientIds }, competencia, tipo: 'SIMPLES', parcelamentoId: null,
    numeroParcela: null, parcela: null, status: { notIn: ['CANCELLED'] },
    OR: [{ status: { not: 'VAZIO' } }, { pdfBytes: { not: null } }, { storageKey: { not: null } }, { storageUrl: { not: null } }],
    ...(existingGuideId ? { id: { not: existingGuideId } } : {}),
  } });
}

export async function exigirAusenciaDasMensal(db, entrada) {
  const ativa = await lerDasMensalParaInclusao(db, entrada);
  if (ativa) throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), {
    code: 'GUIDE_DUPLICATE_OPERATION', status: 409,
  });
}

async function conferirVersaoDaPreparacaoDas(db, data) {
  if (data.source !== 'SERPRO' || data.tipo !== 'SIMPLES' || data.parcelamentoId
    || !data.extracted?.preparacaoCustodiaDas) return;
  // First lock, shared with cache mutation/reservation/dispatch. Locking the rows
  // also refuses a stale Serializable snapshot after a concurrent cache removal.
  await db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(73517001)`;
  const operacao = data.extracted.operacaoDas;
  if (!operacao?.reservaId || !data.extracted.rawPayload)
    throw Object.assign(new Error('Preparação DAS sem reserva de origem comprovada.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
  const prova = await db.$queryRaw`
    SELECT r.id, c.resposta FROM public.serpro_chamadas r JOIN public.serpro_respostas_cache c ON c.chave = r.assinatura
    WHERE r.id = ${operacao.reservaId} AND r."portalClientId" = ${data.portalClientId}
      AND r.competencia = ${data.competencia} AND r.cnpj = ${data.cnpj}
      AND r."idSistema" = 'PGDASD' AND r."idServico" IN ('GERARDAS12','GERARDASCOBRANCA17')
      AND (r.status IN ('reservada','incerta') OR (r.status = 'ok' AND r."httpStatus" = 200))
      AND c.resposta->>'tipo' = 'ALTAN_DAS_CACHE_V1' AND c.resposta->>'reservaId' = r.id
      AND c.resposta->'resposta' = ${JSON.stringify(data.extracted.rawPayload)}::jsonb
    FOR SHARE OF c, r`;
  if (prova.length !== 1)
    throw Object.assign(new Error('A prova da resposta DAS mudou antes da preparação.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
  let bytes;
  try { bytes = buildPgdasGuidePayload({ response: prova[0].resposta.resposta }).pdfBuffer; } catch { /* refuse below */ }
  if (!Buffer.isBuffer(bytes) || !bytes.equals(Buffer.from(data.pdfBytes || [])) || hashPdf(bytes) !== data.hash
    || (Object.hasOwn(prova[0].resposta, 'hashDocumento') && prova[0].resposta.hashDocumento !== data.hash))
    throw Object.assign(new Error('Os bytes não correspondem à resposta DAS comprovada.'), { code: 'SERPRO_REGISTRO_INDETERMINADO', status: 409 });
  // An older envelope without hash remains recoverable: custody retains its existing
  // exact-response CAS enrichment. This check derives bytes, never provenance.
  const where = { portalClientId_competencia: { portalClientId: data.portalClientId, competencia: data.competencia } };
  const [snapshot, circular] = await Promise.all([
    db.apuracaoSnapshot.findUnique({ where }), db.companyMonthlyCircular.findUnique({ where }),
  ]);
  const impedimento = impedimentoFiscalDas(data, { snapshot, circular });
  if (impedimento || String(circular?.pgdasNumeroDeclaracao || '') !== String(data.extracted.pgdasNumeroDeclaracao || ''))
    throw Object.assign(new Error('A versão fiscal mudou antes da gravação do DAS.'), { code: impedimento?.motivo || 'PGDAS_VERSAO_DIVERGENTE', status: 409 });
}

export async function createOrUpdateGuideFromProcessing({
  transactionClient = null,
  conferenciaManual = false,
  existingGuideId = null,
  snapshotEsperado,
  autorizarEscrita,
  autorIdRecuperacao,
  atualizacaoDaReferencia = false,
  parcelamentoId,
  portalClientId,
  legacyCompanyId,
  parsed,
  source,
  sourceFileId,
  sourcePath,
  driveInboxFolderId,
  driveFinalFolderId,
  driveFinalFileId,
  storageProvider,
  storageKey,
  storageUrl,
  pdfBytes: pdfBytesInput,
  hash,
  status,
  errors,
  extracted,
  paymentStatus,
  paymentStatusSource,
  paymentConfirmedAt,
  paymentConfirmedByUserId,
  serproLastCheckedAt,
  serproLastCheckResult,
  serproLastSeenAt,
  serproService,
  // Override do email status. Valores aceitos:
  //   - "PRESERVE": mantém o emailStatus atual da guia (lê do existing antes de update).
  //                 Útil em re-fetches silenciosos (não quer reenviar).
  //   - "PENDING" (string): força reset para PENDING (causa reenvio pelo email worker).
  //   - undefined (default): comportamento legado — sempre PENDING para PROCESSED, null caso contrário.
  emailStatusOverride,
}) {
  const client = transactionClient || prisma;
  const transacionar = fn => transactionClient ? fn(transactionClient) : prisma.$transaction(fn, { isolationLevel: 'Serializable' });
  // Guardar o PDF é uma operação documental, permitida mesmo no mês fechado.
  // Nesse caso, não executar o hook de provisão: o fechamento contábil permanece intacto.
  const hasDbPdf =
    pdfBytesInput !== undefined &&
    Buffer.isBuffer(pdfBytesInput) &&
    pdfBytesInput.length > 0;
  const origem = String(source || "UPLOAD").toUpperCase();
  const _compGuard = normalizeCompetencia(parsed?.competencia);
  if (!existingGuideId && normalizeGuideType(parsed?.tipo) === 'SIMPLES' && !parcelamentoId
    && !parsed?.numeroParcela && portalClientId && _compGuard)
    await exigirAusenciaDasMensal(client, { portalClientId, competencia: _compGuard, autorId: autorIdRecuperacao });
  const periodoFechado = Boolean(
    origem !== "SERPRO" && portalClientId && _compGuard
    && (await isMonthClosed(portalClientId, _compGuard, client))
  );
  const uploadDocumental = hasDbPdf;
  if (periodoFechado && !uploadDocumental && origem !== "SERPRO") {
    const err = new Error("Mês fechado — reabra a empresa para subir guias desta competência.");
    err.code = "MES_FECHADO";
    throw err;
  }

  // Se "PRESERVE", busca o emailStatus atual da guia para manter o estado de envio
  const preparacaoCustodia = source === "SERPRO" && extracted?.preparacaoCustodiaDas === true && normalizeGuideType(parsed?.tipo) === "SIMPLES";
  let preservedEmail = null;
  if ((emailStatusOverride === "PRESERVE" || preparacaoCustodia) && existingGuideId) {
    const current = await client.guide.findUnique({
      where: { id: String(existingGuideId) },
      select: { emailStatus: true, emailSentAt: true, emailAttempts: true, emailLastError: true, emailNextRetryAt: true },
    });
    preservedEmail = current || null;
  }

  let resolvedEmailStatus;
  if (preparacaoCustodia) {
    resolvedEmailStatus = null;
  } else if (emailStatusOverride === "PRESERVE" && preservedEmail) {
    resolvedEmailStatus = preservedEmail.emailStatus;
  } else if (typeof emailStatusOverride === "string" && emailStatusOverride !== "PRESERVE") {
    resolvedEmailStatus = emailStatusOverride;
  } else {
    resolvedEmailStatus = status === "PROCESSED" ? "PENDING" : null;
  }

  const data = {
    ...(parcelamentoId !== undefined ? { parcelamentoId } : {}),
    portalClientId: portalClientId ? String(portalClientId) : null,
    legacyCompanyId: legacyCompanyId ? String(legacyCompanyId) : null,
    competencia: normalizeCompetencia(parsed?.competencia),
    tipo: normalizeGuideType(parsed?.tipo),
    valor: Number.isFinite(Number(parsed?.valor)) ? Number(parsed.valor) : null,
    vencimento: parsed?.vencimento ? new Date(parsed.vencimento) : null,
    cnpj: normalizeCnpj(parsed?.cnpj),
    ...(conferenciaManual && autorIdRecuperacao ? { reviewedByUserId:autorIdRecuperacao, reviewedAt:new Date() } : {}),
    source: source || "UPLOAD",
    sourceFileId: sourceFileId || null,
    sourcePath: sourcePath || null,
    driveInboxFolderId: driveInboxFolderId || null,
    driveFinalFolderId: driveFinalFolderId || null,
    driveFinalFileId: driveFinalFileId || null,
    // Hash só é persistido para guias finalizadas em PROCESSED.
    hash: status === "PROCESSED" || (source === "SERPRO" && extracted?.preparacaoCustodiaDas === true && normalizeGuideType(parsed?.tipo) === "SIMPLES") ? hash || null : null,
    status: status || "PENDING",
    emailStatus: resolvedEmailStatus,
    emailAttempts: preservedEmail ? preservedEmail.emailAttempts : 0,
    emailLastError: preservedEmail ? preservedEmail.emailLastError : null,
    emailSentAt: preservedEmail ? preservedEmail.emailSentAt : null,
    emailNextRetryAt: preservedEmail ? preservedEmail.emailNextRetryAt : null,
    errors: errors || [],
    extracted: preparacaoCustodia ? {...extracted,emailStatusAnteriorCustodia:preservedEmail?.emailStatus || null} : extracted || parsed || {},
    paymentStatus: paymentStatus || "OPEN",
    paymentStatusSource: paymentStatusSource || null,
    paymentConfirmedAt: paymentConfirmedAt || null,
    paymentConfirmedByUserId: paymentConfirmedByUserId ? String(paymentConfirmedByUserId) : null,
    serproLastCheckedAt: serproLastCheckedAt || null,
    serproLastCheckResult: serproLastCheckResult || null,
    serproLastSeenAt: serproLastSeenAt || null,
    serproService: serproService || null,
  };

  if (periodoFechado && uploadDocumental && status === "PROCESSED"
    && !parcelamentoId && !["SIMPLES", "INSS"].includes(data.tipo)
    && (data.valor > 0 || data.extracted?.composicao?.some(item => Number(item.total) > 0))) {
    data.extracted = { ...data.extracted, contabilizacaoPendente: {
      motivo: "MES_FECHADO", em: new Date().toISOString(),
    } };
  }

  if (pdfBytesInput !== undefined) {
    data.pdfBytes = hasDbPdf ? pdfBytesInput : null;
    if (hasDbPdf) {
      data.storageProvider = "DATABASE";
      data.storageKey = null;
      data.storageUrl = null;
    } else {
      data.storageProvider = storageProvider || null;
      data.storageKey = storageKey || null;
      data.storageUrl = storageUrl || null;
    }
  } else if (!existingGuideId) {
    data.storageProvider = storageProvider || null;
    data.storageKey = storageKey || null;
    data.storageUrl = storageUrl || null;
  }

  // LINHA DIGITÁVEL — lida AQUI, no funil, e não na leitura da tela.
  //
  // POR QUE NESTE PONTO, e não em outro:
  //   • Este é o ÚNICO funil por onde passa guia COM PDF: os três caminhos de upload
  //     (`GuideUploadService`) e os três de captura SERPRO (`CaptureSerproGuidesService`,
  //     `CaptureSerproParcelaService`, `SerproDctfwebService`) todos desembocam aqui.
  //   • O PDF JÁ ESTÁ EM MEMÓRIA — acabou de ser recebido ou baixado. Ler na tela obrigaria a
  //     buscar o BYTEA e reparsear o PDF a cada request de listagem.
  //   • A conferência de valor usa `data.valor`, o MESMO número gravado nesta operação. Não existe
  //     janela entre conferir e gravar: o par (linha, valor) nasce coerente por construção. Ler
  //     depois abriria a possibilidade de conferir contra um valor que já mudou.
  //
  // ⚠ Só mexe nas colunas quando o PDF é tocado. `pdfBytesInput === undefined` significa "esta
  // operação não fala do arquivo" (confirmação de pagamento, liberação, e-mail) — e sobrescrever a
  // leitura ali apagaria um número válido por causa de um update que nada tem a ver com ele.
  if (pdfBytesInput !== undefined) {
    if (hasDbPdf) {
      Object.assign(
        data,
        await lerLinhaDigitavelDoPdf(pdfBytesInput, { valorTotal: data.valor, vencimento: data.vencimento }),
      );
    } else {
      // O PDF saiu. Manter a leitura antiga descreveria um arquivo que não está mais aqui.
      Object.assign(data, NAO_TENTADA);
    }
  }

  async function preservarFechamento(db) {
    if (!data.portalClientId || !data.competencia || data.status !== 'PROCESSED') return;
    await bloquearFechamentoContabil(db, data.portalClientId);
    if (await isMonthClosed(data.portalClientId, data.competencia, db))
      data.extracted = {...data.extracted, contabilizacaoPendente:{motivo:'MES_FECHADO',em:new Date().toISOString()}};
  }
  if (data.status === 'PROCESSED' && pdfBytesInput !== undefined
      && (!hasDbPdf || data.linhaDigitavelMotivo === 'pdf_ilegivel')) {
    if (existingGuideId) throw Object.assign(new Error('O novo PDF não pôde ser validado. O documento anterior foi preservado.'),{code:'GUIA_DOCUMENTO_INVALIDO',status:409});
    data.status = 'ERROR'; data.emailStatus = null; data.hash = null;
    data.errors = [...data.errors, {code:'GUIA_DOCUMENTO_INVALIDO',message:'O PDF não pôde ser validado. Importe um documento íntegro.'}];
  }
  let savedGuide;
  if (existingGuideId) {
    const atualizar = async db => {
    await autorizarEscrita?.(db, await db.guide.findUnique({where:{id:existingGuideId}}));
    await preservarFechamento(db);
    await conferirVersaoDaPreparacaoDas(db, data);
    if (data.tipo === 'SIMPLES' && !data.parcelamentoId && !parsed?.numeroParcela && data.portalClientId) {
      const anterior = await db.guide.findUnique({ where: { id: existingGuideId }, include: { parcela: true } });
      exigirGuiaArrecadatoria(anterior);
      if (anterior?.portalClientId && (anterior.portalClientId !== data.portalClientId || anterior.competencia !== data.competencia
        || anterior.parcelamentoId || anterior.numeroParcela || anterior.parcela || anterior.source !== data.source))
        throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
      if (anterior?.portalClientId && hasDbPdf) {
        const declaracaoAnterior = anterior.extracted?.pgdasNumeroDeclaracao;
        if ((!atualizacaoDaReferencia && anterior.hash !== data.hash)
          || (declaracaoAnterior && extracted?.pgdasNumeroDeclaracao && declaracaoAnterior !== extracted.pgdasNumeroDeclaracao))
          throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
        if (!atualizacaoDaReferencia)
          throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
      }
      // Identificação de um upload pendente é inclusão; recálculo da mesma
      // referência preserva a autorização própria do cliente/canal chamador.
      if (!anterior?.portalClientId) await exigirAusenciaDasMensal(db, { portalClientId: data.portalClientId, competencia: data.competencia,
        autorId: autorIdRecuperacao, existingGuideId });
    }
    // Captura documental não confirma nem desfaz pagamento. Omitir estes campos preserva
    // inclusive uma confirmação concorrente, em vez de regravar o snapshot lido antes da API.
    for (const campo of ["paymentStatus", "paymentStatusSource", "paymentConfirmedAt", "paymentConfirmedByUserId"]) delete data[campo];
    // Cada tentativa relê a evidência; confirmação concorrente não é perdida.
    return atualizarGuiaComEvidencia(db, existingGuideId, anterior => {
      if ((anterior.portalClientId && anterior.portalClientId !== data.portalClientId)
          || (anterior.tipo !== data.tipo && !tipoGuiaDesconhecido(anterior)))
        throw Object.assign(new Error('A identidade da guia não pode ser alterada. Exclua e importe novamente.'),{code:'GUIA_IDENTIDADE_IMUTAVEL',status:409});
      // Uma recaptura genérica não possui o histórico de substituição da LP.
      // Conservar a confirmação somente quando o documento permanece o mesmo.
      if ((anterior.paymentStatus === 'PAID' || anterior.baixada || anterior.clienteConfirmouEm
        || anterior.paymentConfirmedAt || anterior.comprovantePdfFileId || anterior.extracted?.comprovante)
        && (!anterior.hash || anterior.hash !== data.hash || anterior.competencia !== data.competencia
          || getGuideNumeroDocumento(anterior) !== getGuideNumeroDocumento(data))) throw erroGuiaAlterada();
      // Judge the current source on every CAS attempt, even when the requested
      // destination is DARF/another type and does not enter the monthly branch.
      exigirIdentidadeDaReferenciaDas(anterior, { ...data, numeroParcela: parsed?.numeroParcela });
      return {
      ...data,
      extracted: {
        ...data.extracted,
        ...(preparacaoCustodia && anterior.extracted?.preparacaoCustodiaDas ? {emailStatusAnteriorCustodia:anterior.extracted.emailStatusAnteriorCustodia || null} : {}),
        ...(anterior.extracted?.contabilizacaoPendente ? { contabilizacaoPendente: anterior.extracted.contabilizacaoPendente } : {}),
        ...(anterior.extracted?.recalculoGuia ? { recalculoGuia: anterior.extracted.recalculoGuia } : {}),
        ...(anterior.extracted?.comprovante ? { comprovante: anterior.extracted.comprovante } : {}),
      },
      };
    }, { includeAtual: { parcela: true }, esperado: snapshotEsperado, autorizar: atual => autorizarEscrita?.(db,atual) });
    };
    savedGuide = data.portalClientId || autorizarEscrita || (data.tipo === 'SIMPLES' && !data.parcelamentoId && !parsed?.numeroParcela)
      ? await transacionar(atualizar) : await atualizar(client);
  } else {
    // Na criação, valorOriginal = valor (mesmo número da 1ª captura, imutável depois).
    const criar = async tx => {
      await autorizarEscrita?.(tx, null);
      await preservarFechamento(tx);
      await conferirVersaoDaPreparacaoDas(tx, data);
      if (data.tipo === 'SIMPLES' && !data.parcelamentoId && !parsed?.numeroParcela && data.portalClientId && data.competencia)
        await exigirAusenciaDasMensal(tx, { ...data, autorId: autorIdRecuperacao });
      const cancelada = data.tipo === 'SIMPLES' && !data.parcelamentoId && !parsed?.numeroParcela && data.portalClientId && data.competencia ? await tx.guide.findFirst({where:{portalClientId:data.portalClientId,competencia:data.competencia,tipo:data.tipo,parcelamentoId:data.parcelamentoId || null,numeroParcela:parsed?.numeroParcela || null,...(!data.parcelamentoId?{parcela:null}:{}),status:'CANCELLED'},orderBy:{updatedAt:'desc'}}) : null;
      const base = {...preservarProvasGuia(null,data),valorOriginal:data.valor};
      if (cancelada) {
        // A guarda de inclusão acima já revalida a autorização vigente. Histórico
        // excluído não acrescenta uma exigência de intervenção humana.
        base.extracted={...base.extracted,novaReferenciaGuia:{anteriorId:cancelada.id,criadaEm:new Date().toISOString(),autorId:autorIdRecuperacao || null}};
        base.emailStatus=null; base.emailNextRetryAt=null;
      }
      return tx.guide.create({data:base});
    };
    try {
      savedGuide = data.portalClientId || autorizarEscrita || data.tipo === 'SIMPLES' && !data.parcelamentoId && !parsed?.numeroParcela
        ? await transacionar(criar) : await criar(client);
    } catch (error) {
      if (data.tipo === 'SIMPLES' && !data.parcelamentoId && !parsed?.numeroParcela && ['P2002', 'P2034'].includes(error.code))
        error.dasMensalConflito = true;
      throw error;
    }
  }

  // Hook Q5: toda guia PROCESSED gera AccountingEntry tipo=PROVISAO (best-effort, não bloqueante).
  // INSS e SIMPLES são pulados pelo service (decisões do usuário).
  if (savedGuide?.status === "PROCESSED" && savedGuide?.portalClientId && !periodoFechado && !savedGuide.extracted?.contabilizacaoPendente) {
    try {
      const { generateProvisionsFromGuide } = await import("../accounting/GuideToProvisionService.js");
      const provision = await generateProvisionsFromGuide({ guideId: savedGuide.id, ...(transactionClient ? {tx:transactionClient} : {}), autorizarEscrita });
      if (provision?.skipped === 'MES_FECHADO') savedGuide = await client.guide.findUnique({where:{id:savedGuide.id}});
    } catch (provErr) {
      // Não derruba o fluxo principal — gerar entry é melhoria, não pré-requisito.
      // eslint-disable-next-line no-console
      console.warn("[GuideToProvision] Falha ao gerar provisão a partir da guia", savedGuide.id, provErr?.message || provErr);
    }
  }

  return savedGuide;
}

export function buildGuideFinalFileName(parsed) {
  return fileNameForGuide({
    tipo: parsed?.tipo,
    competencia: normalizeCompetencia(parsed?.competencia),
  });
}

// Reutilizada antes da consulta externa e revalidada na transação de criação.
export async function autorizarNovaReferenciaGuia(tx, portalClientId, autorId) {
  const user = autorId ? await tx.user.findUnique({where:{id:String(autorId)}}) : null;
  const acesso = user ? await tx.companyFirmAccess.findUnique({where:{companyId_userId:{companyId:portalClientId,userId:user.id}}}) : null;
  if (user?.status!=='active' || user.accountType!=='FIRM' || !avaliarAcessoEmpresaEscritorio({user,link:acesso,minRole:'ACCOUNTANT'}).access)
    throw Object.assign(new Error('Realize uma nova recuperação ou importação autenticada.'),{code:'GUIA_NOVA_REFERENCIA_NAO_AUTORIZADA',status:403});
  return user;
}

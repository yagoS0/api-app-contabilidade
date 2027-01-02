import { numeroArrecadacao, referenciaComprovante } from "./conferirComprovante.js";
import { autorizarPagamentoAgendado } from '../../guides/autorizarPagamentoEmpresa.js';
import { randomUUID } from 'node:crypto';
import { erroGuiaAlterada, exigirSnapshotGuia } from '../../guides/atualizarGuiaComEvidencia.js';
import { consultarDisponibilidadePgdas } from '../../../composition/documentosPgdas.js';
import { comAutomacaoEmpresa } from '../automacaoCicloFiscalContext.js';
import { exigirGuiaArrecadatoria } from '../../guides/lib/documentoNaoArrecadatorio.js';
import { prisma } from "../../../infrastructure/db/prisma.js";
import { GuideStorageService } from "../../guides/GuideStorageService.js";
import {
  isGuidePaid,
  markGuidePaidByComprovante,
  markGuideOpenBySerpro,
  CHECK_RESULT_NAO_LOCALIZADO,
} from "../../guides/GuidePaymentStatusService.js";
import { recalcularEstadosParcelasEmAberto } from "../../accounting/parcelamento/ParcelamentoV2Service.js";
import { confirmarPagamento } from "./SerproPagtoWebService.js";
import { consultarDasIndexPorCompetencia } from "./SerproPgdasDeclaracaoService.js";
import { idsComRotinaAtiva } from "./CompanyRotinasService.js";
import { WHERE_GUIA_SEM_PARCELAMENTO, getGuideNumeroDocumento } from "../../guides/guideContract.js";
import { INTEGRACAO_SERPRO_PAGTOWEB, INTEGRACAO_SERPRO_PARCELAMENTO } from "../../../config.js";
import { confirmarPagamentoParcela, confirmarPagamentosParcelasEmLote } from "./SerproParcelaPagamentoService.js";
import { executarConsultaAutomatica, consultaAutomaticaEncerrada, registrarNegativaAutomatica, elegibilidadeVencimentoAutomatico } from "./ConsultaPagamentoAutomaticaService.js";
import { diagnosticoConsultaPagamento } from "./diagnosticoConsultaPagamento.js";

// Q40 Fase A/B: confirmação de pagamento de guias via comprovante oficial (PAGTOWEB).
// O número do documento (DAS/DARF/INSS) fica em guide.extracted.numeroDocumento (não é coluna).

// Exportado para que o probe do PAGAMENTOS71 leia o número pelos MESMOS campos. Uma segunda
// leitura divergiria justamente no caso raro (`numeroDoc`/`numeroDas` das guias antigas), e o
// probe concluiria "a guia não tem número" sobre uma guia que o worker enxerga.
export { getGuideNumeroDocumento } from "../../guides/guideContract.js";

function maskCnpj(cnpj) {
  const d = String(cnpj || "").replace(/\D+/g, "");
  if (d.length !== 14) return "***";
  return `**.***.***/${d.slice(8, 12)}-**`;
}

/**
 * Confirma o pagamento de uma guia consultando o comprovante no SERPRO (PAGTOWEB).
 * - pago → marca PAID + grava o comprovante (PDF); baixa fica a cargo do contador.
 * - não pago → marca OPEN (mantém em aberto).
 * Idempotente: guia já PAID → skip. Guia sem numeroDocumento → skip.
 */
function acessoNegado() {
  return Object.assign(new Error('Acesso negado.'), { status: 403, code: 'forbidden' });
}

export async function confirmarPagamentoGuia(input) {
  if (input.userId && typeof input.assertActive !== 'function') throw acessoNegado();
  if (!input.scheduledAt) return confirmarPagamentoGuiaInterna(input);
  await input.assertActive?.();
  const g = await prisma.guide.findUnique({ where: { id: String(input.guideId) } });
  if (input.guiaEsperada) exigirSnapshotGuia(g, input.guiaEsperada);
  if (!g) return { ok: false, skipped: 'guide_not_found' };
  if (g.baixada || g.clienteConfirmouEm || g.paymentStatus === 'PAID') return { ok: true, skipped: 'already_paid', pago: true };
  const recusa = elegibilidadeVencimentoAutomatico(g.vencimento);
  if (recusa) return { ok: true, skipped: recusa, guideId: g.id };
  const p = g.parcelamentoId ? await prisma.parcela.findFirst({ where: { guiaId: g.id, portalClientId: g.portalClientId }, select: { id: true } }) : null;
  return executarConsultaAutomatica({ guideId: g.id, parcelaId: p?.id, companyId: g.portalClientId, scheduledAt: input.scheduledAt }, () => confirmarPagamentoGuiaInterna({ ...input, guiaEsperada: g }));
}

async function confirmarPagamentoGuiaInterna({ guideId, guiaEsperada, userId = null, logger = null, assertActive = () => {}, scheduledAt = null }) {
  await assertActive();
  const guide = await prisma.guide.findUnique({
    where: { id: String(guideId) },
    include: { portalClient: { select: { id: true, cnpj: true } } },
  });
  if (guiaEsperada) exigirSnapshotGuia(guide, guiaEsperada);
  if (!guide) return { ok: false, skipped: "guide_not_found" };
  exigirGuiaArrecadatoria(guide);
  if (guide.status !== 'PROCESSED' || guide.extracted?.ordemDeclaracaoLpPendente
      || (guide.cnpj && guide.portalClient?.cnpj && guide.cnpj.replace(/\D/g,'') !== guide.portalClient.cnpj.replace(/\D/g,''))) throw erroGuiaAlterada();
  const conferirDeclaracaoCliente = !scheduledAt && guide.paymentStatusSource === "CLIENTE" && !guide.baixada;
  if (!conferirDeclaracaoCliente && (isGuidePaid(guide) || guide.clienteConfirmouEm || guide.baixada)) return {
    ok: true, skipped: "already_paid", guideId: guide.id, pago: isGuidePaid(guide),
    origem: guide.paymentStatusSource || null, comprovante: guide.extracted?.comprovante || null,
    comprovantePdfFileId: guide.comprovantePdfFileId || null,
  };
  const vencimentoRecusa = scheduledAt ? elegibilidadeVencimentoAutomatico(guide.vencimento) : null;
  if (vencimentoRecusa) return { ok: true, skipped: vencimentoRecusa, guideId: guide.id };
  if (await consultaAutomaticaEncerrada({ guideId: guide.id, scheduledAt })) return { ok: true, skipped: "conferencia_manual", negativaConfirmada: true, guideId: guide.id };

  const contribuinteCnpj = guide.portalClient?.cnpj || guide.cnpj;
  if (!contribuinteCnpj) return { ok: false, skipped: "sem_cnpj", guideId: guide.id };

  const tipoUpper = String(guide.tipo || "").toUpperCase();

  // Parcela consulta seu próprio contrato/referência, nunca o índice do DAS mensal.
  if (guide.parcelamentoId) {
    const parcela = await prisma.parcela.findFirst({ where: { guiaId: guide.id, portalClientId: guide.portalClientId }, select: { id: true } });
    if (!parcela) return { ok: true, skipped: "identificacao_incompleta", guideId: guide.id };
    return confirmarPagamentoParcela({ guiaEsperada: guide, parcelaId: parcela.id, portalClientId: guide.portalClientId, logger, assertActive, scheduledAt });
  }

  // Q46: DAS (Simples) — sinal de pago AUTORITATIVO vem do `dasPago` (CONSDECLARACAO13), não do PAGTOWEB.
  if (tipoUpper === "SIMPLES") {
    return confirmarPagamentoDas({ guide, contribuinteCnpj, userId, logger, assertActive, scheduledAt });
  }

  // Q46: INSS (e demais) — confirma via PAGTOWEB pelo numeroDocumento do DARF (GERARGUIA31).
  const numeroDocumento = getGuideNumeroDocumento(guide);
  if (!numeroDocumento) return { ok: true, skipped: "sem_numero_documento", guideId: guide.id };

  let result;
  try {
    await assertActive();
    result = await confirmarPagamento({ contribuinteCnpj, numeroDocumento, guide, logger });
  } catch (err) {
    if ([403,409].includes(err.status)) throw err;
    logger?.warn?.(
      { code: err?.code, cnpj: maskCnpj(contribuinteCnpj), guideId: guide.id },
      "PAGTOWEB: falha ao consultar comprovante",
    );
    throw err;
  }

  if (typeof result?.pago !== "boolean") {
    throw Object.assign(new Error("Consulta de pagamento inconclusiva."), { code: "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA" });
  }
  if (!result.pago) {
    // ⚠ "NÃO LOCALIZADO" ≠ "NÃO PAGO". O comprovante pode não estar lá por atraso de processamento
    // na Receita, por número de documento errado, ou porque o documento é de outro tipo. A guia
    // continua `OPEN` — o estado em que já estava —, e o registro passa a DIZER que nada foi
    // localizado, em vez de gravar `"FOUND"` sobre uma busca que não achou nada.
    await assertActive();
    await markGuideOpenBySerpro({ guideId: guide.id, checkResult: CHECK_RESULT_NAO_LOCALIZADO, guiaEsperada: guide, assertActive });
    await registrarNegativaAutomatica({ guideId: guide.id, scheduledAt });
    return { ok: true, pago: false, negativaConfirmada: true, guideId: guide.id, mensagem: "Pagamento não localizado no SERPRO." };
  }

  await assertActive();
  const comprovantePdfFileId = await registrarPagamento({ guide, result, assertActive, logger });
  // Consulta confirma a guia. A baixa exige revisão e lançamento pelo contador.
  return { ok: true, pago: true, guideId: guide.id, comprovantePdfFileId, comprovante: result?.comprovante || null,
    origem: "SERPRO", baixa: null };
}

/**
 * Q46: confirma o pagamento do DAS (Simples). O sinal de pago é o `dasPago` do índice PGDAS-D
 * (CONSDECLARACAO13), consultado uma vez nesta execução. O PAGTOWEB só é chamado no fluxo manual
 * (se ligado) para BUSCAR O COMPROVANTE, com o
 * numeroDocumento CORRETO (dasNumeroDocumento), não o heurístico do GERARDAS.
 */
async function confirmarPagamentoDas({ guide, contribuinteCnpj, userId, logger, assertActive = () => {}, scheduledAt = null }) {
  let numeroDocumento = null;
  let dasPago = null;
  const circular=await prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:guide.portalClientId,competencia:guide.competencia}}});
  const company={id:guide.portalClientId,cnpj:contribuinteCnpj};
  const unavailable=()=>Object.assign(new Error('Não foi possível vincular o índice de pagamento à versão documental da guia.'),{code:'DAS_PAGAMENTO_INDISPONIVEL'});
  if(!circular?.pgdasNumeroDeclaracao || !circular.pgdasDeclaracaoFileId || !(await consultarDisponibilidadePgdas(circular,guide,company,guide.competencia,{exigirGuia:true})).das)throw unavailable();
  const esperado={portalClientId:guide.portalClientId,competencia:guide.competencia,numeroDeclaracao:String(circular.pgdasNumeroDeclaracao),
    pgdasDeclaracaoFileId:circular.pgdasDeclaracaoFileId,hash:guide.hash,updatedAt:guide.updatedAt,source:guide.source,numeroDocumento:getGuideNumeroDocumento(guide)};
  const cnpj = String(contribuinteCnpj).replace(/\D/g, "");
  if (!referenciaComprovante(guide, cnpj, esperado.numeroDocumento)) throw unavailable();

  // Uma consulta atual. O negativo salvo na circular pode anteceder o pagamento do cliente.
  if (guide.competencia) {
    await assertActive();
    const idx = await consultarDasIndexPorCompetencia({
      valorGuia: guide.valor,
      portalClientId: guide.portalClientId, competencia: guide.competencia, contribuinteCnpj, numeroDeclaracao:esperado.numeroDeclaracao,
    });
    if(!idx || idx.numeroDeclaracao!==esperado.numeroDeclaracao || numeroArrecadacao(idx.numeroDocumento) !== numeroArrecadacao(esperado.numeroDocumento))throw unavailable();
    numeroDocumento=idx.numeroDocumento;dasPago=idx.dasPago;
  }
  // No heuristic fallback may associate a payment with another document.

  if (typeof dasPago !== "boolean") {
    throw Object.assign(new Error("Não foi possível conferir o pagamento do DAS: índice indisponível."), { code: "DAS_PAGAMENTO_INDISPONIVEL" });
  }
  if (dasPago !== true) {
    await assertActive();
    await markGuideOpenBySerpro({ guideId: guide.id, esperado, guiaEsperada: guide, assertActive });
    await registrarNegativaAutomatica({ guideId: guide.id, scheduledAt });
    return { ok: true, pago: false, negativaConfirmada: true, guideId: guide.id, mensagem: "DAS ainda não consta pago na Receita." };
  }

  // DAS pago (autoritativo). Busca o comprovante via PAGTOWEB se ligado + número disponível (best-effort).
  let result;
  if (!scheduledAt && INTEGRACAO_SERPRO_PAGTOWEB && numeroDocumento) {
    await assertActive();
    try {
      const resposta = await confirmarPagamento({ contribuinteCnpj, numeroDocumento, guide, logger });
      if (resposta?.pago === true) result = resposta;
    } catch (err) {
      logger?.warn?.({ code: err?.code, guideId: guide.id }, "PAGTOWEB: comprovante do DAS não obtido (segue como pago)");
    }
  }
  await assertActive();
  const comprovante = result?.comprovante || null;
  const comprovantePdfFileId = await registrarPagamento({ guide, result, esperado, assertActive, logger });
  // DAS não gera baixa contábil automática (o contador dá baixa se quiser); a Circular reflete o pago (Q45).
  return { ok: true, pago: true, guideId: guide.id, comprovantePdfFileId, comprovante, origem: "SERPRO", baixa: null };
}

// O storage só é chamado após travar e conferir a autorização e a revisão da guia.
async function registrarPagamento({ guide, result, esperado, assertActive, logger }) {
  let pdf = null;
  await markGuidePaidByComprovante({
    guideId: guide.id, guiaEsperada: guide, comprovante: result?.comprovante, esperado, assertActive,
    guardarComprovante: async () => {
      pdf = await salvarComprovante({ guide, result, logger });
      return pdf;
    },
  });
  return pdf;
}

/** Salva o comprovante (PDF) do PAGTOWEB no storage e devolve o fileId (ou null). Best-effort. */
async function salvarComprovante({ guide, result, logger }) {
  if (!result?.comprovantePdfBuffer?.length) return null;
  try {
    const storage = GuideStorageService.create();
    const key = `serpro/comprovante/${guide.portalClientId || "sem-empresa"}/${guide.competencia || "sem-comp"}/${randomUUID()}.pdf`;
    const uploaded = await storage.upload({ key, buffer: result.comprovantePdfBuffer, contentType: "application/pdf" });
    return uploaded.key;
  } catch (err) {
    logger?.warn?.({ err: err?.message, guideId: guide.id }, "PAGTOWEB: falha ao salvar comprovante (segue)");
    return null;
  }
}

export async function runPaymentConfirmationOnce({ companyIds, authorizeCompany: autorizarUsuario, portalClientId = null, competencia = null, userId = null, logger = null, assertActive = () => {}, scheduledAt = null } = {}) {
  // Rotina `pagamento`: quando roda em lote (cron ou "confirmar agora"), só as empresas
  // marcadas na página Rotinas. Com `portalClientId` explícito o filtro NÃO se aplica —
  // é o botão por empresa, escolha direta do contador.
  if (userId && typeof autorizarUsuario !== 'function') throw acessoNegado();
  const authorizeCompany = portalClientId && !scheduledAt ? autorizarUsuario : async (id, tx) => {
    await autorizarUsuario?.(id, tx);
    if (tx && scheduledAt) return autorizarPagamentoAgendado(tx, id, 'pagamento');
    if (tx) {
      const [rotina] = await tx.$queryRaw`SELECT id FROM company_rotinas WHERE "portalClientId" = ${id}
        AND rotina = 'pagamento' AND enabled = true FOR SHARE`;
      if (!rotina) throw acessoNegado();
    }
  };
  if (portalClientId) await authorizeCompany?.(portalClientId);
  let filtroRotina = null;
  if (!portalClientId) {
    const ids = await idsComRotinaAtiva("pagamento");
    filtroRotina = { portalClientId: { in: companyIds ? [...ids].filter(id => companyIds.includes(id)) : [...ids] } };
  }

  // Põe o estado das parcelas em aberto em dia com o calendário antes de varrer. É a única
  // rotina periódica que já passa por parcela, então é aqui que o recálculo pega carona — sem
  // ela, parcela ingerida antes do vencimento ficava `PREVISTA` para sempre.
  // ⚠ Best-effort: é atualização de rótulo, não ato fiscal. Falhar aqui não pode impedir a
  // confirmação de pagamento, que é o trabalho de verdade desta rotina.
  const rec = { atualizadas: 0 };
  for (const id of (portalClientId ? [portalClientId] : filtroRotina.portalClientId.in)) {
    try {
      await authorizeCompany?.(id);
      const resultado = await recalcularEstadosParcelasEmAberto({
        portalClientId: id, competencia,
        assertActive: async tx => {
          await assertActive(tx);
          await authorizeCompany?.(id, tx);
        },
      });
      rec.atualizadas += resultado.atualizadas;
    } catch (err) {
      if (portalClientId && [403, 409].includes(err.status)) throw err;
      logger?.warn?.({ err: err?.message }, "parcelas: recálculo de estado falhou (segue com a confirmação)");
    }
  }
  if (rec.atualizadas) logger?.info?.(rec, "parcelas: estado recalculado contra o calendário");

  const where = {
    source: "SERPRO",
    status: "PROCESSED",
    ...(scheduledAt ? { paymentStatus: { in: ["OPEN", "OVERDUE"] } } : {
      AND: [{ OR: [{ paymentStatus: { in: ["OPEN", "OVERDUE"] } }, { paymentStatus: "PAID", paymentStatusSource: "CLIENTE", baixada: false }] }],
    }),
    // ⚠ PARCELA DE PARCELAMENTO FICA DE FORA DA VARREDURA — a mesma exclusão que `confirmarPagamentoGuia`
    // faz por guia, aqui na QUERY para ela nem entrar na contagem do resumo (senão a mensagem diria
    // "N guias consultadas" incluindo as que ninguém consultou). O motivo está lá: o índice do
    // PGDAS-D responde sobre o DAS de APURAÇÃO da competência, não sobre a prestação, e mandar a
    // parcela ao PAGTOWEB neste laço transformaria a carteira inteira em chamada paga.
    ...WHERE_GUIA_SEM_PARCELAMENTO,
    // SIMPLES/INSS + guia de Lucro Presumido (DCTFWeb, tipo OUTRA) — confirmada via PAGTOWEB pelo nº do DARF.
    OR: [
      { tipo: { in: ["SIMPLES", "INSS"] } },
      { tipo: "OUTRA", sourceFileId: { startsWith: "serpro:dctfweb:lp:" } },
    ],
    ...(portalClientId ? { portalClientId: String(portalClientId) } : {}),
    ...(filtroRotina || {}),
    ...(competencia ? { competencia: String(competencia) } : {}),
  };

  // Chave estável: a consulta muda updatedAt e retirar pagas não pode deslocar páginas.
  const guides = [];
  let cursor;
  while (true) {
    await assertActive();
    const page = await prisma.guide.findMany({ where: { ...where, ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true, updatedAt: true, tipo: true, competencia: true, extracted: true, portalClientId: true,
        status: true, parcelamentoId: true, numeroParcela: true, hash: true, paymentStatus: true, baixada: true,
        cnpj: true, paymentStatusSource: true, clienteConfirmouEm: true, comprovantePdfFileId: true, portalClient: { select: { razao: true } } },
      orderBy: { id: "asc" }, take: 500 });
    guides.push(...page);
    if (page.length < 500) break;
    cursor = page.at(-1).id;
  }

  const results = [];
  let firstError = null; // Q43: 1º código de erro — para o chamador sinalizar falha (não reportar OK falso)
  for (const g of guides) {
    await assertActive();
    const contexto = { companyId: g.portalClientId, razao: g.portalClient?.razao || null, competencia: g.competencia, tipo: g.tipo };
    try {
      await authorizeCompany?.(g.portalClientId);
      if (String(g.tipo || "").toUpperCase() !== "SIMPLES" && !getGuideNumeroDocumento(g)) {
        results.push({ ...contexto, guideId: g.id, status: "sem_numero_documento" });
        continue;
      }
      const r = await comAutomacaoEmpresa(g.portalClientId, () => confirmarPagamentoGuia({
        guideId: g.id, guiaEsperada: g, userId, logger, scheduledAt,
        assertActive: async tx => {
          await assertActive(tx);
          await authorizeCompany?.(g.portalClientId, tx);
        },
      }));
      const status = r.skipped || (r.pago === true ? "paid" : r.negativaConfirmada ? "open" : "error");
      results.push({ ...contexto, guideId: g.id, status, ...(status === "error" ? { error: "CONSULTA_FALHOU" } : {}) });
    } catch (err) {
      if (authorizeCompany && [403,409].includes(err.status)) {
        if (portalClientId) throw err;
        const error = err.status === 403 ? 'forbidden' : 'GUIA_ALTERADA';
        firstError ||= error;
        results.push({ companyId: g.portalClientId, guideId: g.id, status: 'error', error });
        continue;
      }
      const code = [
        "SERPRO_PAGTOWEB_AUTENTICACAO", "SERPRO_PAGTOWEB_SEM_AUTORIZACAO", "SERPRO_PAGTOWEB_DOCUMENTO_INVALIDO",
        "SERPRO_PAGTOWEB_INDISPONIVEL", "SERPRO_PAGTOWEB_CONSULTA_NAO_CONCLUIDA", "SERPRO_PAGTOWEB_DISABLED",
        "DAS_PAGAMENTO_INDISPONIVEL", "GUIA_ALTERADA",
      ].includes(err?.code) ? err.code : "CONSULTA_FALHOU";
      const diagnostico = diagnosticoConsultaPagamento({ code, details: { httpStatus: err?.details?.httpStatus } });
      if (!firstError) firstError = code;
      results.push({ ...contexto, guideId: g.id, status: "error", error: code, diagnostico });
    }
  }

  const parcelas = INTEGRACAO_SERPRO_PARCELAMENTO
    ? await confirmarPagamentosParcelasEmLote({ competencia, porEmpresa: Boolean(portalClientId), authorizeCompany, portalClientIds: portalClientId ? [portalClientId] : filtroRotina?.portalClientId.in, logger, assertActive, scheduledAt })
    : { total: 0, results: [], skipped: "integracao_parcelamento_desabilitada" };
  results.push(...parcelas.results);
  firstError ||= results.find(r => r.status === "error")?.error || null;
  const truncado = parcelas.truncado === true;
  const divergentes = results.filter(r => r.status === "DIVERGENTE").length;
  const total = guides.length + parcelas.total;
  const paid = results.filter((r) => r.status === "paid").length;
  const naoLocalizado = results.filter((r) => ["open", "NAO_LOCALIZADO"].includes(r.status)).length;
  const conferenciaManual = results.filter(r => r.status === "conferencia_manual").length;
  const semDoc = results.filter((r) => r.status === "sem_numero_documento").length;
  const jaPago = results.filter((r) => r.status === "already_paid").length;
  const naoVencidas = results.filter(r => r.status === "ainda_nao_vencida").length;
  const semVencimento = results.filter(r => r.status === "sem_vencimento_confirmado").length;
  const errors = results.filter((r) => r.status === "error").length;
  // A agenda pode excluir uma guia por calendário ou acompanhamento próprio, sem falha de processamento.
  const foraDaAgenda = naoVencidas + results.filter(r =>
    ["fora_da_janela_d2", "acompanhamento_exclusivo", "guia_recalculada"].includes(r.status)).length;
  const pendentes = total - paid - jaPago - naoLocalizado - divergentes - errors - foraDaAgenda;
  const recentes = results.filter(r => r.status === "intervalo_minimo" && r.resultadoAnterior);
  const divergenciasAnteriores = recentes.filter(r => r.resultadoAnterior === "DIVERGENTE").length;
  const outrasPendencias = pendentes - semDoc - conferenciaManual - semVencimento - recentes.length;
  const pagtowebDisabled = results.some(r => r.error === "SERPRO_PAGTOWEB_DISABLED");
  const avisosPendentes = results.filter(r => r.aviso?.status === "PENDENTE").length;
  const avisosEnviados = results.filter(r => r.aviso?.status === "ENVIADO").length;

  // Q45: resultado auto-descritivo — em vez de "ok" genérico, diz o que aconteceu.
  let mensagem;
  if (total === 0 && !truncado) {
    mensagem = `Nenhuma guia SERPRO em aberto para confirmar${competencia ? ` (competência ${competencia})` : ""}.`;
  } else {
    const partes = [`${paid} paga(s)`];
    if (naoLocalizado) partes.push(`${naoLocalizado} não localizada(s)`);
    if (jaPago) partes.push(`${jaPago} já constava(m) paga(s)`);
    if (semDoc) partes.push(`${semDoc} sem nº do documento`);
    if (naoVencidas) partes.push(`${naoVencidas} ainda não vencida(s), sem consulta`);
    if (foraDaAgenda > naoVencidas) partes.push((foraDaAgenda - naoVencidas) + " fora desta agenda, sem consulta");
    if (semVencimento) partes.push(`${semVencimento} sem vencimento confirmado, sem consulta`);
    if (conferenciaManual) partes.push(`${conferenciaManual} aguardando conferência manual, sem nova consulta`);
    if (recentes.length) partes.push(recentes.length + " pendente(s) no intervalo mínimo, sem consulta"
      + (divergenciasAnteriores ? " (" + divergenciasAnteriores + " com divergência anterior)" : ""));
    if (outrasPendencias) partes.push(outrasPendencias + " pendente(s), sem consulta");
    if (divergentes) partes.push(divergentes + " divergência(s)");
    if (errors) partes.push(errors + " com erro");
    if (pagtowebDisabled) partes.push("PAGTOWEB desabilitado");
    if (avisosEnviados) partes.push(`${avisosEnviados} aviso(s) enviado(s)`);
    if (avisosPendentes) partes.push(`${avisosPendentes} aviso(s) pendente(s): conferir canal/destinatário`);
    mensagem = `${total} guia(s): ${partes.join(", ")}.`;
    if (truncado) mensagem += " Resultado parcial. Limite de consultas de parcelas atingido.";
  }

  const semParcelas = parcelas.skipped === "integracao_parcelamento_desabilitada";
  if (semParcelas) mensagem += " Parcelas não consultadas porque a integração está desabilitada.";
  return {
    partial: semParcelas || truncado || divergentes + errors + pendentes > 0,
    total, paid, open: naoLocalizado, naoLocalizado, semDoc, jaPago, errors, divergentes, pendentes, foraDaAgenda, truncado,
    pagtowebDisabled, firstError, mensagem, results, parcelas, avisosPendentes, avisosEnviados, conferenciaManual, naoVencidas, semVencimento,
  };
}

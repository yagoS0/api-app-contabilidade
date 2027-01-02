// Q15.6 — Fila de transmissão de apurações ao SERPRO.
//
// Q55: o LOOP autônomo (runApuracaoBatchLoop) foi REMOVIDO — ele transmitia declarações à RFB
// sozinho, drenando a fila GLOBAL (sem filtrar por job), e foi a causa de apurações zeradas
// "enviadas sozinhas". Agora a transmissão em lote é 100% sob clique: a rota
// POST /firm/apuracao/batch/:jobId/run-now chama runApuracaoBatchOnce(jobId) de forma SÍNCRONA,
// e o processamento é ESCOPADO ao jobId (nunca toca itens de outro job).

import { prisma } from "../infrastructure/db/prisma.js";
import { transmitirFechamento } from "../application/notas/apuracao/v2/FechamentoService.js";
import { transmissaoAguardandoConfirmacao } from "../application/notas/apuracao/v2/CalculoConfirmado.js";

const ITEMS_POR_CICLO = 4;   // cap por ciclo (throttling/custo SERPRO)

/**
 * Processa 1 item da fila (idempotente; consulta-antes via FechamentoService).
 */
async function processarItem(item, job) {
  const reserva = await prisma.apuracaoBatchItem.updateMany({
    where: { id: item.id, status: "pendente" },
    data: { status: "processando", tentativas: { increment: 1 } },
  });
  if (reserva.count !== 1) return { ok: false, skipped: "ja_reservado" };
  try {
    const result = await transmitirFechamento({
      portalClientId: item.portalClientId,
      competencia: item.competencia,
      calculoId: job?.resumo?.calculosAprovados?.[item.portalClientId], userId: job?.triggeredBy,
    });
    if (transmissaoAguardandoConfirmacao(result)) throw Object.assign(new Error('Transmissão aguardando confirmação. Confira a situação da transmissão.'), { code: 'TRANSMISSAO_RESULTADO_INCERTO' });
    if (result?.ok !== true) throw Object.assign(new Error('A transmissão não foi confirmada. Confira a situação da transmissão.'), { code: 'PGDAS_TRANSMISSAO_NAO_COMPROVADA' });
    await prisma.apuracaoBatchItem.update({
      where: { id: item.id },
      data: {
        status: "ok",
        dasValor: result?.snapshot?.dasRetornadoSerpro ?? null,
        numeroDeclaracao: result?.snapshot?.numeroDeclaracao ?? null,
        erroMensagem: result?.jaDeclarado ? "PA já declarado (não retransmitido)" : null,
        processadoEm: new Date(),
      },
    });
    return { ok: true };
  } catch (err) {
    await prisma.apuracaoBatchItem.update({
      where: { id: item.id },
      data: { status: "erro", erroMensagem: `[${err?.code || "ERR"}] ${err?.message}`.slice(0, 400), processadoEm: new Date() },
    });
    return { ok: false, reatentou: false };
  }
}

/** Atualiza contadores do job e fecha quando não há mais pendentes. */
async function atualizarJob(jobId) {
  const items = await prisma.apuracaoBatchItem.findMany({ where: { jobId }, select: { status: true } });
  const okCount = items.filter((i) => i.status === "ok").length;
  const errorCount = items.filter((i) => i.status === "erro").length;
  const pendenteCount = items.filter((i) => i.status === "pendente" || i.status === "processando").length;
  const concluido = pendenteCount === 0;
  await prisma.apuracaoBatchJob.update({
    where: { id: jobId },
    data: {
      processadas: okCount + errorCount,
      okCount, errorCount, pendenteCount,
      status: concluido ? "completed" : "running",
      concluidoEm: concluido ? new Date() : null,
    },
  });
}

/**
 * Roda 1 ciclo ESCOPADO a um job: pega até ITEMS_POR_CICLO itens pendentes DAQUELE job e transmite.
 * Q55: exige jobId — SEM jobId não processa nada (nunca drena a fila global).
 */
export async function runApuracaoBatchOnce(jobId = null) {
  if (!jobId) return { processados: 0, skipped: "no_job_scope" };
  const agora = new Date();
  const itens = await prisma.apuracaoBatchItem.findMany({
    where: {
      jobId: String(jobId),
      status: "pendente",
      OR: [{ backoffUntil: null }, { backoffUntil: { lte: agora } }],
    },
    orderBy: { createdAt: "asc" },
    take: ITEMS_POR_CICLO,
  });
  if (itens.length === 0) return { processados: 0 };
  const job = await prisma.apuracaoBatchJob.findUnique({ where: { id: String(jobId) } });
  for (const item of itens) {
    // eslint-disable-next-line no-await-in-loop
    await processarItem(item, job);
  }
  await atualizarJob(String(jobId));
  return { processados: itens.length };
}

/**
 * Cria um job de lote a partir de N empresas fechadas pra uma competência.
 * @returns {Promise<{jobId, totalEmpresas}>}
 */
export async function criarBatchJob({ portalClientIds, competencia, userId }) {
  // Q55: valida os ids recebidos (descarta vazios/undefined) — nunca aceitar seleção "solta".
  const ids = Array.isArray(portalClientIds)
    ? [...new Set(portalClientIds.map((x) => String(x || "").trim()).filter(Boolean))]
    : [];
  if (ids.length === 0) {
    const e = new Error("Sem empresas selecionadas"); e.code = "NO_COMPANIES"; throw e;
  }
  // só empresas com snapshot em estado "fechada" entram
  const snaps = await prisma.apuracaoSnapshot.findMany({
    where: { portalClientId: { in: ids }, competencia, estado: "fechada" },
    select: { portalClientId: true, idempotencyKey: true },
  });
  const confirmadas = snaps.filter((s) => String(s.idempotencyKey || "").startsWith("fech:v1:"));
  const elegiveis = confirmadas.map((s) => s.portalClientId);
  if (elegiveis.length === 0) {
    const e = new Error("Nenhuma empresa selecionada tem fechamento com simulação confirmada. Calcule e feche novamente antes de enviar em lote."); e.code = "NONE_CLOSED"; throw e;
  }
  const job = await prisma.apuracaoBatchJob.create({
    data: {
      acao: "TRANSMITIR", competencia,
      totalEmpresas: elegiveis.length, pendenteCount: elegiveis.length,
      status: "running", triggeredBy: userId || null,
      resumo: { calculosAprovados: Object.fromEntries(confirmadas.map((s) => [s.portalClientId, s.idempotencyKey])) },
    },
  });
  await prisma.apuracaoBatchItem.createMany({
    data: elegiveis.map((pcId) => ({ jobId: job.id, portalClientId: pcId, competencia, status: "pendente" })),
  });
  return { jobId: job.id, totalEmpresas: elegiveis.length, ignoradas: ids.length - elegiveis.length };
}

// Continuação do clique autorizado; nunca busca trabalhos antigos ou repete itens com erro.
export async function runApuracaoBatchToCompletion(jobId, progress = async () => {}) {
  for (;;) {
    const { processados } = await runApuracaoBatchOnce(jobId);
    const job = await prisma.apuracaoBatchJob.findUnique({ where: { id: jobId } });
    await progress(job?.processadas || 0, { jobId, okCount: job?.okCount, errorCount: job?.errorCount });
    if (!processados || job?.status === "completed") break;
  }
  const job = await prisma.apuracaoBatchJob.findUnique({ where: { id: jobId } });
  const items = await prisma.apuracaoBatchItem.findMany({ where: { jobId }, select: {
    portalClientId: true, status: true, erroMensagem: true, numeroDeclaracao: true, dasValor: true } });
  return { ok: job?.status === "completed" && job.errorCount === 0, jobId, job, items,
    message: job?.errorCount || job?.pendenteCount ? "Há transmissões pendentes de conferência. Confira a situação de cada empresa; os envios não serão repetidos automaticamente." : "Processamento da apuração concluído." };
}

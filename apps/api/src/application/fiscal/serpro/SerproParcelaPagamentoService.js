import { comAutomacaoEmpresa } from '../automacaoCicloFiscalContext.js';
import { prisma } from "../../../infrastructure/db/prisma.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { SerproParcelamentoService } from "./SerproParcelamentoService.js";
import { interpretarPagamentoParcela } from "./parcelaPagamento.js";
import { parcelaPagamentoConfirmado } from "../../accounting/parcelamento/pendenciasParcelamento.js";
import { atualizarGuiaComEvidencia, exigirSnapshotGuia, erroGuiaAlterada } from "../../guides/atualizarGuiaComEvidencia.js";
import { comprovanteParaRegistro } from "../../guides/lib/comprovantePagamento.js";
import { lerComposicaoDoDocumento } from "../../accounting/parcelamento/composicaoDocumentoParcela.js";
import { executarConsultaAutomatica, consultaAutomaticaEncerrada, registrarNegativaAutomatica, elegibilidadeVencimentoAutomatico } from "./ConsultaPagamentoAutomaticaService.js";
import { diagnosticoConsultaPagamento } from "./diagnosticoConsultaPagamento.js";

export async function confirmarPagamentoParcela(input) {
  if (!input.scheduledAt) return confirmarPagamentoParcelaInterna(input);
  await input.assertActive?.();
  const p = await prisma.parcela.findFirst({ where: { id: input.parcelaId, portalClientId: input.portalClientId }, include: { guia: true } });
  if (input.parcelaEsperada && (!p || p.guiaId !== input.parcelaEsperada.guiaId
      || +new Date(p.updatedAt) !== +new Date(input.parcelaEsperada.updatedAt))) throw erroGuiaAlterada();
  if (input.guiaEsperada) exigirSnapshotGuia(p?.guia, input.guiaEsperada);
  if (!p) return { ok: false, skipped: 'parcela_nao_encontrada' };
  if (parcelaPagamentoConfirmado(p) || p.guia?.clienteConfirmouEm) return { ok: true, pago: true, skipped: 'already_paid' };
  const recusa = elegibilidadeVencimentoAutomatico(p.guia?.vencimento || (p.origem !== 'CONTRATO' ? p.vencimento : null));
  if (recusa) return { ok: true, skipped: recusa, parcelaId: p.id };
  return executarConsultaAutomatica({ parcelaId: p.id, guideId: p.guiaId, companyId: input.portalClientId, scheduledAt: input.scheduledAt }, () => confirmarPagamentoParcelaInterna({ ...input, guiaEsperada: p.guia, parcelaEsperada: p }));
}

async function confirmarPagamentoParcelaInterna({ portalClientId, parcelaId, guiaEsperada, parcelaEsperada, competencia, force = false, logger = null, assertActive = () => {}, scheduledAt = null }) {
  await assertActive();
  const p = await prisma.parcela.findFirst({ where: { id: parcelaId, portalClientId }, include: { guia: { include: { tributosParcela: true } }, parcelamento: true } });
  if (guiaEsperada) exigirSnapshotGuia(p?.guia, guiaEsperada);
  if (parcelaEsperada && (!p || p.guiaId !== parcelaEsperada.guiaId
      || +new Date(p.updatedAt) !== +new Date(parcelaEsperada.updatedAt))) throw erroGuiaAlterada();
  if (p?.guiaId && (!p.guia || p.guia.portalClientId !== portalClientId || p.guia.parcelamentoId !== p.parcelamentoId)) throw erroGuiaAlterada();
  if (!p) return { ok: false, skipped: "parcela_nao_encontrada" };
  if (competencia && (p.competencia !== competencia || p.anoMesParcela !== competencia.replace("-", "")
      || (p.guia && p.guia.competencia !== competencia))) throw erroGuiaAlterada();
  if (p.guia && ((p.guia.anoMesParcela && p.guia.anoMesParcela !== p.anoMesParcela)
      || (p.guia.numeroParcela != null && p.guia.numeroParcela !== p.numeroParcela))) throw erroGuiaAlterada();
  if (p.parcelamento.status === "EXCLUIDO") return { ok: true, skipped: "contrato_excluido" };
  const conferirDeclaracaoCliente = !scheduledAt && p.guia?.paymentStatusSource === "CLIENTE" && !p.guia?.baixada && !p.origemBaixa && !p.baixadaEm && p.pagamentoStatus !== "CONFIRMADO";
  if (!conferirDeclaracaoCliente && (parcelaPagamentoConfirmado(p) || p.guia?.clienteConfirmouEm)) return { ok: true, pago: true, skipped: "already_paid" };
  const vencimentoReal = p.guia?.vencimento || (p.origem !== "CONTRATO" ? p.vencimento : null);
  const vencimentoRecusa = scheduledAt ? elegibilidadeVencimentoAutomatico(vencimentoReal) : null;
  if (vencimentoRecusa) return { ok: true, skipped: vencimentoRecusa, parcelaId: p.id };
  if (await consultaAutomaticaEncerrada({ parcelaId: p.id, guideId: p.guiaId, scheduledAt })) return { ok: true, skipped: "conferencia_manual", status: "NAO_LOCALIZADO", parcelaId: p.id };
  if (!["PARCSN", "PARCMEI"].includes(p.parcelamento.tipo)) return { ok: true, skipped: "modalidade_manual" };
  if (!/^\d+$/.test(String(p.parcelamento.numeroParcelamento || "")) || !/^\d{4}(0[1-9]|1[0-2])$/.test(String(p.anoMesParcela || ""))) return { ok: true, skipped: "identificacao_incompleta" };
  const agora = new Date();
  const intervalo = force ? 15 * 60_000 : 24 * 60 * 60_000;
  if (p.pagamentoConsultadoEm && agora - new Date(p.pagamentoConsultadoEm) < intervalo) return { ok: true, skipped: "intervalo_minimo", proximaConsultaEm: new Date(+new Date(p.pagamentoConsultadoEm) + intervalo) };
  // Reserva persistente antes da chamada: concorrência/reinício não multiplicam chamadas pagas.
  await assertActive();
  const parcialAnterior = p.pagamentoErro === "PAGAMENTO_PARCIAL";
  const identidade = { id: p.id, portalClientId, competencia: p.competencia, guiaId: p.guiaId, parcelamentoId: p.parcelamentoId,
    anoMesParcela: p.anoMesParcela, numeroParcela: p.numeroParcela, origemBaixa: null, baixadaEm: null,
    OR: [{ pagamentoStatus: null }, { pagamentoStatus: { not: "CONFIRMADO" } }] };
  const reserva = await prisma.$transaction(async tx => {
    await assertActive(tx);
    if (p.guiaId) {
      await tx.$queryRaw`SELECT id FROM "Guide" WHERE id = ${p.guiaId} FOR UPDATE`;
      exigirSnapshotGuia(await tx.guide.findUnique({ where: { id: p.guiaId } }), p.guia);
    }
    return tx.parcela.updateMany({
      where: { ...identidade, updatedAt: p.updatedAt, pagamentoConsultadoEm: p.pagamentoConsultadoEm || null },
      data: { pagamentoConsultadoEm: agora, pagamentoErro: parcialAnterior ? p.pagamentoErro : null, updatedAt: agora },
    });
  });
  if (reserva.count !== 1) return { ok: true, skipped: "consulta_em_andamento" };
  try {
    const [company, credentials] = await Promise.all([
      prisma.portalClient.findUnique({ where: { id: portalClientId }, select: { cnpj: true } }), getResolvedSerproCredentials(),
    ]);
    if (!company?.cnpj) throw Object.assign(new Error("Empresa sem CNPJ."), { code: "SEM_CNPJ" });
    await assertActive();
    const { raw } = await new SerproParcelamentoService({ log: logger }).consultarPagamentoParcela({
      contratanteCnpj: credentials.certificate.document, contribuinteCnpj: company.cnpj, tipo: p.parcelamento.tipo,
      numeroParcelamento: Number(p.parcelamento.numeroParcelamento), anoMesParcela: Number(p.anoMesParcela),
    });
    const extracted = p.guia?.extracted || {};
    // Principal conhecido evita comparar pagamento pontual com multa/juros de uma recaptura posterior.
    const principalDocumental = p.guia?.tributosParcela?.length
      ? p.guia.tributosParcela.reduce((total, t) => total + Number(t.principal || 0), 0) : null;
    const leituraPdf = lerComposicaoDoDocumento(p.guia);
    const principalPdf = leituraPdf?.tributos && !leituraPdf.recusa ? leituraPdf.tributos.reduce((s, t) => s + t.principal, 0) : null;
    const minimo = extracted.principal ?? extracted.valorPrincipal ?? principalDocumental ?? principalPdf ?? p.valorPrevisto ?? p.guia?.valor;
    const r = interpretarPagamentoParcela(raw, { numeroParcelamento: p.parcelamento.numeroParcelamento,
      anoMesParcela: p.anoMesParcela, numeroParcela: p.numeroParcela,
      numeroDocumento: extracted.numeroDocumento ?? extracted.numeroDas, valorMinimo: minimo,
      principalEsperado: extracted.principal ?? extracted.valorPrincipal ?? principalDocumental ?? principalPdf });
    // Uma resposta inconclusiva não desfaz o indício anterior nem libera recálculo.
    const manterParcial = parcialAnterior && r.status !== "CONFIRMADO";
    await assertActive();
    await prisma.$transaction(async tx => {
      await assertActive(tx);
      const [empresa] = await tx.$queryRaw`SELECT cnpj FROM "PortalClient" WHERE id = ${portalClientId} AND status = 'ATIVA' FOR SHARE`;
      const [contrato] = await tx.$queryRaw`SELECT id FROM parcelamentos WHERE id = ${p.parcelamentoId}
        AND "portalClientId" = ${portalClientId} AND "updatedAt" = (${p.parcelamento.updatedAt}::timestamptz AT TIME ZONE 'UTC')
        AND status <> 'EXCLUIDO' FOR SHARE`;
      if (!contrato || empresa?.cnpj !== company.cnpj) throw erroGuiaAlterada();
      if (p.guiaId) {
        await tx.$queryRaw`SELECT id FROM "Guide" WHERE id = ${p.guiaId} FOR UPDATE`;
        exigirSnapshotGuia(await tx.guide.findUnique({ where: { id: p.guiaId } }), p.guia);
      }
      const gravada = await tx.parcela.updateMany({
        where: { ...identidade, pagamentoConsultadoEm: agora, updatedAt: agora },
        data: manterParcial ? { pagamentoErro: p.pagamentoErro } : {
          pagamentoStatus: r.status,
          pagamentoEvidencia: {
            raw, comprovante: r.comprovante || null, valorPago: r.valorPago ?? null, resultado: r.status, consultadoEm: agora.toISOString(),
            ...(parcialAnterior ? { parcialAnterior: p.pagamentoEvidencia } : {}),
          },
          pagamentoErro: r.motivo || null,
          ...(r.status === "CONFIRMADO" ? { pagamentoEm: r.pagoEm, valorPago: r.valorPago } : {}) } });
      if (!gravada.count) throw erroGuiaAlterada();
      if (!p.guiaId || r.status !== "CONFIRMADO") return;
      await atualizarGuiaComEvidencia(tx, p.guiaId, atual => {
        if (atual.baixada || (atual.paymentStatus === "PAID" && atual.paymentStatusSource !== "CLIENTE")) return {};
        return { paymentStatus: "PAID", paymentStatusSource: "SERPRO", paymentConfirmedAt: r.pagoEm,
          paymentConfirmedByUserId: null, serproLastCheckedAt: agora, serproLastCheckResult: "PARCELA_PAGAMENTO_CONFIRMADO",
          extracted: { ...(atual.extracted || {}), comprovante: comprovanteParaRegistro(r.comprovante) } };
      }, { esperado: p.guia });
    });
    if (manterParcial) return { ok: true, pago: false, status: "DIVERGENTE", motivo: p.pagamentoErro, parcelaId: p.id };
    if (r.status === "NAO_LOCALIZADO") await registrarNegativaAutomatica({ parcelaId: p.id, guideId: p.guiaId, scheduledAt });
    return { ok: true, pago: r.status === "CONFIRMADO", status: r.status, motivo: r.motivo || null, parcelaId: p.id,
      comprovante: r.comprovante || null, origem: r.status === "CONFIRMADO" ? "SERPRO" : null };
  } catch (err) {
    if (parcialAnterior || [403,409].includes(err.status)) throw err;
    await prisma.$transaction(async tx => {
      await assertActive(tx);
      await tx.parcela.updateMany({ where: { ...identidade, pagamentoConsultadoEm: agora, updatedAt: agora },
        data: { pagamentoErro: err.code || "CONSULTA_FALHOU" } });
    });
    throw err;
  }
}

export async function confirmarPagamentosParcelasEmLote({ competencia = null, porEmpresa = false, authorizeCompany, portalClientIds, logger = null, limite = 500, assertActive = () => {}, scheduledAt = null } = {}) {
  const ids = [...new Set((portalClientIds || []).filter(Boolean))];
  if (!ids.length) return { results: [], total: 0 };
  const results = [];
  let consultas = 0;
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const mesAtual = partes.find(p => p.type === "year").value + partes.find(p => p.type === "month").value;
  const vistos = [];
  while (consultas < limite) {
    await assertActive();
    const rows = await prisma.parcela.findMany({ where: { portalClientId: { in: ids }, origemBaixa: null, baixadaEm: null,
      ...(competencia ? { competencia } : {}),
      anoMesParcela: { not: null, lte: mesAtual, ...(competencia ? { equals: competencia.replace("-", "") } : {}) },
      guia: { isNot: scheduledAt ? { OR: [{ paymentStatus: "PAID" }, { baixada: true }] } : { baixada: true } },
      parcelamento: { status: { not: "EXCLUIDO" }, tipo: { in: ["PARCSN", "PARCMEI"] }, numeroParcelamento: { not: null } },
      AND: [...(competencia ? [{ OR: [{ guiaId: null }, { guia: { competencia } }] }] : []),
        { OR: [{ pagamentoStatus: null }, { pagamentoStatus: { not: "CONFIRMADO" } }] },
        { OR: [{ pagamentoConsultadoEm: null }, { pagamentoConsultadoEm: { lte: new Date(Date.now() - 86_400_000) } }] }],
      ...(vistos.length ? { id: { notIn: vistos } } : {}) }, orderBy: [{ pagamentoConsultadoEm: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 100,
      select: { id: true, guiaId: true, updatedAt: true, portalClientId: true, anoMesParcela: true,
        guia: { select: { id: true, portalClientId: true, tipo: true, competencia: true, status: true, parcelamentoId: true,
          numeroParcela: true, updatedAt: true, hash: true, sourceFileId: true, driveFinalFileId: true, paymentStatus: true,
          paymentStatusSource: true, baixada: true, clienteConfirmouEm: true, paymentConfirmedAt: true } },
        parcelamento: { select: { portalClient: { select: { razao: true } } } } } });
    if (!rows.length) break;
    for (const p of rows) {
      if (consultas >= limite) break;
      await assertActive();
      try {
        await authorizeCompany?.(p.portalClientId);
        const r = await comAutomacaoEmpresa(p.portalClientId, () => confirmarPagamentoParcela({
          competencia, portalClientId: p.portalClientId, parcelaId: p.id, parcelaEsperada: p, guiaEsperada: p.guia,
          logger, scheduledAt,
          assertActive: async tx => {
            await assertActive(tx);
            await authorizeCompany?.(p.portalClientId, tx);
          },
        }));
        if (!r.skipped) consultas++;
        const aviso = null; // Avisos são exclusivos da agenda diária de WhatsApp.
        results.push({ companyId: p.portalClientId, razao: p.parcelamento?.portalClient?.razao || null, competencia: p.anoMesParcela,
          parcelaId: p.id, status: r.skipped || (r.pago ? "paid" : r.status || "open"), ...(aviso ? { aviso } : {}) });
      }
      catch (err) {
        consultas++;
        if (authorizeCompany && [403, 409].includes(err.status)) {
          if (porEmpresa) throw err;
          results.push({ companyId: p.portalClientId, parcelaId: p.id, status: 'error', error: err.status === 403 ? 'forbidden' : 'GUIA_ALTERADA' });
          continue;
        }
        results.push({ companyId: p.portalClientId, razao: p.parcelamento?.portalClient?.razao || null, competencia: p.anoMesParcela,
        parcelaId: p.id, status: "error", error: err.code || "CONSULTA_FALHOU", diagnostico: diagnosticoConsultaPagamento(err) }); }
    }
    vistos.push(...rows.map(p => p.id));
  }
  return { total: results.length, consultas, results };
}

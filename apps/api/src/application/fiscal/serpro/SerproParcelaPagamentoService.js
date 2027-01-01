import { comAutomacaoEmpresa } from '../automacaoCicloFiscalContext.js';
import { prisma } from "../../../infrastructure/db/prisma.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { SerproParcelamentoService } from "./SerproParcelamentoService.js";
import { interpretarPagamentoParcela, mesmoDocumentoParcela, tributoParcela } from "./parcelaPagamento.js";
import { parcelaPagamentoConfirmado } from "../../accounting/parcelamento/pendenciasParcelamento.js";
import { atualizarGuiaComEvidencia, exigirSnapshotGuia, erroGuiaAlterada } from "../../guides/atualizarGuiaComEvidencia.js";
import { comprovanteParaRegistro } from "../../guides/lib/comprovantePagamento.js";
import { lerComposicaoDoDocumento } from "../../accounting/parcelamento/composicaoDocumentoParcela.js";
import { executarConsultaAutomatica, consultaAutomaticaEncerrada, registrarNegativaAutomatica, elegibilidadeVencimentoAutomatico } from "./ConsultaPagamentoAutomaticaService.js";
import { diagnosticoConsultaPagamento } from "./diagnosticoConsultaPagamento.js";
import { getGuideNumeroDocumento } from "../../guides/guideContract.js";
import { centavosPagamento, identidadePagamento } from "./validacaoPagamento.js";

function validarVinculo(p, portalClientId, competencia) {
  const g = p.guia;
  if (p.portalClientId !== portalClientId || p.parcelamento.portalClientId !== portalClientId
    || p.parcelamento.id !== p.parcelamentoId || (competencia && p.competencia !== competencia)
    || !/^\d{4}-(0[1-9]|1[0-2])$/.test(p.competencia) || p.competencia.replace("-", "") !== p.anoMesParcela
    || (p.guiaId ?? null) !== (g?.id ?? null)
    || (g && (!g.id || g.portalClientId !== portalClientId || g.parcelamentoId !== p.parcelamentoId
      || g.tipo !== "SIMPLES" || g.status !== "PROCESSED" || g.competencia !== p.competencia
      || (g.anoMesParcela != null && g.anoMesParcela !== p.anoMesParcela)
      || g.numeroParcela !== p.numeroParcela))) throw erroGuiaAlterada();
}

function documentoDaParcela(p, cnpj) {
  const g = p.guia;
  if (!g) return null;
  const e = g.extracted ?? {}, fields = e.fields ?? {}, fiscal = e.parcelamentoFiscal ?? {};
  if (e.conferenciaDocumentoPendente || fiscal.leituraErro) throw erroGuiaAlterada();
  const numero = getGuideNumeroDocumento(g) ?? getGuideNumeroDocumento({ extracted: fields })
    ?? e.numeroDocumentoArrecadacao ?? fields.numeroDocumentoArrecadacao;
  for (const origem of [e, fields, fiscal]) {
    if (!mesmoDocumentoParcela(origem, numero)
      || !identidadePagamento(origem, ["cnpj", "cnpjContribuinte", "numeroCnpj", "contribuinteCnpj"], cnpj)
      || ("numeroParcela" in origem && (!(typeof origem.numeroParcela === "string" || Number.isSafeInteger(origem.numeroParcela))
        || !/^\d+$/.test(String(origem.numeroParcela)) || Number(origem.numeroParcela) !== p.numeroParcela))
      || !identidadePagamento(origem, ["numeroParcelamento"], p.parcelamento.numeroParcelamento)
      || !identidadePagamento(origem, ["anoMesParcela", "paDasGerado"], p.anoMesParcela))
      throw erroGuiaAlterada();
  }
  if (!identidadePagamento(g, ["cnpj"], cnpj) || (fiscal.tipo != null && fiscal.tipo !== p.parcelamento.tipo))
    throw erroGuiaAlterada();
  return numero;
}

// Prisma Decimal é convertido apenas na fronteira local. Os valores de JSON continuam escalares.
const centavosBanco = v => centavosPagamento(v?.toString());
function principalDaParcela(p) {
  const g = p.guia, e = g?.extracted ?? {};
  const candidatos = [e.principal, e.valorPrincipal, e.fields?.principal, e.fields?.valorPrincipal]
    .filter(v => v != null).map(centavosPagamento);
  if (lerComposicaoDoDocumento(g)?.recusa) return null;
  let tributos;
  for (const linhas of [g?.tributosParcela, e.composicao, e.fields?.composicao]) {
    if (linhas == null || (Array.isArray(linhas) && !linhas.length)) continue;
    if (!Array.isArray(linhas)) return null;
    const cents = linhas === g.tributosParcela ? centavosBanco : centavosPagamento;
    const mapa = new Map();
    let principal = 0, soma = 0;
    for (const item of linhas) {
      const valores = [item?.principal, item?.multa, item?.juros, item?.total].map(cents);
      if (valores.includes(null) || valores[0] + valores[1] + valores[2] !== valores[3]) return null;
      const nome = tributoParcela(item);
      if (!nome || mapa.has(nome)) return null;
      mapa.set(nome, valores[0]);
      principal += valores[0];
      soma += valores[3];
    }
    if (g.valor != null && soma !== centavosBanco(g.valor)) return null;
    if (tributos && (mapa.size !== tributos.size || [...mapa].some(([k, v]) => tributos.get(k) !== v))) return null;
    tributos = mapa;
    candidatos.push(principal);
  }
  // Uma recaptura pode trazer encargos posteriores. O principal documental prevalece.
  const valor = candidatos.length ? candidatos[0] : centavosBanco(p.valorPrevisto ?? g?.valor);
  if (!valor || !Number.isSafeInteger(valor) || candidatos.some(v => v !== valor)) return null;
  return { principalEsperado: valor / 100, tributos };
}

const motivosDivergencia = new Set([
  "IDENTIFICACAO_DIVERGENTE", "DOCUMENTO_DIVERGENTE", "PARCELA_DIVERGENTE", "PAGAMENTO_INCOMPLETO",
  "COMPOSICAO_DIVERGENTE", "PRINCIPAL_DIVERGENTE", "TOTAL_DIVERGENTE", "PAGAMENTO_PARCIAL",
]);

function tentativaRecente(p, agora, force) {
  if (!p.pagamentoConsultadoEm) return null;
  const ultima = new Date(p.pagamentoConsultadoEm);
  const intervalo = force && p.pagamentoErro === "SEM_PROCURACAO" ? 15 * 60_000 : 86_400_000;
  if (agora - ultima >= intervalo) return null;
  const consultadoEm = ultima.toISOString();
  // Uma reserva ou falha mais nova não herda a negativa de outra consulta.
  const negativa = !p.pagamentoErro && p.pagamentoStatus === "NAO_LOCALIZADO"
    && p.pagamentoEvidencia?.resultado === "NAO_LOCALIZADO" && p.pagamentoEvidencia.consultadoEm === consultadoEm;
  const divergente = motivosDivergencia.has(p.pagamentoErro) || p.pagamentoStatus === "DIVERGENTE";
  return { ok: false, skipped: "intervalo_minimo", parcelaId: p.id, numeroParcela: p.numeroParcela, consultadoEm,
    proximaConsultaEm: new Date(+ultima + intervalo).toISOString(),
    resultadoAnterior: divergente ? "DIVERGENTE" : negativa ? "NAO_LOCALIZADO" : "INCONCLUSIVO",
    ...(motivosDivergencia.has(p.pagamentoErro) ? { motivo: p.pagamentoErro } : {}) };
}

export async function confirmarPagamentoParcela(input) {
  return processarParcela(input, true);
}

async function processarParcela({ portalClientId, parcelaId, guiaEsperada, parcelaEsperada, competencia, force = false, logger = null, assertActive = () => {}, scheduledAt = null }, podeConsultar) {
  await assertActive();
  const p = await prisma.parcela.findFirst({ where: { id: parcelaId, portalClientId }, include: { guia: { include: { tributosParcela: true } }, parcelamento: true } });
  if (guiaEsperada) exigirSnapshotGuia(p?.guia, guiaEsperada);
  if (parcelaEsperada && (!p || p.guiaId !== parcelaEsperada.guiaId
      || +new Date(p.updatedAt) !== +new Date(parcelaEsperada.updatedAt))) throw erroGuiaAlterada();
  if (p?.guiaId && (!p.guia || p.guia.portalClientId !== portalClientId || p.guia.parcelamentoId !== p.parcelamentoId)) throw erroGuiaAlterada();
  if (p && p.parcelamento?.portalClientId !== portalClientId) throw erroGuiaAlterada();
  if (!p) return { ok: false, skipped: "parcela_nao_encontrada" };
  if (competencia && p.competencia !== competencia) throw erroGuiaAlterada();
  if (p.parcelamento.status === "EXCLUIDO") return { ok: true, skipped: "contrato_excluido" };
  const conferirDeclaracaoCliente = !scheduledAt && p.guia?.paymentStatusSource === "CLIENTE" && !p.guia?.baixada && !p.origemBaixa && !p.baixadaEm && p.pagamentoStatus !== "CONFIRMADO";
  if (!conferirDeclaracaoCliente && (parcelaPagamentoConfirmado(p) || p.guia?.clienteConfirmouEm)) return { ok: true, pago: true, skipped: "already_paid" };
  const agora = new Date();
  const recente = tentativaRecente(p, agora, force && !scheduledAt);
  if (recente) {
    validarVinculo(p, portalClientId, competencia);
    return recente;
  }
  if (!podeConsultar) return { ok: false, skipped: "limite" };
  const vencimentoReal = p.guia?.vencimento || (p.origem !== "CONTRATO" ? p.vencimento : null);
  const vencimentoRecusa = scheduledAt ? elegibilidadeVencimentoAutomatico(vencimentoReal) : null;
  if (vencimentoRecusa) return { ok: true, skipped: vencimentoRecusa, parcelaId: p.id };
  if (await consultaAutomaticaEncerrada({ parcelaId: p.id, guideId: p.guiaId, scheduledAt })) return { ok: true, skipped: "conferencia_manual", parcelaId: p.id };
  if (!["PARCSN", "PARCMEI"].includes(p.parcelamento.tipo)) return { ok: true, skipped: "modalidade_manual" };
  validarVinculo(p, portalClientId, competencia);
  if (!Number.isSafeInteger(p.numeroParcela) || p.numeroParcela < 1 || !Number.isSafeInteger(Number(p.parcelamento.numeroParcelamento))
    || !/^[1-9]\d*$/.test(String(p.parcelamento.numeroParcelamento || "")) || !/^\d{4}(0[1-9]|1[0-2])$/.test(String(p.anoMesParcela || ""))) return { ok: true, skipped: "identificacao_incompleta" };
  const company = await prisma.portalClient.findUnique({ where: { id: portalClientId }, select: { cnpj: true } });
  if (!/^(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(company?.cnpj)) throw Object.assign(new Error("Empresa sem CNPJ."), { code: "SEM_CNPJ" });
  const numeroDocumento = documentoDaParcela(p, company.cnpj);
  const referencia = principalDaParcela(p);
  if (referencia == null) return { ok: false, pago: false, status: "DIVERGENTE", motivo: "COMPOSICAO_DIVERGENTE", parcelaId: p.id };
  const consultar = () => consultarEGravar({ p, portalClientId, competencia, company, numeroDocumento,
    referencia, agora, assertActive, logger, scheduledAt });
  if (!scheduledAt) return consultar();
  // Reservar a tentativa somente depois de conferir a elegibilidade e a prova local.
  return executarConsultaAutomatica({ parcelaId: p.id, guideId: p.guiaId, companyId: portalClientId, scheduledAt }, consultar);
}

async function consultarEGravar({ p, portalClientId, competencia, company, numeroDocumento,
  referencia, agora, assertActive, logger, scheduledAt }) {
  // Reserva persistente antes da chamada: concorrência/reinício não multiplicam chamadas pagas.
  await assertActive();
  const parcialAnterior = p.pagamentoErro === "PAGAMENTO_PARCIAL" || Number(p.valorPago) > 0 || p.guia?.paymentStatus === "PARTIAL";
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
      data: { pagamentoConsultadoEm: agora, pagamentoErro: parcialAnterior ? p.pagamentoErro : "CONSULTA_PENDENTE", updatedAt: agora },
    });
  });
  if (reserva.count !== 1) return { ok: false, skipped: "consulta_em_andamento", parcelaId: p.id };
  try {
    const credentials = await getResolvedSerproCredentials();
    await assertActive();
    const { raw } = await new SerproParcelamentoService({ log: logger }).consultarPagamentoParcela({
      contratanteCnpj: credentials.certificate.document, contribuinteCnpj: company.cnpj, tipo: p.parcelamento.tipo,
      numeroParcelamento: Number(p.parcelamento.numeroParcelamento), anoMesParcela: Number(p.anoMesParcela),
    });
    const r = interpretarPagamentoParcela(raw, { numeroParcelamento: p.parcelamento.numeroParcelamento,
      anoMesParcela: p.anoMesParcela, numeroParcela: p.numeroParcela, tipo: p.parcelamento.tipo,
      cnpj: company.cnpj, numeroDocumento, ...referencia });
    // Uma resposta inconclusiva não desfaz o indício anterior nem libera recálculo.
    const manterParcial = parcialAnterior && r.status !== "CONFIRMADO";
    const apenasDiagnostico = r.status === "DIVERGENTE" && !r.parcialComprovado;
    await assertActive();
    await prisma.$transaction(async tx => {
      await assertActive(tx);
      const [empresa] = await tx.$queryRaw`SELECT cnpj FROM "PortalClient" WHERE id = ${portalClientId} AND status = 'ATIVA' FOR SHARE`;
      const [contrato] = await tx.$queryRaw`SELECT id FROM parcelamentos WHERE id = ${p.parcelamentoId}
        AND "portalClientId" = ${portalClientId} AND "updatedAt" = (${p.parcelamento.updatedAt}::timestamptz AT TIME ZONE 'UTC')
        AND tipo = ${p.parcelamento.tipo} AND "numeroParcelamento" = ${p.parcelamento.numeroParcelamento}
        AND status <> 'EXCLUIDO' FOR SHARE`;
      if (!contrato || empresa?.cnpj !== company.cnpj) throw erroGuiaAlterada();
      if (p.guiaId) {
        await tx.$queryRaw`SELECT id FROM "Guide" WHERE id = ${p.guiaId} FOR UPDATE`;
        const guia = await tx.guide.findUnique({ where: { id: p.guiaId }, include: { tributosParcela: true } });
        exigirSnapshotGuia(guia, p.guia);
        const atual = { ...p, guia };
        validarVinculo(atual, portalClientId, competencia);
        const nova = principalDaParcela(atual);
        if (documentoDaParcela(atual, company.cnpj) !== numeroDocumento || nova?.principalEsperado !== referencia.principalEsperado
          || nova.tributos?.size !== referencia.tributos?.size
          || (nova.tributos && [...nova.tributos].some(([k,v]) => referencia.tributos.get(k) !== v))) throw erroGuiaAlterada();
      }
      if (manterParcial) return;
      const gravada = await tx.parcela.updateMany({
        where: { ...identidade, pagamentoConsultadoEm: agora, updatedAt: agora },
        // Registrar só o diagnóstico na divergência sem prova de parcial.
        data: apenasDiagnostico ? { pagamentoErro: r.motivo } : {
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
    if (manterParcial) return { ok: false, pago: false, status: "DIVERGENTE", motivo: "PAGAMENTO_PARCIAL", parcelaId: p.id };
    if (r.status === "NAO_LOCALIZADO") await registrarNegativaAutomatica({ parcelaId: p.id, guideId: p.guiaId, scheduledAt });
    return { ok: r.status !== "DIVERGENTE", pago: r.status === "CONFIRMADO", status: r.status, motivo: r.motivo || null, parcelaId: p.id,
      comprovante: r.comprovante || null, origem: r.status === "CONFIRMADO" ? "SERPRO" : null };
  } catch (err) {
    if (parcialAnterior || [403,409].includes(err.status)) throw err;
    await prisma.$transaction(async tx => {
      await assertActive(tx);
      await tx.parcela.updateMany({ where: { ...identidade, pagamentoConsultadoEm: agora, updatedAt: agora },
        data: { pagamentoErro: codigoSeguro(err) } });
    });
    throw err;
  }
}

function codigoSeguro(err) {
  return ["SEM_PROCURACAO", "SEM_CNPJ", "SERPRO_PARC_FLAG_OFF", "SERPRO_PARC_STATUS_ERRO",
    "PARCELA_PAGAMENTO_RETORNO_INVALIDO", "GUIA_ALTERADA", "SERPRO_CHAMADA_EM_ANDAMENTO"].includes(err?.code)
    ? err.code : "CONSULTA_FALHOU";
}

export async function confirmarPagamentosParcelasEmLote({ competencia = null, porEmpresa = false, authorizeCompany, portalClientIds, logger = null, limite = 500, assertActive = () => {}, scheduledAt = null } = {}) {
  if (!Number.isSafeInteger(limite) || limite < 0) throw new RangeError("Limite de consultas inválido.");
  const ids = [...new Set((portalClientIds || []).filter(Boolean))];
  if (!ids.length) return { results: [], total: 0, consultas: 0, truncado: false };
  const results = [];
  let consultas = 0;
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const mesAtual = partes.find(p => p.type === "year").value + partes.find(p => p.type === "month").value;
  const vistos = [];
  let truncado = false;
  const inicioIntervalo = new Date(Date.now() - 86_400_000);
  while (true) {
    await assertActive();
    const rows = await prisma.parcela.findMany({ where: { portalClientId: { in: ids }, origemBaixa: null, baixadaEm: null,
      ...(competencia ? { competencia } : {}),
      anoMesParcela: { not: null, lte: mesAtual, ...(competencia ? { equals: competencia.replace("-", "") } : {}) },
      guia: { isNot: scheduledAt ? { OR: [{ paymentStatus: "PAID" }, { baixada: true }] } : { baixada: true } },
      parcelamento: { status: { not: "EXCLUIDO" }, tipo: { in: ["PARCSN", "PARCMEI"] }, numeroParcelamento: { not: null } },
      AND: [...(competencia ? [{ OR: [{ guiaId: null }, { guia: { competencia } }] }] : []),
        { OR: [{ pagamentoStatus: null }, { pagamentoStatus: { not: "CONFIRMADO" } }] }],
      ...(truncado ? { pagamentoConsultadoEm: { gt: inicioIntervalo } } : {}),
      ...(vistos.length ? { id: { notIn: vistos } } : {}) }, orderBy: [{ pagamentoConsultadoEm: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 100,
      select: { id: true, guiaId: true, updatedAt: true, portalClientId: true, anoMesParcela: true,
        guia: { select: { id: true, portalClientId: true, tipo: true, competencia: true, status: true, parcelamentoId: true,
          numeroParcela: true, updatedAt: true, hash: true, sourceFileId: true, driveFinalFileId: true, paymentStatus: true,
          paymentStatusSource: true, baixada: true, clienteConfirmouEm: true, paymentConfirmedAt: true } },
        parcelamento: { select: { portalClientId: true, portalClient: { select: { razao: true } } } } } });
    if (!rows.length) break;
    for (const p of rows) {
      await assertActive();
      if (p.parcelamento?.portalClientId !== p.portalClientId) {
        if (porEmpresa) throw erroGuiaAlterada();
        results.push({ companyId: p.portalClientId, parcelaId:p.id, status:"error", error:"GUIA_ALTERADA" });
        continue;
      }
      try {
        await authorizeCompany?.(p.portalClientId);
        const r = await comAutomacaoEmpresa(p.portalClientId, () => processarParcela({
          competencia, portalClientId: p.portalClientId, parcelaId: p.id, parcelaEsperada: p, guiaEsperada: p.guia,
          logger, scheduledAt,
          assertActive: async tx => {
            await assertActive(tx);
            await authorizeCompany?.(p.portalClientId, tx);
          },
        }, consultas < limite));
        if (r.skipped === "limite") { truncado = true; continue; }
        if (!r.skipped) consultas++;
        results.push({ companyId: p.portalClientId, razao: p.parcelamento?.portalClient?.razao || null, competencia: p.anoMesParcela,
          ...(r.skipped === "intervalo_minimo" ? { skipped: r.skipped, numeroParcela: r.numeroParcela, consultadoEm: r.consultadoEm,
            proximaConsultaEm: r.proximaConsultaEm, resultadoAnterior: r.resultadoAnterior } : {}),
          parcelaId: p.id, status: r.skipped || (r.pago ? "paid" : r.status || "open"), ...(r.motivo ? { motivo: r.motivo } : {}) });
      }
      catch (err) {
        if (consultas < limite) consultas++;
        if (authorizeCompany && [403, 409].includes(err.status)) {
          if (porEmpresa) throw err;
          results.push({ companyId: p.portalClientId, parcelaId: p.id, status: 'error', error: err.status === 403 ? 'forbidden' : 'GUIA_ALTERADA' });
          continue;
        }
        results.push({ companyId: p.portalClientId, razao: p.parcelamento?.portalClient?.razao || null, competencia: p.anoMesParcela,
        parcelaId: p.id, status: "error", error: codigoSeguro(err), diagnostico: diagnosticoConsultaPagamento({ code: codigoSeguro(err) }) }); }
    }
    // O teto restringe transporte. As tentativas recentes continuam no resumo.
    vistos.push(...rows.map(p => p.id));
  }
  return { total: results.length, consultas, results, truncado };
}

// HTTP 200 confirma transporte, não contabilização nem pagamento.
export function resultadoContabil(accounting) {
  const razoes = { mes_fechado: "Mês contábil fechado. Use a correção explícita do mês antes de contabilizar.", extrato_incompleto: "Extrato incompleto: confira os documentos e valores.", circular_not_found: "Circular não encontrada.", missing_rule: "Regra contábil ausente. Configure a regra do evento em Lançamentos." };
  const detalhe = i => i?.message || i?.motivo || razoes[i?.reason];
  const contratoValido = Array.isArray(accounting?.generatedEntries)
    && accounting.generatedEntries.every(e => e && ["created", "updated", "recalculated", "noop"].includes(e.action))
    && [accounting.divergences, accounting.skipped].every(v => v === undefined || Array.isArray(v));
  const pendente = accounting?.ok !== true || !contratoValido || accounting?.divergences?.length > 0 || accounting?.skipped?.length > 0;
  if (pendente) {
    const motivos = [detalhe(accounting), ...(Array.isArray(accounting?.divergences) ? accounting.divergences : []).map(detalhe), ...(Array.isArray(accounting?.skipped) ? accounting.skipped : []).map(detalhe)].filter(v => typeof v === "string");
    return { ok: false, message: `Contabilização pendente. ${motivos.join(" ") || "Confira as contas, regras, divergências e o fechamento em Lançamentos."}` };
  }
  const contar = (...acoes) => accounting.generatedEntries.filter(e => acoes.includes(e.action)).length;
  const partes = [[contar("created"), "criados"], [contar("updated", "recalculated"), "atualizados"], [contar("noop"), "já existentes"]]
    .filter(([n]) => n > 0).map(([n, descricao]) => `${n} ${descricao}`);
  return { ok: true, message: partes.length ? `Lançamentos: ${partes.join("; ")}. Confira a contabilidade.` : "Nenhum lançamento retornado. Confira a contabilidade." };
}

export function recusaExtrato(err) {
  const code = err?.code || err?.payload?.error || err?.error;
  if (code === "forbidden" || err?.status === 403)
    return { ok: false, code: "forbidden", message: "Sem autorização para concluir a consulta. Confira o acesso à empresa." };
  if (code === "GUIA_ALTERADA")
    return { ok: false, code, message: "A guia foi alterada durante a consulta. Confira a guia vigente e o pagamento do DAS." };
  if (code === "SN_DAS_CUSTODIA_PENDENTE")
    return { ok: false, code, message: "Confira os documentos do DAS antes de atualizar o pagamento." };
  return null;
}

export function avisoGuiaExtrato(payload) {
  const falha = payload?.result?.guideFetchError;
  if (!falha) return "";
  return recusaExtrato(falha)?.message || (falha.code === "DAS_PAGAMENTO_INDISPONIVEL"
    ? "Não foi possível confirmar o pagamento do DAS. Confira o documento e os valores."
    : "Não foi possível concluir a consulta da guia do DAS. Confira a guia e o pagamento.");
}

export function resultadoExtrato(payload) {
  const recusa = recusaExtrato(payload);
  if (recusa) return recusa;
  const result = payload?.result;
  const aviso = avisoGuiaExtrato(payload);
  const pendencia = mensagem => ({ ok: false, message: [mensagem, aviso].filter(Boolean).join(" ") });
  if ((payload?.ok === false && !aviso) || !result?.circular) return pendencia((!aviso && payload?.message) || "Sincronização sem confirmação. Confira os documentos antes de repetir.");
  if (result.circular.serproSyncStatus === "NOT_FOUND") return pendencia("Nenhuma declaração PGDAS-D transmitida foi encontrada para essa competência.");
  if (result.circular.serproSyncStatus !== "SUCCESS") return pendencia("Extrato incompleto ou indisponível. Confira os documentos e os valores antes de contabilizar.");
  const contabil = resultadoContabil(result.accounting);
  const message = `${result.reutilizado ? "Extrato salvo reaproveitado" : "Extrato obtido"}. ${contabil.message}`;
  if (aviso) return pendencia(message);
  return { ...contabil, message };
}

export function divergenciaPagamento(motivo) {
  const motivos = {
    IDENTIFICACAO_DIVERGENTE: "Confira a empresa, o contrato e a competência.",
    DOCUMENTO_DIVERGENTE: "Confira o documento da parcela.",
    PARCELA_DIVERGENTE: "Confira o número da parcela.",
    PAGAMENTO_INCOMPLETO: "Confira a data, o valor pago e o saldo.",
    COMPOSICAO_DIVERGENTE: "Confira a composição do pagamento.",
    PRINCIPAL_DIVERGENTE: "Confira o valor principal.",
    TOTAL_DIVERGENTE: "Confira o total pago.",
    PAGAMENTO_PARCIAL: "Confira o possível pagamento parcial e o saldo.",
  };
  return "Pagamento divergente. " + (Object.hasOwn(motivos, motivo) ? motivos[motivo] : "Confira a identificação e os valores da parcela.");
}

function dataConsulta(valor) {
  if (typeof valor !== "string" || !Number.isFinite(Date.parse(valor))) return "";
  return new Date(valor).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short",
  });
}

export function avisoConsultaAnterior(item) {
  const estado = item?.skipped || item?.status;
  if (estado === "consulta_em_andamento") return "Consulta em andamento. Aguarde o resultado.";
  if (estado !== "intervalo_minimo") return "";
  const data = dataConsulta(item.consultadoEm);
  const proxima = dataConsulta(item.proximaConsultaEm);
  const anterior = item.resultadoAnterior === "DIVERGENTE" ? divergenciaPagamento(item.motivo)
    : item.resultadoAnterior === "NAO_LOCALIZADO" ? "Pagamento não localizado."
    : "Consulta inconclusiva. Confira o pagamento.";
  return [data ? "Última consulta em " + data + " (Brasília)." : "Consulta anterior.",
    anterior, proxima ? "Nova consulta disponível em " + proxima + " (Brasília)." : "Aguarde para consultar novamente."].join(" ");
}

export function resultadoPagamento(payload) {
  const r = payload?.result;
  const incerto = { ok: false, message: "Consulta de pagamento sem confirmação. Confira o resultado antes de repetir a consulta paga." };
  if (payload?.ok === false || !r || (r.results !== undefined && !Array.isArray(r.results))) return incerto;
  const itens = r.results;
  const contar = (...status) => itens?.filter(i => status.includes(i?.status)).length ?? 0;
  const negativos = r.naoLocalizado ?? r.open ?? contar("open", "NAO_LOCALIZADO");
  const divergentes = r.divergentes ?? contar("DIVERGENTE");
  const anteriores = r.jaPago ?? contar("already_paid");
  const pendentes = r.pendentes ?? 0;
  const contagens = [r.paid, r.errors, negativos, divergentes, anteriores, pendentes, r.foraDaAgenda ?? 0];
  if (![r.total, ...contagens].every(n => Number.isSafeInteger(n) && n >= 0)
      || contagens.reduce((a, b) => a + b) !== r.total
      || (itens && (itens.length !== r.total || contar("paid") !== r.paid || contar("error") !== r.errors
        || contar("DIVERGENTE") !== divergentes || contar("already_paid") !== anteriores
        || contar("open", "NAO_LOCALIZADO") !== negativos))) return incerto;
  const truncado = r.truncado || r.parcelas?.truncado;
  const avisos = itens?.map(i => {
    const aviso = avisoConsultaAnterior(i);
    return aviso && Number.isSafeInteger(i.numeroParcela) ? "Parcela " + i.numeroParcela + ". " + aviso : aviso;
  }).filter(Boolean) || [];
  const ok = !avisos.length && !r.partial && !r.pagtowebDisabled && !truncado && !r.errors && !divergentes && !pendentes;
  const resumo = r.mensagem || [r.paid + " pagamento(s) confirmado(s)", negativos + " não localizado(s)",
    anteriores + " já confirmado(s)", divergentes + " divergência(s)", r.errors + " falha(s)", pendentes + " pendência(s)"].join(", ") + ".";
  const detalhes = new Set(itens?.filter(i => i?.status === "DIVERGENTE").map(i => divergenciaPagamento(i.motivo)));
  for (const aviso of avisos) detalhes.add(aviso);
  if (truncado && !/limite/i.test(resumo)) detalhes.add("Resultado parcial. Limite de consultas de parcelas atingido.");
  return { ok, message: [resumo, ...detalhes].join(" ") };
}

export function resultadoDocumento(op, payload) {
  const incerto = { ok: false, message: payload?.message || "Consulta sem resultado confirmado. Confira antes de repetir." };
  if (payload?.ok !== true) return incerto;
  if (op === "parcelamento") {
    if (!Array.isArray(payload.parcelamentos)) return incerto;
    const pendentes = payload.parcelamentos.filter(p => !p || p.status === "erro" || (p.reason && p.reason !== "sem_parcelas_disponiveis") || !Array.isArray(p.parcelas)
      || p.parcelas.some(parcela => !parcela || !["ok", "reutilizada", "paga", "acompanhar_pagamento"].includes(parcela.status)));
    return { ok: !pendentes.length, message: pendentes.length
      ? `Consulta de parcelamentos com ${pendentes.length} resultado(s) pendente(s). Confira os acordos antes de repetir.`
      : payload.skipped === "sem_parcelamento_ativo" ? "Nenhum parcelamento ativo elegível para consulta." : "Consulta de parcelamentos concluída. Confira as parcelas obtidas." };
  }
  const r = payload.result;
  if (!r || typeof r !== "object") return incerto;
  if (op === "inss") {
    if (["NOT_TRANSMITTED", "NOT_INSS"].includes(r.inss?.status)) return { ok: false, message: r.inss.status === "NOT_TRANSMITTED" ? "DCTFWeb ainda não transmitida; guia de INSS não obtida." : "Consulta sem débito de INSS identificado. Confira a declaração." };
    if (!["EMITTED", "REUSED"].includes(r.inss?.status)) return incerto;
  } else if (!r.guide || !(r.guide.guideId || r.guide.id) || r.guide.status !== "PROCESSED") return incerto;
  if (r.accounting) {
    const contabil = resultadoContabil(r.accounting);
    if (!contabil.ok) return { ...contabil, message: "Documento obtido. " + contabil.message };
  }
  return { ok: true, message: "Documento obtido. Confira a contabilização separadamente." };
}

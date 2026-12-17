// TRANSDECLARACAO11: HTTP aceito e cálculo não comprovam transmissão.
// O contexto é o da requisição feita pelo servidor, nunca um eco do navegador.
export function statusHttpPgdas(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
  if (typeof value === 'string' && /^[1-5][0-9]{2}$/.test(value)) return Number(value);
  return null;
}

export function classificarResultadoPgdas(raw, { indicadorTransmissao, contribuinteCnpj, competencia }) {
  let dados = raw?.dados ?? raw?.dadosSaida;
  let malformado = !raw || typeof raw !== 'object' || Array.isArray(raw);
  if (typeof dados === 'string') {
    try { dados = JSON.parse(dados); } catch { malformado = true; dados = null; }
  }
  if (dados != null && typeof dados !== 'object') malformado = true;
  const declaracao = Array.isArray(dados) ? (dados.length === 1 ? dados[0] : null) : dados;
  if (Array.isArray(dados) && (dados.length > 1 || dados.some(d => !d || typeof d !== 'object' || Array.isArray(d)))) malformado = true;
  const mensagens = Array.isArray(raw?.mensagens) ? raw.mensagens : [];
  const status = statusHttpPgdas(raw?.status);
  const falha = (estado, code, mensagem) => ({ estado, code, mensagem, mensagens, confirmada: false });
  if (raw && Object.prototype.hasOwnProperty.call(raw, 'status') && ![200, 400, 422].includes(status)) {
    return falha(indicadorTransmissao ? 'RESULTADO_INCERTO' : 'ERRO_TECNICO', 'PGDAS_RESPOSTA_INCONCLUSIVA', 'O retorno não comprova a conclusão da operação.');
  }
  const recusas = mensagens.filter(m => /^\[?(Erro|EntradaIncorreta|AcessoNegado)-PGDASD-[A-Z0-9_]+\]?$/i.test(String(m?.codigo || ''))
    && typeof m?.texto === 'string' && m.texto.trim());
  const erroGenerico = mensagens.some(m => /^\[?(Erro|EntradaIncorreta|AcessoNegado)(-|\])/i.test(String(m?.codigo || '')) && !recusas.includes(m));
  const cnpj = String(contribuinteCnpj || '').replace(/\D/g, '');
  const pa = String(competencia || '').replace('-', '');
  let contradicao = false, identidadeDivergente = false;
  // Inspect every branch, including alternate output and arrays. Malformed data
  // cannot hide a receipt or turn an HTTP error into a conclusive refusal.
  const visitar = (value, depth = 0) => {
    if (depth > 30) { malformado = true; return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (/^(idDeclaracao|numeroDeclaracao|protocolo|numeroProtocolo|recibo|dataHoraTransmissao)$/i.test(key) && item != null && item !== '') contradicao = true;
      if (key === 'cnpjCompleto' && item != null && String(item).replace(/\D/g, '') !== cnpj) identidadeDivergente = true;
      if (key === 'pa' && item != null && String(item) !== pa) identidadeDivergente = true;
      if (key === 'dados' || key === 'dadosSaida') {
        if (typeof item === 'string') {
          try {
            const decoded = JSON.parse(item);
            if (decoded != null && typeof decoded !== 'object') malformado = true;
            visitar(decoded, depth + 1);
          } catch { malformado = true; }
        } else if (item != null && typeof item !== 'object') malformado = true;
      }
      visitar(item, depth + 1);
    }
  };
  visitar(raw);
  if (identidadeDivergente) return falha('RESULTADO_INCERTO', 'PGDAS_IDENTIDADE_DIVERGENTE', 'O retorno não corresponde à empresa ou competência solicitada.');
  if ((recusas.length || erroGenerico || [400, 422].includes(status)) && contradicao) {
    return falha('RESULTADO_INCERTO', 'PGDAS_RESPOSTA_CONTRADITORIA', 'O retorno combina declaração e recusa. Concilie antes de repetir.');
  }
  if (!malformado && recusas.length && recusas.length === mensagens.length
    && /^\d{14}$/.test(cnpj) && /^\d{6}$/.test(pa)) {
    return { ...falha('ERRO_VALIDACAO', 'SERPRO_BUSINESS_ERROR', recusas.map(m => m.texto).join(' · ')),
      recusaComprovada: true, evidencia: { contribuinteCnpj: cnpj, competencia, codigos: recusas.map(m => m.codigo) } };
  }
  if (malformado || erroGenerico || recusas.length || [400, 422].includes(status)) {
    return falha(indicadorTransmissao ? 'RESULTADO_INCERTO' : 'ERRO_TECNICO', 'PGDAS_RESPOSTA_INCONCLUSIVA', 'O retorno não comprova a conclusão da operação.');
  }
  if ((raw?.status != null && status !== 200) || !declaracao || typeof declaracao !== 'object') {
    return falha(indicadorTransmissao ? 'RESULTADO_INCERTO' : 'ERRO_TECNICO', 'PGDAS_RESPOSTA_INCONCLUSIVA', 'O retorno não comprova a conclusão da operação.');
  }
  // Os ecos não são obrigatórios no contrato, mas divergência explícita invalida o retorno.
  if ((declaracao.cnpjCompleto != null && String(declaracao.cnpjCompleto).replace(/\D/g, '') !== cnpj)
    || (declaracao.pa != null && String(declaracao.pa) !== pa)) {
    return falha('RESULTADO_INCERTO', 'PGDAS_IDENTIDADE_DIVERGENTE', 'O retorno não corresponde à empresa ou competência solicitada.');
  }
  if (!indicadorTransmissao) return { estado: 'SIMULACAO_CONCLUIDA', confirmada: false, mensagens };
  if (declaracao.indicadorTransmissao === false || typeof declaracao.idDeclaracao !== 'string' || !declaracao.idDeclaracao.trim()) {
    return falha('RESULTADO_INCERTO', 'PGDAS_TRANSMISSAO_NAO_COMPROVADA', 'O retorno não identifica uma declaração transmitida. Concilie antes de repetir.');
  }
  return { estado: 'TRANSMITIDA', confirmada: true, mensagens,
    evidencia: { origem: 'ALTAN', contribuinteCnpj: cnpj, competencia,
      numeroDeclaracao: declaracao.idDeclaracao,
      dataHoraTransmissao: declaracao.dataHoraTransmissao ?? null,
      protocolo: declaracao.protocolo ?? null } };
}

const centavos = valor => {
  if (valor == null || !/^[0-9]+(?:\.[0-9]{1,2})?$/.test(String(valor))) return null;
  const n = Math.round(Number(valor) * 100);
  return Number.isSafeInteger(n) ? n : null;
};
const instante = valor => {
  if (!valor) return null;
  const d = new Date(valor);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

// Contabilidade descreve registros, não certifica incidência, declaração ou pagamento fiscal.
// Nem o nome da conta nem o histórico livre são usados para atribuir natureza aos valores.
export function projetarFatosFolhaFiscal({ portalClientId, lancamentos = [], limitado = false }) {
  if (!portalClientId || lancamentos.some(e => e.portalClientId !== portalClientId)) throw new Error('Identidade contábil incompatível.');
  const candidatos = lancamentos.map(e => {
    const linhas = (e.lines || []).map(l => ({ id: l.id, lado: l.tipo, conta: l.conta,
      tipoLinha: l.tipoLinha, codigoTributo: l.codigoTributo, valorCentavos: centavos(l.valor) }));
    const baixas = (e.baixas || []).map(b => {
      if (b.portalClientId !== portalClientId || b.openEntryId !== e.id) throw new Error('Vínculo contábil incompatível.');
      return { id: b.id, versao: instante(b.updatedAt), tipo: b.tipo, tipoLinha: b.tipoLinha,
        status: b.status, sourceGuideId: b.sourceGuideId, estornoDeEntryId: b.estornoDeEntryId,
        dataRegistro: instante(b.data)?.slice(0, 10) || null,
        linhas: (b.lines || []).map(l => ({ lado: l.tipo, tipoLinha: l.tipoLinha, valorCentavos: centavos(l.valor) })) };
    });
    return { empresaId: portalClientId, lancamentoId: e.id, versao: instante(e.updatedAt),
      // Identificação para apresentação; não participa da classificação fiscal.
      historico: typeof e.historico === 'string' ? e.historico : null,
      descricaoImportacao: typeof e.descricaoImportacao === 'string' ? e.descricaoImportacao : null,
      competencia: e.competencia, dataRegistro: instante(e.data)?.slice(0, 10) || null,
      origem: 'CONTABILIDADE', tipo: e.tipo, subtipo: e.subtipo, status: e.status,
      statusPagamento: e.statusPagamento, loteId: e.loteImportacao, openEntryId: e.openEntryId,
      guiaId: e.sourceGuideId, estornoDeEntryId: e.estornoDeEntryId, linhas, baixas,
      brutoCentavos: null, retidoCentavos: null, liquidoCentavos: null,
      valorPagoComprovadoCentavos: null, dataPagamento: null, confirmada: false,
      impedimentos: ['COMPOSICAO_BRUTO_RETIDO_LIQUIDO_NAO_IDENTIFICADA',
        'DECLARACAO_FOLHA_NAO_VINCULADA', 'COBERTURA_MENSAL_NAO_COMPROVADA',
        'PAGAMENTO_FISCAL_NAO_COMPROVADO',
        ...(e.estornoDeEntryId || baixas.some(b => b.tipo === 'ESTORNO' || b.estornoDeEntryId) ? ['ESTORNO_REGISTRADO'] : [])] };
  });
  return { candidatos, componentes: [], cobertura: [], limitado,
    pendencias: limitado ? [{ motivo: 'LEITURA_CONTABIL_LIMITADA' }] : [] };
}

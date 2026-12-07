// Valores documentais concordantes são aproveitáveis, nunca confirmados.
export function conciliarFolhaDocumentalPgdas(evidencias, meses) {
  return meses.map(mes => {
    const fontes = evidencias.filter(e => !e.erro).flatMap(e => (e.serie || [])
      .filter(m => m.mes === mes).map(m => ({ valorCentavos: m.valorCentavos,
        competencia: e.competencia, numeroDeclaracao: e.numeroDeclaracao })));
    const valores = [...new Set(fontes.map(f => f.valorCentavos))];
    const invalida = valores.some(v => !Number.isSafeInteger(v) || v < 0);
    const situacao = invalida ? 'INVALIDA' : valores.length > 1 ? 'CONFLITO' : valores.length ? 'DISPONIVEL' : 'AUSENTE';
    return { mes, situacao, valorCentavos: situacao === 'DISPONIVEL' ? valores[0] : null, fontes };
  });
}

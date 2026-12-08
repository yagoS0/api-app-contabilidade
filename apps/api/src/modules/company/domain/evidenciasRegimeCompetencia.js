// Esta projeção não determina elegibilidade nem transforma PGDAS em vigência cadastral.
export function projetarEvidenciasRegime({ companyId, competencia, company, historico, cadastro, regime, documentos, limitado, rejeitados = 0 }) {
  return {
    companyId, competencia, regime, somenteLeitura: true,
    cadastro: { companyId: company?.id || null, revisao: company?.updatedAt || null,
      regimeAtual: company?.regimeTributario || null, dataOpcaoSN: cadastro?.dataOpcaoSN || null },
    vigencias: historico.map(h => ({ id: h.id, revisao: h.updatedAt, regime: h.regime,
      inicio: h.vigenciaInicio, fim: h.vigenciaFim, fonte: 'CADASTRO', observacao: h.observacao || null })),
    documentos,
    limitado: Boolean(limitado),
    lacunas: [
      ...(rejeitados ? ['Há registros documentais com identidade ou versão incompatível; não foram usados como evidência.'] : []),
      ...(!regime ? ['Regime a conferir na competência. Confira as vigências no cadastro; o regime atual não comprova continuidade.'] : []),
      ...(!documentos.some(d => d.competencia === competencia && d.verificacao === 'VERIFICADO')
        ? ['Sem documento PGDAS verificado para a competência selecionada nesta leitura.'] : []),
      ...(limitado ? ['Leitura documental limitada aos 24 registros mensais mais recentes e 200 versões históricas. Consulte os documentos de cada período.'] : []),
    ],
  };
}

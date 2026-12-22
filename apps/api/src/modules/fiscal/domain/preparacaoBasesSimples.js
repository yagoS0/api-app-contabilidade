// Projeção de preparação, sem autoridade para liberar cálculo ou alterar evidências.
// Destinos são intenções de domínio; o cliente resolve as rotas existentes.
const pendencia = (codigo, natureza, mensagem, destino, rotulo) => ({ codigo, natureza, mensagem, acao: destino ? { destino, rotulo } : null });

export function prepararContextoFolhaSimples({ contexto, politica, confirmacao, contextoRevisao }) {
  const itens = [];
  if (!contexto.inicioAtividade || politica.impedimentos?.includes('INICIO_ATIVIDADE_INVALIDO_OU_AUSENTE')) itens.push(pendencia('ABERTURA_NAO_COMPROVADA', 'CADASTRO',
    'Confira a data de abertura no cadastro da empresa. A janela da folha depende dessa evidência.', 'CADASTRO_EMPRESA', 'Conferir abertura e vigências'));
  if (!contexto.regimeDoPeriodo) itens.push(pendencia('VIGENCIA_NAO_COMPROVADA', 'CADASTRO',
    'O histórico tributário não comprova todo o período. Confira datas, lacunas e sobreposições; o regime atual não substitui a vigência.', 'CADASTRO_EMPRESA', 'Conferir abertura e vigências'));
  if (!itens.length && !politica.janela?.competencias?.length) itens.push(pendencia('FS12_POLITICA_PENDENTE', 'CONTRATO',
    politica.situacao === 'FORA_DO_ESCOPO' ? 'O regime do período está fora do PGDAS-D.' : 'Não há janela de folha disponível para este contexto. Confira a política aplicável; não reutilize outra competência.', null));
  if (!itens.length && (!confirmacao || confirmacao.contextoRevisao !== contextoRevisao)) itens.push(pendencia(
    confirmacao ? 'FS12_CONTEXTO_ALTERADO' : 'FS12_CONFIRMACAO_AUSENTE', confirmacao ? 'DIVERGENCIA' : 'AUSENCIA',
    confirmacao ? 'O contexto mudou desde a confirmação. Confira os meses e substitua a revisão com motivo; o histórico será preservado.'
      : 'Informe e confirme a folha de cada mês exigido. Valor ausente não equivale a zero ou ausência de folha.', 'FOLHA', 'Preparar folha'));
  return { versao: 1, itens, permitePrepararFolha: Boolean(politica.janela?.competencias?.length) && !itens.some(i => i.natureza === 'CADASTRO'), autorizaCalculo: false };
}

export function prepararBasesSimples({ regime, cadastro, fontes, receitaForaNfse, folha, base }) {
  if (regime === 'PRESUMIDO') return { versao: 1, itens: [], permitePrepararFolha: false, autorizaCalculo: false };
  const itens = [...(folha?.itens || [])];
  if (regime !== 'SIMPLES' && regime !== 'PRESUMIDO' && !itens.some(i => i.codigo === 'VIGENCIA_NAO_COMPROVADA')) itens.push(pendencia('VIGENCIA_NAO_COMPROVADA', 'CADASTRO',
    'Simples Nacional não comprovado para a competência. Confira o histórico tributário da empresa.', 'CADASTRO_EMPRESA', 'Conferir abertura e vigências'));
  if (cadastro?.regime !== 'SIMPLES_NACIONAL' || cadastro?.regimeApuracao !== 'COMPETENCIA') itens.push(pendencia('CADASTRO_FISCAL_PENDENTE', 'CADASTRO',
    'Confira a opção documental desta competência em Atividades e tributação. Opção por caixa não é suportada neste cálculo; não altere o fato apenas para liberar o atalho.', 'CADASTRO_FISCAL', 'Conferir cadastro fiscal'));
  if (!Array.isArray(fontes) || !fontes.length) itens.push(pendencia('FONTES_NAO_CONFIGURADAS', 'CONFIGURACAO',
    'As fontes de receita não estão informadas. Selecione as fontes reais em Automação; salvar fontes não exige habilitar a rotina.', 'FONTES_RECEITA', 'Configurar fontes de receita'));
  if (receitaForaNfse || (Array.isArray(fontes) && fontes.some(f => f !== 'NFSE'))) itens.push(pendencia('FONTES_FORA_DO_ATALHO', 'INTEGRACAO',
    'Este atalho coleta somente NFS-e. Confira todas as fontes na Apuração; não remova uma fonte real para liberar o lote.', 'APURACAO', 'Conferir receitas na Apuração'));
  if (base) {
    if (base.receita === null || base.distribuicaoIndefinida || base.semClassificacao > 0 || base.divergencias?.length) itens.push(pendencia('RECEITA_A_CONFERIR', 'DIVERGENCIA',
      'Confira notas, classificação e distribuição da receita da competência. Leitura incompleta não comprova ausência de movimento.', 'APURACAO', 'Conferir receitas na Apuração'));
    if (base.rbt12 === null || !['EXTRATO_PGDAS','COMPOSICAO_MANUAL','RECEITA_CORRENTE_COMPROVADA'].includes(base.rbt12Origem)) itens.push(pendencia('RBT12_A_RECUPERAR', 'RECUPERACAO',
      base.primeiroPeriodo ? 'No primeiro período, a receita corrente conferida define a base. A execução precisa concluir a coleta e conferir todas as fontes; uma declaração anterior não é exigida.'
        : 'Confira as receitas anteriores e recupere o extrato no fluxo da Apuração, com a confirmação de consulta aplicável.', 'APURACAO', 'Conferir receitas na Apuração'));
  }
  return { versao: 1, itens, permitePrepararFolha: folha?.permitePrepararFolha ?? null, autorizaCalculo: false };
}

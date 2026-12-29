const codigos = new Set([
  'MES_FECHADO', 'LP_DIFERENCA_PAGAMENTO', 'LP_DIFERENCA_EXPORTACAO',
  'LP_LANCAMENTO_MANUAL', 'LP_VINCULO_NAO_COMPROVADO', 'LP_DIVERGENCIA_CONTABIL',
  'LP_DECLARACAO_NAO_COMPROVADA', 'LP_ORDEM_DECLARACAO_INDEFINIDA', 'LP_DARF_ENVIADO_SUBSTITUIDO', 'LP_DARF_DOCUMENTO_INVALIDO',
]);

// O servidor decide o impedimento contábil. Exiba apenas avisos da consulta em curso.
export function avisosDeclaracaoLp(result, companyId, competencia) {
  const avisos = Array.isArray(result?.warnings) ? result.warnings.filter(item =>
    codigos.has(item?.code)) : [];
  if (avisos.some(item => item.companyId !== companyId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(item.competencia) ||
    (item.code !== 'MES_FECHADO' && item.competencia !== competencia) ||
    typeof item.message !== 'string' || !item.message.trim())) {
    throw new Error('Não foi possível confirmar o aviso desta empresa. Atualize a página.');
  }
  return avisos;
}

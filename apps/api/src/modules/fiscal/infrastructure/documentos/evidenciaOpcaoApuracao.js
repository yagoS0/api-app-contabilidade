// Somente texto já armazenado e vinculado à declaração vigente. Não consulta provedor.
export function evidenciaOpcaoApuracao(circular, entrada) {
  const indisponivel = { valor: null, referencia: null, motivo: 'Não há opção explicitamente identificada em declaração local vigente. Confira o documento da competência.' };
  if (!circular || circular.portalClientId !== entrada.portalClientId || circular.competencia !== entrada.competencia
    || circular.serproSyncStatus !== 'SUCCESS' || !circular.pgdasNumeroDeclaracao || !circular.pgdasDeclaracaoFileId
    || String(circular.metadata?.dados?.numeroDeclaracao || '') !== String(circular.pgdasNumeroDeclaracao)) return indisponivel;
  const texto = String(circular.metadata?.parsedPgdas?.rawText || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const pa = `${entrada.competencia.slice(5)}/${entrada.competencia.slice(0,4)}`;
  if (!texto.includes(`(PA): ${pa}`)) return indisponivel;
  const opcoes = [...texto.matchAll(/(?:Regime de Apuracao|Opcao pelo Regime de Apuracao)\s*[:\-]\s*(Caixa|Competencia)\b/gi)].map(m => m[1].toUpperCase());
  if (!opcoes.length || new Set(opcoes).size !== 1) return { ...indisponivel, motivo: opcoes.length ? 'Opções conflitantes no documento; confira a evidência.' : indisponivel.motivo };
  return { valor: opcoes[0], referencia: `Declaração ${circular.pgdasNumeroDeclaracao}, PA ${pa}`, motivo: 'Sugestão documental. Exige conferência explícita; não foi aplicada.' };
}

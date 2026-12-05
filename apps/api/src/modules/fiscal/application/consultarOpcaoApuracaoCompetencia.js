import { identidadeOpcao, resolverOpcao } from '../domain/opcaoApuracaoCompetencia.js';
export function criarConsultaOpcao({ ler }) {
  return async entrada => {
    identidadeOpcao(entrada);
    const dados = await ler(entrada);
    return { ...resolverOpcao(entrada, dados.atual, dados.legado), historico: dados.historico, sugestao: dados.sugestao,
      aviso: 'Conferência documental exclusiva desta competência. Não altera o enquadramento, não propaga para outros meses e não confirma cálculo ou transmissão.' };
  };
}

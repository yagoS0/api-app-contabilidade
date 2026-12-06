import { validarConfirmacaoOpcao, resolverOpcao, erroOpcao } from '../domain/opcaoApuracaoCompetencia.js';
export function criarConfirmacaoOpcao({ transacionar, hash, agora }) {
  return async entrada => {
    validarConfirmacaoOpcao(entrada);
    const conteudo = { portalClientId: entrada.portalClientId, competencia: entrada.competencia, autorId: entrada.autorId,
      valor: entrada.valor, referencia: entrada.referencia.trim(), motivo: entrada.motivo.trim(), revisaoEsperada: entrada.revisaoEsperada };
    const pedidoHash = hash(conteudo);
    return transacionar(entrada, async portas => {
      await portas.autorizar(entrada);
      const replay = await portas.lerPedido(entrada);
      if (replay) {
        if (replay.pedidoHash !== pedidoHash) throw erroOpcao('OPCAO_IDEMPOTENCIA_CONFLITO', 'Pedido já utilizado com outros dados.');
        return { ...resolverOpcao(entrada, replay), replay: true };
      }
      await portas.conferirSemExecucao(entrada);
      const anterior = await portas.lerAtual(entrada);
      const atual = resolverOpcao(entrada, anterior);
      if (atual.revisao !== entrada.revisaoEsperada) throw erroOpcao('OPCAO_REVISAO_CONFLITO', 'A opção mudou. Recarregue e confira antes de salvar.');
      const registro = { ...conteudo, versao: 1, revisao: atual.revisao + 1, revisaoAnterior: atual.revisao,
        confirmadoEm: agora(), chaveIdempotencia: entrada.chaveIdempotencia, pedidoHash };
      await portas.inserir(entrada, registro);
      return resolverOpcao(entrada, registro);
    });
  };
}

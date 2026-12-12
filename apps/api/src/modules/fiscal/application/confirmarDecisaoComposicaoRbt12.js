import { validarDecisaoRbt12, erroDecisaoRbt12 } from '../domain/decisaoComposicaoRbt12.js';

export function criarConfirmacaoDecisaoRbt12({ preparar, transacionar, hash, agora }) {
  return async entrada => {
    validarDecisaoRbt12(entrada);
    const conteudo = Object.fromEntries(['portalClientId', 'competencia', 'mesHistorico', 'autorId', 'fonteId', 'fonteCompetencia', 'manifesto', 'revisaoEsperada'].map(k => [k, entrada[k]]));
    Object.assign(conteudo, { motivo: entrada.motivo.trim(), referencia: entrada.referencia.trim() });
    const pedidoHash = hash(conteudo);
    // PDFs preparados fora dos locks. A leitura seguinte só aceita os mesmos documentos.
    await preparar(entrada);
    return transacionar(entrada, async portas => {
      await portas.autorizar(entrada);
      const composicao = await portas.consultar(entrada);
      if (composicao.manifestoFontes !== entrada.manifesto) throw erroDecisaoRbt12('RBT12_FONTES_ALTERADAS', 'As fontes ou o contexto mudaram. Releia e confira novamente.');
      const mes = composicao.meses.find(m => m.pa === entrada.mesHistorico);
      if (!mes?.podeConferir) throw erroDecisaoRbt12('RBT12_CONFERENCIA_BLOQUEADA', 'Este mês não permite resolver a divergência por seleção documental. Confira os impedimentos.');
      const candidatos = mes.candidatos.filter(c => c.fonteId === entrada.fonteId && c.fonteCompetencia === entrada.fonteCompetencia);
      if (candidatos.length !== 1) throw erroDecisaoRbt12('RBT12_FONTE_INVALIDA', 'Selecione uma fonte vigente deste mês e desta empresa.');
      const anterior = await portas.lerAtual(entrada);
      const replay = await portas.lerPedido(entrada);
      if (replay) {
        if (replay.pedidoHash !== pedidoHash) throw erroDecisaoRbt12('RBT12_IDEMPOTENCIA_CONFLITO', 'Pedido já utilizado com outros dados.');
        if (anterior?.revisao !== replay.revisao) throw erroDecisaoRbt12('RBT12_DECISAO_SUPERADA', 'Esta decisão foi substituída. Releia o histórico.');
        return { ...replay, replay: true };
      }
      await portas.conferirSemExecucao(entrada);
      if ((anterior?.revisao || 0) !== entrada.revisaoEsperada) throw erroDecisaoRbt12('RBT12_REVISAO_CONFLITO', 'A decisão mudou. Releia antes de salvar.');
      const candidato = candidatos[0];
      const registro = { ...conteudo, versao: 1, revisao: entrada.revisaoEsperada + 1, revisaoAnterior: entrada.revisaoEsperada,
        valorInterno: candidato.valorInterno, valorExterno: candidato.valorExterno, numeroDeclaracao: candidato.numeroDeclaracao,
        confirmadoEm: agora(), chaveIdempotencia: entrada.chaveIdempotencia, pedidoHash };
      await portas.inserir(entrada, registro);
      return registro;
    });
  };
}

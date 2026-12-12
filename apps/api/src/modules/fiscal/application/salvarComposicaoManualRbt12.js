import { erroManualRbt12, validarComposicaoManualRbt12 } from '../domain/composicaoManualRbt12.js';
import { janelaRbt12 } from '../domain/composicaoHistoricaRbt12.js';

export function criarSalvamentoComposicaoManualRbt12({ consultar, transacionar, hash, agora }) {
  return async entrada => {
    const { portalClientId, competencia, autorId, revisaoEsperada, manifestoEsperado, chaveIdempotencia } = entrada;
    if (!autorId) throw erroManualRbt12('RBT12_SEM_AUTENTICACAO', 'Autenticação necessária.', 401);
    if (typeof portalClientId !== 'string' || !portalClientId.trim()) throw erroManualRbt12('EMPRESA_INVALIDA', 'Empresa inválida.', 400);
    janelaRbt12(competencia);
    if (!Number.isSafeInteger(revisaoEsperada) || revisaoEsperada < 0 || !/^[a-f0-9]{64}$/.test(manifestoEsperado || '')
      || typeof chaveIdempotencia !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(chaveIdempotencia))
      throw erroManualRbt12('RBT12_REVISAO_OBRIGATORIA', 'Releia a composição antes de salvar.');
    // PDF/texto é preparado fora da transação; manifesto é relido sob coordenação.
    const composicao = await consultar({ portalClientId, competencia });
    const pedidoHash = hash({ portalClientId, competencia, autorId, revisaoEsperada, manifestoEsperado, serie: entrada.serie });
    return transacionar(entrada, async portas => {
      await portas.autorizar(entrada);
      const leitura = await portas.lerFontes(entrada);
      if (!leitura) throw erroManualRbt12('EMPRESA_NAO_ENCONTRADA', 'Empresa não encontrada.', 404);
      const pedido = await portas.lerPedido(entrada);
      if (pedido) {
        if (pedido.pedidoHash !== pedidoHash || leitura.manual?.revisao !== pedido.revisao)
          throw erroManualRbt12('RBT12_REPLAY_CONFLITANTE', 'O pedido ou a revisão mudou. Releia a composição.', 409);
        return { ok: true, manual: pedido, repetido: true };
      }
      if (leitura.manifesto !== manifestoEsperado || composicao.manifesto !== manifestoEsperado
        || (leitura.manual?.revisao || 0) !== revisaoEsperada)
        throw erroManualRbt12('RBT12_REVISAO_OBSOLETA', 'As fontes ou a composição mudaram. Consulte novamente antes de salvar.', 409);
      const serie = validarComposicaoManualRbt12(composicao, entrada.serie);
      if (!leitura.manual && serie.length === 0)
        return { ok: true, manual: { portalClientId, competencia, revisao: 0, serie: [] }, repetido: true, semAlteracao: true };
      const anterior = leitura.manual?.serie?.map(({ pa, valorInternoCentavos, valorExternoCentavos }) =>
        ({ pa, valorInternoCentavos, valorExternoCentavos })).sort((a, b) => a.pa.localeCompare(b.pa));
      if (anterior && JSON.stringify(anterior) === JSON.stringify(serie))
        return { ok: true, manual: leitura.manual, repetido: true, semAlteracao: true };
      await portas.conferirSemExecucao(entrada);
      const manual = { origem: 'MANUAL_APURACAO', portalClientId, competencia, companyId: leitura.contextoTributario.empresaId,
        revisao: revisaoEsperada + 1, revisaoAnterior: revisaoEsperada, manifestoAnterior: manifestoEsperado,
        serie, autorId, registradoEm: agora(), pedidoHash };
      await portas.inserir(entrada, manual);
      return { ok: true, manual, repetido: false };
    });
  };
}

import { consultarFs12 } from './consultarFs12.js';
import { validarIdentidadeFs12 } from '../domain/serieManualFs12.js';
import { prepararContextoFolhaSimples } from '../domain/preparacaoBasesSimples.js';
export async function consultarFs12DaApuracao(entrada, { transacionar }) {
  validarIdentidadeFs12(entrada);
  return transacionar(async portas => {
    await portas.autorizar(entrada);
    const contexto = await portas.lerContexto(entrada);
    const base = await consultarFs12(entrada, { lerContexto: async () => contexto, agora: portas.agora });
    const historico = await portas.lerHistorico({ ...entrada, companyId: contexto.empresaId });
    const contextoRevisao = portas.hash(contexto);
    const preparacao = prepararContextoFolhaSimples({ contexto, politica: base.politica, confirmacao: historico[0], contextoRevisao });
    let fontesVigentes = true;
    if (historico[0] && portas.validarFontes) {
      try { await portas.validarFontes(historico[0]); }
      catch (e) {
        if (!['FS12_CALCULO_CONFLITO', 'FS12_FONTES_ALTERADAS'].includes(e.code)) throw e;
        fontesVigentes = false;
        preparacao.itens.push({ codigo: 'FS12_FONTES_ALTERADAS', natureza: 'DIVERGENCIA', mensagem: 'Confira novamente as fontes documentais da folha; a revisão anterior foi preservada.', acao: { destino: 'FOLHA', rotulo: 'Conferir fontes da folha' } });
      }
    }
    return { ...base, preparacao, fontesVigentes, contextoRevisao, confirmacao: historico[0] || null,
      historico, revisaoVigente: historico[0]?.revisao || 0 };
  }, { escrita: false });
}

import { janelaRbt12, comporHistoricoRbt12 } from '../domain/composicaoHistoricaRbt12.js';

export function criarConsultaComposicaoRbt12({ lerFontes, lerDocumento }) {
  return async function consultar({ portalClientId, competencia }) {
    janelaRbt12(competencia); // valida antes da leitura
    if (typeof portalClientId !== 'string' || !portalClientId.trim()) throw Object.assign(new Error('Empresa inválida.'), { status: 400, code: 'EMPRESA_INVALIDA' });
    const leitura = await lerFontes({ portalClientId, competencia });
    if (!leitura) throw Object.assign(new Error('Empresa não encontrada.'), { status: 404, code: 'EMPRESA_NAO_ENCONTRADA' });
    const periodos = janelaRbt12(competencia, leitura.abertura);
    const fontes = [];
    let arquivos = 0;
    for (const fonte of leitura.fontes) {
      if (fonte.situacao !== 'VIGENTE') { fontes.push({ ...fonte, receitas: [] }); continue; }
      // O adaptador tenta o texto antes de solicitar a leitura do PDF.
      const resultado = await lerDocumento(fonte, { periodos, reservarArquivo: () => arquivos < 12 && ++arquivos });
      fontes.push({ ...fonte, ...resultado });
    }
    const composicao = comporHistoricoRbt12({ ...leitura, portalClientId, competencia, fontes });
    return { ...composicao, manifesto: leitura.manifesto, manifestoFontes: leitura.manifestoFontes || leitura.manifesto,
      manual: leitura.manual || null, revisaoManual: leitura.manual?.revisao || 0,
      portalClientId, abertura: leitura.abertura, contextoTributario: leitura.contextoTributario,
      limitado: leitura.limitado || leitura.notasLimitadas,
      fontes: fontes.map(({ id, competencia: pa, numeroDeclaracao, situacao, meio, erro }) =>
        ({ id, competencia: pa, numeroDeclaracao, situacao, meio: meio || null, erro: erro || null })) };
  };
}

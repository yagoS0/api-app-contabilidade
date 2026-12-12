import { validarTratamentosPgdas } from './tratamentosTributariosPgdas.js';
export const cnpjGrupo = v => String(v || '').replace(/\D/g, '');
export const erroGrupo = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
export function validarComposicaoGrupo(opcoes, matrizPortalClientId, ids) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || !ids.includes(matrizPortalClientId)) throw erroGrupo('GRUPO_INVALIDO', 'Selecione matriz e estabelecimentos vigentes.', 400);
  const membros = ids.map(id => opcoes.find(o => o.portalClientId === id));
  if (membros.some(m => !m) || new Set(membros.map(m => m.cnpj.slice(0,8))).size !== 1) throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403);
  return membros.sort((a,b) => a.cnpj.localeCompare(b.cnpj));
}
const cents = v => {
  if (!['number','string'].includes(typeof v) || (typeof v === 'string' && !v.trim())) throw erroGrupo('GRUPO_VALOR_INVALIDO', 'Informe valores completos em centavos.', 400);
  const n = Number(v), c = Math.round(n * 100);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n) || n < 0 || !Number.isSafeInteger(c) || Math.abs(n * 100 - c) > 0.000001) throw erroGrupo('GRUPO_VALOR_INVALIDO', 'Informe valores completos em centavos.', 400);
  return c;
};
export function montarEstabelecimentosGrupo({ grupoEstabelecimentos, atividades, totaisEstabelecimentos, totaisConsolidados, competencia }) {
  const membros = grupoEstabelecimentos?.estabelecimentos;
  if (!Array.isArray(membros) || !membros.length) throw erroGrupo('GRUPO_INVALIDO', 'Confirme a composição.');
  const mapa = new Map(membros.map(m => [m.cnpj, { cnpjCompleto:m.cnpj, interno:0, externo:0, linhas:new Map() }]));
  if (mapa.size !== membros.length) throw erroGrupo('GRUPO_INVALIDO', 'CNPJ repetido.');
  for (const a of atividades || []) {
    const e = mapa.get(cnpjGrupo(a.cnpjEstabelecimento));
    if (!e) throw erroGrupo('GRUPO_ALOCACAO_INVALIDA', 'Identifique o estabelecimento de cada atividade.');
    // Valida o mercado aplicável antes de admitir a omissão legada do outro.
    const destino=validarTratamentosPgdas(a, { competencia });
    const i=cents(Object.prototype.hasOwnProperty.call(a,'valorInterno') ? a.valorInterno : 0);
    const x=cents(Object.prototype.hasOwnProperty.call(a,'valorExterno') ? a.valorExterno : 0);
    if (!Number.isInteger(a.idAtividade) || a.idAtividade <= 0 || (i && x)) throw erroGrupo('GRUPO_ATIVIDADE_INVALIDA', 'Confira atividade e mercado.');
    e.interno+=i; e.externo+=x;
    if (!i && !x) continue;
    if (a.codigoOutroMunicipio !== undefined) {
      if (typeof a.codigoOutroMunicipio !== 'string' || !/^\d+$/.test(a.codigoOutroMunicipio)) throw erroGrupo('GRUPO_DESTINO_INVALIDO','Código municipal deve ser textual.',400);
      destino.codigoOutroMunicipio=a.codigoOutroMunicipio;
    }
    if (a.outraUf !== undefined) {
      if (typeof a.outraUf !== 'string' || !/^[A-Z]{2}$/.test(a.outraUf)) throw erroGrupo('GRUPO_DESTINO_INVALIDO','UF inválida.',400);
      destino.outraUf=a.outraUf;
    }
    const linha=e.linhas.get(a.idAtividade)||{idAtividade:a.idAtividade,total:0,parcelas:new Map()};
    const chaveDestino = { ...destino };
    for (const campo of ['isencoes', 'reducoes']) if (destino[campo]) chaveDestino[campo] = destino[campo].map(({ valor, ...tratamento }) => tratamento);
    const key=JSON.stringify(chaveDestino), existente=linha.parcelas.get(key);
    const p=existente||{destino,total:0};
    if (existente) for (const campo of ['isencoes', 'reducoes']) if (destino[campo]) {
      p.destino[campo] = p.destino[campo].map((item, indice) => ({ ...item, valor: (cents(item.valor) + cents(destino[campo][indice].valor)) / 100 }));
    }
    p.total+=i+x; linha.total+=i+x; linha.parcelas.set(key,p); e.linhas.set(a.idAtividade,linha);
  }
  if (!Array.isArray(totaisEstabelecimentos) || totaisEstabelecimentos.length!==membros.length || new Set(totaisEstabelecimentos.map(t=>cnpjGrupo(t.cnpj))).size!==membros.length) throw erroGrupo('GRUPO_TOTAIS_INVALIDOS','Informe totais de todos os estabelecimentos.');
  let interno=0,externo=0;
  for (const e of mapa.values()) {
    const t=totaisEstabelecimentos.find(t=>cnpjGrupo(t.cnpj)===e.cnpjCompleto);
    if (!t || cents(t.valorInterno)!==e.interno || cents(t.valorExterno)!==e.externo) throw erroGrupo('GRUPO_DISTRIBUICAO_DIVERGENTE','Distribuição diverge do estabelecimento.');
    interno+=e.interno; externo+=e.externo;
  }
  if (!totaisConsolidados || cents(totaisConsolidados.valorInterno)!==interno || cents(totaisConsolidados.valorExterno)!==externo) throw erroGrupo('GRUPO_CONSOLIDADO_DIVERGENTE','Distribuição diverge do consolidado.');
  return [...mapa.values()].map(e=>({cnpjCompleto:e.cnpjCompleto,...(e.linhas.size?{atividades:[...e.linhas.values()].map(l=>({idAtividade:l.idAtividade,valorAtividade:l.total/100,receitasAtividade:[...l.parcelas.values()].map(p=>({valor:p.total/100,...p.destino}))}))}:{})}));
}

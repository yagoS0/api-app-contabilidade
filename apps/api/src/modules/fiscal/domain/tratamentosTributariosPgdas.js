// Contrato TRANSDECLARACAO11 / Manual PGDAS-D §§6.5, 6.6 e 8.2.2.
// Fontes conferidas pelo coordenador em 12/12/2026. Não comprova benefício
// concedido nem homologa o despacho de 2027. Referências ficam no formulário.
const EXTERIOR = new Set([3, 6, 8, 28, 29, 30, 31, 32, 33, 38, 39, 43]);
const ICMS = new Set([1, 2, 4, 5, 34, 35, 36, 37]);
const IPI = new Set([4, 5, 40, 41, 42]);
const ISS = new Set([...Array.from({ length: 18 }, (_, i) => i + 10), 40, 41, 42]);
const RETIDO = new Set([12, 15, 18, 21, 24, 27, 42]);
const ISS_OUTRO_MUNICIPIO = new Set([10, 13, 16, 19, 22, 25, 40]);
const SEM_CPP = new Set([16, 17, 18, 22, 23, 24, 31, 33]);
const UF = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));
export const TRIBUTOS_PGDAS = Object.freeze({ 1001: 'IRPJ', 1002: 'CSLL', 1004: 'COFINS', 1005: 'PIS', 1006: 'CPP', 1007: 'ICMS', 1008: 'IPI', 1010: 'ISS' });
const falha = mensagem => { throw Object.assign(new Error(mensagem), { code: 'PGDAS_TRATAMENTO_INVALIDO', status: 400 }); };
const lista = (a, k) => {
  if (a[k] === undefined) return [];
  if (!Array.isArray(a[k]) || a[k].length > 16) falha(`Lista ${k} inválida.`);
  return a[k];
};
function objeto(v, campos) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !campos.includes(k))) falha('Campo não suportado no tratamento tributário.');
}
function dinheiro(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || !Number.isSafeInteger(Math.round(v * 100)) || Math.abs(v * 100 - Math.round(v * 100)) > 0.000001) falha('Valor tributário inválido; use centavos completos.');
  return v;
}
export function opcoesTratamentosPgdas(idAtividade, competencia = '2026-12') {
  if (!Number.isInteger(idAtividade) || idAtividade < 1 || idAtividade > 43) falha('Atividade PGDAS-D desconhecida.');
  const vigente = /^\d{4}-(0[1-9]|1[0-2])$/.test(competencia) && competencia >= '2018-01' && competencia <= '2026-12';
  const codigos = [1001, 1002, ...(!EXTERIOR.has(idAtividade) ? [1004, 1005] : []), ...(!SEM_CPP.has(idAtividade) ? [1006] : []), ...(ICMS.has(idAtividade) ? [1007] : []), ...(IPI.has(idAtividade) ? [1008] : []), ...(ISS.has(idAtividade) ? [1010] : [])];
  return { versao: 1, vigente, competencia, mercado: EXTERIOR.has(idAtividade) ? 'EXTERNO' : 'INTERNO', exigeQualificacao: [2, 5].includes(idAtividade),
    destino: { codigoOutroMunicipio: ISS_OUTRO_MUNICIPIO.has(idAtividade) ? 'OBRIGATORIO' : 'PROIBIDO', outraUf: 'OPCIONAL' },
    tributos: codigos.map(codigoTributo => ({ codigoTributo, nome: TRIBUTOS_PGDAS[codigoTributo],
      qualificacoes: !vigente ? [] : [3, ...([1007, 1008, 1010].includes(codigoTributo) ? [1] : []),
        ...(([2, 5].includes(idAtividade) && [1004, 1005, 1007].includes(codigoTributo)) || ([35, 37].includes(idAtividade) && codigoTributo === 1007) ? [8] : []),
        ...([2, 5].includes(idAtividade) && [1004, 1005].includes(codigoTributo) ? [9] : []),
        ...([2, 5].includes(idAtividade) && codigoTributo === 1007 ? [10] : []),
        ...(RETIDO.has(idAtividade) && codigoTributo === 1010 ? [11] : [])],
      identificadoresBeneficio: vigente && [1007, 1010].includes(codigoTributo) ? (codigoTributo === 1007 ? [1, 2] : [1]) : [],
      motivosSuspensao: vigente ? [1, 2, 3, 4, 5, 6] : [],
    })) };
}

// Retorna exclusivamente campos admitidos pelo transporte. Não altera o formulário.
export function validarTratamentosPgdas(a, { competencia = '2026-12', catalogo } = {}) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) falha('Atividade inválida.');
  const opcoes = opcoesTratamentosPgdas(a.idAtividade, competencia);
  if (catalogo && !catalogo.some(c => c.idAtividade === a.idAtividade)) falha('Atividade não vigente no catálogo da competência.');
  for (const campo of ['valorInterno', 'valorExterno']) {
    const valor = a[campo];
    const naoAplicavel = campo === (opcoes.mercado === 'INTERNO' ? 'valorExterno' : 'valorInterno');
    if (!Object.prototype.hasOwnProperty.call(a, campo) && naoAplicavel) continue;
    if (!['number', 'string'].includes(typeof valor) || (typeof valor === 'string' && !valor.trim())) falha('Informe valores de receita completos; ausência não significa zero.');
  }
  const interno = Number(Object.prototype.hasOwnProperty.call(a, 'valorInterno') ? a.valorInterno : 0);
  const externo = Number(Object.prototype.hasOwnProperty.call(a, 'valorExterno') ? a.valorExterno : 0);
  dinheiro(interno); dinheiro(externo);
  if ((opcoes.mercado === 'EXTERNO' && interno > 0) || (opcoes.mercado === 'INTERNO' && externo > 0)) falha('Receita incompatível com o mercado da atividade.');
  const usados = new Map(), saida = {};
  const usar = (codigo, campo) => {
    const t = opcoes.tributos.find(t => t.codigoTributo === codigo);
    const anterior = usados.get(codigo);
    // MSG_ISN_065: isenção e redução admitem bases distintas no mesmo tributo.
    if (!opcoes.vigente || !t || (anterior && !(anterior === 'isencoes' && campo === 'reducoes'))) falha('Tributo incompatível, repetido ou com tratamentos conflitantes nesta parcela.');
    usados.set(codigo, campo); return t;
  };
  for (const campo of ['qualificacoesTributarias', 'isencoes', 'reducoes', 'exigibilidadesSuspensas']) {
    const itens = lista(a, campo).map(v => {
      if (campo === 'qualificacoesTributarias') {
        objeto(v, ['codigoTributo', 'id']);
        const t = usar(v.codigoTributo, campo);
        if (!t.qualificacoes.includes(v.id)) falha('Qualificação não permitida para atividade e tributo.');
        return { codigoTributo: v.codigoTributo, id: v.id };
      }
      if (campo === 'isencoes' || campo === 'reducoes') {
        objeto(v, ['codTributo', 'valor', 'identificador', ...(campo === 'reducoes' ? ['percentualReducao'] : [])]);
        const t = usar(v.codTributo, campo);
        if (!t.identificadoresBeneficio.includes(v.identificador)) falha('Benefício não permitido para este tributo.');
        const valor = dinheiro(v.valor);
        if (valor > interno + externo) falha('Base do benefício supera a receita da parcela.');
        const beneficio = { codTributo: v.codTributo, valor, identificador: v.identificador };
        if (campo === 'reducoes') {
          const isencao = saida.isencoes?.find(i => i.codTributo === v.codTributo);
          if (isencao && (isencao.identificador !== v.identificador || Math.round(isencao.valor * 100) + Math.round(valor * 100) > Math.round((interno + externo) * 100))) falha('Isenção e redução exigem identificador compatível e bases distintas dentro da receita.');
          if (typeof v.percentualReducao !== 'number' || !Number.isFinite(v.percentualReducao) || v.percentualReducao <= 0 || v.percentualReducao > 100) falha('Percentual de redução inválido.');
          beneficio.percentualReducao = v.percentualReducao;
        }
        return beneficio;
      }
      objeto(v, ['codTributo', 'numeroProcesso', 'uf', 'vara', 'existeDeposito', 'motivo', 'codMunicipio']);
      const t = usar(v.codTributo, campo);
      const processo = String(v.numeroProcesso ?? '');
      if (!/^\d+$/.test(processo) || !Number.isSafeInteger(Number(processo)) || Number(processo) <= 0 || String(Number(processo)) !== processo) falha('Número de processo não representável sem perda no contrato numérico SERPRO.');
      if (!UF.has(v.uf) || typeof v.vara !== 'string' || !v.vara.trim() || typeof v.existeDeposito !== 'boolean' || !t.motivosSuspensao.includes(v.motivo)) falha('Dados da suspensão inválidos.');
      if (v.codMunicipio !== undefined && (typeof v.codMunicipio !== 'string' || !/^\d+$/.test(v.codMunicipio))) falha('Município da suspensão deve ser textual.');
      return { codTributo: v.codTributo, numeroProcesso: Number(processo), uf: v.uf, vara: v.vara, existeDeposito: v.existeDeposito, motivo: v.motivo, ...(v.codMunicipio !== undefined ? { codMunicipio: v.codMunicipio } : {}) };
    });
    if (itens.length) saida[campo] = itens.sort((x, y) => (x.codigoTributo ?? x.codTributo) - (y.codigoTributo ?? y.codTributo));
  }
  if (opcoes.exigeQualificacao && interno + externo > 0 && !saida.qualificacoesTributarias?.some(q => [8, 9, 10].includes(q.id))) falha('Atividade 2/5 exige qualificação de ST, monofásica ou antecipação aplicável.');
  for (const r of lista(a, 'referenciasTributarias')) {
    objeto(r, ['codigoTributo', 'tipo', 'referencia']);
    if (!usados.has(r.codigoTributo) || !['qualificacoesTributarias', 'isencoes', 'reducoes', 'exigibilidadesSuspensas'].includes(r.tipo) || !saida[r.tipo]?.some(t => (t.codigoTributo ?? t.codTributo) === r.codigoTributo) || typeof r.referencia !== 'string' || !r.referencia.trim() || r.referencia.length > 2000) falha('Referência local sem tratamento correspondente.');
  }
  if (a.codigoOutroMunicipio !== undefined) {
    if (opcoes.destino.codigoOutroMunicipio === 'PROIBIDO') falha('Atividade não admite ISS destinado a outro município.');
    if (typeof a.codigoOutroMunicipio !== 'string' || !/^\d+$/.test(a.codigoOutroMunicipio)) falha('Código municipal deve ser textual.');
    saida.codigoOutroMunicipio = a.codigoOutroMunicipio;
  }
  if (opcoes.destino.codigoOutroMunicipio === 'OBRIGATORIO' && a.codigoOutroMunicipio === undefined) falha('Informe o município de destino do ISS desta atividade.');
  if (a.outraUf !== undefined) {
    if (!UF.has(a.outraUf)) falha('UF de destino inválida.');
    saida.outraUf = a.outraUf;
  }
  return saida;
}

export function validarAtividadesTributariasPgdas(atividades, contexto) {
  if (!Array.isArray(atividades)) falha('Informe a lista de atividades.');
  for (const a of atividades) validarTratamentosPgdas(a, contexto);
  return atividades;
}

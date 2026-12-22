import { politicaCalculoSimples, calcularRbt12Proporcional } from './politicaCalculoSimples.js';
import { decisaoRbt12Vigente } from './decisaoComposicaoRbt12.js';
// Consulta de evidências; não produz entradas autorizadas para cálculo.
export function janelaRbt12(competencia, inicioAtividade = null) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia) || Number(competencia.slice(0, 4)) < 1901) {
    throw Object.assign(new Error('Competência inválida.'), { status: 400, code: 'COMPETENCIA_INVALIDA' });
  }
  return politicaCalculoSimples({ competencia, inicioAtividade }).competencias;
}
const centavos = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0
  && Number.isSafeInteger(Math.round(Number(v) * 100)) ? Math.round(Number(v) * 100) : null;
const par = r => {
  const interno = centavos(r?.valorInterno), externo = centavos(r?.valorExterno);
  return interno === null || externo === null ? null : { interno, externo };
};
const publico = p => p ? ({ valorInterno: p.interno / 100, valorExterno: p.externo / 100, total: (p.interno + p.externo) / 100 }) : null;

export function comporHistoricoRbt12({ competencia, fontes = [], notas = [], abertura = null, notasLimitadas = false,
  manual = null, portalClientId, manifestoFontes, decisoes = { atuais: [], historico: [] }, contextoTributario, limitado = false }) {
  const politica = politicaCalculoSimples({ competencia, inicioAtividade: abertura });
  const meses = politica.competencias.map(pa => {
    const candidatos = fontes.flatMap(f => (f.receitas || []).filter(r => r.pa === pa).map(r => ({ fonte: f, valores: par(r) })))
      .filter(c => c.valores && c.fonte.situacao === 'VIGENTE');
    candidatos.sort((a, b) => b.fonte.competencia.localeCompare(a.fonte.competencia) || a.fonte.id.localeCompare(b.fonte.id));
    let selecionado = candidatos[0];
    const vigenciaIncerta = fontes.filter(f => f.competencia === pa && f.situacao === 'INCONCLUSIVA');
    const valoresDivergentes = candidatos.some(c =>
        (c.valores.interno !== selecionado.valores.interno || c.valores.externo !== selecionado.valores.externo));
    const preenchida = manual?.serie?.find(m => m.pa === pa);
    const valoresManuais = preenchida ? { interno: preenchida.valorInternoCentavos, externo: preenchida.valorExternoCentavos } : null;
    const candidatosPublicos = candidatos.map(c => ({ fonteId: c.fonte.id, fonteCompetencia: c.fonte.competencia,
      numeroDeclaracao: c.fonte.numeroDeclaracao, ...publico(c.valores) }));
    const podeConferir = valoresDivergentes && !vigenciaIncerta.length && !limitado && !notasLimitadas
      && !fontes.some(f => f.erro) && !!contextoTributario?.inicioAtividade
      && contextoTributario?.regimeDoPeriodo === 'SIMPLES_NACIONAL' && contextoTributario?.opcao === 'COMPETENCIA';
    const decisao = decisoes.atuais.find(d => d.mesHistorico === pa);
    const vigente = decisaoRbt12Vigente(decisao, { portalClientId, competencia, manifesto: manifestoFontes,
      pa, candidatos: candidatosPublicos, bloqueada: !podeConferir });
    if (vigente) selecionado = candidatos.find(c => c.fonte.id === decisao.fonteId && c.fonte.competencia === decisao.fonteCompetencia);
    const motivos = [...(vigenciaIncerta.length ? ['VIGENCIA_INCONCLUSIVA'] : []), ...(valoresDivergentes && !vigente ? ['VALORES_DIVERGENTES'] : [])];
    if (valoresManuais && selecionado && (valoresManuais.interno !== selecionado.valores.interno || valoresManuais.externo !== selecionado.valores.externo)) motivos.push('MANUAL_DIVERGE_DOCUMENTO');
    const conflito = motivos.length > 0;
    const declarada = conflito ? null : publico(selecionado?.valores || valoresManuais);
    const origem = declarada ? selecionado ? 'EXTRATO_PGDAS' : 'MANUAL_APURACAO' : null;
    const documentos = notas.filter(n => n.pa === pa);
    const valoresNotas = documentos.map(n => centavos(n.total));
    const documental = !notasLimitadas && documentos.length && valoresNotas.every(v => v !== null)
      ? valoresNotas.reduce((s, v) => s + v, 0) / 100 : null;
    const anteriorAbertura = !!abertura && pa < abertura.slice(0, 7);
    return { pa, declarada, documental, origem, manual: preenchida ? { ...preenchida, revisao: manual.revisao, autorId: manual.autorId, registradoEm: manual.registradoEm } : null,
      quantidadeNotas: documentos.length, anteriorAbertura, motivos,
      candidatos: candidatosPublicos, podeConferir, decisao: decisao ? { ...decisao, situacao: vigente ? 'VIGENTE' : 'OBSOLETA' } : null,
      historicoDecisoes: decisoes.historico.filter(d => d.mesHistorico === pa),
      fontesInconclusivas: vigenciaIncerta.map(f => f.id).sort(),
      situacao: conflito ? 'CONFLITO' : declarada ? origem === 'MANUAL_APURACAO' ? 'MANUAL' : 'DECLARADA' : anteriorAbertura ? 'ANTERIOR_ABERTURA' : 'LACUNA',
      divergencia: declarada !== null && documental !== null && centavos(declarada.total) !== centavos(documental),
      fonteId: declarada && selecionado ? selecionado.fonte.id : null,
      fontes: candidatos.map(c => c.fonte.id),
    };
  });
  const completos = meses.filter(m => m.declarada !== null).length;
  return { competencia, meses, mesesDeclarados: completos, mesesExigidos: meses.length, politica,
    totalDeclarado: completos === meses.length ? meses.reduce((s, m) => s + centavos(m.declarada.total), 0) / 100 : null,
    coberturaCompleta: completos === meses.length, autorizaCalculo: false,
    limite: 'Consulta de evidências locais. Não altera a base do cálculo salvo, confirmações ou transmissão. Notas locais não comprovam cobertura completa; períodos anteriores à abertura não implicam dispensa fiscal.' };
}

// Entrada do consumidor fiscal: a mesma composição consultiva, sem promover
// notas parciais, simulações ou ausência a uma receita declarada.
export function prepararConsumoRbt12(composicao, { receitaAtual = null } = {}) {
  const impedimentos = [];
  const contexto = composicao.contextoTributario;
  if (!contexto?.inicioAtividade) impedimentos.push('ABERTURA_NAO_COMPROVADA');
  if (contexto?.regimeDoPeriodo !== 'SIMPLES_NACIONAL') impedimentos.push('REGIME_DO_PERIODO_NAO_COMPROVADO');
  if (contexto?.opcao !== 'COMPETENCIA') impedimentos.push('OPCAO_DO_PERIODO_NAO_SUPORTADA');
  if (composicao.limitado) impedimentos.push('LEITURA_LIMITADA');
  const politica = politicaCalculoSimples({ competencia: composicao.competencia, inicioAtividade: contexto?.inicioAtividade || null });
  const historico = composicao;
  if (politica.fase === 'PRIMEIRO_PERIODO') {
    const valores = par(receitaAtual);
    const provaValida = valores && receitaAtual.portalClientId === composicao.portalClientId && receitaAtual.competencia === composicao.competencia
      && ['FORMULARIO_ATUAL', 'COLETA_ADN_CONFERIDA'].includes(receitaAtual.origem)
      && /^[a-f0-9]{64}$/.test(receitaAtual.revisao || '') && /^[a-f0-9]{64}$/.test(receitaAtual.contextoHash || '');
    if (provaValida) composicao = { ...composicao, totalDeclarado: (valores.interno + valores.externo) / 100, coberturaCompleta: true,
      meses: [{ pa: composicao.competencia, declarada: publico(valores), motivos: [], fontesInconclusivas: [], fonteId: null }] };
    else {
      impedimentos.push('RECEITA_CORRENTE_NAO_COMPROVADA');
      composicao = { ...composicao, totalDeclarado: null, coberturaCompleta: false };
    }
  }
  if (JSON.stringify(composicao.meses.map(m => m.pa)) !== JSON.stringify(politica.competencias)) impedimentos.push('JANELA_INCOMPATIVEL_COM_CONTEXTO');
  for (const mes of composicao.meses) {
    for (const motivo of mes.motivos || []) impedimentos.push(`${mes.pa}:${motivo}`);
    if (!mes.anteriorAbertura && !mes.declarada && !(mes.motivos?.length)) impedimentos.push(`${mes.pa}:RECEITA_NAO_COMPROVADA`);
  }
  const detalhePorMes = composicao.meses.filter(m => m.declarada).map(m => ({ pa: m.pa,
    valorInterno: m.declarada.valorInterno, valorExterno: m.declarada.valorExterno }));
  const completo = composicao.coberturaCompleta && !composicao.limitado && !impedimentos.includes('JANELA_INCOMPATIVEL_COM_CONTEXTO');
  const mesesExistencia = composicao.meses.filter(m => !m.anteriorAbertura);
  return { rbt12: completo ? calcularRbt12Proporcional(centavos(composicao.totalDeclarado), politica) : null,
    receitaJanela: completo ? composicao.totalDeclarado : null, politica, detalhePorMes,
    coberturaCompleta: completo, elegivelCalculo: completo && impedimentos.length === 0,
    serieExistenciaCompleta: mesesExistencia.length > 0 && mesesExistencia.every(m => m.declarada !== null),
    origem: completo ? politica.fase === 'PRIMEIRO_PERIODO' ? 'RECEITA_CORRENTE_COMPROVADA' : composicao.meses.some(m => m.origem === 'MANUAL_APURACAO') ? 'COMPOSICAO_MANUAL' : 'EXTRATO_PGDAS' : 'HISTORICO_INCOMPLETO', impedimentos,
    evidencia: { versao: 2, politica, portalClientId: composicao.portalClientId, competencia: composicao.competencia,
      contextoTributario: contexto || null,
      ...(politica.fase === 'PRIMEIRO_PERIODO' ? { receitaAtual: completo ? receitaAtual : null, historicoDeclarado: historico.meses } : {}),
      meses: composicao.meses.map(m => ({ pa: m.pa, declarada: m.declarada, fonteId: m.fonteId, motivos: m.motivos,
        ...(m.manual ? { origem: m.origem, manual: m.manual } : {}),
        ...(m.decisao ? { decisao: m.decisao, manifesto: composicao.manifesto } : {}),
        fontesInconclusivas: m.fontesInconclusivas })),
      fontes: composicao.fontes.filter(f => composicao.meses.some(m => m.fonteId === f.id || m.fontesInconclusivas?.includes(f.id)))
        .map(f => ({ id: f.id, competencia: f.competencia, numeroDeclaracao: f.numeroDeclaracao, situacao: f.situacao }))
        .sort((a, b) => a.competencia.localeCompare(b.competencia) || a.id.localeCompare(b.id)),
    } };
}

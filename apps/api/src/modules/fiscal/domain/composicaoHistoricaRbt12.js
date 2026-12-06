// Consulta de evidências; não produz entradas autorizadas para cálculo.
export function janelaRbt12(competencia) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia) || Number(competencia.slice(0, 4)) < 1901) {
    throw Object.assign(new Error('Competência inválida.'), { status: 400, code: 'COMPETENCIA_INVALIDA' });
  }
  const [ano, mes] = competencia.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(ano, mes - 13 + i, 1));
    return d.toISOString().slice(0, 7);
  });
}
const centavos = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0
  && Number.isSafeInteger(Math.round(Number(v) * 100)) ? Math.round(Number(v) * 100) : null;
const par = r => {
  const interno = centavos(r?.valorInterno), externo = centavos(r?.valorExterno);
  return interno === null || externo === null ? null : { interno, externo };
};
const publico = p => p ? ({ valorInterno: p.interno / 100, valorExterno: p.externo / 100, total: (p.interno + p.externo) / 100 }) : null;

export function comporHistoricoRbt12({ competencia, fontes = [], notas = [], abertura = null, notasLimitadas = false }) {
  const meses = janelaRbt12(competencia).map(pa => {
    const candidatos = fontes.flatMap(f => (f.receitas || []).filter(r => r.pa === pa).map(r => ({ fonte: f, valores: par(r) })))
      .filter(c => c.valores && c.fonte.situacao === 'VIGENTE');
    candidatos.sort((a, b) => b.fonte.competencia.localeCompare(a.fonte.competencia));
    const selecionado = candidatos[0];
    const conflito = fontes.some(f => f.competencia === pa && f.situacao === 'INCONCLUSIVA') ||
      candidatos.some(c =>
        (c.valores.interno !== selecionado.valores.interno || c.valores.externo !== selecionado.valores.externo));
    const declarada = conflito ? null : publico(selecionado?.valores);
    const documentos = notas.filter(n => n.pa === pa);
    const valoresNotas = documentos.map(n => centavos(n.total));
    const documental = !notasLimitadas && documentos.length && valoresNotas.every(v => v !== null)
      ? valoresNotas.reduce((s, v) => s + v, 0) / 100 : null;
    const anteriorAbertura = !!abertura && pa < abertura.slice(0, 7);
    return { pa, declarada, documental, quantidadeNotas: documentos.length, anteriorAbertura,
      situacao: conflito ? 'CONFLITO' : declarada ? 'DECLARADA' : anteriorAbertura ? 'ANTERIOR_ABERTURA' : 'LACUNA',
      divergencia: declarada !== null && documental !== null && centavos(declarada.total) !== centavos(documental),
      fonteId: declarada ? selecionado.fonte.id : null,
      fontes: candidatos.map(c => c.fonte.id),
    };
  });
  const completos = meses.filter(m => m.declarada !== null).length;
  return { competencia, meses, mesesDeclarados: completos,
    totalDeclarado: completos === 12 ? meses.reduce((s, m) => s + centavos(m.declarada.total), 0) / 100 : null,
    coberturaCompleta: completos === 12, autorizaCalculo: false,
    limite: 'Consulta de evidências locais. Não altera a base do cálculo salvo, confirmações ou transmissão. Notas locais não comprovam cobertura completa; períodos anteriores à abertura não implicam dispensa fiscal.' };
}

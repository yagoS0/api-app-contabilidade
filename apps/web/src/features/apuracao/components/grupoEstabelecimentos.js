export const cnpjGrupo = value => String(value || '').replace(/\D/g, '');
export function selecaoGrupoPendente(composicao, matriz, ids) {
  const confirmados = composicao?.estabelecimentos?.map(e => e.portalClientId) || [];
  return !composicao || matriz !== composicao.matrizPortalClientId || ids.length !== confirmados.length || ids.some(id => !confirmados.includes(id));
}
export function centavosGrupo(value) {
  if (value == null || !/^\d+(\.\d{1,2})?$/.test(String(value).trim())) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}
export function conferirGrupo(grupo, composicao, portalClientId, competencia) {
  if (!grupo?.exigeConfirmacao && !composicao) return '';
  if (!composicao || composicao.competencia !== competencia || composicao.manifesto !== grupo?.manifesto
    || composicao.revisao !== grupo?.revisao) return 'Confirme os estabelecimentos vigentes nesta competência. O cadastro ou a composição pode ter mudado.';
  if (!composicao.estabelecimentos?.length || !composicao.estabelecimentos.every(e => grupo.opcoes?.some(o => o.portalClientId === e.portalClientId && o.companyId === e.companyId && o.cnpj === e.cnpj))) return 'Composição não autorizada. Revalide o acesso aos estabelecimentos.';
  if (grupo.composicao && selecaoGrupoPendente(grupo.composicao, composicao.matrizPortalClientId, composicao.estabelecimentos.map(e => e.portalClientId))) return 'A composição confirmada mudou. Revalide os estabelecimentos antes de continuar.';
  if (composicao.matrizPortalClientId !== portalClientId) return 'Abra a apuração da matriz confirmada para calcular e fechar este grupo.';
  return '';
}
export function conferirDistribuicao(composicao, totais, receitas, atividades) {
  if (!composicao) return '';
  const membros = composicao.estabelecimentos || [];
  if (atividades.some(a => !membros.some(e => e.cnpj === cnpjGrupo(a.cnpjEstabelecimento)))) return 'Identifique um estabelecimento confirmado para cada atividade.';
  for (const [campo, mercado] of [['valorInterno', 'interno'], ['valorExterno', 'externo']]) {
    let soma = 0;
    for (const e of membros) {
      const total = centavosGrupo(totais.find(t => t.cnpj === e.cnpj)?.[campo]);
      const valores = atividades.filter(a => cnpjGrupo(a.cnpjEstabelecimento) === e.cnpj).map(a => centavosGrupo(a[campo]));
      if (total === null || valores.some(v => v === null)) return `Informe os valores do mercado ${mercado} de ${e.cnpj}; vazio não é zero.`;
      const distribuido = valores.reduce((s, v) => s + v, 0);
      if (!Number.isSafeInteger(distribuido) || total !== distribuido) return `Diferença no mercado ${mercado} de ${e.cnpj}: ${total - distribuido} centavos. Confira as atividades.`;
      soma += total;
    }
    if (!Number.isSafeInteger(soma) || soma !== centavosGrupo(receitas[mercado])) return `O mercado ${mercado} dos estabelecimentos diverge do faturamento consolidado.`;
  }
  return '';
}
export function sugerirPorEstabelecimento(atividades, totais, catalogo) {
  const linhas = atividades.map(a => ({ ...a, mercado: catalogo.find(o => String(o.idAtividade) === String(a.idAtividade))?.mercado || a.mercado }));
  if (linhas.some(a => !totais.some(t => t.cnpj === cnpjGrupo(a.cnpjEstabelecimento)) || !['INTERNO', 'EXTERNO'].includes(a.mercado))) throw Error('Confira o estabelecimento e o mercado de cada atividade.');
  for (const t of totais) for (const [mercado, campo] of [['INTERNO', 'valorInterno'], ['EXTERNO', 'valorExterno']]) {
    const total = centavosGrupo(t[campo]);
    const grupo = linhas.filter(a => cnpjGrupo(a.cnpjEstabelecimento) === t.cnpj && a.mercado === mercado);
    if (total === null || (!grupo.length && total > 0)) throw Error(`Confira as atividades e o total de ${t.cnpj} no mercado ${mercado}.`);
    grupo.forEach((a, i) => { a.valorInterno = 0; a.valorExterno = 0; a[campo] = (Math.floor(total / grupo.length) + (i < total % grupo.length ? 1 : 0)) / 100; });
  }
  return linhas;
}

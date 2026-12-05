const conflito = () => Object.assign(new Error('O cadastro ou o histórico mudou. Reabra a empresa antes de salvar.'), { code: 'COMPANY_CADASTRO_CONFLITO', status: 409 });
const data = value => value ? new Date(value).toISOString() : null;
const campos = ['regime', 'vigenciaInicio', 'vigenciaFim', 'impostos', 'desoneracao', 'observacao', 'apuracaoIbsCbs', 'comprovanteOpcaoIbsCbs'];
function conteudo(row) {
  return campos.map(key => key.startsWith('vigencia') ? data(row[key])
    : key === 'impostos' ? [...new Set(row[key] || [])].sort()
      : key === 'desoneracao' ? row[key] === true : row[key] || null);
}
const igual = (a, b) => JSON.stringify(conteudo(a)) === JSON.stringify(conteudo(b));

// Entradas já normalizadas. Legado sem identidade só pode conservar um conjunto
// inequivocamente igual; não inferimos exclusão/edição de uma linha histórica.
export function planejarAtualizacaoRegimeHistorico({ atuais, propostos, revisaoConferida = false }) {
  if (propostos == null) return { criar: [], atualizar: [], excluir: [] };
  const usados = new Set(), criar = [], atualizar = [];
  for (const row of propostos) {
    const candidatos = row.id ? atuais.filter(a => a.id === row.id) : atuais.filter(a => !usados.has(a.id) && igual(a, row));
    if (candidatos.length > 1 || row.id && candidatos.length !== 1) throw conflito();
    const anterior = candidatos[0];
    if (!anterior) {
      if (atuais.length && !revisaoConferida) throw conflito();
      criar.push(Object.fromEntries(campos.map(k => [k, row[k]])));
      continue;
    }
    if (usados.has(anterior.id)) throw conflito();
    usados.add(anterior.id);
    if (!igual(anterior, row)) {
      if (!revisaoConferida || !row.updatedAt || data(row.updatedAt) !== data(anterior.updatedAt)) throw conflito();
      atualizar.push({ id: anterior.id, updatedAt: anterior.updatedAt, data: Object.fromEntries(campos.map(k => [k, row[k]])) });
    }
  }
  const excluir = atuais.filter(a => !usados.has(a.id));
  if (excluir.length && !revisaoConferida) throw conflito();
  return { criar, atualizar, excluir };
}

export function conferirRevisaoCadastro(atual, { expectedCompanyId, expectedCompanyUpdatedAt }) {
  if (expectedCompanyId === undefined && expectedCompanyUpdatedAt === undefined) return false;
  if (!atual || expectedCompanyId !== atual.id || !expectedCompanyUpdatedAt || data(expectedCompanyUpdatedAt) !== data(atual.updatedAt)) throw conflito();
  return true;
}

// Validação de formulário baseada nas capacidades retornadas pelo domínio fiscal.
export const CAMPOS_TRATAMENTO = ['qualificacoesTributarias', 'isencoes', 'reducoes', 'exigibilidadesSuspensas'];
export const QUALIFICACOES = { 1: 'Imunidade', 3: 'Lançamento de ofício', 8: 'Substituição tributária', 9: 'Monofásica', 10: 'Antecipação com encerramento', 11: 'Retenção de ISS' };
export const MOTIVOS_SUSPENSAO = { 1: 'Liminar em mandado de segurança', 2: 'Depósito judicial', 3: 'Antecipação de tutela', 4: 'Liminar em medida cautelar', 5: 'Depósito administrativo', 6: 'Outros' };
export const UFS = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
export const possuiTratamentos = a => CAMPOS_TRATAMENTO.some(k => a?.[k]?.length) || a?.referenciasTributarias?.length || a?.codigoOutroMunicipio !== undefined || a?.outraUf !== undefined;
const centavos = v => v !== '' && v != null && /^\d+(\.\d{1,2})?$/.test(String(v)) && Number.isSafeInteger(Math.round(Number(v) * 100)) ? Math.round(Number(v) * 100) : null;

export function validarTratamentosFormulario(a, opcoes, competencia) {
  if (!opcoes || opcoes.competencia !== competencia || !opcoes.vigente) return 'Catálogo de tratamentos indisponível para esta competência.';
  const interno = centavos(a.valorInterno), externo = centavos(a.valorExterno);
  if (interno === null || externo === null) return 'Informe a receita da parcela; vazio não é zero.';
  if ((opcoes.mercado === 'INTERNO' && externo > 0) || (opcoes.mercado === 'EXTERNO' && interno > 0)) return 'Receita incompatível com o mercado da atividade.';
  const usados = new Map();
  for (const campo of CAMPOS_TRATAMENTO) {
    if (a[campo] !== undefined && (!Array.isArray(a[campo]) || a[campo].length > 16)) return 'Lista de tratamentos inválida.';
    for (const item of a[campo] || []) {
      const codigo = item.codigoTributo ?? item.codTributo;
      const tributo = opcoes.tributos?.find(t => t.codigoTributo === codigo);
      const anterior = usados.get(codigo);
      if (!tributo || (anterior && !(anterior === 'isencoes' && campo === 'reducoes'))) return 'Tratamentos incompatíveis ou repetidos no mesmo tributo e parcela.';
      usados.set(codigo, campo);
      if (campo === 'qualificacoesTributarias' && !tributo.qualificacoes.includes(item.id)) return 'Qualificação não permitida para este tributo.';
      if (campo === 'isencoes' || campo === 'reducoes') {
        const base = centavos(item.valor);
        if (!tributo.identificadoresBeneficio.includes(item.identificador) || base === null || base > interno + externo) return 'Confira o identificador e a base do benefício nesta parcela.';
        if (campo === 'reducoes') {
          if (item.percentualReducao === '' || item.percentualReducao == null || !Number.isFinite(Number(item.percentualReducao)) || Number(item.percentualReducao) <= 0 || Number(item.percentualReducao) > 100) return 'Informe o percentual de redução entre 0 e 100, maior que zero.';
          const isencao = a.isencoes?.find(i => i.codTributo === codigo);
          if (isencao && (isencao.identificador !== item.identificador || centavos(isencao.valor) + base > interno + externo)) return 'Isenção e redução exigem o mesmo identificador e bases distintas dentro da receita.';
        }
      }
      if (campo === 'exigibilidadesSuspensas') {
        const processo = String(item.numeroProcesso ?? '');
        if (!/^\d+$/.test(processo) || !Number.isSafeInteger(Number(processo)) || Number(processo) <= 0 || String(Number(processo)) !== processo) return 'Número de processo não representável sem perda no contrato numérico SERPRO.';
        if (!UFS.includes(item.uf) || typeof item.vara !== 'string' || !item.vara.trim() || typeof item.existeDeposito !== 'boolean' || !tributo.motivosSuspensao.includes(item.motivo)) return 'Complete UF, vara, depósito e motivo da suspensão.';
        if (item.codMunicipio !== undefined && !/^\d+$/.test(item.codMunicipio)) return 'Informe o código municipal textual da suspensão.';
      }
    }
  }
  if (opcoes.exigeQualificacao && interno + externo > 0 && !a.qualificacoesTributarias?.some(q => [8, 9, 10].includes(q.id))) return 'Esta atividade exige qualificação de ST, monofásica ou antecipação aplicável.';
  if (opcoes.destino?.codigoOutroMunicipio === 'OBRIGATORIO' && !/^\d+$/.test(a.codigoOutroMunicipio ?? '')) return 'Informe o município de destino do ISS.';
  if (a.codigoOutroMunicipio !== undefined && (opcoes.destino?.codigoOutroMunicipio === 'PROIBIDO' || typeof a.codigoOutroMunicipio !== 'string' || !/^\d+$/.test(a.codigoOutroMunicipio))) return 'Município de destino incompatível com a atividade.';
  if (a.outraUf !== undefined && !UFS.includes(a.outraUf)) return 'UF de destino inválida.';
  if (a.referenciasTributarias !== undefined && (!Array.isArray(a.referenciasTributarias) || a.referenciasTributarias.length > 16)) return 'Referências locais inválidas.';
  for (const r of a.referenciasTributarias || []) if (!CAMPOS_TRATAMENTO.includes(r.tipo) || !a[r.tipo]?.some(t => (t.codigoTributo ?? t.codTributo) === r.codigoTributo) || typeof r.referencia !== 'string' || !r.referencia.trim() || r.referencia.length > 2000) return 'Referência local precisa de texto e tratamento correspondente.';
  return '';
}

// Não enviar metadados de capacidades ou controles da interface. Referências são
// parte do formulário local; a API fiscal é responsável por omiti-las do SERPRO.
export function atividadeParaFormulario(a) {
  const campos = ['idAtividade', 'descricao', 'anexoImplicito', 'mercado', 'sujeitoFatorR', 'tipoReceita', 'valorInterno', 'valorExterno', 'cnpjEstabelecimento', 'uf', 'codigoMunicipio', 'codigoOutroMunicipio', 'outraUf'];
  const out = Object.fromEntries(campos.filter(k => a[k] !== undefined).map(k => [k, a[k]]));
  for (const campo of CAMPOS_TRATAMENTO) if (a[campo]?.length) out[campo] = a[campo].map(i => {
    if (campo === 'qualificacoesTributarias') return { codigoTributo: i.codigoTributo, id: i.id };
    if (campo === 'exigibilidadesSuspensas') return { codTributo: i.codTributo, numeroProcesso: i.numeroProcesso, uf: i.uf, vara: i.vara, existeDeposito: i.existeDeposito, motivo: i.motivo, ...(i.codMunicipio !== undefined ? { codMunicipio: i.codMunicipio } : {}) };
    return { codTributo: i.codTributo, identificador: i.identificador, valor: Number(i.valor), ...(campo === 'reducoes' ? { percentualReducao: Number(i.percentualReducao) } : {}) };
  });
  if (a.referenciasTributarias?.length) out.referenciasTributarias = a.referenciasTributarias.map(({ codigoTributo, tipo, referencia }) => ({ codigoTributo, tipo, referencia }));
  return out;
}

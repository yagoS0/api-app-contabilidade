export const chaveManualRbt12 = ({ portalClientId, competencia }) => `rbt12_manual:v1:${portalClientId}:${competencia}`;
export const erroManualRbt12 = (code, message, status = 422) => Object.assign(new Error(message), { code, status });

// Valores do contrato são centavos inteiros; ausência nunca é convertida em zero.
export function validarComposicaoManualRbt12(composicao, serie) {
  if (!composicao.abertura || !composicao.contextoTributario?.empresaId || composicao.limitado)
    throw erroManualRbt12('RBT12_CONTEXTO_PENDENTE', 'Confira a abertura e as fontes da empresa antes de preencher o RBT12.');
  if (composicao.politica?.fase === 'PRIMEIRO_PERIODO')
    throw erroManualRbt12('RBT12_RECEITA_CORRENTE', 'No primeiro período, informe a receita nas atividades da competência.');
  if (!Array.isArray(serie) || serie.length > composicao.meses.length)
    throw erroManualRbt12('RBT12_SERIE_INVALIDA', 'Informe os meses da janela vigente.');
  const mapa = new Map();
  let total = 0;
  for (const item of serie) {
    const mes = composicao.meses.find(m => m.pa === item?.pa);
    if (!mes || mes.anteriorAbertura || mapa.has(item.pa)
      || !Number.isSafeInteger(item.valorInternoCentavos) || item.valorInternoCentavos < 0
      || !Number.isSafeInteger(item.valorExternoCentavos) || item.valorExternoCentavos < 0)
      throw erroManualRbt12('RBT12_SERIE_INVALIDA', 'Confira meses e valores em centavos, sem duplicatas ou negativos.');
    if (mes.motivos?.some(m => m !== 'MANUAL_DIVERGE_DOCUMENTO') || (mes.declarada && mes.origem !== 'MANUAL_APURACAO'))
      throw erroManualRbt12('RBT12_EVIDENCIA_PRESERVADA', 'O preenchimento manual não substitui receita documental. Confira as fontes deste mês.', 409);
    total += item.valorInternoCentavos + item.valorExternoCentavos;
    if (!Number.isSafeInteger(total)) throw erroManualRbt12('RBT12_TOTAL_EXCEDIDO', 'O total excede o limite monetário seguro.');
    mapa.set(item.pa, { pa: item.pa, valorInternoCentavos: item.valorInternoCentavos, valorExternoCentavos: item.valorExternoCentavos });
  }
  return [...mapa.values()].sort((a, b) => a.pa.localeCompare(b.pa));
}

export function manualRbt12DoEscopo(registro, { portalClientId, competencia, companyId }) {
  if (!registro) return null;
  if (registro.portalClientId !== portalClientId || registro.competencia !== competencia || registro.companyId !== companyId
    || registro.origem !== 'MANUAL_APURACAO' || !Number.isSafeInteger(registro.revisao) || registro.revisao < 1
    || !registro.autorId || !registro.registradoEm || !Array.isArray(registro.serie)
    || registro.serie.some(m => !/^\d{4}-(0[1-9]|1[0-2])$/.test(m.pa) || !Number.isSafeInteger(m.valorInternoCentavos)
      || m.valorInternoCentavos < 0 || !Number.isSafeInteger(m.valorExternoCentavos) || m.valorExternoCentavos < 0)
    || new Set(registro.serie.map(m => m.pa)).size !== registro.serie.length)
    throw erroManualRbt12('RBT12_IDENTIDADE_MANUAL_INVALIDA', 'A composição manual não corresponde ao contexto atual. Confira o histórico.', 409);
  return registro;
}

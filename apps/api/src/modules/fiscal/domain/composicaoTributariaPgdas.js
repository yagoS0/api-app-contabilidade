// Projeção do parser existente: valores apurados não são valores pagos.
export function composicaoTributariaPgdas(leitura, fonte) {
  const valido = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n*100));
  if (!leitura?.somaConfere || !leitura.reparticao || !valido(leitura.total)
    || Object.values(leitura.reparticao).some(v=>!valido(v))) return null;
  const cpp = leitura.reparticao['INSS/CPP'];
  if (!valido(cpp)) return null;
  return { fonteId: fonte.id, competencia: fonte.competencia, numeroDeclaracao: fonte.numeroDeclaracao,
    totalApuradoCentavos: Math.round(leitura.total*100), cppApuradaCentavos: Math.round(cpp*100),
    cppPagaCentavos: null, situacao: 'APURADO', ordemVerificada: false,
    motivo: 'Repartição declarada requer conferência da ordem e conciliação com recolhimento identificado.' };
}

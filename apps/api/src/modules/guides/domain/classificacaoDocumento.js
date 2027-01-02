export const STATUS_GUIA_CANCELADA = 'CANCELLED';
export const guiaCancelada = guia => guia?.status === STATUS_GUIA_CANCELADA || Boolean(guia?.extracted?.cancelamentoGuia);
export function exigirGuiaAtiva(guia) {
  if (guiaCancelada(guia)) throw Object.assign(new Error('Guia cancelada definitivamente. Realize uma nova recuperação ou importação.'), {code:'GUIA_CANCELADA',status:409});
}
export const STATUS_DOCUMENTO = 'DOCUMENTO_NAO_ARRECADATORIO';
export const PREFIXO_DOCUMENTO = 'guia-documento:';
export const documentoNaoArrecadatorio = guia => guia?.status === STATUS_DOCUMENTO || Boolean(guia?.extracted?.documentoNaoArrecadatorio);
export function exigirGuiaArrecadatoria(guia) {
  exigirGuiaAtiva(guia);
  if (documentoNaoArrecadatorio(guia)) throw Object.assign(new Error('Documento reclassificado. Consulte Documentos da empresa; ações tributárias estão bloqueadas.'), { code: STATUS_DOCUMENTO, status: 409 });
}

// Somente projeção de leitura histórica; nunca usar para reservar ou enviar.
export function guiaParaLeituraHistorica(guia) {
  if (!guiaCancelada(guia)) return guia;
  const prova = guia.extracted?.cancelamentoGuia;
  if (!prova?.autorId || !prova.canceladaEm || prova.statusOriginal !== 'PROCESSED'
    || !/^[a-f0-9]{64}$/.test(prova.hashOriginal || ''))
    throw Object.assign(new Error('Identidade histórica não comprovada.'), {code:'GUIA_HISTORICO_INCOMPLETO',status:409});
  return {...guia,status:prova.statusOriginal,hash:prova.hashOriginal,sourceFileId:prova.sourceFileIdOriginal,
    extracted:{...guia.extracted,cancelamentoGuia:undefined}};
}
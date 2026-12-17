// Disponibilidade projetada pelo servidor; não substitui autorização de envio.
export function rotuloEnvioDas(envio) {
  return { ENVIAR: 'Enviar', RETIFICACAO_PENDENTE: 'Retificação pendente', ATUALIZAR_DAS: 'Atualizar DAS' }[envio?.estado] || null;
}
export function pendenciaEnvioDas(guia) {
  const envio = guia?.envioDas;
  return envio && envio.estado !== 'ENVIAR' ? rotuloEnvioDas(envio) || 'Atualizar DAS' : null;
}
export async function conferirDasSalvo(api, companyId, guia) {
  const guideId = guia?.guideId || guia?.id;
  if (!guideId) throw new Error('Guia salva sem identificação para conferência. Atualize a lista.');
  if (!guia?.hash || !guia?.updatedAt) throw new Error('Revisão do DAS indisponível. Atualize a lista antes de conferir.');
  const resposta = await api.conferirDas(guideId, { revisao: guia.updatedAt, hash: guia.hash, confirmado: true });
  if (resposta?.ok !== true || resposta.guiaId !== guideId) throw new Error('Conferência do DAS não confirmada. Atualize a lista.');
  return resposta;
}

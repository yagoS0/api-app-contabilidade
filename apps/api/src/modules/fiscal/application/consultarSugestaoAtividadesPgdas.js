import { atividadesDoExtratoPgdas } from '../domain/atividadesDoExtratoPgdas.js';

const mensagens = {
  DECLARACAO_ANTERIOR_AUSENTE: 'Nenhuma declaração anterior armazenada para sugerir atividades.',
  REVISAO_DOCUMENTAL_INCONCLUSIVA: 'Confira a versão vigente da declaração anterior.',
  CONTEXTO_NAO_COMPROVADO: 'Confira o regime e a opção de apuração dos dois períodos antes de usar as atividades.',
  SEGREGACAO_NAO_IDENTIFICADA: 'A descrição não identifica uma segregação única. Confira a atividade no documento.',
  ATIVIDADES_NAO_IDENTIFICADAS: 'O documento não apresenta atividades em formato reconhecido.',
  FONTE_ALTERADA: 'A declaração ou o contexto mudou. Reabra a preparação.',
};
export async function consultarSugestaoAtividadesPgdas(entrada, { lerFontes, lerDocumento }) {
  const base = { portalClientId: entrada.portalClientId, competencia: entrada.competencia,
    origem: 'DECLARACAO_ANTERIOR', confirmada: false, atividades: [], fonte: null };
  const pendente = motivo => ({ ...base, situacao: 'PENDENTE', motivo,
    mensagem: mensagens[motivo] || 'Não foi possível conferir a declaração anterior armazenada.' });
  if (!entrada.portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(entrada.competencia || '')) return pendente('CONTEXTO_INVALIDO');
  try {
    const leitura = await lerFontes(entrada);
    if (!leitura?.fonte || leitura.motivo) return pendente(leitura?.motivo || 'DECLARACAO_ANTERIOR_AUSENTE');
    const { fonte } = leitura;
    if (fonte.portalClientId !== entrada.portalClientId || fonte.competencia >= entrada.competencia) return pendente('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
    const documento = await lerDocumento(fonte);
    if (documento.erro) return pendente(documento.erro);
    const atividades = atividadesDoExtratoPgdas(documento.rawText, leitura.catalogo);
    // Releitura após I/O: uma substituição ou mudança cadastral não promove a foto antiga.
    const atual = await lerFontes(entrada);
    if (!leitura.revisao || atual?.revisao !== leitura.revisao || atual.motivo) return pendente('FONTE_ALTERADA');
    base.fonte = { competencia: fonte.competencia, numeroDeclaracao: fonte.numeroDeclaracao, revisao: fonte.id };
    if (!atividades.length) return pendente('ATIVIDADES_NAO_IDENTIFICADAS');
    const motivo = !leitura.contextoCompativel ? 'CONTEXTO_NAO_COMPROVADO'
      : atividades.some(a => !a.executavel) ? 'SEGREGACAO_NAO_IDENTIFICADA' : null;
    return { ...base, situacao: 'SUGESTAO', motivo,
      mensagem: mensagens[motivo] || 'Confira atividades, mercados e retenções desta competência. Valores anteriores não foram copiados.',
      atividades: atividades.map(a => ({ ...a, executavel: a.executavel && leitura.contextoCompativel,
        motivo: !leitura.contextoCompativel ? 'CONTEXTO_NAO_COMPROVADO' : a.motivo })) };
  } catch {
    return pendente('LEITURA_INDISPONIVEL');
  }
}

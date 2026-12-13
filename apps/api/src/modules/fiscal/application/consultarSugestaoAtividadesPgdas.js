import { atividadesDoExtratoPgdas } from '../domain/atividadesDoExtratoPgdas.js';
import { validarTratamentosPgdas } from '../domain/tratamentosTributariosPgdas.js';

function sugerirFormulario(formulario, leitura, competencia) {
  if (!leitura.contextoCompativel || !Array.isArray(formulario?.atividades) || !formulario.atividades.length) return null;
  try {
    return formulario.atividades.map(a => {
      validarTratamentosPgdas(a, { competencia, catalogo: leitura.catalogo });
      const cadastro = leitura.catalogo.find(c => c.idAtividade === a.idAtividade);
      const requerValores = Boolean(a.isencoes?.length || a.reducoes?.length);
      return { idAtividade: a.idAtividade, descricao: cadastro.descricao, mercado: cadastro.mercado,
        sujeitoFatorR: cadastro.sujeitoFatorR, anexoImplicito: cadastro.anexoImplicito,
        valorInterno: null, valorExterno: null, executavel: !requerValores, requerRevisao: true,
        motivo: requerValores ? 'BENEFICIO_EXIGE_NOVOS_VALORES' : null,
        ...(a.qualificacoesTributarias ? { qualificacoesTributarias: structuredClone(a.qualificacoesTributarias) } : {}),
        ...(a.isencoes ? { isencoes: a.isencoes.map(({ codTributo, identificador }) => ({ codTributo, identificador, valor: null })) } : {}),
        ...(a.reducoes ? { reducoes: a.reducoes.map(({ codTributo, identificador }) => ({ codTributo, identificador, valor: null, percentualReducao: null })) } : {}),
        ...(a.exigibilidadesSuspensas ? { exigibilidadesSuspensas: structuredClone(a.exigibilidadesSuspensas) } : {}),
        ...(a.referenciasTributarias ? { referenciasTributarias: structuredClone(a.referenciasTributarias) } : {}),
        ...(a.codigoOutroMunicipio !== undefined ? { codigoOutroMunicipio: a.codigoOutroMunicipio } : {}),
        ...(a.outraUf !== undefined ? { outraUf: a.outraUf } : {}),
      };
    });
  } catch { return null; }
}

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
    let atividades = sugerirFormulario(leitura.formularioTransmitido, leitura, entrada.competencia);
    const origemFormulario = Boolean(atividades);
    if (!atividades) {
      const documento = await lerDocumento(fonte);
      if (documento.erro) return pendente(documento.erro);
      atividades = atividadesDoExtratoPgdas(documento.rawText, leitura.catalogo);
    }
    // Releitura após I/O: uma substituição ou mudança cadastral não promove a foto antiga.
    const atual = await lerFontes(entrada);
    if (!leitura.revisao || atual?.revisao !== leitura.revisao || atual.motivo) return pendente('FONTE_ALTERADA');
    base.fonte = { competencia: fonte.competencia, numeroDeclaracao: fonte.numeroDeclaracao, revisao: fonte.id };
    if (!atividades.length) return pendente('ATIVIDADES_NAO_IDENTIFICADAS');
    const motivo = !leitura.contextoCompativel ? 'CONTEXTO_NAO_COMPROVADO'
      : atividades.some(a => !a.executavel) ? 'SEGREGACAO_NAO_IDENTIFICADA' : null;
    return { ...base, origem: origemFormulario ? 'FORMULARIO_TRANSMITIDO' : base.origem, situacao: 'SUGESTAO', motivo,
      mensagem: mensagens[motivo] || 'Confira atividades, mercados e retenções desta competência. Valores anteriores não foram copiados.',
      atividades: atividades.map(a => ({ ...a, executavel: a.executavel && leitura.contextoCompativel,
        motivo: !leitura.contextoCompativel ? 'CONTEXTO_NAO_COMPROVADO' : a.motivo })) };
  } catch {
    return pendente('LEITURA_INDISPONIVEL');
  }
}

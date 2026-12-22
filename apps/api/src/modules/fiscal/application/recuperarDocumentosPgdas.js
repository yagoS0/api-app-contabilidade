import { compararVersoesPgdas, identificarDeclaracaoNoIndice, projetarEstadoDocumentalPgdas } from '../domain/evidenciaDocumentalPgdas.js';

function validarEntrada({ portalClientId, competencia }) {
  if (!portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia || '')) throw Object.assign(new Error('Informe a empresa e competência para a consulta documental.'), { code: 'PGDAS_CONSULTA_NAO_CONFIRMADA', status: 400 });
}
export async function consultarDocumentosPgdas(entrada, { autorizar, ler }) {
  validarEntrada(entrada);
  await autorizar();
  return projetarEstadoDocumentalPgdas(await ler(entrada));
}

// Só capacidades documentais: sem cálculo, transmissão, pagamento ou contabilização.
export async function recuperarDocumentosPgdas(entrada, portas) {
  validarEntrada(entrada);
  if (entrada.confirmCompetencia !== entrada.competencia) throw Object.assign(new Error('Confirme a competência para consultar documentos.'), { code: 'PGDAS_CONSULTA_NAO_CONFIRMADA', status: 400 });
  await portas.autorizar();
  const anterior = await portas.ler(entrada);
  const local = projetarEstadoDocumentalPgdas(anterior);
  const divergenciaAnterior = compararVersoesPgdas({ ...anterior, portalClientId: entrada.portalClientId, competencia: entrada.competencia });
  const revalidarValores = entrada.reconciliarVersao === true && divergenciaAnterior.camposDivergentes.length > 0;
  if (local.completos && entrada.reconciliarVersao !== true) return local;
  let indice, identificada;
  try {
    indice = await portas.consultarIndice({ ...entrada, contribuinteCnpj: anterior.company.cnpj });
    identificada = identificarDeclaracaoNoIndice(indice, { competencia: entrada.competencia, contribuinteCnpj: anterior.company.cnpj });
  } catch(error) {
    if (![401,403].includes(error?.status)) error.message='Não foi possível concluir a consulta. Tente novamente.';
    throw error;
  }
  const consulta = identificada ? { ...identificada, portalClientId: entrada.portalClientId, competencia: entrada.competencia } : null;
  if (!consulta) return { ...local, partial: true, consultaOficial: 'DECLARACAO_NAO_ENCONTRADA' };
  await portas.autorizar();
  await portas.registrarConsulta({ portalClientId: entrada.portalClientId, competencia: entrada.competencia, cnpj: anterior.company.cnpj, numeroDeclaracao: consulta.numeroDeclaracao });
  const contexto = { ...entrada, indiceExistente: indice, numeroDeclaracao: consulta.numeroDeclaracao,
    ...(revalidarValores ? { atualizar: true } : {}) };
  const pendencias = [];
  const conferirValores = estado => {
    if (!revalidarValores) return;
    const comparacao = compararVersoesPgdas({ ...estado, portalClientId: entrada.portalClientId, competencia: entrada.competencia });
    if ((comparacao.camposDivergentes.length || divergenciaAnterior.camposDivergentes.some(campo => comparacao.valoresOficiais[campo] == null || comparacao.valoresLocais[campo] == null))
      && !pendencias.some(p => p.code === 'PGDAS_VALORES_DIVERGENTES')) {
      pendencias.push({ documento: 'extrato', code: 'PGDAS_VALORES_DIVERGENTES', mensagem: 'Os valores oficiais continuam divergentes. O histórico local foi preservado; confira a divergência antes de continuar.' });
    }
  };
  const executar = async (tipo, capacidade) => {
    try { await portas.autorizar(); await capacidade(tipo === 'guia' ? { ...contexto, atualizar: false } : contexto); }
    catch (error) {
      if (error?.code === 'ACESSO_NEGADO' || error?.status === 401 || error?.status === 403) throw error;
      pendencias.push({ documento: tipo, code: error?.code || 'PGDAS_DOCUMENTO_INDISPONIVEL', mensagem: 'Não foi possível concluir a consulta. Tente novamente.' });
    }
  };
  // O índice oficial não associa uma declaração externa ao cálculo local.
  if (revalidarValores || !local.documentos.extrato.ok || local.numeroDeclaracao !== consulta.numeroDeclaracao) await executar('extrato', portas.recuperarExtrato);
  await portas.autorizar();
  const estadoAposExtrato = await portas.ler(entrada);
  const aposExtrato = projetarEstadoDocumentalPgdas({ ...estadoAposExtrato, consulta });
  conferirValores(estadoAposExtrato);
  // Falhas de identidade, autorização ou guarda não autorizam outro despacho.
  if (!pendencias.length && !aposExtrato.documentos.guia.ok) await executar('guia', portas.recuperarGuia);
  await portas.autorizar();
  const estadoFinal = await portas.ler(entrada);
  conferirValores(estadoFinal);
  const resultado = projetarEstadoDocumentalPgdas({ ...estadoFinal, consulta });
  return { ...resultado, completos: resultado.completos && pendencias.length === 0, partial: resultado.partial || pendencias.length > 0, pendencias };
}

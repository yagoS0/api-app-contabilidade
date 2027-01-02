import { referenciaDeclaratoriaDas, impedimentoFiscalDas } from './referenciaDeclaratoriaDas.js';
import { disponibilidadeEnvioDas } from './disponibilidadeEnvioDas.js';
const digits = value => String(value ?? '').replace(/\D/g, '');
const numero = value => ['string', 'number'].includes(typeof value) && String(value).trim() ? String(value).trim() : null;
const valorFiscal = value => value != null && typeof value !== 'boolean' && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;

// Compara fatos já persistidos no mesmo escopo. Identificadores não são uma
// sequência cronológica: divergência exige conferência, nunca promoção automática.
export function compararVersoesPgdas({ portalClientId, competencia, snapshot, circular } = {}) {
  const localValido = Boolean(portalClientId && competencia && snapshot?.portalClientId === portalClientId && snapshot?.competencia === competencia);
  const oficialValido = Boolean(portalClientId && competencia && circular?.portalClientId === portalClientId && circular?.competencia === competencia);
  const local = localValido ? numero(snapshot.numeroDeclaracao) : null;
  const oficial = oficialValido ? numero(circular.pgdasNumeroDeclaracao) : null;
  const valoresLocais = {
    receita: local && snapshot.estado === 'transmitida' && valorFiscal(snapshot.receitaInterna) != null && valorFiscal(snapshot.receitaExterna) != null ? Number(snapshot.receitaInterna) + Number(snapshot.receitaExterna) : null,
    das: local && snapshot.estado === 'transmitida' ? valorFiscal(snapshot.dasRetornadoSerpro) : null,
  };
  const valoresOficiais = { receita: oficial ? valorFiscal(circular.receitaBruta) : null, das: oficial ? valorFiscal(circular.dasTotal) : null };
  const camposDivergentes = local && oficial ? Object.keys(valoresLocais).filter(k => valoresLocais[k] != null && valoresOficiais[k] != null && Math.round(valoresLocais[k] * 100) !== Math.round(valoresOficiais[k] * 100)) : [];
  const identidadeDivergente = Boolean(local && oficial && local !== oficial);
  const divergente = identidadeDivergente || camposDivergentes.length > 0;
  return { portalClientId, competencia, divergente, identidadeDivergente, camposDivergentes,
    numeroLocal: local, numeroOficial: oficial, valoresLocais, valoresOficiais,
    ordemComprovada: false, mensagem: divergente ? 'A declaração conhecida na Receita difere da versão local. Confira e sincronize os documentos antes de continuar; o histórico local foi preservado.' : null };
}
const falha = (code, message) => Object.assign(new Error(message), { code, status: 409 });
const dadosDoEnvelope = raw => {
  let dados = raw?.dados ?? raw?.dadosSaida;
  if (typeof dados === 'string' && !dados.trim()) return null;
  if (typeof dados === 'string') { try { dados = JSON.parse(dados); } catch { throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'O serviço retornou dados documentais incompletos.'); } }
  return dados;
};

// Ecos são opcionais; quando presentes não podem contradizer o pedido autenticado.
export function validarIdentidadeDocumentalPgdas(dados, { cnpj, competencia, numeroDeclaracao } = {}) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'O serviço não identificou o documento solicitado.');
  for (const field of ['cnpjCompleto', 'cnpj', 'contribuinteCnpj']) {
    if (dados[field] != null && digits(dados[field]) !== digits(cnpj)) throw falha('PGDAS_IDENTIDADE_DIVERGENTE', 'O documento retornado pertence a outra empresa.');
  }
  for (const field of ['pa', 'periodoApuracao', 'competencia']) {
    if (dados[field] != null && String(dados[field]).replace('-', '') !== String(competencia).replace('-', '')) throw falha('PGDAS_IDENTIDADE_DIVERGENTE', 'O documento retornado pertence a outra competência.');
  }
  for (const field of ['numeroDeclaracao', 'idDeclaracao']) {
    if (numeroDeclaracao && dados[field] != null && numero(dados[field]) !== numeroDeclaracao) throw falha('PGDAS_DECLARACAO_DIVERGENTE', 'A declaração retornada mudou. Consulte novamente antes de recuperar os documentos.');
  }
  return dados;
}

export function identificarDeclaracaoDocumentalPgdas(raw, contexto) {
  const dados = dadosDoEnvelope(raw);
  const mensagens = Array.isArray(raw?.mensagens) ? raw.mensagens : [];
  const negativas = ['[EntradaIncorreta-PGDASD-MSG_ISN_005]', 'EntradaIncorreta-PGDASD-MSG_ISN_005', '[Aviso-PGDASD-MSG_ISN_027]'];
  if (mensagens.length && mensagens.every(m => negativas.includes(m?.codigo)) && (dados == null || dados === '')) return { confirmada: false, numeroDeclaracao: null };
  if (raw?.status != null && Number(raw.status) !== 200) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'A consulta oficial não confirmou a declaração.');
  if (mensagens.some(m => !['Sucesso-PGDASD', '[Sucesso-PGDASD]'].includes(m?.codigo))) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'A consulta oficial retornou uma ocorrência que precisa de conferência.');
  let candidatos;
  if (dados?.periodo != null || dados?.periodos != null) {
    validarIdentidadeDocumentalPgdas(dados, contexto);
    const periodos = dados.periodo != null ? [dados.periodo] : dados.periodos;
    if (!Array.isArray(periodos)) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'Índice de declarações incompleto.');
    const encontrados = periodos.filter(p => String(p?.periodoApuracao) === contexto.competencia.replace('-', ''));
    if (encontrados.length !== 1 || !Array.isArray(encontrados[0].operacoes)) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'O índice não identifica a competência solicitada.');
    candidatos = encontrados[0].operacoes.map(o => o?.indiceDeclaracao).filter(Boolean);
  } else candidatos = Array.isArray(dados) ? dados : dados?.declaracoes ?? dados?.listaDeclaracoes ?? [dados];
  if (!Array.isArray(candidatos) || !candidatos.length) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'Nenhuma declaração identificada na resposta oficial.');
  candidatos.forEach(c => validarIdentidadeDocumentalPgdas(c, contexto));
  const numeros = [...new Set(candidatos.map(c => numero(c?.numeroDeclaracao ?? c?.idDeclaracao)).filter(Boolean))];
  if (numeros.length !== 1) throw falha('PGDAS_DECLARACAO_AMBIGUA', 'O índice não identifica uma única declaração. Confira a revisão oficial antes de recuperar documentos.');
  return { confirmada: true, numeroDeclaracao: numeros[0] };
}

export function validarExtratoDocumentalPgdas(dados, contexto, envelope) {
  if (envelope?.status != null && Number(envelope.status) !== 200) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'O serviço não confirmou o extrato solicitado.');
  validarIdentidadeDocumentalPgdas(dados, contexto);
  if (numero(dados.numeroDeclaracao ?? dados.idDeclaracao) !== contexto.numeroDeclaracao) throw falha('PGDAS_DECLARACAO_DIVERGENTE', 'O extrato não identifica a declaração confirmada na consulta.');
}

// Preserva respostas planas e aninhadas; o eco de identidade do pedido não
// substitui a identidade documental nem fornece números de documento.
function nosDocumentaisDas(value) {
  if (typeof value === 'string') {
    if (!/^[\[{]/.test(value.trim())) return [];
    try { value = JSON.parse(value); } catch { throw falha('PGDAS_DAS_INCOMPLETO', 'Dados documentais inválidos.'); }
  }
  if (Array.isArray(value)) return value.flatMap(nosDocumentaisDas);
  if (!value || typeof value !== 'object') return [];
  return [value, ...Object.entries(value).flatMap(([key, child]) =>
    /^(contratante|autorPedidoDados|contribuinte|pedidoDados)$/i.test(key) ? [] : nosDocumentaisDas(child))];
}
function dataDocumentalValida(value) {
  const raw = String(value ?? '').trim();
  const iso = raw.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:T.*)?$/);
  const br = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (raw.includes('T') && !Number.isFinite(new Date(raw).getTime())) return null;
  const partes = iso ? iso.slice(1, 4) : br ? [br[3], br[2], br[1]] : null;
  if (!partes) return null;
  const [y, m, d] = partes.map(Number);
  const data = new Date(Date.UTC(y, m - 1, d));
  return data.getUTCFullYear() === y && data.getUTCMonth() === m - 1 && data.getUTCDate() === d ? data.toISOString().slice(0, 10) : null;
}
export function validarDasDocumentalPgdas(raw, mapped, contexto) {
  if (raw?.status != null && Number(raw.status) !== 200) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'O serviço não confirmou o DAS solicitado.');
  if (Array.isArray(raw?.mensagens) && raw.mensagens.some(m => !['Sucesso-PGDASD', '[Sucesso-PGDASD]'].includes(m?.codigo))) throw falha('PGDAS_DOCUMENTO_INCONCLUSIVO', 'O provedor retornou ocorrência incompatível com a confirmação do DAS.');
  const nos = nosDocumentaisDas(raw);
  // The legacy generic alias is scoped to the provider's data payload only.
  const numeros = nosDocumentaisDas(raw?.dados ?? raw?.Dados)
    .filter(no => no.numero != null).map(no => numero(no.numero));
  const datas = [];
  for (const no of nos) {
    validarIdentidadeDocumentalPgdas(no, contexto);
    for (const [key, value] of Object.entries(no)) {
      if (/^(numeroDocumento|numeroDas|numeroDar|numeroGuia|nossoNumero)$/i.test(key) && value != null) numeros.push(numero(value));
      if (/venc/i.test(key) && value != null) datas.push(dataDocumentalValida(value));
    }
  }
  const bytes = mapped?.pdfBuffer;
  const pdfValido = bytes?.length >= 5 && [37, 80, 68, 70, 45].every((byte, i) => bytes[i] === byte);
  const valor = mapped?.parsed?.valor;
  const valorValido = ['number', 'string'].includes(typeof valor) && String(valor).trim() !== '' && Number.isFinite(Number(valor)) && Number(valor) >= 0;
  const data = dataDocumentalValida(mapped?.parsed?.vencimento);
  const numeroCoerente = numeros.length > 0 && numeros.every(n => n && n === numero(mapped?.numeroDocumento));
  if (!pdfValido || !numeroCoerente || !valorValido || !data || datas.some(d => !d || d !== data)) {
    throw falha('PGDAS_DAS_INCOMPLETO', 'O DAS retornado não contém PDF, número, valor e vencimento suficientes e coerentes.');
  }
}

export function projetarEstadoDocumentalPgdas({ company, circular, guide, snapshot, entregaExterna, consulta, disponibilidade } = {}) {
  const evidAltan = snapshot?.simulacaoSerpro?._portalTransmissao?.evidencia;
  const calculo = snapshot?.simulacaoSerpro?._portalCalculo;
  // A revisão reaberta é persistida atomicamente com a auditoria. Não depende
  // de o usuário ter recalculado ou mantido o modal aberto.
  const reaberturaPersistida = Boolean(snapshot?.estado === 'aberta'
    && /^reaberta:.+/.test(snapshot?.idempotencyKey || '')
    && company?.id && snapshot.portalClientId === company.id
    && snapshot.competencia && (!circular?.competencia || circular.competencia === snapshot.competencia)
    && (!consulta?.competencia || consulta.competencia === snapshot.competencia));
  // Número, PDF e índice não demonstram autoria. Correlacionar o resultado
  // ao snapshot/cálculo reservado, empresa, competência e declaração.
  const evidenciaHistoricaCorrelacionada = Boolean(evidAltan?.origem === 'ALTAN'
    && snapshot?.simulacaoSerpro?._portalTransmissao?.resultado === 'TRANSMITIDA'
    && company?.id && snapshot?.portalClientId === company.id && calculo?.portalClientId === company.id
    && digits(company.cnpj).length === 14 && digits(evidAltan.contribuinteCnpj) === digits(company.cnpj)
    && digits(calculo?.contribuinteCnpj) === digits(company.cnpj)
    && snapshot?.competencia && evidAltan.competencia === snapshot.competencia && calculo?.competencia === snapshot.competencia
    && (!circular?.competencia || circular.competencia === snapshot.competencia)
    && (!consulta?.competencia || consulta.competencia === snapshot.competencia)
    && calculo?.calculoId && (calculo.calculoId === snapshot.idempotencyKey || reaberturaPersistida)
    && numero(evidAltan.numeroDeclaracao) && numero(evidAltan.numeroDeclaracao) === numero(snapshot.numeroDeclaracao));
  const evidenciaCorrelacionada = evidenciaHistoricaCorrelacionada && calculo.calculoId === snapshot.idempotencyKey;
  const origemAnterior = reaberturaPersistida && evidenciaHistoricaCorrelacionada ? 'ALTAN' : null;
  const numeroDeclaracao = numero(referenciaDeclaratoriaDas({consulta,circular,snapshot:evidenciaHistoricaCorrelacionada?snapshot:undefined})) || (evidenciaHistoricaCorrelacionada ? numero(evidAltan.numeroDeclaracao) : null);
  const numeroHistorico = snapshot?.estado === 'transmitida' || reaberturaPersistida ? numero(snapshot.numeroDeclaracao) : null;
  const causalAltan = evidenciaCorrelacionada && numero(evidAltan.numeroDeclaracao) === numeroDeclaracao;
  const origem = numeroDeclaracao ? (causalAltan ? 'ALTAN' : 'DESCONHECIDA') : null;
  const mesmaDeclaracao = numeroDeclaracao && numero(circular?.pgdasNumeroDeclaracao) === numeroDeclaracao;
  const disponibilidadeSegura = Object.fromEntries(['declaracao', 'recibo'].map(tipo => [tipo, {
    ...disponibilidade?.[tipo], ok: Boolean(mesmaDeclaracao && disponibilidade?.[tipo]?.ok === true),
  }]));
  const extratoOk = disponibilidadeSegura.declaracao.ok && disponibilidadeSegura.recibo.ok;
  const total = circular?.dasTotal;
  const impedimento = impedimentoFiscalDas(guide || {portalClientId:company?.id,competencia:snapshot?.competencia || circular?.competencia},{circular,snapshot,consulta});
  const zeroComprovado = !impedimento && extratoOk && total != null && typeof total !== 'boolean' && String(total).trim() !== '' && Number(total) === 0 && !circular?.dasNumeroDocumento;
  const provaGuia = disponibilidade?.guia;
  const manual = ['LOCAL', 'UPLOAD', 'MANUAL'].includes(guide?.source);
  const guiaOk = Boolean(!impedimento && !zeroComprovado && (manual || mesmaDeclaracao) && guide?.pdfBytes?.length
    && company?.id && guide.portalClientId === company.id && guide.competencia === (circular?.competencia || snapshot?.competencia || provaGuia?.competencia)
    && provaGuia?.ok === true && provaGuia.guiaId === guide.id && provaGuia.hash === guide.hash
    && provaGuia.portalClientId === company.id && provaGuia.competencia === guide.competencia
    && (manual || provaGuia.numeroDeclaracao === numeroDeclaracao));
  const envio = disponibilidadeEnvioDas(guide || { tipo: 'SIMPLES', portalClientId: company?.id, competencia: snapshot?.competencia || circular?.competencia }, { snapshot, circular, consulta });
  const documentos = {
    extrato: { ok: extratoOk, estado: extratoOk ? 'DISPONIVEL' : 'PENDENTE', disponibilidade: disponibilidadeSegura, declaracaoFileId: mesmaDeclaracao ? circular?.pgdasDeclaracaoFileId || null : null, reciboFileId: mesmaDeclaracao ? circular?.pgdasReciboFileId || null : null },
    guia: { envio, ok: guiaOk || zeroComprovado, estado: guiaOk ? 'DISPONIVEL' : zeroComprovado ? 'NAO_DEVIDO' : 'PENDENTE', guideId: guiaOk ? guide.id : null, valor: guiaOk && guide.valor != null ? String(guide.valor) : null, vencimento: guiaOk ? guide.vencimento || null : null },
  };
  return { ok: true, numeroDeclaracao, origem, completos: documentos.extrato.ok && documentos.guia.ok,
    partial: !numeroDeclaracao || !documentos.extrato.ok || !documentos.guia.ok,
    transmissao: { retificacaoExterna: circular?.metadata?.dasRetificacao?.numeroDeclaracaoAnterior === numeroDeclaracao ? circular.metadata.dasRetificacao : null, numeroHistorico, origemAnterior, reaberturaReferencia: reaberturaPersistida ? snapshot.idempotencyKey : null, revisaoAtualConfirmada: Boolean(causalAltan && snapshot?.estado === 'transmitida'), declaracaoAnterior: Boolean(reaberturaPersistida || (calculo?.reaberturaReferencia && !causalAltan)), declaradaExternaManualmente: Boolean(entregaExterna?.transmitidaEm), confirmada: Boolean(numeroDeclaracao), estado: numeroDeclaracao ? 'CONFIRMADA' : 'VERIFICACAO_PENDENTE', numeroDeclaracao, origem,
      tentativaLocalIncerta: ['erro_transmissao', 'transmitindo'].includes(snapshot?.estado) },
    documentos, pagamento: { estado: guiaOk && guide?.paymentStatus === 'PAID' ? 'PAGO_REGISTRADO' : 'NAO_CONFIRMADO', origem: guiaOk ? guide?.paymentStatusSource || null : null, confirmadoEm: guiaOk ? guide?.paymentConfirmedAt || guide?.clienteConfirmouEm || null : null } };
}

export function identificarDeclaracaoNoIndice(indice, { competencia, contribuinteCnpj }) {
  const resultado = identificarDeclaracaoDocumentalPgdas(indice, { competencia, cnpj: contribuinteCnpj });
  return resultado.confirmada ? resultado : null;
}

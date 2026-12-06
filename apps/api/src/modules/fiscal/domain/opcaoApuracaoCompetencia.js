export const erroOpcao = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
export function identidadeOpcao({ portalClientId, competencia }) {
  if (typeof portalClientId !== 'string' || !portalClientId.trim() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia || '')) throw erroOpcao('OPCAO_IDENTIDADE_INVALIDA', 'Empresa e competência válidas são obrigatórias.', 400);
}
export const chaveOpcao = ({ portalClientId, competencia }) => `opcao_apuracao:${portalClientId}:${competencia}`;
export function resolverOpcao(entrada, registro, legado = null) {
  identidadeOpcao(entrada);
  if (!registro) return { ...entrada, valor: null, revisao: 0, comprovada: false, legado: ['CAIXA','COMPETENCIA'].includes(legado) ? legado : null, origem: 'NAO_COMPROVADA' };
  if (registro.portalClientId !== entrada.portalClientId || registro.competencia !== entrada.competencia || !['CAIXA','COMPETENCIA'].includes(registro.valor) || !Number.isInteger(registro.revisao) || registro.revisao < 1 || !registro.referencia || !registro.autorId) throw erroOpcao('OPCAO_REGISTRO_INVALIDO', 'Evidência da opção indisponível. Confira o histórico.');
  return { ...registro, comprovada: true, legado: null, origem: 'CONFERENCIA_CONTADOR' };
}
export function exigirOpcaoCompativel(opcao, informado) {
  if (!opcao?.comprovada) throw erroOpcao('OPCAO_APURACAO_NAO_COMPROVADA', 'Confira a opção de apuração desta competência em Empresa → Atividades e tributação.');
  if (opcao.valor !== 'COMPETENCIA') throw erroOpcao('REGIME_APURACAO_NAO_SUPORTADO', 'Opção por caixa registrada. Este fluxo ainda não suporta cálculo ou transmissão por caixa.');
  if (informado != null && informado !== opcao.valor) throw erroOpcao('OPCAO_APURACAO_DIVERGENTE', 'O formulário diverge da opção conferida. Atualize a apuração.');
  return opcao.valor;
}
export function validarConfirmacaoOpcao(entrada) {
  identidadeOpcao(entrada);
  if (!['CAIXA','COMPETENCIA'].includes(entrada.valor) || entrada.confirmado !== true || !entrada.autorId
    || !Number.isInteger(entrada.revisaoEsperada) || entrada.revisaoEsperada < 0
    || !/^[a-zA-Z0-9_-]{16,100}$/.test(entrada.chaveIdempotencia || '')
    || typeof entrada.referencia !== 'string' || entrada.referencia.trim().length < 3 || entrada.referencia.length > 500
    || typeof entrada.motivo !== 'string' || entrada.motivo.trim().length < 3 || entrada.motivo.length > 500) {
    throw erroOpcao('OPCAO_CONFIRMACAO_INVALIDA', 'Confirme a opção, a referência documental e o motivo desta revisão.', 400);
  }
}

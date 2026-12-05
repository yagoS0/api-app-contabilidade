import { resolverOpcao, exigirOpcaoCompativel, validarConfirmacaoOpcao } from '../opcaoApuracaoCompetencia.js';
const scope = { portalClientId: 'empresa-a', competencia: '2026-11' };
const registro = { ...scope, valor: 'COMPETENCIA', revisao: 1, autorId: 'contador', referencia: 'Documento conferido' };
test('default legado não comprova opção, zero revisão e valor desconhecido', () => {
  const opcao = resolverOpcao(scope, null, 'COMPETENCIA');
  expect(opcao).toMatchObject({ valor: null, revisao: 0, comprovada: false, legado: 'COMPETENCIA' });
  expect(() => exigirOpcaoCompativel(opcao)).toThrow(expect.objectContaining({ code: 'OPCAO_APURACAO_NAO_COMPROVADA' }));
});
test('escopo não se propaga a empresa ou competência diferente', () => {
  for (const change of [{ portalClientId: 'outra' }, { competencia: '2026-12' }])
    expect(() => resolverOpcao({ ...scope, ...change }, registro)).toThrow(expect.objectContaining({ code: 'OPCAO_REGISTRO_INVALIDO' }));
});
test('opção caixa permanece registrável mas não habilita cálculo ou transmissão', () => {
  expect(() => exigirOpcaoCompativel(resolverOpcao(scope, { ...registro, valor: 'CAIXA' }))).toThrow(expect.objectContaining({ code: 'REGIME_APURACAO_NAO_SUPORTADO' }));
  expect(() => exigirOpcaoCompativel(resolverOpcao(scope, registro), 'CAIXA')).toThrow(expect.objectContaining({ code: 'OPCAO_APURACAO_DIVERGENTE' }));
  expect(exigirOpcaoCompativel(resolverOpcao(scope, registro), 'COMPETENCIA')).toBe('COMPETENCIA');
});
test('registro exige ação humana, referência e motivo, não basta seleção', () => {
  const pedido = { ...registro, confirmado: true, revisaoEsperada: 0, chaveIdempotencia: 'pedido-sintetico-0001', motivo: 'Conferência documental' };
  expect(() => validarConfirmacaoOpcao(pedido)).not.toThrow();
  for (const campo of ['confirmado', 'referencia', 'motivo', 'autorId'])
    expect(() => validarConfirmacaoOpcao({ ...pedido, [campo]: null })).toThrow(expect.objectContaining({ code: 'OPCAO_CONFIRMACAO_INVALIDA' }));
});

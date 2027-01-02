jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../modules/fiscal/infrastructure/prisma/coordenacaoFs12.js', () => ({
  transacaoCoordenadaFs12: (db, entrada, fn) => fn(db),
}));
jest.mock('../../../../modules/fiscal/infrastructure/prisma/comandoFs12.js', () => ({
  comPortasB31NaTransacao: (tx, fn) => fn({ autorizar: async () => {} }),
}));
import { createHash } from 'node:crypto';
import { PgdasSimulacaoService, parseRetornoSimulacao } from '../PgdasSimulacaoService.js';
import { executarComAjusteDePeriodos } from '../../../notas/apuracao/v2/FechamentoService.js';
import { criarAplicacaoRespostaFs12, resolverModoRespostaFs12 } from '../../../../modules/fiscal/infrastructure/prisma/aplicacaoRespostaFs12.js';
import { parametros, retornoTransmitido } from './fixtures/pgdasFluxoFuncional.js';

const mensagem = 'SN-Entregar: Foi enviada folha de um período desnecessário: 07/2025. Remova este período e tente novamente.';
const recusa = { mensagens: [{ codigo: 'EntradaIncorreta-PGDASD-MSG_ISN_023', texto: mensagem }], dados: null };
const httpError = (status, details) => Object.assign(new Error(mensagem), { code: 'SERPRO_BUSINESS_ERROR', status, details });
const entrada = { ...parametros, folhasSalario: [{ pa: '2025-07', valor: 1 }] };

test.each([['dados', false], ['dados', true], ['dadosSaida', false], ['dadosSaida', true]])('HTTP 422 com data de transmissão em %s, JSON=%s, não autoriza ajuste', async (campo, json) => {
  const evidencia = { dataHoraTransmissao: '20261020123000' };
  const body = { mensagens: [{ codigo: 'Erro-PGDASD-MSG_ISN_023', texto: mensagem }],
    [campo]: json ? JSON.stringify(evidencia) : evidencia };
  const transmitirDeclaracao = jest.fn().mockRejectedValue(httpError(422, body));
  const sim = new PgdasSimulacaoService({ pgdasService: { transmitirDeclaracao } });
  const gravar = jest.fn();
  await expect(executarComAjusteDePeriodos(p => sim.transmitir(p), entrada, { onPeriodoRemovido: gravar }))
    .rejects.toMatchObject({ desfecho: { estado: 'RESULTADO_INCERTO', code: 'PGDAS_RESPOSTA_CONTRADITORIA', confirmada: false } });
  expect(transmitirDeclaracao).toHaveBeenCalledTimes(1);
  expect(gravar).not.toHaveBeenCalled();
});

test.each(['simular', 'transmitir'])('%s preserva identidade do erro local simples sem ajuste por texto', async metodo => {
  const parada = new Error(mensagem);
  const transmitirDeclaracao = jest.fn().mockRejectedValue(parada);
  const sim = new PgdasSimulacaoService({ pgdasService: { transmitirDeclaracao } });
  const gravar = jest.fn();
  await expect(executarComAjusteDePeriodos(p => sim[metodo](p), entrada, { onPeriodoRemovido: gravar })).rejects.toBe(parada);
  expect(transmitirDeclaracao).toHaveBeenCalledTimes(1);
  expect(gravar).not.toHaveBeenCalled();
});

test.each([400, 422])('HTTP %s fiscal comprovado atravessa serviço e ajuste, sem perder prova', async status => {
  const transmitirDeclaracao = jest.fn().mockRejectedValueOnce(httpError(status, recusa)).mockResolvedValueOnce(retornoTransmitido);
  const sim = new PgdasSimulacaoService({ pgdasService: { transmitirDeclaracao } });
  const gravar = jest.fn();
  const out = await executarComAjusteDePeriodos(p => sim.transmitir(p), entrada, { onPeriodoRemovido: gravar });
  expect(transmitirDeclaracao).toHaveBeenCalledTimes(2);
  expect(gravar).toHaveBeenCalledWith({ lista: 'folhas', pa: '2025-07' });
  expect(out.folhasAceitas).toEqual([]);
  expect(out.resultado.desfecho.confirmada).toBe(true);
});

test.each([
  [400, {}], [422, { mensagem }], [404, recusa], [503, recusa],
  [400, { ...recusa, status: 200 }],
  [400, { ...recusa, dados: '{invalido' }],
  [400, { ...recusa, dados: [{}, { protocolo: 'contraditorio' }] }],
  [422, { ...recusa, dados: { protocolo: 'contraditorio' } }],
  [400, { ...recusa, dadosSaida: JSON.stringify({ idDeclaracao: 'anterior' }) }],
  [400, { ...recusa, dados: { cnpjCompleto: '11111111111111' } }],
  [400, { ...recusa, dados: { pa: 202609 } }],
  [400, { mensagens: [{ codigo: 'Erro-generico', texto: mensagem }] }],
])('HTTP %s inconclusivo não remove períodos nem repete: %j', async (status, body) => {
  const transmitirDeclaracao = jest.fn().mockRejectedValue(httpError(status, body));
  const sim = new PgdasSimulacaoService({ pgdasService: { transmitirDeclaracao } });
  const gravar = jest.fn();
  await expect(executarComAjusteDePeriodos(p => sim.transmitir(p), entrada, { onPeriodoRemovido: gravar }))
    .rejects.toMatchObject({ status, details: body, desfecho: { estado: 'RESULTADO_INCERTO', confirmada: false } });
  expect(transmitirDeclaracao).toHaveBeenCalledTimes(1);
  expect(gravar).not.toHaveBeenCalled();
});

test('timeout conserva diagnóstico e não repete; texto solto também não autoriza ajuste', async () => {
  const transmitirDeclaracao = jest.fn().mockRejectedValue(Object.assign(new Error(mensagem), { code: 'ETIMEDOUT' }));
  const sim = new PgdasSimulacaoService({ pgdasService: { transmitirDeclaracao } });
  await expect(executarComAjusteDePeriodos(p => sim.transmitir(p), entrada)).rejects.toMatchObject({ code: 'ETIMEDOUT', desfecho: { estado: 'RESULTADO_INCERTO' } });
  expect(transmitirDeclaracao).toHaveBeenCalledTimes(1);
  const texto = jest.fn().mockRejectedValue(new Error(mensagem));
  await expect(executarComAjusteDePeriodos(texto, entrada)).rejects.toThrow(mensagem);
  expect(texto).toHaveBeenCalledTimes(1);
});

test('simulação continua simulação mesmo com identificador fiscal', async () => {
  const transmitirDeclaracao = jest.fn().mockResolvedValue(retornoTransmitido);
  const out = await new PgdasSimulacaoService({ pgdasService: { transmitirDeclaracao } }).simular(parametros);
  expect(out.desfecho).toMatchObject({ estado: 'SIMULACAO_CONCLUIDA', confirmada: false });
  expect(transmitirDeclaracao).toHaveBeenCalledTimes(1);
});

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function historico(intencao = 'SIMULAR') {
  const calculo = { calculoId: 'calc', fs12: { revisao: 1 } };
  const prep = { calculoId: 'calc', calculoConfirmado: calculo };
  const comando = { id: 'cmd', autorId: 'autor-original', portalClientId: 'p', companyId: 'co', competencia: '2026-11',
    cnpj: parametros.contribuinteCnpj, revisaoFs12: 1, contextoHash: 'contexto', tentativaId: 'tentativa', intencao,
    vinculoOrigemId: intencao === 'SIMULAR' ? null : 'vinculo',
    esperado: { preparacao: prep, preparoHash: hash(prep), custodia: { respostaId: 'resposta' } } };
  const corpo = JSON.stringify(retornoTransmitido);
  const resposta = { id: 'resposta', comandoId: 'cmd', reservaId: 'reserva', httpStatus: 200,
    corpoHash: createHash('sha256').update(corpo).digest('hex'), recebidoEm: new Date('2026-11-01T12:00:00Z') };
  const prior = { ...comando, comandoId: 'cmd', respostaId: 'resposta', vinculoId: 'vinculo' };
  const vinculo = { ...comando, id: 'vinculo', calculoId: 'calc', calculoConfirmado: calculo, calculoHash: hash(calculo) };
  const db = { fs12Comando: { findUnique: jest.fn(async () => comando) },
    portalClient: { findUnique: jest.fn(async () => ({ companyId: 'co' })) },
    fs12ComandoResposta: { findUnique: jest.fn(async () => resposta) },
    fs12ComandoReserva: { findUnique: jest.fn(async () => ({ reservaId: 'reserva' })) },
    fs12ComandoCalculo: { findUnique: jest.fn(async () => prior) },
    apuracaoFs12Calculo: { findUnique: jest.fn(async () => vinculo) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null), update: jest.fn(), create: jest.fn() },
    serproChamada: { updateMany: jest.fn() } };
  db.$transaction = fn => fn(db);
  const validarEnvelope = jest.fn(async () => {});
  const app = criarAplicacaoRespostaFs12({ db, hash, validarEnvelope, parseRetorno: parseRetornoSimulacao,
    custodia: { resolveOrigin: jest.fn(async () => ({})) }, cifra: { decifrar: async () => Buffer.from(corpo) } });
  return { db, app, comando, prep, prior, vinculo, resposta, validarEnvelope };
}

test.each(['SIMULAR', 'TRANSMITIR', 'RETIFICAR'])('comando histórico %s aplicado sem snModo é leitura autenticada, sem promoção', async intencao => {
  const f = historico(intencao);
  await expect(f.app.aplicar({ comandoId: 'cmd', autorId: 'operador-atual' })).resolves.toMatchObject({ somenteLeitura: true, autorizaEfeitoFiscal: false, historico: true });
  expect(f.validarEnvelope).toHaveBeenCalledTimes(1);
  expect(f.db.apuracaoSnapshot.update).not.toHaveBeenCalled();
  expect(f.db.apuracaoSnapshot.create).not.toHaveBeenCalled();
  expect(f.db.serproChamada.updateMany).not.toHaveBeenCalled();
});

test.each(['hash', 'contexto', 'autor', 'resposta', 'reserva'])('histórico adulterado em %s não é promovido', async tipo => {
  const f = historico();
  if (tipo === 'hash') f.vinculo.calculoHash = 'alterado';
  if (tipo === 'contexto') f.vinculo.contextoHash = 'outro';
  if (tipo === 'autor') f.prior.autorId = null;
  if (tipo === 'resposta') f.resposta.comandoId = 'outro';
  if (tipo === 'reserva') f.resposta.reservaId = 'outra';
  await expect(f.app.aplicar({ comandoId: 'cmd', autorId: 'operador' })).rejects.toMatchObject({ code: 'FS12_RESULTADO_NAO_PROMOVIVEL' });
  expect(f.db.apuracaoSnapshot.update).not.toHaveBeenCalled();
});

test('simulação antiga pendente sem prova durável de modo permanece recuperável, sem inferir legado', async () => {
  const f = historico();
  f.db.fs12ComandoCalculo.findUnique.mockResolvedValue(null);
  await expect(f.app.aplicar({ comandoId: 'cmd', autorId: 'operador' })).rejects.toMatchObject({ code: 'FS12_MODO_ORIGINAL_NAO_COMPROVADO' });
  expect(f.db.apuracaoSnapshot.create).not.toHaveBeenCalled();
});

test.each(['legado', 'estruturada'])('preparação persistida com modo explícito %s mantém sua identidade', async snModo => {
  await expect(resolverModoRespostaFs12({}, {}, { snModo }, {}, 'autor')).resolves.toBe(snModo);
});
test('modo explícito contraditório com preparação cifrada é recusado', async () => {
  await expect(resolverModoRespostaFs12({}, {}, { snModo: 'legado', snPreparacaoCifrada: 'v1:prova' }, {}, 'autor'))
    .rejects.toMatchObject({ code: 'FS12_MODO_ORIGINAL_NAO_COMPROVADO' });
});

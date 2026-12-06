import { criarConfirmacaoOpcao } from '../confirmarOpcaoApuracaoCompetencia.js';
import { criarConsultaOpcao } from '../consultarOpcaoApuracaoCompetencia.js';
const pedido = { portalClientId: 'empresa', competencia: '2026-11', valor: 'COMPETENCIA', autorId: 'contador', referencia: 'Declaração local', motivo: 'Conferência documental', confirmado: true, revisaoEsperada: 0, chaveIdempotencia: 'pedido-sintetico-0001' };
function fixture() {
  let atual = null; const pedidos = new Map(), historico = [];
  const portas = { autorizar: jest.fn(), conferirSemExecucao: jest.fn(), lerPedido: e => pedidos.get(e.chaveIdempotencia), lerAtual: () => atual,
    inserir: jest.fn(async (e, r) => { atual = r; historico.push(r); pedidos.set(e.chaveIdempotencia, r); }) };
  return { portas, historico, confirmar: criarConfirmacaoOpcao({ transacionar: (_, f) => f(portas), hash: JSON.stringify, agora: () => '2026-12-05T00:00:00Z' }) };
}
test('revisões preservam história, replay não duplica e correção exige CAS', async () => {
  const f = fixture();
  expect(await f.confirmar(pedido)).toMatchObject({ revisao: 1, comprovada: true });
  expect(await f.confirmar(pedido)).toMatchObject({ revisao: 1, replay: true });
  await expect(f.confirmar({ ...pedido, valor: 'CAIXA' })).rejects.toMatchObject({ code: 'OPCAO_IDEMPOTENCIA_CONFLITO' });
  await expect(f.confirmar({ ...pedido, chaveIdempotencia: 'pedido-sintetico-0002' })).rejects.toMatchObject({ code: 'OPCAO_REVISAO_CONFLITO' });
  await f.confirmar({ ...pedido, valor: 'CAIXA', revisaoEsperada: 1, chaveIdempotencia: 'pedido-sintetico-0002' });
  expect(f.historico.map(r => r.valor)).toEqual(['COMPETENCIA', 'CAIXA']);
  expect(f.portas.inserir).toHaveBeenCalledTimes(2);
});
test.each(['autorizar', 'conferirSemExecucao'])('recusa %s impede escrita', async porta => {
  const f = fixture(); f.portas[porta].mockRejectedValue(Object.assign(new Error('bloqueado'), { code: 'BLOQUEADO' }));
  await expect(f.confirmar(pedido)).rejects.toMatchObject({ code: 'BLOQUEADO' });
  expect(f.portas.inserir).not.toHaveBeenCalled();
});
test('consulta não converte sugestão documental em opção conferida', async () => {
  const consulta = criarConsultaOpcao({ ler: async () => ({ atual: null, legado: 'COMPETENCIA', historico: [], sugestao: { valor: 'CAIXA' } }) });
  expect(await consulta({ portalClientId: 'empresa', competencia: '2026-11' })).toMatchObject({ valor: null, comprovada: false, sugestao: { valor: 'CAIXA' } });
});

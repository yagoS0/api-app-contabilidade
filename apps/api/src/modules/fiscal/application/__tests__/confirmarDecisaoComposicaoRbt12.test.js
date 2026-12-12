import { criarConfirmacaoDecisaoRbt12 } from '../confirmarDecisaoComposicaoRbt12.js';
const entrada = { portalClientId: 'sintetica', competencia: '2026-10', mesHistorico: '2026-03', fonteId: 'documento-2',
  fonteCompetencia: '2026-08', autorId: 'contador-2', manifesto: 'a'.repeat(64), confirmado: true,
  revisaoEsperada: 0, chaveIdempotencia: 'pedido-sintetico-123', referencia: 'Extrato página 2', motivo: 'Divergência conferida' };
function fixture() {
  const registros = new Map();
  const composicao = { manifestoFontes: entrada.manifesto, meses: [{ pa: entrada.mesHistorico, podeConferir: true,
    candidatos: [{ fonteId: entrada.fonteId, fonteCompetencia: entrada.fonteCompetencia, numeroDeclaracao: 'd2', valorInterno: 487.63, valorExterno: 0 }] }] };
  const portas = { autorizar: jest.fn(), consultar: jest.fn(async () => composicao), conferirSemExecucao: jest.fn(),
    lerAtual: jest.fn(async () => registros.get('atual')), lerPedido: jest.fn(async e => registros.get(e.chaveIdempotencia)),
    inserir: jest.fn(async (e, r) => { registros.set('atual', r); registros.set(e.chaveIdempotencia, r); }) };
  const preparar = jest.fn();
  const confirmar = criarConfirmacaoDecisaoRbt12({ preparar, transacionar: async (_e, run) => run(portas), hash: JSON.stringify, agora: () => '2026-12-07T15:00:00Z' });
  return { confirmar, preparar, portas, registros, composicao };
}
test('prepara antes da TX, persiste somente o par da fonte e replay não duplica', async () => {
  const f = fixture(), d = await f.confirmar(entrada);
  expect(f.preparar.mock.invocationCallOrder[0]).toBeLessThan(f.portas.autorizar.mock.invocationCallOrder[0]);
  expect(d).toMatchObject({ valorInterno: 487.63, valorExterno: 0, revisao: 1, autorId: entrada.autorId, manifesto: entrada.manifesto });
  expect(await f.confirmar(entrada)).toMatchObject({ replay: true, revisao: 1 });
  expect(f.portas.inserir).toHaveBeenCalledTimes(1);
  expect(f.portas.autorizar).toHaveBeenCalledTimes(2);
});
test('substituição preserva pedido anterior, exige CAS e recusa replay superado', async () => {
  const f = fixture(), original = await f.confirmar(entrada);
  await expect(f.confirmar({ ...entrada, chaveIdempotencia: 'outro-pedido-1234' })).rejects.toMatchObject({ code: 'RBT12_REVISAO_CONFLITO' });
  const d = await f.confirmar({ ...entrada, revisaoEsperada: 1, motivo: 'Nova conferência', chaveIdempotencia: 'outro-pedido-1234' });
  expect(d.revisao).toBe(2); expect(f.registros.get(entrada.chaveIdempotencia)).toEqual(original);
  await expect(f.confirmar(entrada)).rejects.toMatchObject({ code: 'RBT12_DECISAO_SUPERADA' });
});
test.each(['fonte', 'manifesto', 'bloqueio', 'acl', 'incerta'])('recusa %s sem inserir', async tipo => {
  const f = fixture();
  if (tipo === 'fonte') f.composicao.meses[0].candidatos[0].fonteId = 'outro';
  if (tipo === 'manifesto') f.composicao.manifestoFontes = 'b'.repeat(64);
  if (tipo === 'bloqueio') f.composicao.meses[0].podeConferir = false;
  if (tipo === 'acl') f.portas.autorizar.mockRejectedValue(Error('revogado'));
  if (tipo === 'incerta') f.portas.conferirSemExecucao.mockRejectedValue(Error('incerto'));
  await expect(f.confirmar(entrada)).rejects.toThrow(); expect(f.portas.inserir).not.toHaveBeenCalled();
});
test('replay reconfere fontes e ACL; chave não aceita outro motivo', async () => {
  const f = fixture(); await f.confirmar(entrada);
  await expect(f.confirmar({ ...entrada, motivo: 'Outro motivo' })).rejects.toMatchObject({ code: 'RBT12_IDEMPOTENCIA_CONFLITO' });
  f.composicao.manifestoFontes = 'c'.repeat(64);
  await expect(f.confirmar(entrada)).rejects.toMatchObject({ code: 'RBT12_FONTES_ALTERADAS' });
  f.portas.autorizar.mockRejectedValue(Error('revogado'));
  await expect(f.confirmar(entrada)).rejects.toThrow('revogado');
  expect(f.portas.inserir).toHaveBeenCalledTimes(1);
});

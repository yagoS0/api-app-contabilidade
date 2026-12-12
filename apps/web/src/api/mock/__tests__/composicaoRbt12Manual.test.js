import { createMockApi } from '../mockApi';
test('composição manual é isolada e versionada; edição invalida cálculo sem alterar seu histórico', async () => {
  const api = createMockApi({ delay: async () => {} });
  const c = (await api.getComposicaoRbt12('p', '2026-10')).composicao;
  const pedido = { serie: c.meses.map(m => ({ pa: m.pa, valorInternoCentavos: 10001, valorExternoCentavos: 0 })), manifestoEsperado: c.manifesto, revisaoEsperada: 0, chaveIdempotencia: 'pedido-123' };
  expect((await api.salvarComposicaoRbt12('p', '2026-10', pedido)).ok).toBe(true);
  expect((await api.salvarComposicaoRbt12('p', '2026-10', pedido)).repetido).toBe(true);
  expect((await api.getComposicaoRbt12('other', '2026-10')).composicao.totalDeclarado).toBeNull();
  expect((await api.getComposicaoRbt12('p', '2026-11')).composicao.totalDeclarado).toBeNull();
  const atual = (await api.getComposicaoRbt12('p', '2026-10')).composicao;
  const form = { atividades: [{ idAtividade: 1, valorInterno: 100, valorExterno: 0 }], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };
  const calculo = await api.calcularFechamento('p', '2026-10', { ...form, rbt12ManifestoEsperado: atual.manifesto });
  expect(calculo.result.rbt12).toBe(1200.12);
  await api.salvarComposicaoRbt12('p', '2026-10', { ...pedido, manifestoEsperado: atual.manifesto, revisaoEsperada: 1, chaveIdempotencia: 'pedido-456', serie: [] });
  expect((await api.getFechamento('p', '2026-10')).dados.calculoRecuperavel).toBeNull();
  expect((await api.salvarFechamento('p', '2026-10', { ...form, calculoId: calculo.result.calculoId })).ok).toBe(false);
  expect(calculo.result.rbt12Base.detalhePorMes).toHaveLength(12);
});

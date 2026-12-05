import { operationsDesignMock } from '../operationsDesignMock';
test('preparo sintético nunca autoriza cálculo e recusa identidades/períodos fora da fixture', async () => {
  const api = operationsDesignMock(new Map());
  for (const id of ['cadastro', 'fontes', 'folha']) {
    const out = await api.previewOperationsCalculation(`demo-preparo-${id}`, '2026-11');
    expect(out.canCalculate).toBe(false);
    expect(out.preparacao.autorizaCalculo).toBe(false);
    expect(out.baseAtual.receita).toBeNull();
  }
  await expect(api.previewOperationsCalculation('empresa-real', '2026-11')).rejects.toThrow();
  await expect(api.previewOperationsCalculation('demo-preparo-folha', '2026-12')).rejects.toThrow();
  expect(api.executeOperationsCalculation).toBeUndefined();
  expect(api.confirmarFs12Fechamento).toBeUndefined();
  const out = await api.getFs12Confirmacoes('demo-preparo-folha', '2026-11');
  expect(out.fs12.confirmacao).toBeNull();
  expect(out.fs12.qualidade.totalCentavos).toBeNull();
});

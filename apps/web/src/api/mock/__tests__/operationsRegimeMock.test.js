import { operationsDesignMock } from '../operationsDesignMock';

describe('regime mensal sintético no adaptador de Operações', () => {
  const api = operationsDesignMock(new Map());

  test.each(['2026-11', '2026-10'])('fixtures explícitas de LP e Simples coexistem em %s sem trocar identidades', async competencia => {
    expect(await api.getOperationsRegime('demo-a', competencia)).toMatchObject({ ok: true, companyId: 'demo-a', competencia, regime: 'PRESUMIDO' });
    expect(await api.getOperationsRegime('demo-b', competencia)).toMatchObject({ ok: true, companyId: 'demo-b', competencia, regime: 'SIMPLES' });
  });

  test.each(['2026-09', '2027-01'])('sem evidência mensal %s não presume cadastro ou guia', async competencia => {
    const withGuides = operationsDesignMock(new Map([['demo-a', [{ competencia, tipo: 'DAS', regime: 'SIMPLES' }]]]));
    expect(await withGuides.getOperationsRegime('demo-a', competencia)).toMatchObject({ ok: true, companyId: 'demo-a', competencia, regime: null });
    expect(await api.getOperationsRegime('demo-b', competencia)).toMatchObject({ regime: null });
  });

  test.each(['inexistente', 'empresa-a', 'toString', '__proto__'])('identidade %s sem fixture não herda regime ou erro de outra empresa', async companyId => {
    for (const competencia of ['2026-11', '2026-10', '2026-08']) {
      expect(await api.getOperationsRegime(companyId, competencia)).toMatchObject({ ok: true, companyId, competencia, regime: null });
    }
  });

  test('empresa existente no harness sem evidência mensal continua a conferir', async () => {
    expect(await api.getOperationsRegime('demo-c', '2026-11')).toMatchObject({ regime: null });
  });

  test('erro de leitura permanece erro, não ausência nem comprovação', async () => {
    await expect(api.getOperationsRegime('demo-a', '2026-08')).rejects.toThrow('leitura do regime da competência indisponível');
    expect(await api.getOperationsRegime('demo-b', '2026-08')).toMatchObject({ regime: null });
  });

  test.each([['', '2026-10'], [null, '2026-10'], ['demo-a', '2026-13'], ['demo-a', null]])('recusa contexto inválido %s/%s', async (id, period) => {
    await expect(api.getOperationsRegime(id, period)).rejects.toThrow('Empresa e competência válidas');
  });
});

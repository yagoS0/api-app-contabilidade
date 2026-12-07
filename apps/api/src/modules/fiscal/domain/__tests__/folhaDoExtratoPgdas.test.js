import { folhaDoExtratoPgdas } from '../folhaDoExtratoPgdas.js';
import { receitasDoExtrato } from '../../../../application/notas/apuracao/v2/receitasDoExtrato.js';
import { textoPgdasSintetico } from '../../../../application/fiscal/serpro/__tests__/fixtures/pgdasDocumentalSintetico.js';
test('linhas concatenadas conservam zero explícito e soma documental', () => {
  const out = folhaDoExtratoPgdas(textoPgdasSintetico());
  expect(out.erro).toBeNull(); expect(out.serie).toHaveLength(5);
  expect(out.serie[0]).toEqual({ mes: '2026-04', valorCentavos: 0 });
  expect(out.serie.reduce((s, m) => s + m.valorCentavos, 0)).toBe(2000000);
  expect(folhaDoExtratoPgdas(textoPgdasSintetico().replace('2.3.1)', '2.4)')).serie).toEqual(out.serie);
});
test('Nenhuma e Fator R não aplicável não declaram zero', () => {
  expect(folhaDoExtratoPgdas(textoPgdasSintetico({ folha: 'Nenhuma' }))).toEqual({ serie: [], erro: 'FOLHA_NAO_INFORMADA' });
  expect(folhaDoExtratoPgdas('Fator R não se aplica').serie).toEqual([]);
});
test('RPA no PA intervalo e mercados concatenados preservam valores', () => {
  expect(receitasDoExtrato(textoPgdasSintetico())).toEqual([
    { pa: '2026-04', valorInterno: 0, valorExterno: 0 }, { pa: '2026-05', valorInterno: 17640, valorExterno: 0 },
    { pa: '2026-09', valorInterno: 17640, valorExterno: 0 },
  ]);
  expect(receitasDoExtrato(textoPgdasSintetico({ periodo: '01/09/2026 a 29/09/2026' })).some(m => m.pa === '2026-09')).toBe(false);
});

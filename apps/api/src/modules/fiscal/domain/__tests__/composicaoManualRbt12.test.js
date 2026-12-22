import { validarComposicaoManualRbt12, manualRbt12DoEscopo } from '../composicaoManualRbt12.js';
import { comporHistoricoRbt12, prepararConsumoRbt12 } from '../composicaoHistoricaRbt12.js';
const contextoTributario = { empresaId: 'c', inicioAtividade: '2026-09-15', regimeDoPeriodo: 'SIMPLES_NACIONAL', opcao: 'COMPETENCIA' };
const compor = extra => ({ ...comporHistoricoRbt12({ competencia: '2026-11', abertura: '2026-09-15', ...extra }), portalClientId: 'p', abertura: '2026-09-15', contextoTributario, fontes: extra?.fontes || [] });
const serie = [{ pa: '2026-09', valorInternoCentavos: 10001, valorExternoCentavos: 2 }, { pa: '2026-10', valorInternoCentavos: 0, valorExternoCentavos: 0 }];
const manual = { serie, origem: 'MANUAL_APURACAO', revisao: 1, autorId: 'u', registradoEm: '2026-12-12', portalClientId: 'p', companyId: 'c', competencia: '2026-11' };
test('janela real, centavos e zero explícito sem documento nem soma de notas', () => {
  expect(validarComposicaoManualRbt12(compor(), serie)).toEqual(serie);
  const c = compor({ manual, notas: [{ pa: '2026-09', total: 999 }] });
  expect(c.meses.map(m => m.pa)).toEqual(['2026-09', '2026-10']);
  expect(prepararConsumoRbt12(c)).toMatchObject({ rbt12: 600.18, receitaJanela: 100.03, origem: 'COMPOSICAO_MANUAL', elegivelCalculo: true });
  expect(prepararConsumoRbt12(c).evidencia.meses[0].manual).toMatchObject({ autorId: 'u', revisao: 1 });
  expect(prepararConsumoRbt12(compor({ manual: { ...manual, serie: serie.slice(1) } }))).toMatchObject({ rbt12: null, elegivelCalculo: false });
});
test.each([null, '', -1, 1.01, Number.MAX_SAFE_INTEGER + 1])('recusa valor ausente/inválido %p', valor => {
  expect(() => validarComposicaoManualRbt12(compor(), [{ ...serie[0], valorInternoCentavos: valor }])).toThrow();
});
test('recusa mês anterior à abertura, repetição, identidade alheia e documento substituído por manual', () => {
  expect(() => validarComposicaoManualRbt12(compor(), [{ ...serie[0], pa: '2026-08' }])).toThrow();
  expect(() => validarComposicaoManualRbt12(compor(), [serie[0], serie[0]])).toThrow();
  expect(() => manualRbt12DoEscopo(manual, { portalClientId: 'other', competencia: '2026-11', companyId: 'c' })).toThrow();
  const fontes = [{ id: 'd', competencia: '2026-10', situacao: 'VIGENTE', receitas: [{ pa: '2026-09', valorInterno: 100.01, valorExterno: 0.02 }] }];
  expect(() => validarComposicaoManualRbt12(compor({ fontes }), serie)).toThrow('não substitui');
  expect(compor({ fontes, manual }).totalDeclarado).toBe(100.03);
  fontes[0].receitas[0].valorInterno = 999;
  expect(prepararConsumoRbt12(compor({ fontes, manual }))).toMatchObject({ rbt12: null, elegivelCalculo: false, impedimentos: expect.arrayContaining(['2026-09:MANUAL_DIVERGE_DOCUMENTO']) });
});

import { validarTratamentosPgdas } from '../tratamentosTributariosPgdas.js';
import { montarEstabelecimentosGrupo } from '../grupoEstabelecimentosPgdas.js';
import { buildDeclaracaoPayload } from '../../../../application/fiscal/serpro/PgdasSimulacaoService.js';
import { hashCalculo } from '../../../../application/notas/apuracao/v2/CalculoConfirmado.js';

const cnpj = '11222333000181';
const competencia = '2026-10';
test.each([[1, 'valorInterno', 'valorExterno'], [3, 'valorExterno', 'valorInterno']])('legado %s omite somente mercado não aplicável sem alterar hash', (idAtividade, aplicavel, outro) => {
  const atividade = Object.freeze({ idAtividade, [aplicavel]: 100 });
  const hash = hashCalculo(atividade);
  expect(validarTratamentosPgdas(atividade, { competencia })).toEqual({});
  const payload = buildDeclaracaoPayload({ contribuinteCnpj: cnpj, competencia, atividades: [atividade] });
  expect(payload.declaracao.estabelecimentos[0].atividades[0].valorAtividade).toBe(100);
  expect(hashCalculo(atividade)).toBe(hash);
  expect(atividade).not.toHaveProperty(outro);
  expect(() => validarTratamentosPgdas({ idAtividade, [outro]: 0 }, { competencia })).toThrow();
});
test.each([false, null, ' ', [], undefined])('não coage valor inválido %p em nenhum mercado ou total', valor => {
  for (const idAtividade of [1, 3]) for (const campo of ['valorInterno', 'valorExterno']) {
    expect(() => validarTratamentosPgdas({ idAtividade, valorInterno: 0, valorExterno: 0, [campo]: valor })).toThrow();
    const atividade = { idAtividade, valorInterno: 0, valorExterno: 0, cnpjEstabelecimento: cnpj };
    const args = { competencia, grupoEstabelecimentos: { estabelecimentos: [{ cnpj }] }, atividades: [atividade],
      totaisEstabelecimentos: [{ cnpj, valorInterno: 0, valorExterno: 0 }], totaisConsolidados: { valorInterno: 0, valorExterno: 0 } };
    expect(() => montarEstabelecimentosGrupo({ ...args, totaisConsolidados: { ...args.totaisConsolidados, [campo]: valor } })).toThrow();
    expect(() => montarEstabelecimentosGrupo({ ...args, totaisEstabelecimentos: [{ ...args.totaisEstabelecimentos[0], [campo]: valor }] })).toThrow();
  }
});
test('zero explícito permanece válido e mercado incompatível é recusado', () => {
  expect(validarTratamentosPgdas({ idAtividade: 1, valorInterno: 0 })).toEqual({});
  expect(validarTratamentosPgdas({ idAtividade: 3, valorExterno: 0 })).toEqual({});
  expect(() => validarTratamentosPgdas({ idAtividade: 1, valorInterno: 0, valorExterno: 100 })).toThrow();
  expect(() => validarTratamentosPgdas({ idAtividade: 3, valorInterno: 100, valorExterno: 0 })).toThrow();
});

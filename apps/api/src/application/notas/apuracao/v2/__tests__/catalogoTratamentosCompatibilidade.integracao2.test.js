import { validarAtividadesTributariasPgdas } from '../../../../../modules/fiscal/domain/tratamentosTributariosPgdas.js';

const atividade = { idAtividade: 1, valorInterno: 100, valorExterno: 0 };
test('contrato legado sem catálogo mantém validações fiscais do domínio', () => {
  expect(validarAtividadesTributariasPgdas([atividade], { competencia: '2026-10', catalogo: undefined })).toEqual([atividade]);
  expect(() => validarAtividadesTributariasPgdas([{ ...atividade, idAtividade: 999 }], { competencia: '2026-10' })).toThrow();
  expect(() => validarAtividadesTributariasPgdas([{ ...atividade, valorExterno: 100 }], { competencia: '2026-10' })).toThrow();
});
test('catálogo efetivamente carregado restringe atividades à competência', () => {
  expect(() => validarAtividadesTributariasPgdas([atividade], { competencia: '2026-10', catalogo: [] })).toThrow();
  expect(() => validarAtividadesTributariasPgdas([atividade], { competencia: '2026-10', catalogo: [{ idAtividade: 11 }] })).toThrow();
  expect(validarAtividadesTributariasPgdas([atividade], { competencia: '2026-10', catalogo: [{ idAtividade: 1 }] })).toEqual([atividade]);
});

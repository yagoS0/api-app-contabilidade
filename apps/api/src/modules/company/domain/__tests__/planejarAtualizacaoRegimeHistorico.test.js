import { planejarAtualizacaoRegimeHistorico as planejar, conferirRevisaoCadastro } from '../planejarAtualizacaoRegimeHistorico.js';
const atual = { id: 'periodo-a', updatedAt: new Date('2026-01-01'), regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), vigenciaFim: null, impostos: ['ISS', 'PIS'], desoneracao: false };
const vazio = { criar: [], atualizar: [], excluir: [] };
test('conjunto idêntico com ou sem IDs não escreve nem altera revisão', () => {
  expect(planejar({ atuais: [atual], propostos: [{ ...atual, impostos: ['PIS', 'ISS'] }] })).toEqual(vazio);
  expect(planejar({ atuais: [atual], propostos: [{ ...atual, id: undefined, updatedAt: undefined }] })).toEqual(vazio);
  expect(planejar({ atuais: [atual], propostos: null })).toEqual(vazio);
});
test('edição real conserva identidade e exige revisão', () => {
  const propostos = [{ ...atual, vigenciaFim: new Date('2026-12-31') }];
  expect(() => planejar({ atuais: [atual], propostos })).toThrow();
  expect(planejar({ atuais: [atual], propostos, revisaoConferida: true })).toMatchObject({ criar: [], excluir: [], atualizar: [{ id: atual.id, data: { vigenciaFim: new Date('2026-12-31') } }] });
});
test('legado alterado, exclusão sem revisão, ID estranho e duplicado são recusados', () => {
  for (const propostos of [[], [{ ...atual, id: undefined, regime: 'LUCRO_REAL' }], [{ ...atual, id: 'outra-empresa' }], [atual, atual]]) expect(() => planejar({ atuais: [atual], propostos })).toThrow();
});
test('revisão obsoleta e troca de empresa não autorizam alterações', () => {
  expect(() => conferirRevisaoCadastro({ id: 'a', updatedAt: atual.updatedAt }, { expectedCompanyId: 'b', expectedCompanyUpdatedAt: atual.updatedAt })).toThrow();
  expect(() => conferirRevisaoCadastro({ id: 'a', updatedAt: atual.updatedAt }, { expectedCompanyId: 'a', expectedCompanyUpdatedAt: '2025-01-01' })).toThrow();
  expect(() => planejar({ atuais: [atual], propostos: [{ ...atual, updatedAt: '2025-01-01', regime: 'LUCRO_REAL' }], revisaoConferida: true })).toThrow();
});

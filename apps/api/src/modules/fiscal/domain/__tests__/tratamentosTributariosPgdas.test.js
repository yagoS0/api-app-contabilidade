import { opcoesTratamentosPgdas, validarTratamentosPgdas } from '../tratamentosTributariosPgdas.js';
const receita = extra => ({ idAtividade: 2, valorInterno: 100, valorExterno: 0,
  qualificacoesTributarias: [{ codigoTributo: 1005, id: 9 }], ...extra });

test('todos os IDs vigentes conservados e mercados oficiais', () => {
  for (let id = 1; id <= 43; id++) expect(opcoesTratamentosPgdas(id, '2026-12').vigente).toBe(true);
  expect(opcoesTratamentosPgdas(29).mercado).toBe('EXTERNO');
  expect(opcoesTratamentosPgdas(11).mercado).toBe('INTERNO');
});

test.each([0, 44, 900001])('ID inexistente %s é recusado sem flexibilizar catálogo', idAtividade => {
  expect(() => validarTratamentosPgdas(receita({ idAtividade }))).toThrow('Atividade PGDAS-D desconhecida');
});

test.each([false, [], '   ', null, undefined])('receita ausente ou coercível %j não vira zero', valor => {
  for (const campo of ['valorInterno', 'valorExterno']) expect(() => validarTratamentosPgdas(receita({ [campo]: valor }))).toThrow();
});

test('zeros explicitamente informados continuam válidos', () => {
  expect(validarTratamentosPgdas({ idAtividade: 14, valorInterno: '0', valorExterno: 0 })).toEqual({});
});
test('qualificação com referência local não envia referência ao provedor nem altera formulário', () => {
  const a = receita({ referenciasTributarias: [{ codigoTributo: 1005, tipo: 'qualificacoesTributarias', referencia: 'Fundamento conferido' }] });
  const antes = JSON.stringify(a);
  expect(validarTratamentosPgdas(a)).toEqual({ qualificacoesTributarias: [{ codigoTributo: 1005, id: 9 }] });
  expect(JSON.stringify(a)).toBe(antes);
});
test.each([
  { idAtividade: 1 }, { qualificacoesTributarias: [] },
  { qualificacoesTributarias: [{ codigoTributo: 1001, id: 9 }] },
  { qualificacoesTributarias: 'monofásico' },
  { qualificacoesTributarias: [{ codigoTributo: 1005, id: 9, fundamento: 'livre' }] },
  { valorInterno: 0, valorExterno: 100 },
  { exigibilidadesSuspensas: [{ codTributo: 1005, numeroProcesso: '123', uf: 'SP', vara: 1, existeDeposito: false, motivo: 1 }] },
])('recusa combinação não admitida %j', extra => expect(() => validarTratamentosPgdas(receita(extra))).toThrow());
test('suspensão conserva processo representável e bloqueia arredondamento/zeros iniciais', () => {
  const suspensao = numeroProcesso => receita({ exigibilidadesSuspensas: [{ codTributo: 1001, numeroProcesso, uf: 'SP', vara: '1', existeDeposito: false, motivo: 1 }] });
  expect(validarTratamentosPgdas(suspensao('123')).exigibilidadesSuspensas[0].numeroProcesso).toBe(123);
  for (const numero of ['9007199254740993', '00123', '1e3']) expect(() => validarTratamentosPgdas(suspensao(numero))).toThrow();
});
test('vigência, duplicidade e base de benefício são conferidas', () => {
  expect(() => validarTratamentosPgdas(receita(), { competencia: '2027-01' })).toThrow();
  expect(() => validarTratamentosPgdas(receita(), { catalogo: [] })).toThrow();
  expect(() => validarTratamentosPgdas(receita({ qualificacoesTributarias: [{ codigoTributo: 1005, id: 9 }, { codigoTributo: 1005, id: 9 }] }))).toThrow();
  expect(() => validarTratamentosPgdas(receita({ isencoes: [{ codTributo: 1007, identificador: 1, valor: 101 }] }))).toThrow();
});

import { politicaCalculoSimples, calcularRbt12Proporcional, calcularFatorRContextual } from '../politicaCalculoSimples.js';
test.each([
  ['2026-01', '2026-01', 1, 1200], ['2026-02', '2026-01', 1, 1200],
  ['2026-03', '2026-01', 2, 600], ['2026-12', '2026-01', 11, 109.09],
  ['2026-01', '2025-01', 12, 100], ['2026-02', '2025-01', 12, 100],
])('RBT12p %s desde %s: divisor e anualização', (competencia, inicioAtividade, meses, esperado) => {
  const p = politicaCalculoSimples({ competencia, inicioAtividade });
  expect(p.competencias).toHaveLength(meses);
  expect(calcularRbt12Proporcional(10000, p)).toBe(esperado);
});
test('abertura no meio do mês mantém o mês de existência e não dias proporcionais', () => {
  const p = politicaCalculoSimples({ competencia: '2026-11', inicioAtividade: '2026-04-13' });
  expect(p.competencias).toEqual(['2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10']);
  expect(calcularRbt12Proporcional(10584000, p)).toBe(181440);
});
test('2027 tem janela própria, primeira faixa e bloqueio independente do Fator R', () => {
  for (const competencia of ['2027-01', '2027-02']) expect(politicaCalculoSimples({ competencia, inicioAtividade: '2027-01' })).toMatchObject({ primeiraFaixa: true, competencias: [], fatorRHomologado: false });
  expect(politicaCalculoSimples({ competencia: '2027-03', inicioAtividade: '2027-01' }).competencias).toEqual(['2027-01']);
  const p = politicaCalculoSimples({ competencia: '2027-01', inicioAtividade: '2026-01' });
  expect(p.competencias).toHaveLength(11); expect(p.competencias.at(-1)).toBe('2026-11');
  expect(politicaCalculoSimples({ competencia: '2027-02', inicioAtividade: '2026-01' }).competencias).toHaveLength(12);
  expect(() => calcularFatorRContextual({ competencia: '2027-01', folha12m: 100, rbt12: 100 })).toThrow('homologação');
});
test.each([[0,0,.01,'V'],[10,0,.28,'III'],[0,10,.01,'V'],[2774,10000,.27,'V'],[2800,10000,.28,'III']])('Fator R comprovado %s/%s', (folha12m,rbt12,fatorR,anexoDecidido) => {
  expect(calcularFatorRContextual({competencia:'2026-11',inicioAtividade:'2026-04',folha12m,rbt12})).toMatchObject({fatorR,anexoDecidido});
});
test.each([null, undefined, '', NaN, -1])('desconhecido/inválido %s não vira zero', v => {
  expect(() => calcularFatorRContextual({folha12m:v,rbt12:100})).toThrow();
  expect(() => calcularFatorRContextual({folha12m:100,rbt12:v})).toThrow();
});
test('ambos zero no primeiro PA não recebe regra posterior por inferência', () => expect(() => calcularFatorRContextual({competencia:'2026-11',inicioAtividade:'2026-11',folha12m:0,rbt12:0})).toThrow('primeiro período'));
test('anualizar ambas as somas não altera Fator R', () => {
  const a=calcularFatorRContextual({folha12m:300,rbt12:1000}),b=calcularFatorRContextual({folha12m:900,rbt12:3000});
  expect(a.fatorR).toBe(b.fatorR);
});

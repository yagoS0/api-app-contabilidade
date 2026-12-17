import { resolverAnexosSn } from '../insumosSn.js';

const atividade = { idAtividade: 1, anexoImplicito: 'III', mercado: 'INTERNO', sujeitoFatorR: true, valorInterno: 100, valorExterno: 0 };
const entrada = () => ({ atividades: [{ ...atividade }], catalogo: [{ ...atividade }], competencia: '2026-10',
  rbt: { politica: { competencias: ['2026-09'] }, evidencia: { contextoTributario: { inicioAtividade: '2026-09-01' } } },
  insumos: [{ mes: '2026-09', natureza: 'RECEITA', mercado: 'INTERNO', valor: 10000 },
    { mes: '2026-09', natureza: 'RECEITA', mercado: 'EXTERNO', valor: 0 },
    { mes: '2026-09', natureza: 'FOLHA', valor: 2800 }] });

test('formulário sem anexo usa catálogo para atividade fixa e não modifica a entrada', () => {
  const e = entrada();
  e.atividades = [{ idAtividade: 1, anexoImplicito: 'I', valorInterno: 100 }];
  e.catalogo = [{ idAtividade: 1, anexoImplicito: 'I', mercado: 'INTERNO', sujeitoFatorR: false }];
  expect(resolverAnexosSn(e)[0]).toMatchObject({ anexo: 'I', mercado: 'INTERNO', sujeitoFatorR: false });
  expect(e.atividades[0]).not.toHaveProperty('anexo');
  expect(e.atividades[0]).not.toHaveProperty('valorExterno');
});

test.each([[2800, 'III'], [2799, 'V'], [0, 'V']])('Fator R usa janela real e motor contextual: folha %s', (folha, anexo) => {
  const e = entrada(); e.insumos[2].valor = folha;
  e.rbt.rbt12 = 1200; // Base anualizada não substitui a receita efetiva de 100.
  expect(resolverAnexosSn(e)[0].anexo).toBe(anexo);
});

test.each([
  e => { e.catalogo = []; },
  e => { e.atividades[0].mercado = 'EXTERNO'; },
  e => { e.atividades[0].valorExterno = 1; },
  e => { e.atividades[0].valorExterno = null; },
  e => { e.atividades[0].sujeitoFatorR = false; },
  e => { e.atividades[0].anexoImplicito = 'I'; },
  e => { e.atividades[0].anexo = 'V'; },
  e => { e.insumos.pop(); },
  e => { e.rbt.evidencia.contextoTributario.inicioAtividade = null; },
  e => { e.competencia = '2027-01'; },
])('recusa catálogo, mercado, anexo ou base não comprovados (%#)', alterar => {
  const e = entrada(); alterar(e);
  expect(() => resolverAnexosSn(e)).toThrow();
});

test('releitura usa catálogo atual e recusa anexo divergente previamente informado', () => {
  const e = entrada();
  const primeira = resolverAnexosSn(e);
  expect(resolverAnexosSn({ ...e, atividades: primeira })).toEqual(primeira);
  e.catalogo = [{ ...atividade, anexoImplicito: 'IV', sujeitoFatorR: false }];
  expect(() => resolverAnexosSn({ ...e, atividades: primeira })).toThrow();
});

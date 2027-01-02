import { buildDeclaracaoPayload } from '../PgdasSimulacaoService.js';

test('individual agrega ID e mantém parcelas/destino sem referências locais', () => {
  const a = { idAtividade: 1, valorInterno: 100, valorExterno: 0 };
  const r = buildDeclaracaoPayload({ contribuinteCnpj: '11222333000181', competencia: '2026-12', atividades: [a, a,
    { ...a, isencoes: [{ codTributo: 1007, identificador: 1, valor: 50 }], referenciasTributarias: [{ codigoTributo: 1007, tipo: 'isencoes', referencia: 'Lei local conferida' }] }],
    folhasSalario: [{ pa: '2026-11', valor: 0 }] });
  expect(r.declaracao.estabelecimentos[0].atividades).toHaveLength(1);
  expect(r.declaracao.estabelecimentos[0].atividades[0]).toMatchObject({ valorAtividade: 300, receitasAtividade: [{ valor: 200 }, { valor: 100, isencoes: [{ valor: 50 }] }] });
  expect(r.declaracao.folhasSalario).toEqual([{ pa: 202611, valor: 0 }]);
  expect(JSON.stringify(r)).not.toContain('Lei local');
});

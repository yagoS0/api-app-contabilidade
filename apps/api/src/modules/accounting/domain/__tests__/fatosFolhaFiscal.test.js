import { projetarFatosFolhaFiscal } from '../fatosFolhaFiscal.js';
const entry = { id: 'folha-a', portalClientId: 'empresa-a', competencia: '2026-10', tipo: 'FOLHA', subtipo: 'PROLABORE',
  status: 'CONFIRMADO', statusPagamento: 'PAGO', data: new Date('2026-10-29'), updatedAt: new Date('2026-11-01'),
  lines: [{ id: 'l1', tipo: 'D', conta: 'despesa-sintetica', valor: '7300.23' },
    { id: 'l2', tipo: 'C', conta: 'retencao-sintetica', valor: '803.02' },
    { id: 'l3', tipo: 'C', conta: 'passivo-sintetico', valor: '6497.21' }],
  baixas: [{ id: 'b1', portalClientId: 'empresa-a', openEntryId: 'folha-a', tipo: 'BAIXA',
    data: new Date('2026-10-30'), updatedAt: new Date('2026-10-30'), status: 'CONFIRMADO',
    lines: [{ tipo: 'D', valor: '6497.21' }, { tipo: 'C', valor: '6497.21' }] }] };
const projetar = lancamentos => projetarFatosFolhaFiscal({ portalClientId: 'empresa-a', lancamentos });

test('histórico e descrição identificam a entrada sem inferir natureza ou pagamento', () => {
  const r = projetar([{ ...entry, historico: 'Pró-labore pago integralmente', descricaoImportacao: 'Registro sintético importado' }]);
  expect(r.candidatos[0]).toMatchObject({ historico: 'Pró-labore pago integralmente', descricaoImportacao: 'Registro sintético importado',
    brutoCentavos: null, retidoCentavos: null, liquidoCentavos: null, valorPagoComprovadoCentavos: null, confirmada: false });
  expect(r.componentes).toEqual([]); expect(r.cobertura).toEqual([]);
});
test('preserva linhas e baixa sem inventar composição, declaração ou cobertura', () => {
  const r = projetar([entry]);
  expect(r.componentes).toEqual([]); expect(r.cobertura).toEqual([]);
  expect(r.candidatos[0]).toMatchObject({ brutoCentavos: null, retidoCentavos: null, liquidoCentavos: null,
    valorPagoComprovadoCentavos: null, dataPagamento: null, confirmada: false,
    linhas: [{ valorCentavos: 730023 }, { valorCentavos: 80302 }, { valorCentavos: 649721 }],
    baixas: [{ id: 'b1', dataRegistro: '2026-10-30' }] });
  expect(r.candidatos[0].impedimentos).toContain('DECLARACAO_FOLHA_NAO_VINCULADA');
});
test('estorno não desaparece e não vira pagamento positivo', () => {
  const r = projetar([{ ...entry, baixas: [...entry.baixas, { ...entry.baixas[0], id: 'e1', tipo: 'ESTORNO', estornoDeEntryId: 'b1' }] }]);
  expect(r.candidatos[0].impedimentos).toContain('ESTORNO_REGISTRADO');
  expect(r.componentes).toEqual([]); expect(r.candidatos[0].baixas).toHaveLength(2);
});
test('recusa identidades divergentes na origem e na baixa', () => {
  expect(() => projetar([{ ...entry, portalClientId: 'outra' }])).toThrow('Identidade');
  expect(() => projetar([{ ...entry, baixas: [{ ...entry.baixas[0], portalClientId: 'outra' }] }])).toThrow('Vínculo');
  expect(() => projetar([{ ...entry, baixas: [{ ...entry.baixas[0], openEntryId: 'outra' }] }])).toThrow('Vínculo');
});
test('ausência, valor inválido e truncamento não fabricam zero ou completude', () => {
  expect(projetar([])).toMatchObject({ candidatos: [], componentes: [], cobertura: [] });
  const r = projetarFatosFolhaFiscal({ portalClientId: 'empresa-a', limitado: true,
    lancamentos: [{ ...entry, lines: [{ tipo: 'D', valor: null }, { tipo: 'C', valor: '2.345' }] }] });
  expect(r.candidatos[0].linhas.map(l => l.valorCentavos)).toEqual([null, null]);
  expect(r.pendencias).toEqual([{ motivo: 'LEITURA_CONTABIL_LIMITADA' }]);
});

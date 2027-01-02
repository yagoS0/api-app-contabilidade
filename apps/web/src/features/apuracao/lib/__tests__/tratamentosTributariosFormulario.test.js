import { atividadeParaFormulario, validarTratamentosFormulario } from '../tratamentosTributariosFormulario';

const opcoes = { vigente: true, competencia: '2026-12', mercado: 'INTERNO', destino: { codigoOutroMunicipio: 'PROIBIDO' }, tributos: [{ codigoTributo: 1007, qualificacoes: [1, 8, 10], identificadoresBeneficio: [1, 2], motivosSuspensao: [1, 2, 3, 4, 5, 6] }] };
const receita = { idAtividade: 2, valorInterno: 100, valorExterno: 0 };
const validar = a => validarTratamentosFormulario(a, opcoes, '2026-12');
test('catálogo de outra competência não autoriza edição ou cálculo', () => {
  expect(validarTratamentosFormulario(receita, opcoes, '2027-01')).toMatch(/Catálogo/);
  expect(validarTratamentosFormulario(receita, null, '2026-12')).toMatch(/Catálogo/);
});
test('benefícios compatíveis usam bases distintas e não pressupõem zero', () => {
  const a = { ...receita, isencoes: [{ codTributo: 1007, identificador: 1, valor: '30' }], reducoes: [{ codTributo: 1007, identificador: 1, valor: '70', percentualReducao: '20' }] };
  expect(validar(a)).toBe('');
  expect(validar({ ...a, reducoes: [{ ...a.reducoes[0], valor: '71' }] })).toMatch(/bases distintas/);
  expect(validar({ ...a, reducoes: [{ ...a.reducoes[0], valor: '' }] })).toMatch(/base/);
  expect(validar({ ...a, qualificacoesTributarias: [{ codigoTributo: 1007, id: 8 }] })).toMatch(/incompatíveis/);
  expect(atividadeParaFormulario(a).reducoes[0].percentualReducao).toBe(20);
});
test('suspensão preserva vara textual e processo sem arredondamento', () => {
  const suspensao = { codTributo: 1007, numeroProcesso: '123456', uf: 'SP', vara: '2ª Vara', existeDeposito: false, motivo: 1 };
  expect(validar({ ...receita, exigibilidadesSuspensas: [suspensao] })).toBe('');
  for (const processo of ['9007199254740993', '00123', '1e5']) expect(validar({ ...receita, exigibilidadesSuspensas: [{ ...suspensao, numeroProcesso: processo }] })).toMatch(/perda/);
  expect(validar({ ...receita, exigibilidadesSuspensas: [{ ...suspensao, vara: '' }] })).toMatch(/vara/);
});
test('destino obrigatório e referências vinculadas, sem campos de UI', () => {
  expect(validarTratamentosFormulario(receita, { ...opcoes, destino: { codigoOutroMunicipio: 'OBRIGATORIO' } }, '2026-12')).toMatch(/município/);
  const a = { ...receita, qualificacoesTributarias: [{ codigoTributo: 1007, id: 8 }], referenciasTributarias: [{ codigoTributo: 1007, tipo: 'qualificacoesTributarias', referencia: 'Fundamento sintético' }], tratamentos: opcoes, expandido: true };
  expect(validar(a)).toBe('');
  expect(atividadeParaFormulario(a)).not.toHaveProperty('expandido');
  expect(atividadeParaFormulario(a)).not.toHaveProperty('tratamentos');
  expect(atividadeParaFormulario(a).referenciasTributarias).toEqual(a.referenciasTributarias);
  expect(validar({ ...a, qualificacoesTributarias: [] })).toMatch(/Referência/);
});

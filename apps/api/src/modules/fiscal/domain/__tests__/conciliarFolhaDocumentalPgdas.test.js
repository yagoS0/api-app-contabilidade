import { conciliarFolhaDocumentalPgdas } from '../conciliarFolhaDocumentalPgdas.js';
const evidencia = (valorCentavos, numeroDeclaracao = '1') => ({ competencia: '2026-10', numeroDeclaracao, serie: [{ mes: '2026-09', valorCentavos }] });
test('preserva zero documental e fontes concordantes sem confirmação', () => {
  expect(conciliarFolhaDocumentalPgdas([evidencia(0), evidencia(0, '2')], ['2026-09', '2026-10']))
    .toEqual([{ mes: '2026-09', situacao: 'DISPONIVEL', valorCentavos: 0, fontes: [
      { competencia: '2026-10', numeroDeclaracao: '1', valorCentavos: 0 },
      { competencia: '2026-10', numeroDeclaracao: '2', valorCentavos: 0 },
    ] }, { mes: '2026-10', situacao: 'AUSENTE', valorCentavos: null, fontes: [] }]);
});
test('divergência não seleciona silenciosamente uma fonte; erro não vira zero', () => {
  expect(conciliarFolhaDocumentalPgdas([evidencia(100), evidencia(200, '2')], ['2026-09'])[0])
    .toMatchObject({ situacao: 'CONFLITO', valorCentavos: null, fontes: [{ valorCentavos: 100 }, { valorCentavos: 200 }] });
  expect(conciliarFolhaDocumentalPgdas([{ ...evidencia(0), erro: 'FOLHA_NAO_INFORMADA' }], ['2026-09'])[0])
    .toMatchObject({ situacao: 'AUSENTE', valorCentavos: null });
});

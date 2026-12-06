import { evidenciaOpcaoApuracao } from '../evidenciaOpcaoApuracao.js';
const scope = { portalClientId: 'empresa', competencia: '2026-11' };
const documento = rawText => ({ ...scope, serproSyncStatus: 'SUCCESS', pgdasNumeroDeclaracao: 'decl-1', pgdasDeclaracaoFileId: 'file-1', metadata: { dados: { numeroDeclaracao: 'decl-1' }, parsedPgdas: { rawText } } });
test('sugere somente opção explícita vinculada ao documento e competência', () => {
  const d = documento('(PA): 11/2026\nRegime de Apuração: Caixa');
  expect(evidenciaOpcaoApuracao(d, scope).valor).toBe('CAIXA');
  expect(evidenciaOpcaoApuracao(d, { ...scope, portalClientId: 'outra' }).valor).toBeNull();
  expect(evidenciaOpcaoApuracao({ ...d, pgdasNumeroDeclaracao: 'decl-2' }, scope).valor).toBeNull();
  expect(evidenciaOpcaoApuracao(documento('(PA): 10/2026\nRegime de Apuração: Caixa'), scope).valor).toBeNull();
});
test.each(['RPA - Regime de Competência', 'Regime de Apuração: Caixa\nRegime de Apuração: Competência', 'Sem informação'])('não presume opção: %s', texto => {
  expect(evidenciaOpcaoApuracao(documento(`(PA): 11/2026\n${texto}`), scope).valor).toBeNull();
});

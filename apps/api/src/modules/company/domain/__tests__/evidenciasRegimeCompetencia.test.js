import { projetarEvidenciasRegime as projetar } from '../evidenciasRegimeCompetencia.js';
const base = { companyId: 'portal-a', competencia: '2026-11', company: { id: 'legacy-a', regimeTributario: 'SIMPLES' },
  historico: [], cadastro: null, regime: null, documentos: [] };
test('PGDAS de outubro não comprova novembro nem transforma cadastro atual em histórico', () => {
  const result = projetar({ ...base, documentos: [{ competencia: '2026-10', verificacao: 'VERIFICADO', cobertura: '2026-10' }] });
  expect(result.regime).toBeNull();
  expect(result.lacunas).toHaveLength(2);
  expect(result.somenteLeitura).toBe(true);
});
test('identificadores sem conteúdo verificado não eliminam lacuna documental', () => {
  expect(projetar({ ...base, documentos: [{ id: 'arquivo', competencia: '2026-11', verificacao: 'NAO_VERIFICADO' }] }).lacunas).toHaveLength(2);
});
test('vigências e revisão preservadas; documentos não confirmam automaticamente regime', () => {
  const historico = [{ id: 'h', updatedAt: '2026-12-07', regime: 'SIMPLES', vigenciaInicio: '2026-01-01', vigenciaFim: '2026-10-31' }];
  const result = projetar({ ...base, historico, documentos: [{ competencia: '2026-11', verificacao: 'VERIFICADO' }], limitado: true, rejeitados: 1 });
  expect(result.vigencias[0]).toMatchObject({ id: 'h', revisao: '2026-12-07', fim: '2026-10-31' });
  expect(result.regime).toBeNull();
  expect(result.lacunas.join(' ')).toMatch(/limitada/);
  expect(result.lacunas.join(' ')).toMatch(/incompatível/);
});

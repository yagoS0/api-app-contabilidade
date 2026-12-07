import { comporHistoricoRbt12, janelaRbt12 } from '../composicaoHistoricaRbt12.js';
const competencia = '2026-11';
const fonte = (receitas, extra = {}) => ({ id: 'v1', competencia, situacao: 'VIGENTE', receitas, ...extra });
const mes = (pa = '2026-10', valorInterno = 100, valorExterno = 0) => ({ pa, valorInterno, valorExterno });
test('12 meses anteriores, total exato e nenhuma autorização de cálculo', () => {
  const janela = janelaRbt12(competencia);
  expect(janela).toHaveLength(12); expect(janela[0]).toBe('2025-11'); expect(janela[11]).toBe('2026-10');
  const r = comporHistoricoRbt12({ competencia, fontes: [fonte([...janela.map(pa => mes(pa, 10.01)), mes(competencia, 999)])] });
  expect(r.totalDeclarado).toBe(120.12); expect(r.coberturaCompleta).toBe(true); expect(r.autorizaCalculo).toBe(false);
});
test('zero explícito não preenche lacunas nem soma declaração e notas', () => {
  const r = comporHistoricoRbt12({ competencia, fontes: [fonte([mes('2026-10', 0)])], notas: [{ pa: '2026-10', total: 50 }] });
  expect(r.meses[11]).toMatchObject({ declarada: { total: 0 }, documental: 50, divergencia: true });
  expect(r.meses[0]).toMatchObject({ declarada: null, documental: null, situacao: 'LACUNA' });
  expect(r.totalDeclarado).toBeNull(); expect(r.mesesDeclarados).toBe(1);
});
test('substituída nunca prevalece; versões concorrentes divergentes exigem conferência', () => {
  const vigente = fonte([mes()], { competencia: '2026-10' });
  const antiga = fonte([mes('2026-10', 200)], { id: 'old', situacao: 'SUBSTITUIDA' });
  expect(comporHistoricoRbt12({ competencia, fontes: [antiga, vigente] }).meses[11].declarada.total).toBe(100);
  expect(comporHistoricoRbt12({ competencia, fontes: [vigente, fonte([mes('2026-10', 200)])] }).meses[11].situacao).toBe('CONFLITO');
  expect(comporHistoricoRbt12({ competencia, fontes: [vigente, fonte([], { competencia: '2026-10', situacao: 'INCONCLUSIVA' })] }).meses[11].declarada).toBeNull();
});
test('abertura delimita existência e notas incompletas não provam cobertura', () => {
  const r = comporHistoricoRbt12({ competencia, abertura: '2026-08-10', fontes: [fonte([mes('2026-09', 10, null)])], notasLimitadas: true, notas: [{ pa: '2026-10', total: 20 }] });
  expect(r.meses.map(m=>m.pa)).toEqual(['2026-08','2026-09','2026-10']);
  expect(r.meses[0]).toMatchObject({ situacao: 'LACUNA', declarada: null });
  expect(r.meses[2].documental).toBeNull(); expect(r.totalDeclarado).toBeNull(); expect(r.mesesDeclarados).toBe(0);
});
test.each(['2026-13', '2026-00', 'x', '2026-1'])('competência inválida %s', pa => expect(() => janelaRbt12(pa)).toThrow('Competência inválida'));

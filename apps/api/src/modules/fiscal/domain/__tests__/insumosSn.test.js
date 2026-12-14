import { centavosSn, insumosMensaisSn, conferirBaseSn } from '../insumosSn.js';

const rbt = () => ({ elegivelCalculo: true, manifesto: 'a'.repeat(64),
  politica: { competencias: ['2026-09'] }, detalhePorMes: [{ pa: '2026-09', valorInterno: 12.34, valorExterno: 0 }],
  evidencia: { meses: [{ pa: '2026-09', manual: { autorId: 'contador', revisao: 2 }, motivos: [] }] } });
test('preserva centavos e zero explícito, recusando ausência e fração de centavo', () => {
  expect(centavosSn('12.34')).toBe(1234);
  expect(centavosSn(0)).toBe(0);
  for (const valor of [null, undefined, '', ' ', true, -1, Infinity, 0.001]) expect(() => centavosSn(valor)).toThrow();
});
test('consome a janela do motor e a autoria manual sem exigir anexo documental', () => {
  const linhas = insumosMensaisSn({ rbt: rbt() });
  expect(linhas.map(l => [l.mes,l.mercado,l.valor])).toEqual([['2026-09','INTERNO',1234],['2026-09','EXTERNO',0]]);
  expect(linhas[0].fonte.manual.autorId).toBe('contador');
});
test('recusa lacuna, mês repetido e fonte sem prova', () => {
  const ausente = rbt(); delete ausente.detalhePorMes[0].valorExterno;
  expect(() => insumosMensaisSn({ rbt: ausente })).toThrow();
  const duplicada = rbt(); duplicada.detalhePorMes.push({ ...duplicada.detalhePorMes[0] });
  expect(() => insumosMensaisSn({ rbt: duplicada })).toThrow();
  const semAutor = rbt(); delete semAutor.evidencia.meses[0].manual.autorId;
  expect(() => insumosMensaisSn({ rbt: semAutor })).toThrow();
});
test('uma folha por mês sem zero inventado', () => {
  expect(insumosMensaisSn({ rbt: rbt(), folhas: [{ pa:'2026-09',valor:0 }] }).filter(l => l.natureza === 'FOLHA')).toHaveLength(1);
  expect(() => insumosMensaisSn({ rbt: rbt(), folhas: [{ pa:'2026-09' }] })).toThrow();
  expect(() => insumosMensaisSn({ rbt: rbt(), folhas: [{ pa:'2026-09',valor:0 },{ pa:'2026-09',valor:0 }] })).toThrow();
});
test('cobertura PJ exige todos os estabelecimentos sem somar outra vez o total oficial', () => {
  const insumo = { valor: 1234 }, vinculos = [{ id:'matriz' },{ id:'filial' }];
  const base = { estado:'CONFIRMADA', valor:'1234', cobertura:[
    { vinculo_id:'matriz',valor:1234,hash:'a'.repeat(64) },{ vinculo_id:'filial',valor:0,hash:'b'.repeat(64) }] };
  expect(conferirBaseSn(base,insumo,vinculos)).toBe(base);
  expect(() => conferirBaseSn({ ...base,cobertura:base.cobertura.slice(0,1) },insumo,vinculos)).toThrow();
  expect(() => conferirBaseSn({ ...base,valor:'2468' },insumo,vinculos)).toThrow();
  expect(() => conferirBaseSn({ ...base,estado:'CONFLITO' },insumo,vinculos)).toThrow();
  expect(() => conferirBaseSn({ ...base,cobertura:[base.cobertura[0],base.cobertura[0]] },insumo,vinculos)).toThrow();
});

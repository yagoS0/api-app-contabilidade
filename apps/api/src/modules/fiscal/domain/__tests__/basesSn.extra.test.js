import { consolidarParcelasBaseSn, revisaoBaseSn, parcelasLocaisSn, insumosMensaisSn } from '../insumosSn.js';

const h = n => String(n).repeat(64);
const insumo = (valor = 300, natureza = 'RECEITA', mercado = 'INTERNO', mes = '2026-09') => ({ valor, natureza, mercado, mes });
const vinculos = [{ id: 'matriz' }, { id: 'filial1' }, { id: 'filial2' }];
const parcelas = () => [{ vinculo_id: 'matriz', valor: 100, hash: h('a') },
  { vinculo_id: 'filial1', valor: 200, hash: h('b') }, { vinculo_id: 'filial2', valor: 0, hash: h('c') }];

test('consolida várias filiais e zero explícito sem adicionar novamente o total PJ', () => {
  const cobertura = consolidarParcelasBaseSn(insumo(), vinculos, parcelas());
  expect(cobertura.reduce((s, p) => s + p.valor, 0)).toBe(300);
  expect(cobertura.find(p => p.vinculo_id === 'filial2').valor).toBe(0);
  expect(() => consolidarParcelasBaseSn(insumo(600), vinculos, parcelas())).toThrow(expect.objectContaining({ code: 'SN_BASE_MERCADO_DIVERGENTE', mes: '2026-09', natureza: 'RECEITA' }));
});

test.each(['RECEITA', 'FOLHA'])('%s incompleta, sobreposta ou nula não vira base PJ', natureza => {
  const i = insumo(300, natureza);
  expect(() => consolidarParcelasBaseSn(i, vinculos, parcelas().slice(0, 2))).toThrow(expect.objectContaining({ code: 'SN_BASE_COBERTURA_INCOMPLETA', natureza }));
  expect(() => consolidarParcelasBaseSn(i, vinculos, [parcelas()[0], parcelas()[0], parcelas()[2]])).toThrow();
  expect(() => consolidarParcelasBaseSn(i, vinculos, parcelas().map(p => ({ ...p, valor: null })))).toThrow(expect.objectContaining({ code: 'SN_BASE_PARCELA_NAO_COMPROVADA' }));
});

test('vigência mensal usa exatamente os participantes daquele mês', () => {
  expect(consolidarParcelasBaseSn(insumo(100, 'RECEITA', 'INTERNO', '2026-08'), [{ id: 'matriz' }], [parcelas()[0]])).toHaveLength(1);
  expect(() => consolidarParcelasBaseSn(insumo(), vinculos, [parcelas()[0]])).toThrow();
  expect(() => consolidarParcelasBaseSn(insumo(), [{ id: 'matriz' }, { id: 'nova-filial' }], parcelas().slice(0, 2))).toThrow();
});

test('mercados são reconciliados independentemente, inclusive externo zero', () => {
  expect(() => consolidarParcelasBaseSn(insumo(0, 'RECEITA', 'EXTERNO'), vinculos, parcelas())).toThrow();
  expect(consolidarParcelasBaseSn(insumo(0, 'RECEITA', 'EXTERNO'), vinculos, parcelas().map(p => ({ ...p, valor: 0 })))).toHaveLength(3);
});

test.each([1, 3])('replay e alteração de fonte com total igual, %i estabelecimentos', quantidade => {
  const cobertura = parcelas().slice(0, quantidade);
  const i = insumo(cobertura.reduce((s, p) => s + p.valor, 0));
  const base = { id: 'base', rev: '4', estado: 'CONFIRMADA', valor: String(i.valor), cobertura, hash_fonte: h('d') };
  expect(revisaoBaseSn(base, i, [...cobertura].reverse(), h('d'))).toEqual({ base, anterior: null });
  expect(revisaoBaseSn(base, i, cobertura, h('e'))).toEqual({ base: null, anterior: { id: 'base', rev: '4' } });
  expect(revisaoBaseSn(base, i, cobertura.map((p, n) => n ? p : { ...p, hash: h('f') }), h('d')).base).toBeNull();
  expect(revisaoBaseSn(base, insumo(i.valor + 1), cobertura, h('d')).base).toBeNull();
});

test('RBT12 manual dispensa documento e conserva revisão da fonte', () => {
  const rbt = { elegivelCalculo: true, manifesto: h('a'), politica: { competencias: ['2026-09'] },
    detalhePorMes: [{ pa: '2026-09', valorInterno: 0, valorExterno: 0 }],
    evidencia: { meses: [{ pa: '2026-09', manual: { autorId: 'contador', revisao: 2 }, motivos: [] }] } };
  expect(insumosMensaisSn({ rbt }).map(l => l.valor)).toEqual([0, 0]);
  expect(insumosMensaisSn({ rbt })[0].fonte.manual.revisao).toBe(2);
});

test('SEM_MOVIMENTO exige declaração independente da soma zero', () => {
  const entrada = { competencia: '2026-09', grupoEstabelecimentos: { estabelecimentos: [{ cnpj: '12345678000100' }] },
    atividades: [], totaisEstabelecimentos: [{ cnpj: '12345678000100', valorInterno: 0, valorExterno: 0 }],
    totaisConsolidados: { valorInterno: 0, valorExterno: 0 } };
  expect(() => parcelasLocaisSn(entrada)).toThrow(expect.objectContaining({ code: 'SN_ZERO_NAO_CONFIRMADO' }));
  expect(parcelasLocaisSn({ ...entrada, semMovimento: true })[0]).toMatchObject({ movimento: 'SEM_MOVIMENTO', provaZero: { confirmado: true } });
  expect(parcelasLocaisSn({ ...entrada, totaisEstabelecimentos: [{ ...entrada.totaisEstabelecimentos[0], semMovimento: true }] })[0].movimento).toBe('SEM_MOVIMENTO');
});

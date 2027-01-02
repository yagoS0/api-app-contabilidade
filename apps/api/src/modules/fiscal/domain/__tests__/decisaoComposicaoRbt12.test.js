import { comporHistoricoRbt12, prepararConsumoRbt12, janelaRbt12 } from '../composicaoHistoricaRbt12.js';
import { validarDecisaoRbt12 } from '../decisaoComposicaoRbt12.js';

const competencia = '2026-10', portalClientId = 'empresa-sintetica-73', manifestoFontes = 'a'.repeat(64);
const contextoTributario = { inicioAtividade: '2020-01', regimeDoPeriodo: 'SIMPLES_NACIONAL', opcao: 'COMPETENCIA' };
const receitas = janelaRbt12(competencia).map(pa => ({ pa, valorInterno: 321.45, valorExterno: 12.34 }));
const fontes = [
  { id: 'extrato-a', competencia: '2026-09', numeroDeclaracao: 'declaracao-a', situacao: 'VIGENTE', receitas },
  { id: 'extrato-b', competencia: '2026-10', numeroDeclaracao: 'declaracao-b', situacao: 'VIGENTE', receitas: [{ pa: '2026-05', valorInterno: 0, valorExterno: 7.89 }] },
];
const decisao = { versao: 1, portalClientId, competencia, mesHistorico: '2026-05', manifesto: manifestoFontes,
  fonteId: 'extrato-b', fonteCompetencia: '2026-10', valorInterno: 0, valorExterno: 7.89, revisao: 1,
  autorId: 'contador-sintetico', confirmadoEm: '2026-12-07T12:00:00Z', referencia: 'Página 3', motivo: 'Conferência documental' };
function compor(d = null, extra = {}) {
  const entrada = { portalClientId, competencia, fontes, abertura: '2020-01-01', manifestoFontes, contextoTributario,
    decisoes: { atuais: d ? [d] : [], historico: d ? [d] : [] }, ...extra };
  return { ...comporHistoricoRbt12(entrada), portalClientId, fontes: entrada.fontes, contextoTributario: entrada.contextoTributario };
}
test('nenhuma maioria/recência resolve; escolha humana conserva o par zero/externo e as fontes', () => {
  const antes = JSON.stringify(fontes);
  expect(prepararConsumoRbt12(compor()).elegivelCalculo).toBe(false);
  const r = compor(decisao), mes = r.meses.find(m => m.pa === '2026-05');
  expect(mes.declarada).toEqual({ valorInterno: 0, valorExterno: 7.89, total: 7.89 });
  expect(mes.candidatos).toHaveLength(2);
  expect(mes.decisao.situacao).toBe('VIGENTE');
  expect(prepararConsumoRbt12(r).elegivelCalculo).toBe(true);
  expect(prepararConsumoRbt12(r).evidencia.meses.find(m => m.pa === '2026-05').decisao.autorId).toBe('contador-sintetico');
  expect(JSON.stringify(fontes)).toBe(antes);
});
test.each([
  { portalClientId: 'outra' }, { competencia: '2026-11' }, { mesHistorico: '2026-06' },
  { manifesto: 'b'.repeat(64) }, { fonteId: 'outra' }, { fonteCompetencia: '2026-08' },
  { valorInterno: 321.45 }, { valorExterno: 0 }, { autorId: null }, { versao: 2 },
])('decisão incompatível não libera receita: %j', delta => {
  const r = compor({ ...decisao, ...delta });
  expect(prepararConsumoRbt12(r).elegivelCalculo).toBe(false);
  expect(r.meses.find(m => m.pa === '2026-05').motivos).toContain('VALORES_DIVERGENTES');
});
test.each([
  { limitado: true }, { notasLimitadas: true },
  { fontes: [...fontes, { id: 'incerta', competencia: '2026-05', situacao: 'INCONCLUSIVA' }] },
  { fontes: [...fontes, { id: 'ilegivel', competencia: '2026-07', situacao: 'VIGENTE', erro: 'RECEITAS_NAO_LEGIVEIS' }] },
  { contextoTributario: { ...contextoTributario, opcao: 'CAIXA' } },
  { contextoTributario: { ...contextoTributario, inicioAtividade: null } },
])('não contorna impedimentos de outras evidências: %j', extra => {
  const mes = compor(decisao, extra).meses.find(m => m.pa === '2026-05');
  expect(mes.podeConferir).toBe(false); expect(mes.decisao.situacao).toBe('OBSOLETA'); expect(mes.declarada).toBeNull();
});
test('cobertura incompleta continua bloqueando mesmo após decisão válida de outro mês', () => {
  const r = compor(decisao, { fontes: [{ ...fontes[0], receitas: receitas.slice(1) }, fontes[1]] });
  expect(r.meses.find(m => m.pa === '2026-05').declarada).not.toBeNull();
  expect(prepararConsumoRbt12(r).elegivelCalculo).toBe(false);
});
test('comando não aceita valor arbitrário nem ausência de confirmação', () => {
  const e = { ...decisao, confirmado: true, revisaoEsperada: 0, chaveIdempotencia: 'pedido-sintetico-123' };
  expect(() => validarDecisaoRbt12(e)).toThrow();
  delete e.valorInterno; delete e.valorExterno;
  expect(() => validarDecisaoRbt12(e)).not.toThrow();
  expect(() => validarDecisaoRbt12({ ...e, confirmado: false })).toThrow();
});

test('manual sem documento e decisão documental coexistem sem somar fontes e conservam autoria', () => {
  const paManual = receitas[0].pa;
  const manual = { revisao: 3, autorId: 'contador-manual', registradoEm: '2026-12-12T12:00:00Z',
    serie: [{ pa: paManual, valorInternoCentavos: 0, valorExternoCentavos: 500 }] };
  const r = compor(decisao, { manual, fontes: [{ ...fontes[0], receitas: receitas.slice(1) }, fontes[1]] });
  const consumo = prepararConsumoRbt12(r);
  expect(consumo.elegivelCalculo).toBe(true);
  expect(consumo.origem).toBe('COMPOSICAO_MANUAL');
  expect(consumo.receitaJanela).toBe(3350.79);
  expect(consumo.evidencia.meses.find(m => m.pa === paManual)).toMatchObject({
    origem: 'MANUAL_APURACAO', manual: { revisao: 3, autorId: 'contador-manual' },
    declarada: { valorInterno: 0, valorExterno: 5 },
  });
  expect(consumo.evidencia.meses.find(m => m.pa === '2026-05').decisao.autorId).toBe('contador-sintetico');
});

test('decisão documental não oculta divergência de valor manual persistido', () => {
  const manual = { revisao: 2, autorId: 'contador-manual', registradoEm: '2026-12-12T12:00:00Z',
    serie: [{ pa: '2026-05', valorInternoCentavos: 100, valorExternoCentavos: 0 }] };
  const r = compor(decisao, { manual });
  expect(r.meses.find(m => m.pa === '2026-05').motivos).toContain('MANUAL_DIVERGE_DOCUMENTO');
  expect(prepararConsumoRbt12(r).elegivelCalculo).toBe(false);
  expect(r.meses.find(m => m.pa === '2026-05').manual.revisao).toBe(2);
});

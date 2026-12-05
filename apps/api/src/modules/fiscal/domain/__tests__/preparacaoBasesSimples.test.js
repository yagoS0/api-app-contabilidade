import { prepararBasesSimples, prepararContextoFolhaSimples } from '../preparacaoBasesSimples.js';
import { interpretarContextoMensalFs12 } from '../contextoMensalFs12.js';
import { determinarPoliticaDeclaratoriaFs12 } from '../politicaDeclaratoriaFs12.js';

const company = { id: 'c', dataAbertura: new Date('2020-01-01'), regimeTributario: 'SIMPLES', regimeHistorico: [
  { id: 'h', companyId: 'c', regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), updatedAt: new Date('2026-01-01') },
] };
function folha(c = company, confirmacao) {
  const contexto = interpretarContextoMensalFs12(c, '2026-11');
  return prepararContextoFolhaSimples({ contexto, politica: determinarPoliticaDeclaratoriaFs12(contexto), contextoRevisao: 'atual', confirmacao });
}
test.each([
  { ...company, dataAbertura: null },
  { ...company, regimeHistorico: [] },
  { ...company, regimeHistorico: [{ ...company.regimeHistorico[0], vigenciaInicio: new Date('2026-11-02') }] },
  { ...company, regimeHistorico: [...company.regimeHistorico, { ...company.regimeHistorico[0], id: 'sobreposto' }] },
])('contexto incompleto precede folha, sem fallback do regime atual', c => {
  const out = folha(c);
  expect(out.permitePrepararFolha).toBe(false);
  expect(out.itens).toEqual(expect.arrayContaining([expect.objectContaining({ natureza: 'CADASTRO', acao: { destino: 'CADASTRO_EMPRESA', rotulo: 'Conferir abertura e vigências' } })]));
  expect(out.itens.some(i => i.acao?.destino === 'FOLHA')).toBe(false);
  expect(out.autorizaCalculo).toBe(false);
});
test('folha ausente e contexto substituído têm ações próprias; zero confirmado não vira ausência', () => {
  expect(folha().itens[0].codigo).toBe('FS12_CONFIRMACAO_AUSENTE');
  expect(folha(company, { contextoRevisao: 'antigo' }).itens[0].codigo).toBe('FS12_CONTEXTO_ALTERADO');
  expect(folha(company, { contextoRevisao: 'atual', totalCentavos: 0 }).itens).toEqual([]);
});
test('fontes ausentes são configuração; fontes distintas são limite do atalho, sem presumir receita zero', () => {
  const input = { regime: 'SIMPLES', cadastro: { regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA' } };
  expect(prepararBasesSimples(input).itens[0]).toMatchObject({ natureza: 'CONFIGURACAO', acao: { destino: 'FONTES_RECEITA' } });
  expect(prepararBasesSimples({ ...input, fontes: ['NFSE', 'NFE'] }).itens[0]).toMatchObject({ natureza: 'INTEGRACAO', acao: { destino: 'APURACAO' } });
  expect(prepararBasesSimples({ ...input, fontes: ['NFSE'], base: { receita: 0, rbt12: 0, rbt12Origem: 'EXTRATO_PGDAS' } }).itens).toEqual([]);
  const out = prepararBasesSimples({ ...input, fontes: ['NFSE'], base: { receita: null, rbt12: null } });
  expect(out.itens.map(i => i.codigo)).toEqual(['RECEITA_A_CONFERIR', 'RBT12_A_RECUPERAR']);
  expect(out.autorizaCalculo).toBe(false);
});

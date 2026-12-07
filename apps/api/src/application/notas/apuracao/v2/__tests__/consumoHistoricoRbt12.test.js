jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: {
  cadastroFiscal: { findUnique: jest.fn() }, filaPendencia: { count: jest.fn() }, portalInvoice: { findMany: jest.fn() },
} }));
jest.mock('../../../../../composition/composicaoRbt12.js', () => ({ comDocumentosRbt12: run => run(), consultarComposicaoRbt12: jest.fn() }));
jest.mock('../AliquotaResolver.js', () => ({ resolverAliquota: jest.fn(), calcularAliquotaEfetiva: jest.fn(), AliquotaResolverError: class extends Error {} }));
import { prisma } from '../../../../../infrastructure/db/prisma.js';
import { consultarComposicaoRbt12 } from '../../../../../composition/composicaoRbt12.js';
import { resolverAliquota, calcularAliquotaEfetiva } from '../AliquotaResolver.js';
import { calcularApuracaoLocal } from '../MotorApuracaoService.js';
import { getRbt12 } from '../RbtExtratoService.js';
import { comporHistoricoRbt12, janelaRbt12 } from '../../../../../modules/fiscal/domain/composicaoHistoricaRbt12.js';
import { criarConsultaComposicaoRbt12 } from '../../../../../modules/fiscal/application/consultarComposicaoRbt12.js';
import { criarLeituraDocumentoRbt12 } from '../../../../../modules/fiscal/infrastructure/documentos/leituraDocumentoRbt12.js';

const entrada = { portalClientId: 'sintetica', competencia: '2026-11', persistir: false };
const contextoTributario = { empresaId: 'company', inicioAtividade: '2020-01', regimeDoPeriodo: 'SIMPLES_NACIONAL', opcao: 'COMPETENCIA', opcaoRevisao: 1 };
const receitas = janelaRbt12(entrada.competencia).map(pa => ({ pa, valorInterno: 10.01, valorExterno: 2.02 }));
const fonte = { id: 'v1', competencia: '2026-10', numeroDeclaracao: 'd1', situacao: 'VIGENTE', receitas };
function composicao(fontes = [fonte], extra = {}) {
  return { ...comporHistoricoRbt12({ competencia: entrada.competencia, fontes, ...extra }),
    portalClientId: entrada.portalClientId, contextoTributario, fontes, ...extra };
}
const ler = c => getRbt12({ ...entrada, consultar: async () => c });

test('motor efetivamente usa a composição no resolvedor de faixa e na alíquota; lacuna impede a conta', async () => {
  prisma.cadastroFiscal.findUnique.mockResolvedValue({ regime: 'SIMPLES_NACIONAL' });
  prisma.filaPendencia.count.mockResolvedValue(0);
  prisma.portalInvoice.findMany.mockResolvedValue([{ total: 100, itens: [{ valor: 100, tipoReceita: 'SERVICO_ANEXO_III' }] }]);
  consultarComposicaoRbt12.mockResolvedValue(composicao());
  resolverAliquota.mockResolvedValue({ aliquotaNominal: 0.06, parcelaDeduzir: 0, faixa: 1, vigenciaInicio: new Date('2020-01-01') });
  calcularAliquotaEfetiva.mockReturnValue(0.06);
  const r = await calcularApuracaoLocal(entrada);
  expect(r).toMatchObject({ ok: true, rbt12: 144.36, dasCalculadoLocal: 6, persistido: false });
  expect(resolverAliquota).toHaveBeenCalledWith({ anexo: 'III', rbt12: 144.36, dataReferencia: new Date('2026-11-01') });
  expect(calcularAliquotaEfetiva).toHaveBeenCalledWith({ rbt12: 144.36, aliquotaNominal: 0.06, parcelaDeduzir: 0 });
  resolverAliquota.mockClear();
  consultarComposicaoRbt12.mockResolvedValue(composicao([{ ...fonte, receitas: receitas.slice(1) }]));
  expect(await calcularApuracaoLocal(entrada)).toMatchObject({ ok: false, blockers: [{ tipo: 'RBT12_NAO_COMPROVADO' }] });
  expect(resolverAliquota).not.toHaveBeenCalled();
});

test('consome a segregação histórica exata, sem somar notas nem promover simulação', async () => {
  const db = { rbtExtratoCache: { findUnique: jest.fn(async () => ({ origem: 'SIMULACAO', rbt12: 999999 })) } };
  const r = await getRbt12({ ...entrada, db, consultar: async () => composicao([fonte], { notas: [{ pa: '2026-10', total: 999 }] }) });
  expect(r.rbt12).toBe(144.36); expect(r.detalhePorMes).toEqual(receitas);
  expect(r.evidencia.fontes[0]).toMatchObject({ id: 'v1', numeroDeclaracao: 'd1' });
  expect(db.rbtExtratoCache.findUnique).not.toHaveBeenCalled();
});

test('PDF recuperado pelo módulo PR327 alimenta o mesmo consumidor', async () => {
  const interno = receitas.map(r => `${r.pa.slice(5)}/${r.pa.slice(0, 4)} 10,01`).join(' ');
  const externo = receitas.map(r => `${r.pa.slice(5)}/${r.pa.slice(0, 4)} 2,02`).join(' ');
  const downloadBuffer = jest.fn(async () => Buffer.from('%PDF-1.4 sintético'));
  const consultar = criarConsultaComposicaoRbt12({
    lerFontes: async () => ({ contextoTributario, fontes: [{ ...fonte, receitas: undefined, portalClientId: 'sintetica', cnpj: '12345678000190', numeroDeclaracao: '12345678000190202610001',
      storageKey: 'serpro/pgdas/sintetica/2026-10/PGDAS_DECLARACAO-fixture.pdf' }], notas: [] }),
    lerDocumento: criarLeituraDocumentoRbt12({ downloadBuffer, parsePdf: async () => ({ numpages: 1,
      text: `CNPJ da Matriz: 12.345.678/0001-90 Número da Declaração: 12345678000190202610001 Período de Apuração: 10/2026 2.2.1) Mercado Interno ${interno} 2.2.2) Mercado Externo ${externo} 2.3)` }) }),
  });
  expect((await getRbt12({ ...entrada, consultar })).rbt12).toBe(144.36);
  expect(downloadBuffer).toHaveBeenCalledTimes(1);
});

test('zero explícito é consumido; ausência e notas parciais não equivalem a sem movimento', async () => {
  const zeros = receitas.map(r => ({ ...r, valorInterno: 0, valorExterno: 0 }));
  expect((await ler(composicao([{ ...fonte, receitas: zeros }]))).rbt12).toBe(0);
  const r = await ler(composicao([{ ...fonte, receitas: zeros.slice(1) }], { notas: [{ pa: receitas[0].pa, total: 0 }] }));
  expect(r.rbt12).toBeNull(); expect(r.detalhePorMes).toHaveLength(11);
  expect(r.impedimentos).toContain(`${receitas[0].pa}:RECEITA_NAO_COMPROVADA`);
});

test('vigência incerta e divergência monetária são motivos independentes', async () => {
  const incerta = await ler(composicao([fonte, { ...fonte, id: 'incerta', situacao: 'INCONCLUSIVA', receitas: [] }]));
  expect(incerta.impedimentos).toContain('2026-10:VIGENCIA_INCONCLUSIVA');
  expect(incerta.impedimentos).not.toContain('2026-10:VALORES_DIVERGENTES');
  const divergente = await ler(composicao([fonte, { ...fonte, id: 'outra', receitas: [{ pa: '2026-10', valorInterno: 99, valorExterno: 0 }] }]));
  expect(divergente.impedimentos).toContain('2026-10:VALORES_DIVERGENTES');
  expect(divergente.rbt12).toBeNull();
});

test.each([
  [{ ...contextoTributario, opcao: 'CAIXA' }, 'OPCAO_DO_PERIODO_NAO_SUPORTADA'],
  [{ ...contextoTributario, regimeDoPeriodo: null }, 'REGIME_DO_PERIODO_NAO_COMPROVADO'],
  [{ ...contextoTributario, inicioAtividade: null }, 'ABERTURA_NAO_COMPROVADA'],
])('não adapta fatos tributários para liberar cálculo %#', async (contexto, motivo) => {
  const r = await ler(composicao([fonte], { contextoTributario: contexto }));
  expect(r.rbt12).toBe(144.36); expect(r.elegivelCalculo).toBe(false); expect(r.impedimentos).toContain(motivo);
});

test('início de atividade exige janela comprovada e substituída não participa', async () => {
  expect((await ler(composicao([fonte], { abertura: '2026-08-01' }))).impedimentos).toContain('JANELA_INCOMPATIVEL_COM_CONTEXTO');
  const antiga = { ...fonte, id: 'old', situacao: 'SUBSTITUIDA', receitas: receitas.map(r => ({ ...r, valorInterno: 999 })) };
  expect((await ler(composicao([antiga, fonte]))).rbt12).toBe(144.36);
});

test('janela de existência completa alimenta faixa proporcional e conserva receita efetiva', async () => {
  const contexto = { ...contextoTributario, inicioAtividade: '2026-08' };
  const c = composicao([fonte], { abertura: '2026-08-13', contextoTributario: contexto });
  const r = await ler(c);
  expect(r).toMatchObject({ elegivelCalculo: true, receitaJanela: 36.09, rbt12: 144.36 });
  expect(r.detalhePorMes.map(m => m.pa)).toEqual(['2026-08','2026-09','2026-10']);
  expect(r.evidencia.politica).toMatchObject({ mesesDivisor: 3, anualizar: true });
  const incompleta = composicao([{ ...fonte, receitas: receitas.filter(m => m.pa !== '2026-08') }], { abertura: '2026-08-13', contextoTributario: contexto });
  expect(await ler(incompleta)).toMatchObject({ elegivelCalculo: false, rbt12: null });
});

test('releitura não muda prova; revisão/valor material mudam a evidência', async () => {
  const a = await ler(composicao());
  expect(await ler(composicao())).toEqual(a);
  expect((await ler(composicao([{ ...fonte, id: 'v2', numeroDeclaracao: 'retificadora' }]))).evidencia).not.toEqual(a.evidencia);
  expect((await ler(composicao([{ ...fonte, receitas: receitas.map(r => ({ ...r, valorInterno: 11 })) }]))).rbt12).toBe(156.24);
});
test('motor separa receita efetiva do Fator R da receita anualizada da faixa no início', async () => {
  prisma.cadastroFiscal.findUnique.mockResolvedValue({ regime: 'SIMPLES_NACIONAL' });
  prisma.filaPendencia.count.mockResolvedValue(0);
  prisma.portalInvoice.findMany.mockResolvedValue([{ total: 100, itens: [{ valor: 100, tipoReceita: 'SERVICO_FATOR_R' }] }]);
  consultarComposicaoRbt12.mockResolvedValue(composicao([fonte], { abertura: '2026-08-13', contextoTributario: { ...contextoTributario, inicioAtividade: '2026-08' } }));
  resolverAliquota.mockResolvedValue({ aliquotaNominal: 0.06, parcelaDeduzir: 0, faixa: 1, vigenciaInicio: new Date('2020-01-01') });
  calcularAliquotaEfetiva.mockReturnValue(0.06);
  const r = await calcularApuracaoLocal({ ...entrada, folha12mOverride: 11 });
  expect(r).toMatchObject({ ok: true, rbt12: 144.36, fatorR: { fatorR: 0.30, anexoDecidido: 'III', folha12m: 11 } });
  expect(resolverAliquota).toHaveBeenLastCalledWith({ anexo: 'III', rbt12: 144.36, dataReferencia: new Date('2026-11-01') });
});

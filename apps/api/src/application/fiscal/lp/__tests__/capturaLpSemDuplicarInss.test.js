jest.mock('../autorizarEscritaLp.js',()=>({autorizarEscritaLp:jest.fn(async()=>{})}));
jest.mock('../provaDeclaracaoLp.js',()=>({...jest.requireActual('../provaDeclaracaoLp.js'),conferirDeclaracaoLp:jest.fn(async e=>({debitos:e.debitos,cabecalho:{numeroRecibo:'SYNTHETIC'}}))}));
jest.mock('../../../guides/validarDocumentoIdentificacao.js',()=>({validarDocumentoIdentificacao:jest.fn(async()=> 'synthetic-hash')}));
const mockGuide=()=>({id:'guia-lp',portalClientId:'albatroz',cnpj:'12345678000199',competencia:'2026-07',tipo:'OUTRA',source:'SERPRO',status:'PENDING',updatedAt:new Date('2026-01-01'),extracted:{}});
jest.mock("../../../../infrastructure/db/prisma.js", () => ({
  prisma: {
    portalClient: { findUnique: jest.fn(async () => ({ cnpj: "12345678000199", companyId: "empresa" })) },
    company: { findUnique: jest.fn(async () => ({ regimeTributario: "LUCRO_PRESUMIDO" })) },
    guide: {
      create: jest.fn(async () => mockGuide()),
      findUnique: jest.fn(async a => a.where.sourceFileId ? null : mockGuide()),
      updateMany: jest.fn(async () => ({count:1})),
    },
    companyMonthlyCircular: { findUnique:jest.fn(async()=>null), upsert: jest.fn(async () => ({})) },
  },
}));
jest.mock("../../../accounting/GuideToProvisionService.js", () => ({ generateProvisionsFromGuide: jest.fn(async () => ({})) }));
jest.mock("../../circularAcrescimos.js", () => ({ gravarAcrescimoCircular: jest.fn(async () => ({})) }));
jest.mock("../../serpro/SerproDctfwebService.js", () => ({
  consultarDeclaracaoCompletaLp: jest.fn(),
  emitirDarfDctfweb: jest.fn(async () => ({ cnpj:"12345678000199",competencia:"2026-07",pdfBuffer:Buffer.from("%PDF-unit"),valor: 502.51, composicao: { itens: [] } })),
}));
jest.mock("../LucroPresumidoCalculoService.js", () => ({ reconciliarLp: jest.fn(async () => ({})) }));

const { prisma } = require("../../../../infrastructure/db/prisma.js");
const { generateProvisionsFromGuide } = require("../../../accounting/GuideToProvisionService.js");
const { consultarDeclaracaoCompletaLp, emitirDarfDctfweb } = require("../../serpro/SerproDctfwebService.js");
const { capturarLpDaCompetencia, provisionarLpDaDeclaracao } = require("../LucroPresumidoProvisaoService.js");
const { reemitirDarfLp } = require('../LucroPresumidoProvisaoService.js');

it.each([
  ['captura', capturarLpDaCompetencia],
  ['reemissão', reemitirDarfLp],
  ['provisão', provisionarLpDaDeclaracao],
])('Lucro Real não executa %s pelo serviço LP', async (_, executar) => {
  prisma.company.findUnique.mockResolvedValueOnce({ regimeTributario: 'LUCRO_REAL' });
  await expect(executar({ portalClientId: 'real', competencia: '2026-09', guideId: 'legada', debitos: [{ codigoReceita: '2089', debitoApurado: 500 }] }))
    .rejects.toMatchObject({ code: 'REGIME_INVALIDO_LP', apuracao: 'NAO_SUPORTADO', status: 409 });
  expect(consultarDeclaracaoCompletaLp).not.toHaveBeenCalled();
  expect(emitirDarfDctfweb).not.toHaveBeenCalled();
  expect(prisma.guide.create).not.toHaveBeenCalled();
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
});

const opts = { portalClientId: "albatroz", competencia: "2026-07", cnpj: "12345678000199" };
const cpSegurados = { codigoReceita: "1099-01", descricao: "CP SEGURADOS", debitoApurado: 178.31 };
const cpEmpresa = { codigoReceita: "1138-01", descricao: "CONTRIB PREVIDENCIÁRIA EMPRESA/EMPREGADOR", debitoApurado: 324.20 };

beforeEach(() => {jest.clearAllMocks();prisma.$transaction=async fn=>fn(prisma);prisma.$executeRaw=jest.fn(async()=>1);});

it.each([[cpSegurados], [cpSegurados, cpEmpresa]])("não cria outra guia nem provisão quando a declaração só tem INSS: %j", async (...debitos) => {
  const result = await provisionarLpDaDeclaracao({ ...opts, evidencia:{debitos} });
  expect(result).toMatchObject({ ok: true, skipped: "somente_previdenciario" });
  expect(prisma.guide.create).not.toHaveBeenCalled();
  expect(generateProvisionsFromGuide).not.toHaveBeenCalled();
});

it("consulta a Albatroz sem emitir uma segunda cópia do DARF previdenciário", async () => {
  consultarDeclaracaoCompletaLp.mockResolvedValue({ debitos: [cpSegurados, cpEmpresa], evidencia:{debitos:[cpSegurados,cpEmpresa]}, cabecalho: {} });
  const result = await capturarLpDaCompetencia(opts);
  expect(result.provisao.skipped).toBe("somente_previdenciario");
  expect(emitirDarfDctfweb).not.toHaveBeenCalled();
  expect(prisma.guide.create).not.toHaveBeenCalled();
});

it.each([
  [{ codigoReceita: "8109", tributo: "PIS", debitoApurado: 100 }],
  [{ codigoReceita: "3208-06", tributo: "IRRF", debitoApurado: 100 }],
  [{ codigoReceita: "9999", debitoApurado: 100 }],
  [cpSegurados, { codigoReceita: "8109", tributo: "PIS", debitoApurado: 100 }],
])("preserva outros tributos e documentos mistos sem dividir o DARF: %j", async (...debitos) => {
  const result = await provisionarLpDaDeclaracao({ ...opts, evidencia:{debitos} });
  expect(result.guideId).toBe("guia-lp");
  expect(prisma.guide.create).toHaveBeenCalledTimes(1);
  expect(prisma.guide.create.mock.calls[0][0].data.extracted.composicao).toHaveLength(debitos.length);
  expect(generateProvisionsFromGuide).toHaveBeenCalledWith({ guideId: "guia-lp",tx:prisma,autorizarEscrita:expect.any(Function) });
});

it('reemitir DARF não informa sucesso quando a gravação da guia falha', async () => {
  const { reemitirDarfLp } = require('../LucroPresumidoProvisaoService.js');
  prisma.guide.updateMany.mockRejectedValueOnce(new Error('banco indisponível'));
  await expect(reemitirDarfLp({ ...opts, guideId: 'guia-lp' })).rejects.toThrow('banco indisponível');
});

it('recaptura da declaração mantém evidência do recálculo explícito', async () => {
  const recalculoGuia = { guiaId: 'guia-lp', recalculadoEm: '2026-09-18T12:00:00.000Z' };
  prisma.guide.findUnique.mockResolvedValueOnce({...mockGuide(), extracted: { recalculoGuia } });
  await provisionarLpDaDeclaracao({ ...opts, evidencia:{debitos: [{ codigoReceita: '8109', tributo: 'PIS', debitoApurado: 100 }] } });
  expect(prisma.guide.updateMany.mock.calls[0][0].data.extracted.recalculoGuia).toEqual(recalculoGuia);
});

it('reconcilia principal por tributo, inclusive códigos distintos e valor zero declarado', async () => {
  const debitos = [
    {codigoReceita:'8109', tributo:'PIS', debitoApurado:100},
    {codigoReceita:'8109-02', tributo:'PIS', debitoApurado:40.01},
    {codigoReceita:'2172', tributo:'COFINS', debitoApurado:0},
    {codigoReceita:'3208', tributo:'IRRF', debitoApurado:30},
  ];
  consultarDeclaracaoCompletaLp.mockResolvedValueOnce({debitos, evidencia:{debitos}, cabecalho:{}});
  emitirDarfDctfweb.mockRejectedValueOnce(Error('sem DARF'));
  await capturarLpDaCompetencia(opts);
  expect(require('../LucroPresumidoCalculoService.js').reconciliarLp)
    .toHaveBeenCalledWith(expect.objectContaining({debitosDctfweb:{PIS:140.01, COFINS:0}}));
});

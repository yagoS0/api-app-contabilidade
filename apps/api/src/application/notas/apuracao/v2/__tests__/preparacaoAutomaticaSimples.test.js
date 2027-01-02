const mockDownloadRbt = jest.fn();
const mockParseRbt = jest.fn();
jest.mock('../../../../guides/GuideStorageService.js', () => ({ GuideStorageService: { create: () => ({ downloadBuffer: (...args) => mockDownloadRbt(...args) }) } }));
jest.mock('pdf-parse/lib/pdf-parse.js', () => (...args) => mockParseRbt(...args));
import { comDocumentosRbt12, comDocumentosAutomaticosRbt12, consultarComposicaoRbt12 } from '../../../../../composition/composicaoRbt12.js';
jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../fiscal/serpro/SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ certificate: { hasCertificate: true, document: '11111111111111' } })) }));
jest.mock('../FolhaDerivadaService.js', () => ({ derivarFolha12m: jest.fn(async () => ({ total: 10 })) }));
import { prepararSimplesConsistente, conferirProvaAutomatica } from '../PreparacaoAutomaticaSimples.js';
import { getDadosFechamento } from '../FechamentoService.js';
import { derivarFolha12m } from '../FolhaDerivadaService.js';
import { criarVinculoCalculo, validarCalculoConfirmado, hashCalculo } from '../CalculoConfirmado.js';

const args = { portalClientId: 'fixture-snapshot', competencia: '2026-10' };
function fixture() {
  const model = value => ({ findUnique: jest.fn(async () => value), findMany: jest.fn(async () => Array.isArray(value) ? value : []) });
  const tx = {
    portalClient: model({ id: args.portalClientId, cnpj: '11222333000181', razao: 'SINTETICA', companyId: 'company' }),
    cadastroFiscal: model({ regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA', cnaePrincipal: '6201501' }),
    company: model({ id: 'company', dataAbertura: new Date('2020-01-01'), regimeHistorico: [{
      id: 'regime', companyId: 'company', regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), vigenciaFim: null, updatedAt: new Date('2026-01-01'),
    }] }), companyMonthlyCircular: model(null), entregaObrigacaoArquivo: model(null),
    portalInvoice: model([{ id: 'nota1', total: 100, competencia: new Date('2026-10-01'), itens: [{ id: 'item1', valor: 100, tipoReceita: 'SERVICO', flagExportacao: false }] }]),
    apuracaoConfigMemory: model(null), atividadePgdasd: model([{ idAtividade: 1, tipoReceita: 'SERVICO', mercado: 'INTERNO', sujeitoFatorR: false, anexoImplicito: 'III' }]),
    cnaeAnexo: model(null), rbtExtratoCache: model(null), accountingEntry: model([]), apuracaoSnapshot: model(null),
    appSetting: { findMany: jest.fn(async () => []), findUnique: jest.fn(async ({ where }) => where.key === `opcao_apuracao:${args.portalClientId}:${args.competencia}` ? { value: { ...args, valor: 'COMPETENCIA', versao: 1, revisao: 1, revisaoAnterior: 0, revisaoEsperada: 0, autorId: 'contador-sintetico', referencia: 'Documento sintético conferido para 2026-10', motivo: 'Conferência inicial sintética', confirmadoEm: '2026-10-01T00:00:00.000Z', chaveIdempotencia: 'opcao-sintetica-2026-10', pedidoHash: 'opcao-sintetica-1' } } : null) }, apuracaoPeriodoRecusado: model([]), serproChamada: { findFirst: jest.fn(async () => null) },
  };
  const pas = Array.from({length:12}, (_, i) => new Date(Date.UTC(2025, 9+i, 1)).toISOString().slice(0,7));
  const linhas = valor => pas.map(pa => pa.slice(5)+'/'+pa.slice(0,4)+' '+valor).join(' ');
  tx.companyMonthlyCircular.findMany.mockResolvedValue([{ id: 'declaracao', competencia: '2026-09', serproSyncStatus: 'SUCCESS', pgdasNumeroDeclaracao: '11222333000181202609001',
    metadata: { parsedPgdas: { rawText: 'CNPJ da Matriz: 11.222.333/0001-81 Número da Declaração: 11222333000181202609001 Período de Apuração: 09/2026 2.2.1) Mercado Interno '+linhas('10,00')+' 2.2.2) Mercado Externo '+linhas('0,00')+' 2.3)' } } }]);
  const db = { portalClient: tx.portalClient, $transaction: jest.fn(async (run, options) => {
    expect(options).toEqual({ isolationLevel: 'RepeatableRead' });
    return run(tx);
  }) };
  return { db, tx };
}
beforeEach(() => jest.clearAllMocks());

test('decisão documental resolve o preparo; nova revisão invalida a prova automática sem reescrever snapshot', async () => {
  const { db, tx } = fixture();
  const originais = await tx.companyMonthlyCircular.findMany();
  const outra = { ...originais[0], id: 'outra-declaracao', competencia: '2026-08', pgdasNumeroDeclaracao: '11222333000181202608001',
    metadata: { parsedPgdas: { rawText: originais[0].metadata.parsedPgdas.rawText
      .replaceAll('11222333000181202609001', '11222333000181202608001').replace('Período de Apuração: 09/2026', 'Período de Apuração: 08/2026')
      .replace('05/2026 10,00', '05/2026 93,17') } } };
  tx.companyMonthlyCircular.findMany.mockResolvedValue([...originais, outra]);
  const consulta = await consultarComposicaoRbt12(args, db);
  expect(consulta.meses.find(m => m.pa === '2026-05').motivos).toContain('VALORES_DIVERGENTES');
  const decisao = { ...args, versao: 1, mesHistorico: '2026-05', fonteId: outra.id, fonteCompetencia: outra.competencia,
    numeroDeclaracao: outra.pgdasNumeroDeclaracao, valorInterno: 93.17, valorExterno: 0, manifesto: consulta.manifestoFontes,
    revisao: 1, autorId: 'contador-sintetico', confirmadoEm: '2026-12-07T12:00:00Z', motivo: 'Conferência sintética', referencia: 'Extrato sintético' };
  tx.appSetting.findMany.mockImplementation(async ({ where }) => where.key?.startsWith?.startsWith('decisao_rbt12:')
    ? [{ key: `decisao_rbt12:${args.portalClientId}:${args.competencia}:2026-05`, value: decisao }] : []);
  const preparado = await prepararSimplesConsistente(args, { db });
  expect(preparado.dados.rbt12).toBe(203.17);
  const provaOriginal = JSON.parse(JSON.stringify(preparado.prova));
  const snapshot = { idempotencyKey: 'calc-sintetico', simulacaoSerpro: { _portalCalculo: { origemCalculo: 'AUTOMATICO_SIMPLES',
    preparacaoAutomatica: { versao: 1, attemptId: 'tentativa-sintetica', revision: 1, hash: preparado.hash, prova: preparado.prova } } } };
  db.appSetting = { findUnique: async ({ where }) => where.key === `ciclo_simples:${args.portalClientId}:${args.competencia}`
    ? { value: { token: 'tentativa-sintetica', revision: 1, calculo: { calculoId: snapshot.idempotencyKey } } }
    : tx.appSetting.findUnique({ where }) };
  expect((await conferirProvaAutomatica(snapshot, args, { db })).hash).toBe(preparado.hash);
  decisao.revisao = 2; decisao.motivo = 'Nova conferência';
  await expect(conferirProvaAutomatica(snapshot, args, { db })).rejects.toMatchObject({ code: 'CALCULO_DESATUALIZADO' });
  expect(preparado.prova).toEqual(provaOriginal);
  outra.metadata.parsedPgdas.rawText = outra.metadata.parsedPgdas.rawText.replace('05/2026 93,17', '05/2026 94,17');
  const obsoleta = await consultarComposicaoRbt12(args, db);
  expect(obsoleta.meses.find(m => m.pa === '2026-05').decisao.situacao).toBe('OBSOLETA');
  expect(obsoleta.coberturaCompleta).toBe(false);
});

test('captura real propaga tx a todos os helpers, sem prisma global, escrita ou diagnóstico de folha', async () => {
  const { db, tx } = fixture();
  const result = await prepararSimplesConsistente(args, { db });
  expect(result.dados.faturamento.total).toBe(100);
  expect(result.prova.atividades).toEqual(expect.arrayContaining([expect.objectContaining({ valorInterno: 100, sujeitoFatorR: false })]));
  expect(result.hash).toBe(hashCalculo(result.prova));
  expect(result.dados.folhaDerivada).toBeNull();
  expect(result.dados.entregaPgdas).toMatchObject({ temPdfDaDeclaracao: null, erroDocumentoDeclaracao: 'DISPONIBILIDADE_NAO_CONFERIDA' });
  expect(mockDownloadRbt).not.toHaveBeenCalled(); expect(mockParseRbt).not.toHaveBeenCalled();
  expect(derivarFolha12m).not.toHaveBeenCalled();
  for (const name of ['portalClient', 'cadastroFiscal', 'companyMonthlyCircular', 'entregaObrigacaoArquivo', 'apuracaoConfigMemory', 'atividadePgdasd', 'cnaeAnexo', 'rbtExtratoCache', 'accountingEntry', 'apuracaoSnapshot']) expect(tx[name].findUnique.mock.calls.length + tx[name].findMany.mock.calls.length).toBeGreaterThan(0);
  // Uma leitura curta do manifesto, PDF fora dela, depois visão fiscal consistente.
  expect(db.$transaction).toHaveBeenCalledTimes(2);
});
test('modo manual mantém diagnóstico de folha; modo automático nunca o substitui por zero', async () => {
  const { db, tx } = fixture();
  // Sem escrita de cache: registro legado SIMULACAO só neste teste manual de apresentação.
  tx.rbtExtratoCache.findUnique.mockResolvedValue({ rbt12: 20, origem: 'SIMULACAO', detalhePorMes: [] });
  await comDocumentosRbt12(async () => {
    await consultarComposicaoRbt12(args, db);
    expect((await getDadosFechamento({ ...args, db: tx })).folhaDerivada).toEqual({ total: 10 });
  });
  expect(derivarFolha12m).toHaveBeenCalledWith({ ...args, client: tx });
});
test.each(['companyMonthlyCircular', 'entregaObrigacaoArquivo', 'cnaeAnexo', 'accountingEntry'])('falha %s não produz prova/default apto', async name => {
  const { db, tx } = fixture();
  const error = new Error(`falha ${name}`);
  tx[name].findUnique.mockRejectedValue(error); tx[name].findMany.mockRejectedValue(error);
  await expect(prepararSimplesConsistente(args, { db })).rejects.toThrow(error);
});
test('falha no catálogo da memória é estrita e não vira lista vazia', async () => {
  const { db, tx } = fixture();
  tx.apuracaoConfigMemory.findUnique.mockResolvedValue({ atividadesEscolhidas: [{ idAtividade: 1, sujeitoFatorR: false }] });
  tx.atividadePgdasd.findMany.mockRejectedValue(new Error('catálogo indisponível'));
  await expect(prepararSimplesConsistente(args, { db })).rejects.toThrow('catálogo indisponível');
});
test('falha no fallback Company é estrita', async () => {
  const { db, tx } = fixture();
  tx.portalClient.findUnique.mockResolvedValue({ id: args.portalClientId, cnpj: '11222333000181', companyId: 'company' });
  tx.cadastroFiscal.findUnique.mockResolvedValue(null);
  tx.company.findUnique.mockRejectedValue(new Error('Company indisponível'));
  await expect(prepararSimplesConsistente(args, { db })).rejects.toThrow('Company indisponível');
});
test('tx sem garantia RepeatableRead é recusado como raiz da captura', async () => {
  const { tx } = fixture();
  await expect(prepararSimplesConsistente(args, { db: tx })).rejects.toMatchObject({ code: 'CALCULO_DESATUALIZADO' });
});
test('marcador automático impede remover prova ou trocar versão; legado v1 permanece válido', () => {
  const formulario = { atividades: [], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };
  const prova = { fonte: 'sintetica' };
  const v = criarVinculoCalculo({ ...args, formulario, preparacaoAutomatica: { versao: 1, attemptId: 'a', revision: 1, hash: hashCalculo(prova), prova } });
  const snap = { idempotencyKey: v.calculoId, atividadesEscolhidas: [], folhaMensal12: [], simulacaoSerpro: { _portalCalculo: v } };
  expect(validarCalculoConfirmado(snap, { ...args, calculoId: v.calculoId })).toEqual(v);
  for (const patch of [{ preparacaoAutomatica: undefined }, { preparacaoAutomatica: { ...v.preparacaoAutomatica, versao: 2 } }, { origemCalculo: undefined }]) {
    const modified = { ...v, ...patch }; const { calculoId: _, ...data } = modified;
    modified.calculoId = `fech:auto:sintetico:${hashCalculo(data)}`;
    expect(() => validarCalculoConfirmado({ ...snap, idempotencyKey: modified.calculoId, simulacaoSerpro: { _portalCalculo: modified } }, { ...args, calculoId: modified.calculoId })).toThrow();
  }
  const old = criarVinculoCalculo({ ...args, formulario });
  expect(validarCalculoConfirmado({ ...snap, idempotencyKey: old.calculoId, simulacaoSerpro: { _portalCalculo: old } }, { ...args, calculoId: old.calculoId })).toEqual(old);
});
test('prova íntegra sem vínculo persistido da tentativa não libera cálculo automático', async () => {
  const { db } = fixture(); db.appSetting = { findUnique: jest.fn(async () => null) };
  const prova = { fonte: 'sintetica' };
  const v = criarVinculoCalculo({ ...args, formulario: { atividades: [], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' }, preparacaoAutomatica: { versao: 1, attemptId: 'a', revision: 1, prova, hash: hashCalculo(prova) } });
  await expect(conferirProvaAutomatica({ idempotencyKey: v.calculoId, simulacaoSerpro: { _portalCalculo: v } }, args, { db })).rejects.toMatchObject({ code: 'CALCULO_DESATUALIZADO' });
});

test('ordem de conjuntos não muda prova; ordem capturada do payload não é reescrita', async () => {
  const { db, tx } = fixture();
  const notes = [
    { id: 'n1', total: 100, competencia: new Date('2026-10-01'), itens: [{ id: 'i1', valor: 100, tipoReceita: 'SERVICO', flagExportacao: false }] },
    { id: 'n2', total: 20, competencia: new Date('2026-10-01'), itens: [{ id: 'i2', valor: 20, tipoReceita: 'COMERCIO', flagExportacao: false }] },
  ];
  tx.portalInvoice.findMany.mockResolvedValue(notes);
  tx.atividadePgdasd.findMany.mockResolvedValue([
    { idAtividade: 11, tipoReceita: 'SERVICO', mercado: 'INTERNO', sujeitoFatorR: false, anexoImplicito: 'III' },
    { idAtividade: 1, tipoReceita: 'COMERCIO', mercado: 'INTERNO', sujeitoFatorR: false, anexoImplicito: 'I' },
  ]);
  const first = await prepararSimplesConsistente(args, { db });
  tx.portalInvoice.findMany.mockResolvedValue([...notes].reverse());
  const second = await prepararSimplesConsistente(args, { db });
  expect(second.hash).toBe(first.hash);
  expect(second.dados.atividades.map(a => a.idAtividade)).toEqual(first.dados.atividades.map(a => a.idAtividade).reverse());
});

test('recusas capturadas e cache de períodos aceitos preservam a mesma prova/payload após sucesso', async () => {
  const { db, tx } = fixture();
  const cache = { rbt12: 0, origem: 'PARCIAL_LOCAL', detalhePorMes: [], periodosAceitos: null, periodosAceitosEm: null };
  tx.rbtExtratoCache.findUnique.mockImplementation(async ({ select }) => select ? Object.fromEntries(Object.keys(select).map(key => [key, cache[key]])) : { ...cache });
  const first = await prepararSimplesConsistente(args, { db });
  const pa = first.parametrosPreparados.receitasBrutasAnteriores[0].pa;
  const hashOriginal = tx.apuracaoPeriodoRecusado.findMany.mock.calls[0][0].where.insumosHash;
  tx.apuracaoPeriodoRecusado.findMany.mockImplementation(async ({ where }) => where.insumosHash === hashOriginal ? [{ lista: 'receitas', pa }] : []);
  const second = await prepararSimplesConsistente(args, { db });
  expect(second.parametrosPreparados.receitasBrutasAnteriores.some(p => p.pa === pa)).toBe(false);
  expect(first.parametrosPreparados.receitasBrutasAnteriores.some(p => p.pa === pa)).toBe(true);
  expect(second.hash).not.toBe(first.hash);
  // O salvamento existente grava apenas estes dois campos, sem tocar origem/RBT.
  cache.periodosAceitos = { receitas: second.parametrosPreparados.receitasBrutasAnteriores.map(p => p.pa), folhas: [] };
  cache.periodosAceitosEm = new Date();
  const afterSuccess = await prepararSimplesConsistente(args, { db });
  expect(afterSuccess.parametrosOriginais).not.toEqual(second.parametrosOriginais);
  expect(afterSuccess.parametrosPreparados).toEqual(second.parametrosPreparados);
  expect(afterSuccess.hash).toBe(second.hash);
  expect(tx.apuracaoPeriodoRecusado).not.toHaveProperty('upsert');
  expect(db.$transaction).toHaveBeenCalledTimes(6);
});

test('PDF é extraído fora da transação, uma vez por operação; manifesto alterado bloqueia reuso', async () => {
  const { db, tx } = fixture();
  const fontes = await tx.companyMonthlyCircular.findMany();
  const texto = fontes[0].metadata.parsedPgdas.rawText;
  fontes[0].metadata.parsedPgdas.rawText = null;
  fontes[0].pgdasDeclaracaoFileId = `serpro/pgdas/${args.portalClientId}/2026-09/PGDAS_DECLARACAO-fixture.pdf`;
  let transacao = false;
  db.$transaction.mockImplementation(async run => { transacao = true; try { return await run(tx); } finally { transacao = false; } });
  mockDownloadRbt.mockImplementation(async () => { expect(transacao).toBe(false); return Buffer.from('%PDF-1.4 sintético'); });
  mockParseRbt.mockResolvedValue({ text: texto, numpages: 1 });
  await comDocumentosRbt12(async () => {
    await consultarComposicaoRbt12(args, db);
    await db.$transaction(tx => consultarComposicaoRbt12(args, tx));
    await db.$transaction(tx => consultarComposicaoRbt12(args, tx));
    expect(mockDownloadRbt).toHaveBeenCalledTimes(1);
    expect(mockParseRbt).toHaveBeenCalledTimes(1);
    fontes[0].pgdasNumeroDeclaracao = '11222333000181202609002';
    await expect(db.$transaction(tx => consultarComposicaoRbt12(args, tx))).rejects.toMatchObject({ code: 'RBT12_DOCUMENTO_NAO_PREPARADO' });
    expect(mockDownloadRbt).toHaveBeenCalledTimes(1);
  });
  // Encerrado o escopo, não existe cache transacional global que autorize outra operação.
  fontes[0].pgdasNumeroDeclaracao = '11222333000181202609001';
  await expect(consultarComposicaoRbt12(args, tx)).rejects.toMatchObject({ code: 'RBT12_DOCUMENTO_NAO_PREPARADO' });
});
test('preparação recusa base extraída antes de alteração do manifesto, sem trocar a origem depois', async () => {
  const { db, tx } = fixture();
  const fontes = await tx.companyMonthlyCircular.findMany();
  let capturas = 0;
  db.$transaction.mockImplementation(async run => {
    if (++capturas === 2) fontes[0].pgdasNumeroDeclaracao = '11222333000181202609002';
    return run(tx);
  });
  await expect(prepararSimplesConsistente(args, { db })).rejects.toMatchObject({ code: 'RBT12_DOCUMENTO_NAO_PREPARADO' });
  expect(mockDownloadRbt).not.toHaveBeenCalled();
});

test('lote aquece apenas automáticos fora da transação e impede download posterior via raiz', async () => {
  const { db, tx } = fixture();
  const fontes = await tx.companyMonthlyCircular.findMany();
  const text = fontes[0].metadata.parsedPgdas.rawText;
  fontes[0].metadata.parsedPgdas.rawText = null;
  fontes[0].pgdasDeclaracaoFileId = `serpro/pgdas/${args.portalClientId}/2026-09/PGDAS_DECLARACAO-auto.pdf`;
  db.apuracaoSnapshot = { findMany: jest.fn(async () => [
    { portalClientId: 'manual', idempotencyKey: 'fech:v1:manual' },
    { portalClientId: args.portalClientId, idempotencyKey: 'fech:auto:fixture' },
  ]) };
  let dentro = false;
  mockDownloadRbt.mockImplementation(async () => { expect(dentro).toBe(false); return Buffer.from('%PDF-1.4 sintético'); });
  mockParseRbt.mockResolvedValue({ text, numpages: 1 });
  await comDocumentosAutomaticosRbt12(db, ['manual', args.portalClientId], args.competencia, async () => {
    dentro = true;
    await consultarComposicaoRbt12(args, tx);
    expect(mockDownloadRbt).toHaveBeenCalledTimes(1);
    expect(mockParseRbt).toHaveBeenCalledTimes(1);
    fontes[0].pgdasDeclaracaoFileId += '-alterado';
    await expect(consultarComposicaoRbt12(args, db)).rejects.toMatchObject({ code: 'RBT12_DOCUMENTO_NAO_PREPARADO' });
    expect(mockDownloadRbt).toHaveBeenCalledTimes(1);
  });
  expect(db.apuracaoSnapshot.findMany).toHaveBeenCalledTimes(1);
});

test('lote exclusivamente manual não aquece documentos e mudança para fonte automática não preparada bloqueia', async () => {
  const { db, tx } = fixture();
  db.apuracaoSnapshot = { findMany: jest.fn(async () => [{ portalClientId: args.portalClientId, idempotencyKey: 'fech:v1:manual' }]) };
  await comDocumentosAutomaticosRbt12(db, [args.portalClientId], args.competencia, async () => {
    expect(db.$transaction).not.toHaveBeenCalled();
    await expect(consultarComposicaoRbt12(args, tx)).rejects.toMatchObject({ code: 'RBT12_DOCUMENTO_NAO_PREPARADO' });
  });
  expect(mockDownloadRbt).not.toHaveBeenCalled();
});

jest.mock('../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../application/companies/CompanyDocumentsService.js', () => ({ baixarBuffer: jest.fn() }));
jest.mock('../../modules/accounting/public.js', () => ({ lerFatosFolhaFiscal: jest.fn() }));
jest.mock('../../modules/guides/public.js', () => ({ lerRecolhimentosFolhaFiscal: jest.fn() }));
jest.mock('../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js', () => ({ lerFontesRbt12: jest.fn() }));
jest.mock('../../modules/fiscal/publicPgdas.js', () => ({ consultarFolhaDocumentalPgdas: jest.fn() }));
jest.mock('pdf-parse/lib/pdf-parse.js', () => jest.fn());
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { baixarBuffer } from '../../application/companies/CompanyDocumentsService.js';
import { consultarFs12DaApuracao } from '../../modules/fiscal/application/consultarFs12DaApuracao.js';
import { comDocumentosAutomaticosRbt12 } from '../composicaoRbt12.js';
import { lerFatosFolhaFiscal } from '../../modules/accounting/public.js';
import { lerRecolhimentosFolhaFiscal } from '../../modules/guides/public.js';
import { lerFontesRbt12 } from '../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { consultarFolhaDocumentalPgdas } from '../../modules/fiscal/publicPgdas.js';
import { comFontesFs12, prepararFontesFs12, revalidarFontesFs12, comFontesDaRevisaoFs12 } from '../fontesConferenciaFs12.js';

function fixture() {
  const entrada = { portalClientId: 'sintetica', competencia: '2026-11', autorId: 'contador' }, meses = ['2026-10'];
  const docs = [{ id: 'd', portalClientId: entrada.portalClientId, nome: 'Evidência sintética', createdAt: '2026-11-01', fileKey: 'documentos/sintetica/d.pdf' }];
  const db = { $transaction: jest.fn(), portalClient: { findUnique: jest.fn(async () => ({ id: entrada.portalClientId, cnpj: '11222333000181' })) },
    companyDocument: { findMany: jest.fn(async () => docs) }, apuracaoFs12Revisao: { findFirst: jest.fn(async () => ({ id: 'manual' })) },
    appSetting: { findUnique: jest.fn(async () => null) } };
  const tipos = ['REMUNERACOES', 'PRO_LABORE', 'CPP_DAS', 'CPP_FORA_DAS', 'FGTS'];
  const selecao = { versao: 1, confirmado: true, referencia: 'Página sintética conferida', itens: [],
    cobertura: tipos.map(tipo => ({ mes: meses[0], tipo, completa: true, conferenciaDocumental: true, zeroComprovado: true, referencia: 'Página 1', documentoId: 'd' })) };
  const baixar = jest.fn(async () => ({ doc: docs[0], buffer: Buffer.from('%PDF-sintetico') }));
  const parsePdf = jest.fn(async () => ({ numpages: 1, text: 'CNPJ: 11.222.333/0001-81 Competência 10/2026' }));
  lerFatosFolhaFiscal.mockResolvedValue({ candidatos: [], limitado: false });
  lerRecolhimentosFolhaFiscal.mockResolvedValue({ componentes: [], cobertura: [], pendencias: [], limitado: false });
  lerFontesRbt12.mockResolvedValue({ manifesto: 'original', fontes: [] });
  consultarFolhaDocumentalPgdas.mockResolvedValue({ meses: [], tributosDeclarados: [] });
  return { entrada, meses, docs, db, selecao, baixar, parsePdf };
}
beforeEach(() => jest.clearAllMocks());
test('tamanho documental conhecido acima do limite é recusado antes de baixar ou extrair', async () => {
  const f = fixture(); f.docs[0].bytes = 5 * 1024 * 1024 + 1;
  await expect(comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f))).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  expect(f.baixar).not.toHaveBeenCalled(); expect(f.parsePdf).not.toHaveBeenCalled();
});
test('prepara conteúdo fora da transação; releitura na transação não baixa nem extrai novamente', async () => {
  const f = fixture();
  await comFontesFs12(async () => {
    const p = await prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f);
    expect(p.origem).toBe('CONFERENCIA_HUMANA_DOCUMENTAL'); expect(p.resultado.completa).toBe(true);
    expect(p.resultado.confirmada).toBe(false);
    const tx = { ...f.db }; delete tx.$transaction;
    expect(await revalidarFontesFs12(tx, f.entrada, f.selecao, f.meses)).toBe(p);
    expect(f.baixar).toHaveBeenCalledTimes(1); expect(f.parsePdf).toHaveBeenCalledTimes(1);
    f.docs[0].nome = 'Fonte substituída';
    await expect(revalidarFontesFs12(tx, f.entrada, f.selecao, f.meses)).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  });
});
test('não reutiliza cache entre chamadas e recusa PDF ausente ou identidade incompatível', async () => {
  const f = fixture();
  await comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f));
  await expect(comFontesFs12(() => revalidarFontesFs12(f.db, f.entrada, f.selecao, f.meses))).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  f.parsePdf.mockResolvedValue({ numpages: 1, text: 'CNPJ: 99.888.777/0001-66 10/2026' });
  await expect(comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f))).rejects.toThrow();
  f.baixar.mockRejectedValue(new Error('PDF ausente'));
  await expect(comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f))).rejects.toThrow('PDF ausente');
});
test('revisão manual legada não exige fonte e não abre documentos', async () => {
  const f = fixture(), run = jest.fn(async () => 'legado');
  expect(await comFontesDaRevisaoFs12(f.entrada, { db: f.db }, run)).toBe('legado');
  expect(f.baixar).not.toHaveBeenCalled(); expect(f.db.companyDocument.findMany).not.toHaveBeenCalled();
});

test('texto e timestamp contábeis não invalidam prova; valor, estorno e nova entrada na cobertura invalidam', async () => {
  const f = fixture(), c = { empresaId: f.entrada.portalClientId, lancamentoId: 'nao-selecionado', competencia: '2026-10',
    historico: 'Texto original', descricaoImportacao: 'Importação original', versao: 'v1', status: 'CONFIRMADO',
    linhas: [{ id: 'linha', valorCentavos: 100 }], baixas: [] };
  const candidatos = [c]; lerFatosFolhaFiscal.mockImplementation(async () => ({ candidatos, limitado: false }));
  await comFontesFs12(async () => {
    const p = await prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f);
    Object.assign(c, { historico: 'Descrição corrigida', descricaoImportacao: 'Novo rótulo', versao: 'v2' });
    expect(await revalidarFontesFs12(f.db, f.entrada, f.selecao, f.meses)).toBe(p);
    const atualizado = await prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f);
    expect(atualizado.fontesHash).toBe(p.fontesHash);
    c.linhas[0].valorCentavos++;
    await expect(revalidarFontesFs12(f.db, f.entrada, f.selecao, f.meses)).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
    c.linhas[0].valorCentavos--;
    c.baixas.push({ id: 'estorno', tipo: 'ESTORNO' });
    await expect(revalidarFontesFs12(f.db, f.entrada, f.selecao, f.meses)).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
    c.baixas.pop(); candidatos.push({ ...c, lancamentoId: 'novo-fato' });
    await expect(revalidarFontesFs12(f.db, f.entrada, f.selecao, f.meses)).rejects.toMatchObject({ code: 'FS12_FONTES_ALTERADAS' });
  });
});

test.each(['estorno', 'remocao', 'desconciliacao'])('revisão documental após %s permanece consultável e permite nova conferência; execução continua bloqueada', async causa => {
  const f = fixture(), c = { empresaId: f.entrada.portalClientId, lancamentoId: 'folha', competencia: '2026-10', versao: 'v1', status: 'CONFIRMADO',
    linhas: [{ id: 'bruto', valorCentavos: 710000 }, { id: 'liquido', valorCentavos: 710000 }], baixas: [] };
  const candidatos = [c];
  lerFatosFolhaFiscal.mockImplementation(async () => ({ candidatos, limitado: false }));
  f.selecao.cobertura.find(c => c.tipo === 'PRO_LABORE').zeroComprovado = false;
  f.selecao.itens = [{ mes: '2026-10', tipo: 'PRO_LABORE', relacaoConferida: true, declaracaoConferida: true, pagamentoConferido: true,
    semRetencaoComprovada: true, declaracaoId: 'd', pagamentoId: 'd', dataPagamento: '2026-10-30',
    referencias: [{ lancamentoId: 'folha', linhaId: 'bruto', papel: 'BRUTO' }, { lancamentoId: 'folha', linhaId: 'liquido', papel: 'LIQUIDO' }] }];
  const prova = await comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f));
  c.historico = 'Texto corrigido sem alteração dos fatos'; c.versao = 'v2';
  const textoAtualizado = await comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, f.selecao, f.meses, f));
  expect(textoAtualizado.fontesHash).toBe(prova.fontesHash);
  const revisao = { id: 'confirmada', revisao: 1, serie: prova.resultado.serie };
  f.db.apuracaoFs12Revisao.findFirst.mockResolvedValue(revisao);
  f.db.appSetting.findUnique.mockResolvedValue({ value: { ...prova, revisaoFs12Id: revisao.id } });
  f.db.$transaction.mockImplementation(run => run(f.db));
  f.db.user = { findUnique: jest.fn(async () => ({ role: 'user', status: 'active', accountType: 'FIRM' })) };
  f.db.companyFirmAccess = { findUnique: jest.fn(async () => ({ role: 'ACCOUNTANT', status: 'ACTIVE', scopes: [] })) };
  baixarBuffer.mockImplementation(f.baixar); pdfParse.mockImplementation(f.parsePdf);
  if (causa === 'estorno') c.baixas.push({ id: 'estorno', tipo: 'ESTORNO' });
  if (causa === 'remocao') candidatos.splice(0, 1);
  if (causa === 'desconciliacao') c.linhas[1].valorCentavos--;
  const consultar = () => consultarFs12DaApuracao(f.entrada, { transacionar: run => run({ autorizar: async () => {},
    lerContexto: async () => ({ empresaId: 'company', competenciaApuracao: '2026-11', inicioAtividade: '2026-10',
      regimeDoPeriodo: { empresaId: 'company', competencia: '2026-11', tipo: 'SIMPLES_NACIONAL', referencia: 'r' } }),
    agora: () => '2026-11-16T12:00:00Z', hash: () => 'contexto', lerHistorico: async () => [revisao],
    validarFontes: () => revalidarFontesFs12(f.db, f.entrada, prova.selecao, f.meses),
  }) });
  const out = await comFontesDaRevisaoFs12(f.entrada, { db: f.db, consulta: true }, consultar);
  expect(out.historico).toEqual([revisao]); expect(out.contextoRevisao).toBe('contexto'); expect(out.fontesVigentes).toBe(false);
  expect(out.preparacao.itens).toEqual(expect.arrayContaining([expect.objectContaining({ codigo: 'FS12_FONTES_ALTERADAS' })]));
  // A mesma fronteira da listagem prepara cada empresa sem contaminar a prova de B.
  const entradaB = { ...f.entrada, portalClientId: 'intacta' }, selecaoB = JSON.parse(JSON.stringify(f.selecao));
  selecaoB.itens = []; selecaoB.cobertura.forEach(v => { v.zeroComprovado = true; });
  const docB = { ...f.docs[0], portalClientId: 'intacta' };
  f.db.portalClient.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, cnpj: '11222333000181' }));
  f.db.companyDocument.findMany.mockImplementation(async ({ where }) => where.portalClientId === 'intacta' ? [docB] : f.docs);
  lerFatosFolhaFiscal.mockImplementation(async (_, e) => ({ candidatos: e.portalClientId === 'intacta' ? [] : candidatos, limitado: false }));
  baixarBuffer.mockImplementation(async e => ({ doc: e.portalClientId === 'intacta' ? docB : f.docs[0], buffer: Buffer.from('%PDF-sintetico') }));
  const provaB = await comFontesFs12(() => prepararFontesFs12(f.db, entradaB, selecaoB, f.meses, { parsePdf: f.parsePdf }));
  f.db.apuracaoFs12Revisao.findFirst.mockImplementation(async ({ where }) => where.portalClientId === 'intacta' ? { id: 'confirmada-b' } : revisao);
  f.db.appSetting.findUnique.mockImplementation(async ({ where }) => ({ value: where.key.endsWith('confirmada-b')
    ? { ...provaB, revisaoFs12Id: 'confirmada-b' } : { ...prova, revisaoFs12Id: revisao.id } }));
  f.db.apuracaoSnapshot = { findMany: jest.fn(async () => []) };
  const lista = await comDocumentosAutomaticosRbt12(f.db, [f.entrada.portalClientId, 'intacta'], f.entrada.competencia, async () => {
    const a = await consultar(), b = await revalidarFontesFs12(f.db, entradaB, selecaoB, f.meses);
    return [{ empresa: f.entrada.portalClientId, fontesVigentes: a.fontesVigentes }, { empresa: 'intacta', fontesVigentes: b.resultado.completa }];
  }, { autorId: f.entrada.autorId, consulta: true });
  expect(lista).toEqual([{ empresa: f.entrada.portalClientId, fontesVigentes: false }, { empresa: 'intacta', fontesVigentes: true }]);
  const executar = jest.fn();
  await expect(comFontesDaRevisaoFs12(f.entrada, { db: f.db }, executar)).rejects.toMatchObject({ code: 'FS12_FONTES_NAO_COMPROVADAS' });
  await expect(comDocumentosAutomaticosRbt12(f.db, [f.entrada.portalClientId, 'intacta'], f.entrada.competencia, executar,
    { autorId: f.entrada.autorId })).rejects.toMatchObject({ code: 'FS12_FONTES_NAO_COMPROVADAS' });
  expect(executar).not.toHaveBeenCalled();
  // Nova conferência usa outro registro válido; não altera nem apaga a revisão anterior.
  const nova = JSON.parse(JSON.stringify(f.selecao)); c.lancamentoId = 'folha-corrigida'; c.baixas = []; c.linhas[1].valorCentavos = 710000;
  candidatos.splice(0, candidatos.length, c);
  nova.itens[0].referencias.forEach(r => { r.lancamentoId = c.lancamentoId; });
  const preparo = await comFontesFs12(() => prepararFontesFs12(f.db, f.entrada, nova, f.meses, f));
  expect(preparo.resultado).toMatchObject({ completa: true, confirmada: false, serie: [{ mes: '2026-10', valorCentavos: 710000 }] });
  expect(prova.selecao.itens[0].referencias[0].lancamentoId).toBe('folha');
  f.db.user.findUnique.mockResolvedValue(null);
  await expect(comFontesDaRevisaoFs12(f.entrada, { db: f.db, consulta: true }, consultar)).rejects.toMatchObject({ code: 'FS12_ACESSO_NEGADO' });
  await expect(comDocumentosAutomaticosRbt12(f.db, [f.entrada.portalClientId, 'intacta'], f.entrada.competencia, executar,
    { autorId: f.entrada.autorId, consulta: true })).rejects.toMatchObject({ code: 'FS12_ACESSO_NEGADO' });
});

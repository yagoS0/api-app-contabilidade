import { createHash } from 'node:crypto';

// Consumers and custody authorization are real. Database/RLS responses and
// storage are synthetic boundaries; this suite does not claim PostgreSQL proof.
jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js', () => ({
  ...jest.requireActual('../../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js'),
  contextoSn: jest.fn(async () => ({})), transacaoSn: jest.fn(async (db, fn) => fn(db)),
  persistenciaSnAtiva: jest.fn(() => true),
}));
jest.mock('../../../../../utils/crypto.js', () => ({ decryptSecret: jest.fn(async v => v), encryptSecret: jest.fn() }));
jest.mock('../../../../../composition/grupoEstabelecimentosPgdas.js', () => ({
  ...jest.requireActual('../../../../../composition/grupoEstabelecimentosPgdas.js'),
  autorizarLeituraGrupo: jest.fn(async () => {}),
}));
jest.mock('../../../../../composition/composicaoRbt12.js', () => ({ comDocumentosRbt12: run => run() }));
jest.mock('../../../../../modules/fiscal/infrastructure/prisma/leituraFontesSugestaoAtividadesPgdas.js', () => ({
  lerFontesSugestaoAtividadesPgdas: jest.fn(),
}));
jest.mock('../../../../guides/GuideStorageService.js', () => ({ GuideStorageService: { create: jest.fn() } }));
jest.mock('../../../../../modules/fiscal/infrastructure/documentos/leituraDocumentoPgdas.js', () => ({
  criarLeituraDocumentoPgdas: ({ downloadBuffer }) => async fonte => {
    try { return { buffer: await downloadBuffer(fonte.storageKey), rawText: 'Valor do Débito por Tributo para a Atividade (R$):\nLocação de bens móveis para o exterior\nReceita Bruta Informada: R$ 100,00' }; }
    catch { return { erro: 'PDF_AUSENTE' }; }
  },
}));
jest.mock('../RbtExtratoService.js', () => ({ getRbt12: jest.fn(async () => ({ rbt12: null, origem: 'INCOMPLETA' })) }));
jest.mock('../ApuracaoConfigMemoryService.js', () => ({ lerConfigMemory: jest.fn(async () => null) }));
jest.mock('../AtividadeResolver.js', () => ({ montarAtividadesDefault: jest.fn(async () => ({ atividades: [], semMapeamento: [] })) }));
jest.mock('../DisparidadeService.js', () => ({ detectarDisparidades: jest.fn(async () => []) }));
jest.mock('../FolhaDerivadaService.js', () => ({ derivarFolha12m: jest.fn(async () => null) }));
jest.mock('../../../../../composition/opcaoApuracaoCompetencia.js', () => ({ resolverOpcaoDaCompetencia: jest.fn(async () => ({ valor: null, comprovada: false })) }));

import { getDadosFechamento } from '../FechamentoService.js';
import { sugestaoAtividadesPgdas } from '../../../../../composition/sugestaoAtividadesPgdas.js';
import { lerFontesSugestaoAtividadesPgdas } from '../../../../../modules/fiscal/infrastructure/prisma/leituraFontesSugestaoAtividadesPgdas.js';
import { persistenciaSnAtiva } from '../../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { hashDespachoSn } from '../../../../../modules/fiscal/infrastructure/prisma/despachoSn.js';
import { GuideStorageService } from '../../../../guides/GuideStorageService.js';
import { derivarFolha12m } from '../FolhaDerivadaService.js';

const buffer = Buffer.from('%PDF-1.4 synthetic focal');
const hash = createHash('sha256').update(buffer).digest('hex');
const entrada = { portalClientId: 'local', competencia: '2026-10', autorId: 'contador' };
const descricao = 'Locação de bens móveis para o exterior';
const fonte = { portalClientId: 'local', competencia: '2026-09', numeroDeclaracao: 'permitida', id: 'historico', storageKey: 'local.pdf' };
const leitura = { fonte, revisao: 'r1', contextoCompativel: true,
  catalogo: [{ idAtividade: 8, descricao, mercado: 'EXTERNO' }] };
function fixture() {
  const db = {
    $queryRaw: jest.fn(async (_sql, portal, autor, _pa, digest) => {
      if (portal !== 'local' || autor !== 'contador' || digest !== hashDespachoSn('permitida')) throw new Error('SN_LEITURA_SEM_PROVA');
      return [{ declaracaoId: 'd1', posicaoId: 'p1', digest, documentoId: 'f1', tipo: 'DECLARACAO', hash,
        localizacao: JSON.stringify({ storageKey: 'local.pdf', hash }) }];
    }),
    portalClient: { findUnique: jest.fn(async () => ({ id: 'local', cnpj: '11222333000181', razao: 'Empresa local', companyId: null })) },
    cadastroFiscal: { findUnique: jest.fn(async () => null) },
    companyMonthlyCircular: { findUnique: jest.fn(async () => ({ ...entrada, pgdasNumeroDeclaracao: 'permitida',
      pgdasDeclaracaoFileId: 'local.pdf', pgdasReciboFileId: null, receitaBruta: 987654, dasTotal: 7654 })) },
    entregaObrigacaoArquivo: { findUnique: jest.fn(async () => null) },
    portalInvoice: { findMany: jest.fn(async () => []) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
  };
  db.$transaction = jest.fn(async fn => fn(db));
  return db;
}
beforeEach(() => {
  jest.clearAllMocks(); persistenciaSnAtiva.mockReturnValue(true);
  lerFontesSugestaoAtividadesPgdas.mockResolvedValue(leitura);
  derivarFolha12m.mockResolvedValue(null);
  GuideStorageService.create.mockReturnValue({ downloadBuffer: jest.fn(async () => buffer) });
});

test.each(['outra_empresa', 'outra_organizacao', 'outra_versao', 'sem_ator'])('fechamento não expõe histórico negado: %s', async caso => {
  const db = fixture();
  if (caso === 'outra_empresa') db.companyMonthlyCircular.findUnique.mockResolvedValue({ ...entrada, portalClientId: 'outra', pgdasNumeroDeclaracao: 'permitida', receitaBruta: 987654 });
  if (caso === 'outra_organizacao') db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA'));
  if (caso === 'outra_versao') db.apuracaoSnapshot.findUnique.mockResolvedValue({ ...entrada, estado: 'transmitida', numeroDeclaracao: 'restrita', dasSimuladoSerpro: 7654, simulacaoSerpro: { segredo: 'restrito' } });
  const r = await getDadosFechamento({ ...entrada, ...(caso === 'sem_ator' ? { autorId: null } : {}), db });
  expect(r).toMatchObject({ razao: 'Empresa local', estado: 'indisponivel', snapshot: null,
    entregaPgdas: { extratoSalvo: null, numeroDeclaracaoRfb: null } });
  expect(JSON.stringify(r)).not.toMatch(/987654|7654|local\.pdf|restrito|permitida/);
});

test('fechamento distingue PDF ausente de autorização e mantém dados legítimos', async () => {
  GuideStorageService.create.mockReturnValue({ downloadBuffer: jest.fn(async () => { throw new Error('ausente'); }) });
  const r = await getDadosFechamento({ ...entrada, db: fixture() });
  expect(r.entregaPgdas).toMatchObject({ numeroDeclaracaoRfb: 'permitida', temPdfDaDeclaracao: false,
    erroDocumentoDeclaracao: 'PDF_AUSENTE', extratoSalvo: { dados: { receitaBruta: 987654 } } });
});

test.each([
  ['pgdasDeclaracaoFileId', false], ['pgdasReciboFileId', false],
  ['pgdasDeclaracaoFileId', true], ['pgdasReciboFileId', true],
])('versão autorizada não libera chave divergente %s, sem I/O=%s', async (campo, semIo) => {
  const db = fixture();
  const circular = await db.companyMonthlyCircular.findUnique();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ ...circular, [campo]: 'outra-versao.pdf',
    metadata: { declaracao: 'metadado-restrito' } });
  if (semIo) delete db.$transaction;
  const r = await getDadosFechamento({ ...entrada, db });
  expect(r).toMatchObject({ estado: 'indisponivel', entregaPgdas: { extratoSalvo: null, numeroDeclaracaoRfb: null } });
  expect(JSON.stringify(r)).not.toMatch(/outra-versao|metadado-restrito|987654|7654|permitida/);
});

test('recibo opcional ausente preserva referência autorizada mesmo sem ler storage', async () => {
  const db = fixture();
  delete db.$transaction;
  const r = await getDadosFechamento({ ...entrada, db });
  expect(r.entregaPgdas).toMatchObject({ numeroDeclaracaoRfb: 'permitida', temPdfDaDeclaracao: null,
    extratoSalvo: { files: { declaracaoFileId: 'local.pdf', reciboFileId: null } } });
});

test('chave de declaração autorizada não pode ser exposta como recibo', async () => {
  const db = fixture();
  const circular = await db.companyMonthlyCircular.findUnique();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ ...circular, pgdasReciboFileId: 'local.pdf' });
  const r = await getDadosFechamento({ ...entrada, db });
  expect(r).toMatchObject({ estado: 'indisponivel', entregaPgdas: { extratoSalvo: null } });
  expect(JSON.stringify(r)).not.toMatch(/local\.pdf|987654|7654|permitida/);
});

test('recusa de custódia por hash após leitura não vira disponibilidade desconhecida', async () => {
  GuideStorageService.create.mockReturnValue({ downloadBuffer: jest.fn(async () => Buffer.from('%PDF-1.4 outro conteúdo')) });
  const r = await getDadosFechamento({ ...entrada, db: fixture() });
  expect(r).toMatchObject({ estado: 'indisponivel', entregaPgdas: { extratoSalvo: null } });
  expect(JSON.stringify(r)).not.toMatch(/local\.pdf|987654|7654|permitida/);
});

test('fechamento revalida depois do último I/O, mesmo após disponibilidade válida', async () => {
  const db = fixture();
  derivarFolha12m.mockImplementationOnce(async () => { db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA')); return null; });
  const r = await getDadosFechamento({ ...entrada, db });
  expect(r.estado).toBe('indisponivel');
  expect(JSON.stringify(r)).not.toMatch(/987654|7654|local\.pdf|permitida/);
});

test.each([false, true])('sugestão legítima com custódia, formulário=%s', async formulario => {
  if (formulario) lerFontesSugestaoAtividadesPgdas.mockResolvedValue({ ...leitura,
    formularioTransmitido: { atividades: [{ idAtividade: 8, valorInterno: 0, valorExterno: 100 }] } });
  const db = fixture();
  const r = await sugestaoAtividadesPgdas(entrada, db);
  expect(r).toMatchObject({ situacao: 'SUGESTAO', fonte: { numeroDeclaracao: 'permitida' }, atividades: [expect.objectContaining({ idAtividade: 8 })] });
  expect(db.$queryRaw.mock.calls.every(call => call[2] === 'contador')).toBe(true);
  if (formulario) expect(GuideStorageService.create).not.toHaveBeenCalled();
});

test.each(['empresa', 'organizacao', 'versao', 'revogacao', 'hash'])('sugestão não vaza metadados: %s', async caso => {
  const db = fixture();
  if (caso === 'empresa') lerFontesSugestaoAtividadesPgdas.mockResolvedValue({ ...leitura, fonte: { ...fonte, portalClientId: 'outra' } });
  if (caso === 'organizacao') db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA'));
  if (caso === 'versao') lerFontesSugestaoAtividadesPgdas.mockResolvedValue({ ...leitura, fonte: { ...fonte, numeroDeclaracao: 'restrita' } });
  if (caso === 'revogacao') GuideStorageService.create.mockReturnValue({ downloadBuffer: async () => { db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA')); return buffer; } });
  if (caso === 'hash') GuideStorageService.create.mockReturnValue({ downloadBuffer: async () => Buffer.from('alterado') });
  const r = await sugestaoAtividadesPgdas(entrada, db);
  expect(r).toMatchObject({ situacao: 'PENDENTE', fonte: null, atividades: [] });
  expect(JSON.stringify(r)).not.toMatch(/permitida|restrita|local\.pdf|historico/);
});

test('formulário sem PDF também revalida revogação antes de retornar', async () => {
  const db = fixture();
  const comFormulario = { ...leitura, formularioTransmitido: { atividades: [{ idAtividade: 8, valorExterno: 100 }] } };
  lerFontesSugestaoAtividadesPgdas.mockResolvedValueOnce(comFormulario).mockImplementationOnce(async () => {
    db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA')); return comFormulario;
  });
  expect(await sugestaoAtividadesPgdas(entrada, db)).toMatchObject({ situacao: 'PENDENTE', fonte: null, atividades: [] });
  expect(GuideStorageService.create).not.toHaveBeenCalled();
});

test('modo legado conserva leitor e não depende de SQL estruturado', async () => {
  persistenciaSnAtiva.mockReturnValue(false);
  const db = fixture();
  expect((await sugestaoAtividadesPgdas(entrada, db)).situacao).toBe('SUGESTAO');
  expect(db.$queryRaw).not.toHaveBeenCalled();
});

import { prisma } from '../../../infrastructure/db/prisma.js';
import { markGuidePaidManual, markGuidePaidBySerpro } from '../../guides/GuidePaymentStatusService.js';
import { estornarConfirmacaoManual, REVERSORES } from '../EstornoBaixaService.js';
import { ANCORAS } from '../ancoraBaixa.js';

jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: { $transaction: jest.fn() } }));

const motivo = 'Identificação incorreta';
let guia, eventos, tx, assertActive;
const confirmar = (args = {}) => markGuidePaidManual({
  db: tx, esperado: guia, guideId: guia.id, userId: 'assistente',
  preservarBaixa: true, ...args,
});
const desfazer = (args = {}) => estornarConfirmacaoManual({ guia, motivo, userId: 'contador', assertActive, ...args });

beforeEach(() => {
  guia = {
    id: 'g1', portalClientId: 'c1', cnpj: '00000000000000', status: 'PROCESSED', tipo: 'INSS',
    competencia: '2026-11', hash: 'pdf-1', extracted: { numeroDocumento: '123' },
    updatedAt: new Date('2026-11-15'), paymentStatus: 'OVERDUE', paymentStatusSource: null,
    paymentConfirmedAt: null, paymentConfirmedByUserId: null, serproLastCheckResult: null,
  };
  eventos = new Map();
  assertActive = jest.fn(async () => {});
  tx = {
    $queryRaw: jest.fn(async () => []),
    guide: {
      findUnique: jest.fn(async () => ({ ...guia })),
      findFirst: jest.fn(async () => ({ ...guia })),
      updateMany: jest.fn(async ({ data }) => {
        guia = { ...guia, ...data, updatedAt: new Date(+guia.updatedAt + 1) };
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }) => (guia = { ...guia, ...data })),
    },
    accountingEntry: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    appSetting: {
      findUnique: jest.fn(async ({ where }) => eventos.get(where.key)),
      create: jest.fn(async ({ data }) => {
        if (eventos.has(data.key)) throw new Error('duplicado');
        eventos.set(data.key, data);
      }),
      upsert: jest.fn(async ({ create }) => eventos.set(create.key, create)),
    },
  };
  prisma.guide = tx.guide;
  prisma.$transaction.mockImplementation(async executar => executar(tx));
});

test('audita autor, versão, instante, motivo e confirmação original, preservando repetições', async () => {
  const antes = guia;
  const paga = await confirmar();
  expect(paga).toMatchObject({ paymentStatus: 'PAID', paymentConfirmedAt: null, paymentConfirmedByUserId: 'assistente' });
  await expect(desfazer({ motivo: '   ' })).rejects.toMatchObject({ code: 'MOTIVO_OBRIGATORIO' });
  await expect(desfazer()).resolves.toMatchObject({ ok: true, paymentStatus: 'OVERDUE' });
  expect(assertActive).toHaveBeenCalledWith(tx);
  const registros = [...eventos.values()].map(r => r.value);
  const original = registros.find(e => e.documento && e.origem === 'GUIA');
  expect(original).toMatchObject({ em: expect.any(String), userId: 'assistente',
    versaoAnterior: antes.updatedAt.toISOString(), documento: { hash: 'pdf-1', numeroDocumento: '123' } });
  expect(registros.find(e => e.motivo)).toMatchObject({ motivo, userId: 'contador', em: expect.any(String),
    confirmacaoId: original.id, anterior: { paymentStatus: 'PAID', paymentConfirmedByUserId: 'assistente' } });
  await expect(desfazer({ guia: paga })).rejects.toMatchObject({ code: 'GUIA_ALTERADA' });
  await confirmar();
  await desfazer();
  expect([...eventos.values()].filter(e => e.value.motivo)).toHaveLength(2);
});

test.each([
  { baixada: true }, { lancamentoId: 'l1' }, { paymentStatusSource: 'SERPRO' },
  { hash: 'substituta' }, { extracted: { numeroDocumento: 'outra' } },
  { comprovantePdfFileId: 'f1' }, { extracted: { numeroDocumento: '123', comprovante: { total: 10 } } },
  { competencia: '2026-12' }, { portalClientId: 'c2' }, { numeroParcela: 1 },
])('não desfaz outra confirmação ou versão %j', async patch => {
  await confirmar();
  guia = { ...guia, ...patch };
  await expect(desfazer()).rejects.toMatchObject({ code: expect.stringMatching(/PAGAMENTO_PROTEGIDO|USE_ESTORNO/) });
  expect(guia.paymentStatus).toBe('PAID');
});

test('bloqueia baixa remanescente e revogação antes da gravação', async () => {
  await confirmar();
  tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'parcial', statusPagamento: 'PARCIAL' }]);
  await expect(desfazer()).rejects.toMatchObject({ code: 'USE_ESTORNO' });
  assertActive.mockRejectedValueOnce(Object.assign(new Error(), { status: 403 }));
  await expect(desfazer()).rejects.toMatchObject({ status: 403 });
  expect(tx.guide.updateMany).toHaveBeenCalledTimes(1);
});

test('índice oficial positivo preserva os dados originais e protege contra estorno manual', async () => {
  await confirmar({ pagoEm: new Date('2026-11-10') });
  await markGuidePaidBySerpro({ guideId: guia.id });
  expect(guia).toMatchObject({ paymentStatusSource: 'SERPRO', paymentConfirmedAt: new Date('2026-11-10'),
    paymentConfirmedByUserId: 'assistente' });
  await expect(desfazer()).rejects.toMatchObject({ code: 'PAGAMENTO_PROTEGIDO' });
});

test('estorno da baixa mantém confirmação independente e desfaz somente sua própria marca', async () => {
  await confirmar();
  guia = { ...guia, baixada: true, lancamentoId: 'e1' };
  await REVERSORES[ANCORAS.GUIA](tx, { portalClientId: 'c1', lote: [{sourceGuideId:'g1'}], ids: ['e1'] });
  expect(guia).toMatchObject({ paymentStatus: 'PAID', baixada: false, lancamentoId: null });
  await desfazer();
  await confirmar({ preservarBaixa: false, provisaoId: 'p1' });
  tx.accountingEntry.findFirst.mockResolvedValueOnce({ statusPagamento: 'PARCIAL' });
  await REVERSORES[ANCORAS.LANCAMENTO](tx, {
    portalClientId: 'c1', lote: [{openEntryId:'p1'}],
    auditoria: { userId: 'contador', motivo, agora: new Date(), ids:['e1'] },
  });
  expect(guia.paymentStatus).toBe('OVERDUE');
});

test.each([{ pagamentoErro: 'PAGAMENTO_PARCIAL' }, { pagamentoStatus: 'CONFIRMADO' }, { origemBaixa: 'HISTORICO' }])(
  'preserva evidência independente da parcela %j', async estado => {
    guia = { ...guia, parcelamentoId: 'acordo', numeroParcela: 2 };
    await confirmar();
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { portalClientId: 'c1', parcelamentoId: 'acordo', numeroParcela: 2, ...estado },
    ]);
    await expect(desfazer()).rejects.toMatchObject({ code: 'USE_ESTORNO' });
    expect(guia.paymentStatus).toBe('PAID');
  },
);

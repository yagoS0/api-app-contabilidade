import { createHash } from 'node:crypto';

jest.mock('../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js', () => ({
  contextoSn: jest.fn(async () => ({})),
  transacaoSn: jest.fn(async (db, fn) => fn(db)),
  persistenciaSnAtiva: jest.fn(() => true),
}));
jest.mock('../../../utils/crypto.js', () => ({ decryptSecret: jest.fn(async v => v), encryptSecret: jest.fn() }));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../composition/documentosPgdas.js', () => ({ lerDownloadDocumentoPgdas: jest.fn() }));

import { autorizarLeituraCustodiaSn } from '../../../modules/fiscal/infrastructure/prisma/custodiaSn.js';
import { lerDocumentoCustodiadoSn } from '../../../composition/custodiaSn.js';
import { persistenciaSnAtiva } from '../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { hashDespachoSn } from '../../../modules/fiscal/infrastructure/prisma/despachoSn.js';

const entrada = { autorId: 'internal-user', portalClientId: 'matriz', competencia: '2026-10', numeroDeclaracao: '123' };
const buffer = Buffer.from('%PDF-1.4 synthetic custody bytes');
const hash = createHash('sha256').update(buffer).digest('hex');
const fonte = { portalClientId: 'matriz', competencia: '2026-10', numeroDeclaracao: '123', storageKey: 'exact/file.pdf', metadata: { forbiddenFallback: true } };
const row = () => ({ declaracaoId: 'declaration', posicaoId: 'position', digest: hashDespachoSn('123'),
  documentoId: 'document', tipo: 'DECLARACAO', hash, localizacao: JSON.stringify({ storageKey: fonte.storageKey, hash }) });
const fixture = () => ({ $queryRaw: jest.fn(async () => [row()]) });
beforeEach(() => { jest.clearAllMocks(); persistenciaSnAtiva.mockReturnValue(true); });

test('authorized exact version uses canonical number digest and verifies downloaded bytes', async () => {
  const db = fixture(), ler = jest.fn(async () => ({ buffer }));
  await expect(lerDocumentoCustodiadoSn(entrada, fonte, 'declaracao', ler, db)).resolves.toEqual({ buffer });
  expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual(['matriz', 'internal-user', '2026-10-01', hashDespachoSn('123')]);
  expect(ler).toHaveBeenCalledWith({ ...fonte, metadata: null }, { tipo: 'declaracao' });
  expect(db.$queryRaw).toHaveBeenCalledTimes(2);
});

test('missing internal actor rejects before custody lookup; client-supplied identity is not used', async () => {
  const db = fixture();
  await expect(autorizarLeituraCustodiaSn(db, { ...entrada, autorId: undefined, userId: 'client' })).rejects.toMatchObject({ status: 403 });
  expect(db.$queryRaw).not.toHaveBeenCalled();
});

test.each(['digest', 'missing', 'ambiguous'])('wrong version or incomplete proof rejects: %s', async kind => {
  const db = fixture();
  db.$queryRaw.mockResolvedValue(kind === 'missing' ? [] : kind === 'ambiguous'
    ? [row(), { ...row(), declaracaoId: 'other' }] : [{ ...row(), digest: hashDespachoSn('other') }]);
  await expect(autorizarLeituraCustodiaSn(db, entrada)).rejects.toMatchObject({ status: 403 });
});

test('lost access to original member rejects before file read', async () => {
  const db = fixture(), ler = jest.fn();
  db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA'));
  await expect(lerDocumentoCustodiadoSn(entrada, fonte, 'declaracao', ler, db)).rejects.toMatchObject({ status: 403 });
  expect(ler).not.toHaveBeenCalled();
});

test('wrong file cannot use metadata or another custodial PDF', async () => {
  const db = fixture(), ler = jest.fn();
  await expect(lerDocumentoCustodiadoSn(entrada, { ...fonte, storageKey: 'other.pdf' }, 'declaracao', ler, db)).rejects.toMatchObject({ status: 403 });
  expect(ler).not.toHaveBeenCalled();
});

test('file swapped during download is rejected by its custodial content hash', async () => {
  await expect(lerDocumentoCustodiadoSn(entrada, fonte, 'declaracao', async () => ({ buffer: Buffer.from('%PDF-swapped') }), fixture())).rejects.toMatchObject({ status: 403 });
});

test('missing receipt remains an explicit documentary gap without hiding authorized history', async () => {
  const ler = jest.fn();
  await expect(lerDocumentoCustodiadoSn(entrada, { ...fonte, storageKey: null }, 'recibo', ler, fixture())).resolves.toEqual({ erro: 'PDF_AUSENTE' });
  expect(ler).not.toHaveBeenCalled();
});

test('reader cannot substitute another portal or period after authorization', async () => {
  const ler = jest.fn();
  await expect(lerDocumentoCustodiadoSn(entrada, { ...fonte, portalClientId: 'other' }, 'declaracao', ler, fixture())).rejects.toMatchObject({ status: 403 });
  expect(ler).not.toHaveBeenCalled();
});

test('access revoked during download never delivers the held bytes', async () => {
  const db = fixture();
  const ler = jest.fn(async () => {
    db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA'));
    return { buffer };
  });
  await expect(lerDocumentoCustodiadoSn(entrada, fonte, 'declaracao', ler, db)).rejects.toMatchObject({ status: 403 });
});

test('legacy mode preserves existing reader and needs no structured database', async () => {
  persistenciaSnAtiva.mockReturnValue(false);
  const db = fixture(), ler = jest.fn(async () => ({ buffer }));
  await expect(lerDocumentoCustodiadoSn({}, fonte, 'declaracao', ler, db)).resolves.toEqual({ buffer });
  expect(ler).toHaveBeenCalledWith(fonte, { tipo: 'declaracao' });
  expect(db.$queryRaw).not.toHaveBeenCalled();
});

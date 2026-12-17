import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

jest.mock('../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js', () => ({
  contextoSn: jest.fn(async () => ({})), transacaoSn: jest.fn(async (db, fn) => fn(db)),
  persistenciaSnAtiva: jest.fn(() => true),
}));
jest.mock('../../../utils/crypto.js', () => ({ decryptSecret: jest.fn(async v => v), encryptSecret: jest.fn() }));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../guides/GuideStorageService.js', () => ({ GuideStorageService: { create: jest.fn() } }));
// Only the storage/PDF boundary is simulated; authorization and history are real.
jest.mock('../../../modules/fiscal/infrastructure/documentos/leituraDocumentoPgdas.js', () => ({
  criarLeituraDocumentoPgdas: ({ downloadBuffer }) => async fonte => ({ buffer: await downloadBuffer(fonte.storageKey) }),
}));

import { GuideStorageService } from '../../guides/GuideStorageService.js';
import { persistenciaSnAtiva } from '../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { hashDespachoSn } from '../../../modules/fiscal/infrastructure/prisma/despachoSn.js';
import { lerDocumentoCustodiadoSn } from '../../../composition/custodiaSn.js';
import { conferirDisponibilidadePgdas } from '../../../composition/documentosPgdas.js';
import { listarHistoricoPgdas, baixarArquivoHistoricoPgdas } from '../../fiscal/serpro/PgdasHistoricoService.js';

const buffer = Buffer.from('%PDF-1.4 synthetic extra custody');
const hash = createHash('sha256').update(buffer).digest('hex');
const acesso = { portalClientId: 'matriz', autorId: 'operador', competencia: '2026-10', numeroDeclaracao: 'local' };
const fonte = { ...acesso, storageKey: 'local.pdf' };
const local = { id: 'a'.repeat(64), companyId: 'matriz', competencia: '2026-10', numeroDeclaracao: 'local', declaracaoFileId: 'local.pdf', reciboFileId: null, receitaBruta: 10 };
const externa = { ...local, id: 'b'.repeat(64), numeroDeclaracao: 'externa', declaracaoFileId: 'externa.pdf', receitaBruta: 999 };
const circular = { portalClientId: 'matriz', competencia: '2026-10', pgdasNumeroDeclaracao: 'local', pgdasDeclaracaoFileId: 'local.pdf', metadata: { pgdasHistoricoId: local.id } };
function fixture() {
  return {
    $queryRaw: jest.fn(async (_sql, _portal, _autor, _pa, digest) => {
      if (!digest) return [];
      if (digest !== hashDespachoSn('local')) throw new Error('SN_LEITURA_SEM_PROVA');
      return [{ declaracaoId: 'd', posicaoId: 'p', digest, documentoId: 'f', tipo: 'DECLARACAO', hash,
        localizacao: JSON.stringify({ storageKey: 'local.pdf', hash }) }];
    }),
    appSetting: { findMany: jest.fn(async () => [{ value: externa }, { value: local }]),
      findUnique: jest.fn(async ({ where }) => ({ value: where.key.endsWith(externa.id) ? externa : local })) },
    companyMonthlyCircular: { findUnique: jest.fn(async () => circular) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => ({ estado: 'transmitida', numeroDeclaracao: 'local' })) },
    portalClient: { findUnique: jest.fn(async () => ({ id: 'matriz', cnpj: '12345678000190' })) },
  };
}
beforeEach(() => {
  jest.clearAllMocks(); persistenciaSnAtiva.mockReturnValue(true);
  GuideStorageService.create.mockReturnValue({ downloadBuffer: jest.fn(async () => buffer) });
});

test('local history survives an external position without original composition proof', async () => {
  const result = await listarHistoricoPgdas('matriz', '2026-10', fixture(), { verificarDisponibilidade: false, autorId: 'operador' });
  expect(result.versoes.map(v => v.numeroDeclaracao)).toEqual(['local']);
  expect(result.versoesSemProva).toBe(true);
  expect(JSON.stringify(result)).not.toContain('999');
});
test('external version download denies without reading storage; local stays readable', async () => {
  const db = fixture(), ler = jest.fn(async () => ({ buffer }));
  await expect(baixarArquivoHistoricoPgdas('matriz', '2026-10', externa.id, 'declaracao', db, ler, { autorId: 'operador' })).rejects.toMatchObject({ status: 403 });
  expect(ler).not.toHaveBeenCalled();
  await expect(baixarArquivoHistoricoPgdas('matriz', '2026-10', local.id, 'declaracao', db, ler, { autorId: 'operador' })).resolves.toMatchObject({ buffer });
});
test('shared availability requires authenticated actor before storage', async () => {
  await expect(conferirDisponibilidadePgdas(circular, { id: 'matriz' }, '2026-10', undefined, { db: fixture() })).rejects.toMatchObject({ status: 403 });
  expect(GuideStorageService.create).not.toHaveBeenCalled();
});
test('availability validates bytes and keeps optional receipt absent', async () => {
  const result = await conferirDisponibilidadePgdas(circular, { id: 'matriz' }, '2026-10', undefined, { db: fixture(), autorId: 'operador' });
  expect(result.declaracao).toMatchObject({ ok: true, hash });
  expect(result.recibo).toMatchObject({ ok: false, erro: 'PDF_AUSENTE', hash: null });
});
test('revocation during availability returns no availability metadata', async () => {
  const db = fixture();
  GuideStorageService.create.mockReturnValue({ downloadBuffer: async () => {
    db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA')); return buffer;
  } });
  await expect(conferirDisponibilidadePgdas(circular, { id: 'matriz' }, '2026-10', undefined, { db, autorId: 'operador' })).rejects.toMatchObject({ status: 403 });
});
test('revocation even on failed storage read cannot return stale metadata', async () => {
  const db = fixture();
  await expect(lerDocumentoCustodiadoSn(acesso, fonte, 'declaracao', async () => {
    db.$queryRaw.mockRejectedValue(new Error('SN_LEITURA_NEGADA')); return { erro: 'PDF_AUSENTE' };
  }, db)).rejects.toMatchObject({ status: 403 });
});
test.each([{ portalClientId: 'outra' }, { competencia: '2026-11' }, { numeroDeclaracao: 'externa' }, { contextoIncompativel: true }])('rejects source mismatch %j', async alteracao => {
  const ler = jest.fn();
  await expect(lerDocumentoCustodiadoSn(acesso, { ...fonte, ...alteracao }, 'declaracao', ler, fixture())).rejects.toMatchObject({ status: 403 });
  expect(ler).not.toHaveBeenCalled();
});
test('hash mismatch rejects bytes', async () => {
  await expect(lerDocumentoCustodiadoSn(acesso, fonte, 'declaracao', async () => ({ buffer: Buffer.from('other') }), fixture())).rejects.toMatchObject({ status: 403 });
});
test('legacy reader contract stays available without structured database', async () => {
  persistenciaSnAtiva.mockReturnValue(false);
  const db = fixture(), ler = jest.fn(async () => ({ buffer }));
  await expect(lerDocumentoCustodiadoSn({}, fonte, 'declaracao', ler, db)).resolves.toEqual({ buffer });
  expect(db.$queryRaw).not.toHaveBeenCalled();
});
test('additive SQL filters the position before checking original members and retains security boundary', () => {
  const sql = readFileSync(path.resolve(__dirname, '../../../../prisma/migrations/20261214110000_sn_leitura_versao/migration.sql'), 'utf8');
  expect(sql).toContain('CREATE OR REPLACE FUNCTION public.sn_autorizar_leitura');
  expect(sql).toContain('SECURITY DEFINER SET search_path=pg_catalog,public');
  expect(sql).toContain('REVOKE ALL ON FUNCTION public.sn_autorizar_leitura(text,text,date,text) FROM PUBLIC');
  expect(sql.indexOf('pos.digest_protocolo=p_digest')).toBeLessThan(sql.indexOf('IF d.composicao_id IS NULL'));
  expect(sql).toContain('sn_acesso_portal(d.org_id,v.portal_id,true)');
  expect(sql).not.toMatch(/CREATE TABLE|GRANT /);
});

import { PrismaClient } from '@prisma/client';
import { assertDisposablePostgres } from '../../../../../test-support/disposablePostgresGuard.js';
const raw = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const suite = raw ? describe : describe.skip;
suite('revisão local: guardas PostgreSQL existentes', () => {
  let db;
  beforeAll(() => {
    const url = assertDisposablePostgres(raw);
    db = new PrismaClient({ datasources: { db: { url: String(url) } } });
  });
  afterAll(async () => { await db?.$disconnect(); });
  test('cadeia de revisão e conferência fiscal continuam instaladas', async () => {
    const rows = await db.$queryRaw`SELECT tgname FROM pg_trigger WHERE tgrelid='public.sn_apuracao_local'::regclass AND NOT tgisinternal`;
    expect(rows.map(r => r.tgname)).toEqual(expect.arrayContaining(['sn_20_revisao','sn_30_fontes','sn_95_conferir_composicao']));
  });
  test.todo('fixture estruturada: duas conexões, CAS concorrente, replay, rollback da auditoria e perda de ACL');
});

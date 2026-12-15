import { PrismaClient } from '@prisma/client';
import { assertDisposablePostgres } from '../../../../../test-support/disposablePostgresGuard.js';
const raw = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const suite = raw ? describe : describe.skip;
suite('revisão local: guardas PostgreSQL existentes', () => {
  let db;
  beforeAll(async () => {
    const url = new URL(raw);
    if(process.env.NODE_ENV!=='test'||!['postgresql:','postgres:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||url.port!=='55490'||url.username!=='usability_test'||url.pathname!=='/altan_piloto_governance_test'||url.search||url.hash) throw Error('Perfil isolado obrigatório');
    db = new PrismaClient({ datasources: { db: { url: raw } } });
    const [actual]=await db.$queryRaw`SELECT current_database() AS name,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS "versionNumber"`;
    assertDisposablePostgres({raw,actual});
    if(actual.address!=='127.0.0.1'&&actual.address!=='172.18.0.2') throw Error('Banco isolado não confirmado');
  });
  afterAll(async () => { await db?.$disconnect(); });
  test('cadeia de revisão e conferência fiscal continuam instaladas', async () => {
    const rows = await db.$queryRaw`SELECT tgname FROM pg_trigger WHERE tgrelid='public.sn_apuracao_local'::regclass AND NOT tgisinternal`;
    expect(rows.map(r => r.tgname)).toEqual(expect.arrayContaining(['sn_20_revisao','sn_30_fontes','sn_95_conferir_composicao']));
  });
});

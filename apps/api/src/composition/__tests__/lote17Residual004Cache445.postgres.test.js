// Synthetic PostgreSQL16 only. Fixture writes are outside the measured consultation.
jest.mock('axios', () => ({ request: jest.fn(() => { throw Error('EXTERNAL_TRANSPORT_FORBIDDEN'); }), post: jest.fn(() => { throw Error('EXTERNAL_TRANSPORT_FORBIDDEN'); }) }));
jest.mock('../../application/fiscal/serpro/SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn(() => { throw Error('SERPRO_FORBIDDEN'); }) }));
jest.mock('../../application/guides/EnvioGuiaService.js', () => ({ enviarGuia: jest.fn(() => { throw Error('MESSAGE_FORBIDDEN'); }) }));

import { randomUUID, createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import axios from 'axios';
import { SerproHttpClient } from '../../application/fiscal/serpro/SerproHttpClient.js';
import { prisma as authDb } from '../../infrastructure/db/prisma.js';
import { autorizarLeituraConciliacaoDas445 } from '../../infrastructure/security/autorizarLeituraConciliacaoDas445.js';
import { consultarConciliacaoDas445 } from '../../modules/operations/publicConciliacaoDas445.js';
import { projetarFiscal445 } from '../../modules/fiscal/publicConciliacaoDas445.js';
import { projetarGuias445 } from '../../modules/guides/publicConciliacaoDas445.js';
import { projetarContabilidade445 } from '../../modules/accounting/publicConciliacaoDas445.js';
import { criarLeiturasFiscais445 } from '../../modules/fiscal/infrastructure/prisma/leituraConciliacaoDas445.js';
import { criarLeiturasGuias445 } from '../../modules/guides/infrastructure/prisma/leituraConciliacaoDas445.js';
import { criarLeiturasContabeis445 } from '../../modules/accounting/infrastructure/prisma/leituraConciliacaoDas445.js';
import { criarLeiturasOperacionais445 } from '../../modules/operations/infrastructure/prisma/leituraConciliacaoDas445.js';

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const url = process.env.TEST_CICLO_PG_URL || process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const now = new Date('2026-11-14T12:00:00Z');
const competencia = '2026-10';
let db; let queries = [];
const digest = value => createHash('sha256').update(value).digest('hex');
const models = ['serproChamada','serproRespostaCache','appSetting','guide','companyMonthlyCircular','accountingEntry','fiscalExecutionLog'];
function readonly(client, fail = null) {
  return Object.fromEntries(models.map(name => [name, new Proxy({}, { get(_, method) {
    if (!['findMany','findUnique'].includes(method)) throw Error(`WRITE_FORBIDDEN:${name}.${String(method)}`);
    return async args => { if (fail === name) throw Error('synthetic source failure'); return client[name][method](args); }; } })]));
}
async function fixture() {
  const id = randomUUID(); const other = randomUUID(); const userId = randomUUID();
  for (const companyId of [id, other]) await db.portalClient.create({ data: { id: companyId, cnpj: BigInt('0x' + companyId.replace(/-/g, '').slice(0, 10)).toString().padStart(14, '0'), razao: 'SYNTHETIC DAS445' } });
  await db.user.create({ data: { id: userId, email: `${userId}@invalid.test`, passwordHash: 'synthetic', role: 'accountant', accountType: 'FIRM', status: 'active' } });
  await db.companyFirmAccess.create({ data: { companyId: id, userId, role: 'ACCOUNTANT', status: 'ACTIVE' } });
  const f = { id, other, userId, assinatura: digest(id), guideId: randomUUID() };
  f.guide = (patch = {}) => db.guide.create({ data: { id: f.guideId, portalClientId: id, competencia, tipo: 'SIMPLES', source: 'LOCAL', sourceFileId: `synthetic:${randomUUID()}`,
    status: 'PROCESSED', valor: '100', hash: digest(randomUUID()), pdfBytes: Buffer.from('%PDF synthetic'),
    extracted: { numeroDocumento: '12345678901234567' }, ...patch } });
  f.call = (status = 'incerta', service = 'GERARDAS12') => db.serproChamada.create({ data: { portalClientId: id, cnpj: '00000000000000', competencia, idSistema: 'PGDASD', idServico: service, rota: '/Emitir', assinatura: f.assinatura, status } });
  f.cache = () => db.serproRespostaCache.create({ data: { chave: f.assinatura, expiraEm: new Date('2026-11-14T13:00:00Z'), resposta: { pdf: Buffer.from('%PDF-' + 'synthetic'.repeat(30)).toString('base64'), numeroDocumento: '12345678901234567', valorTotal: 100, secret: 'NEVER_EXPOSE' } } });
  f.circular = (patch = {}) => db.companyMonthlyCircular.create({ data: { portalClientId: id, competencia, dasTotal: '100', dasNumeroDocumento: '12345678901234567', ...patch } });
  return f;
}
async function snapshot(f) {
  const ids = [f.id, f.other];
  return JSON.stringify(await Promise.all([
    db.guide.findMany({ where: { portalClientId: { in: ids } }, orderBy: { id: 'asc' } }),
    db.companyMonthlyCircular.findMany({ where: { portalClientId: { in: ids } }, orderBy: { id: 'asc' } }),
    db.accountingEntry.findMany({ where: { portalClientId: { in: ids } }, include: { lines: { orderBy: { id: 'asc' } } }, orderBy: { id: 'asc' } }),
    db.fiscalExecutionLog.findMany({ where: { portalClientId: { in: ids } }, orderBy: { id: 'asc' } }),
    db.serproChamada.findMany({ where: { portalClientId: { in: ids } }, orderBy: { id: 'asc' } }),
    db.serproRespostaCache.findMany({ where: { chave: f.assinatura } }),
    db.appSetting.findMany({ where: { OR: [{ key: { contains: f.id } }, { key: { contains: f.assinatura } }, { key: { contains: f.guideId } }] }, orderBy: { key: 'asc' } }),
  ]));
}
async function consult(f, patch = {}, fail = null) {
  const before = await snapshot(f); queries = [];
  const read = readonly(db, fail);
  const ports = { ...criarLeiturasFiscais445(read), ...criarLeiturasGuias445(read), ...criarLeiturasContabeis445(read), ...criarLeiturasOperacionais445(read),
    projetarFiscal: projetarFiscal445, projetarGuias: projetarGuias445, projetarContabilidade: projetarContabilidade445,
    autorizar: id => autorizarLeituraConciliacaoDas445(id, { user: { id: f.userId, role: 'accountant', accountType: 'FIRM' } }), agora: () => now };
  const result = await consultarConciliacaoDas445({ companyId: f.id, competencia, ...patch }, ports);
  expect(queries.every(q => /^\s*SELECT\b/i.test(q))).toBe(true);
  expect(await snapshot(f)).toBe(before);
  expect(axios.request).not.toHaveBeenCalled(); expect(axios.post).not.toHaveBeenCalled(); expect(SerproHttpClient).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toContain('NEVER_EXPOSE');
  return result;
}
suite('4.4.5 PostgreSQL16 selection, isolation and zero mutations', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (process.env.NODE_ENV !== 'test' || url !== process.env.DATABASE_URL || !['postgres:','postgresql:'].includes(parsed.protocol) ||
      !['127.0.0.1','localhost'].includes(parsed.hostname) || !/^\/[a-zA-Z0-9_]+_governance_test$/.test(parsed.pathname) || parsed.search || parsed.hash) throw Error('Explicit disposable loopback PostgreSQL required');
    db = new PrismaClient({ datasources: { db: { url } }, log: [{ emit: 'event', level: 'query' }] });
    db.$on('query', e => queries.push(e.query));
    const [actual] = await db.$queryRawUnsafe("SELECT current_database() AS name, current_setting('server_version_num') AS version");
    expect(actual.name).toBe(parsed.pathname.slice(1)); expect(Number(actual.version)).toBeGreaterThanOrEqual(160000); expect(Number(actual.version)).toBeLessThan(170000);
  });
  afterAll(async () => { await db?.$disconnect(); await authDb.$disconnect(); });
 test.each(['legacy','bound','other-reservation'])('residual004 historical cache %s is projected without mutation or conclusion',async mode=>{
  const f=await fixture(),call=await f.call();await f.cache();
  const row=await db.serproRespostaCache.findUnique({where:{chave:f.assinatura}});
  if(mode!=='legacy')await db.serproRespostaCache.update({where:{chave:f.assinatura},data:{resposta:{tipo:'ALTAN_DAS_CACHE_V1',reservaId:mode==='bound'?call.id:randomUUID(),resposta:row.resposta}}});
  const result=await consult(f);
  expect(result.fiscal.estado).toBe('Incerto');
  expect(result.fiscal.cache.items[0]).toMatchObject({vigente:true,interpretacao:'DOCUMENTO_NA_RESPOSTA_LOCAL'});
  expect(result.lacunas).toContain('CACHE_SEM_GUIA_NO_RECORTE');
  expect(await db.guide.count({where:{portalClientId:f.id}})).toBe(0);
  expect(await db.serproChamada.findUnique({where:{id:call.id}})).toMatchObject({status:'incerta'});
 });
});
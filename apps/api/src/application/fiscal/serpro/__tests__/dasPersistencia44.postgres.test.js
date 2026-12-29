// Synthetic local vault configuration belongs to this fixture, not the invoking shell.
// Keep real encryption with an ephemeral synthetic key and KMS disabled.
jest.mock('../../../../config.js', () => ({
  ...jest.requireActual('../../../../config.js'),
  CERT_SECRET_KEY: require('node:crypto').randomBytes(48).toString('base64'),
  AWS_KMS_CERT_KEY_ID: '',
}));
jest.mock('pdf-parse/lib/pdf-parse.js', () => jest.fn());
jest.mock('axios', () => ({ request: jest.fn(), isAxiosError: e => Boolean(e?.isAxiosError) }));
import axios from 'axios';
import custodyPdf from 'pdf-parse/lib/pdf-parse.js';
// Characterization only: the capture, document funnel and PostgreSQL are real.
// HTTP, credentials and PDF interpretation are doubles. This does not certify fiscal acceptance.
jest.mock('../SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn() }));
jest.mock('../SerproRuntimeSettings.js', () => ({ ...jest.requireActual('../SerproRuntimeSettings.js'), getResolvedSerproCredentials: async () => ({ certificate: { document: '12345678000199' } }) }));
jest.mock('../../../accounting/AccountingEntryGeneratorService.js', () => ({ ...jest.requireActual('../../../accounting/AccountingEntryGeneratorService.js'), generateEntriesFromCircular: jest.fn(), FONTE_VALOR_GUIA: 'GUIA' }));
jest.mock('../../../accounting/GuideToProvisionService.js', () => ({ generateProvisionsFromGuide: jest.fn() }));
jest.mock('pdf-parse', () => jest.fn(async () => ({ text: '' })));
jest.mock('../../../guides/lerLinhaDigitavelDoPdf.js', () => ({
  NAO_TENTADA: { linhaDigitavel: null, linhaDigitavelLidaEm: null, linhaDigitavelMotivo: null, linhaDigitavelValorLidoCentavos: null },
  situacaoDaLinhaDigitavel: () => 'NAO_TENTADA',
  lerLinhaDigitavelDoPdf: jest.fn(async () => { if (mockLineGate) await mockLineGate(); return {}; }),
}));

import { PrismaClient } from '@prisma/client';
import { autorizarChamada, autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { randomUUID, createHash } from 'node:crypto';
import { comAutomacaoCicloFiscal, comAutomacaoEmpresa } from '../../automacaoCicloFiscalContext.js';
import { lerAutomacaoCicloFiscal } from '../../AutomacaoCicloFiscalService.js';
import { resolverAutorizacaoRotinaDas } from '../SerproRuntimeSettings.js';
import { comContextoSerpro, contextoSerproAtual } from '../serproCallContext.js';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { capturePgdasGuideForCompany } from '../CaptureSerproGuidesService.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { generateEntriesFromCircular } from '../../../accounting/AccountingEntryGeneratorService.js';
import { generateProvisionsFromGuide } from '../../../accounting/GuideToProvisionService.js';
import { hashPdf, createOrUpdateGuideFromProcessing, MENSAGEM_DAS_EXISTENTE } from '../../../guides/GuideService.js';
import { contextoInclusaoDasMensal } from '../../../../composition/grupoEstabelecimentosPgdas.js';
import { exigirEnvioDasNaoCancelado } from '../../../../composition/envioDas.js';

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const mockPost = jest.fn();
// Human provider-boundary fixture: real reservation/dispatch/cache precede custody.
// Repeated callbacks of the exact response reuse the same origin, never a second dispatch.
let mockOrigins = new Map();
async function providerWithRealOrigin(path, payload, options) {
  const raw = {status:200,dados:await mockPost(path,payload)};
  const key = JSON.stringify([path,payload,raw]);
  if (!mockOrigins.has(key)) mockOrigins.set(key,(async()=>{
    const reservation=await autorizarChamada({payload,rota:path});
    await autorizarDespacho(reservation);
    const {guardarResposta}=await import('../SerproRespostaCache.js');
    await guardarResposta(payload,path,{status:200,data:raw},db,{reservaId:reservation.id});
    return {reservation,active:0,completed:false};
  })());
  const origin=await mockOrigins.get(key);origin.active++;
  try {
    const result=await options.validarDocumento(raw,{reservaId:origin.reservation.id,payload,rota:path});
    if(!origin.completed){await concluirChamada(origin.reservation,{httpStatus:200});origin.completed=true;}
    return result;
  } catch(error) {
    if(!origin.completed && origin.active===1)
      await concluirChamada(origin.reservation,{erroCodigo:error.code || 'SYNTHETIC_DOCUMENT_FAILURE'});
    throw error;
  } finally {origin.active--;}
}

let mockLineGate = null;
const competencia = '2026-10';
function response(id = randomUUID(), valor = 100) {
  const bytes = Buffer.from('%PDF-SYNTHETIC-' + id + '-'.repeat(100));
  return { bytes, payload: { pdf: bytes.toString('base64'), numeroDocumento: id, valorTotal: valor, vencimento: '20261120' } };
}
async function company(papel = 'MATRIZ', organizacao = null) {
  const id = randomUUID();
  const raiz = BigInt('0x' + id.replace(/-/g, '').slice(0, 6)).toString().padStart(8, '0');
  let cnpj = raiz + '0001';
  for (const pesos of ['543298765432', '6543298765432']) {
    const resto = [...cnpj].reduce((s, d, i) => s + Number(d) * Number(pesos[i]), 0) % 11;
    cnpj += resto < 2 ? '0' : String(11 - resto);
  }
  const actor = randomUUID(), org = organizacao || randomUUID(), carteira = randomUUID();
  const hash = createHash('sha256').update(id).digest('hex');
  const portal = await db.$transaction(async tx => {
    await tx.user.create({ data: { id: actor, email: actor + '@example.test', passwordHash: 'SYNTHETIC', role: 'contador', status: 'active', accountType: 'FIRM' } });
    const client = await tx.client.create({ data: { name: 'SYNTHETIC', login: id, email: id + '@example.test', passwordHash: 'SYNTHETIC' } });
    const co = await tx.company.create({ data: { clientId: client.id, razaoSocial: 'SYNTHETIC', cnpj, atividades: [] } });
    const row = await tx.portalClient.create({ data: { id, companyId: co.id, razao: 'DAS44 SYNTHETIC ' + id, cnpj } });
    await tx.companyFirmAccess.create({ data: { companyId: id, userId: actor, role: 'ACCOUNTANT', status: 'ACTIVE' } });
    await tx.$queryRaw`SELECT set_config('altan.user_id',${actor},true), set_config('altan.org_id',${org},true)`;
    if (!organizacao) await tx.$executeRaw`INSERT INTO sn_organizacao (id,referencia_admin,nome,estado,prova_titularidade,origem_titularidade,verificada_por,verificada_em,autor_id,correlacao,hash_fonte)
      VALUES (${org}::uuid,${id},'SYNTHETIC','ATIVA',${hash},'QA',${actor},now(),${actor},gen_random_uuid(),${hash})`;
    await tx.$executeRaw`INSERT INTO sn_membro (org_id,usuario_id,papel,inicio,estado,autor_id,correlacao,hash_fonte)
      VALUES (${org}::uuid,${actor},'ADMIN',now()-interval '1 day','ATIVO',${actor},gen_random_uuid(),${hash})`;
    await tx.$executeRaw`INSERT INTO sn_carteira (id,org_id,raiz,identidade_fiscal,jurisdicao,prova_titularidade,origem_titularidade,estado,autor_id,correlacao,hash_fonte)
      VALUES (${carteira}::uuid,${org}::uuid,${raiz},${hash},'BR',${hash},'QA','ATIVA',${actor},gen_random_uuid(),${hash})`;
    await tx.$executeRaw`INSERT INTO sn_vinculo (id,org_id,carteira_id,portal_id,empresa_id,cnpj_completo,papel,situacao,inicio,prova_titularidade,origem_titularidade,autor_id,correlacao,hash_fonte)
      VALUES (gen_random_uuid(),${org}::uuid,${carteira}::uuid,${id},${co.id},${cnpj},${papel},'ATIVO','2026-01-01',${hash},'QA',${actor},gen_random_uuid(),${hash})`;
    return row;
  }, { isolationLevel: 'Serializable' });
  portal.fixtureActor = actor;
  portal.fixtureOrg = org;
  portal.fixtureAction = randomUUID();
  portal.fixtureCircular = await db.companyMonthlyCircular.create({ data: { portalClientId: portal.id, competencia, pgdasNumeroDeclaracao: '123' } });
  return portal;
}
const capture = async (portal, extra = {}) => {
  custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
  return comContextoSerpro({ userId: portal.fixtureActor, acaoId: extra.acaoId || portal.fixtureAction }, () =>
    capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', ...extra }));
};
const manual = (portal, bytes = response().bytes, extra = {}) => createOrUpdateGuideFromProcessing({
  portalClientId: portal.id, autorIdRecuperacao: portal.fixtureActor,
  parsed: { tipo: 'SIMPLES', competencia, cnpj: portal.cnpj, valor: 100 },
  source: 'UPLOAD', sourceFileId: 'upload:' + hashPdf(bytes), hash: hashPdf(bytes), pdfBytes: bytes,
  status: 'PROCESSED', extracted: {}, ...extra,
});
async function httpFor(portal) {
  const { default: express } = await import('express');
  const { default: request } = await import('supertest');
  const { createFirmPortalRouter } = await import('../../../../routes/firm/index.js');
  const user = await db.user.findUnique({ where: { id: portal.fixtureActor } });
  const ensureAuthorized = async req => { req.auth = { user }; return true; };
  const app = express(); app.use(express.json()); app.locals.ensureAuthorized = ensureAuthorized;
  app.use('/firm', createFirmPortalRouter({ ensureAuthorized, log: { info() {}, warn() {}, debug() {}, error() {} } }));
  return request(app);
}
async function cancelGuide(portal, guideId) { return (await httpFor(portal)).delete('/firm/guides/' + guideId).send({}); }

// Historical declaration through the existing local ports; no provider transmission.
async function declarationFixture(tx, portal, retificavel = false) {
  const { contextoSn } = await import('../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js');
  const { prepararApuracaoSn, persistirApuracaoSn } = await import('../../../../modules/fiscal/infrastructure/prisma/apuracaoSn.js');
  const { politicaCalculoSimples } = await import('../../../../modules/fiscal/domain/politicaCalculoSimples.js');
  const { hashDespachoSn } = await import('../../../../modules/fiscal/infrastructure/prisma/despachoSn.js');
  const entrada = { autorId: portal.fixtureActor, portalClientId: portal.id, competencia };
  const ctx = await contextoSn(tx, entrada), hash = hashPdf(Buffer.from(randomUUID())), calculoId = hashPdf(Buffer.from(randomUUID()));
  await tx.$executeRaw`INSERT INTO sn_mandato
    (org_id,carteira_id,identidade_fiscal,acoes,pa_inicio,pa_fim,exec_inicio,exec_fim,concedente,hash_prova,origem_prova,autor_id,correlacao,hash_fonte)
    VALUES (${ctx.orgId}::uuid,${ctx.carteiraId}::uuid,${ctx.identidadeFiscal},CASE WHEN ${retificavel} THEN ARRAY['TRANSMITIR','RETIFICAR'] ELSE ARRAY['TRANSMITIR'] END,'2026-10-01','2026-11-01',
      now()-interval '1 day',now()+interval '1 day','QA',${hash},'QA',${entrada.autorId},gen_random_uuid(),${hash})`;
  await tx.atividadePgdasd.createMany({ data: [{ idAtividade: 1, descricao: 'QA', anexoImplicito: 'I', mercado: 'INTERNO', vigenciaInicio: new Date('2026-09-30') }], skipDuplicates: true });
  const inicioAtividade = '2026-10-01', detalhe = { pa: competencia, valorInterno: 100, valorExterno: 0 };
  const evidencia = { competencia, portalClientId: portal.id, contextoTributario: { inicioAtividade },
    meses: [{ pa: competencia, manual: { autorId: entrada.autorId, revisao: 1 }, motivos: [] }] };
  const atividades = [{ idAtividade: 1, anexo: 'I', valorInterno: 100, valorExterno: 0 }];
  const calc = { ...entrada, calculoId, atividades, rbt: { elegivelCalculo: true, manifesto: hash,
    politica: politicaCalculoSimples({ competencia, inicioAtividade }), detalhePorMes: [detalhe], evidencia } };
  const previa = await prepararApuracaoSn(tx, calc);
  const snapshot = await tx.apuracaoSnapshot.create({ data: { portalClientId: portal.id, competencia, estado: 'calculada',
    idempotencyKey: calculoId, rbt12: 1200, receitaPorTipo: { REVENDA_MERCADORIA: 100 }, receitaInterna: 100,
    receitaExterna: 0, atividadesEscolhidas: atividades, dasSimuladoSerpro: 4, simulacaoSerpro: { sintetica: true, indicadorTransmissao: false } } });
  await persistirApuracaoSn(tx, calc, previa, snapshot, 'RASCUNHO');
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`; await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
  const fechada = await tx.apuracaoSnapshot.update({ where: { id: snapshot.id }, data: { estado: 'fechada', fechadaPor: entrada.autorId, fechadaEm: new Date() } });
  await persistirApuracaoSn(tx, calc, await prepararApuracaoSn(tx, calc), fechada, 'FECHADA');
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`; await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
  const chave = randomUUID(), payload = hashPdf(Buffer.from(randomUUID())), pa = competencia + '-01';
  const [reserva] = await tx.$queryRaw`SELECT sn_reservar_despacho(${portal.id},${entrada.autorId},${pa}::date,${calculoId},'ORIGINAL',${chave},${payload},null)::text AS id`;
  await tx.$queryRaw`SELECT sn_mudar_despacho(${portal.id},${entrada.autorId},${pa}::date,${reserva.id}::uuid,${calculoId},${payload},'ENVIADO')::text`;
  await tx.$queryRaw`SELECT sn_confirmar_despacho(${portal.id},${entrada.autorId},${pa}::date,${chave},${calculoId},null,${portal.cnpj},${hashDespachoSn('123')},'v1:fixture',${hash})::text`;
  await tx.apuracaoSnapshot.update({ where: { id: snapshot.id }, data: { estado: 'transmitida', numeroDeclaracao: '123' } });
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`; await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
  await tx.$queryRaw`SELECT set_config('altan.user_id','',true),set_config('altan.org_id','',true)`;
}

// Independent local writers consume pre-existing, exactly identified historical responses.
async function raceHistoricalWriters(portal, originals) {
  const peers=[new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}}),new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}})];
  let started=0,release;const gate=new Promise(resolve=>{release=resolve;});const pids=[];
  const actions=[randomUUID(),randomUUID()];
  const spy=jest.spyOn(db,'$transaction').mockImplementation((fn,options)=>{
    expect(options.isolationLevel).toBe('Serializable');
    const peer=peers[actions.indexOf(contextoSerproAtual().acaoId)];expect(peer).toBeDefined();
    return peer.$transaction(async tx=>{
      let seen=false;
      const observed=new Proxy(tx,{get(target,key){
        if(key!=='$queryRaw')return target[key];
        return async(...args)=>{
          const sql=Array.isArray(args[0])?args[0].join(' '):String(args[0]);
          if(!seen&&sql.includes('73517001')){
            seen=true;
            const [session]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid, current_setting('transaction_isolation') AS isolation`;
            expect(session.isolation).toBe('serializable');pids.push(session.pid);
            if(++started===2)release();await gate;
          }
          return target.$queryRaw(...args);
        };
      }});
      return fn(observed);
    },options);
  });
  try {
    const results=await Promise.allSettled(originals.map((original,index)=>comContextoSerpro({userId:portal.fixtureActor,acaoId:actions[index]},()=>createOrUpdateGuideFromProcessing({
      portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,source:'SERPRO',sourceFileId:'012-local:'+randomUUID(),
      parsed:{tipo:'SIMPLES',competencia,cnpj:portal.cnpj,valor:Number(original.valor),vencimento:original.vencimento},
      pdfBytes:Buffer.from(original.pdfBytes),hash:original.hash,status:'PENDING',serproService:original.serproService,
      extracted:{...original.extracted,custodiaDas:undefined,preparacaoCustodiaDas:true,acaoInclusaoDas:actions[index]},
    }))));
    process.stderr.write('QA45_WRITER_SETUP '+JSON.stringify(results.map(r=>({status:r.status,code:r.reason?.code,meta:r.reason?.meta,message:r.reason?.message})))+'\n');
    expect(pids).toHaveLength(2);expect(pids[0]).not.toBe(pids[1]);
    return results;
  } finally {release();spy.mockRestore();await Promise.all(peers.map(peer=>peer.$disconnect()));}
}
async function finishHistoricalWriter(portal, prepared) {
  const {registrarCustodiaDasPgdas}=await import('../../../../composition/custodiaSn.js');
  await comContextoSerpro({userId:portal.fixtureActor,acaoId:randomUUID()},()=>registrarCustodiaDasPgdas({portalClientId:portal.id,competencia,cnpj:portal.cnpj,numeroDeclaracao:'123',autorId:portal.fixtureActor},prepared));
  return db.guide.findUnique({where:{id:prepared.id}});
}

// Test the migrated schema; only fixture data and temporary role grants roll back.
async function migratedCustodyState(client) {
  const [row] = await client.$queryRaw`SELECT jsonb_build_object(
    'functions', (SELECT jsonb_agg(jsonb_build_object('signature',p.oid::regprocedure::text,
      'name',p.proname,'definition',pg_get_functiondef(p.oid),'owner',p.proowner::text,
      'acl',p.proacl::text,'config',p.proconfig) ORDER BY p.oid::regprocedure::text)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname LIKE 'sn_%' AND p.prokind='f'),
    'constraints', (SELECT jsonb_agg(jsonb_build_object('table',c.conrelid::regclass::text,
      'name',c.conname,'definition',pg_get_constraintdef(c.oid),'validated',c.convalidated) ORDER BY c.conname)
      FROM pg_constraint c WHERE c.conrelid IN ('public.sn_documento'::regclass,'public.sn_evento'::regclass)),
    'indexes', (SELECT jsonb_agg(indexdef ORDER BY indexname) FROM pg_indexes
      WHERE schemaname='public' AND tablename IN ('sn_documento','sn_evento')),
    'authors', (SELECT jsonb_agg(jsonb_build_object('table',a.attrelid::regclass::text,'notNull',a.attnotnull) ORDER BY a.attrelid)
      FROM pg_attribute a WHERE a.attrelid IN ('public.sn_documento'::regclass,'public.sn_evento'::regclass) AND a.attname='autor_id'),
    'relationACL', (SELECT jsonb_agg(jsonb_build_object('name',c.relname,'owner',c.relowner::text,'acl',c.relacl::text) ORDER BY c.relname)
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'),
    'schemaACL', (SELECT nspacl::text FROM pg_namespace WHERE nspname='public')
  ) AS state`;
  expect(row.state.functions.map(f => f.name)).toEqual(expect.arrayContaining(['sn_contexto_das_rotina','sn_prova_custodia_das_sistema']));
  expect(row.state.constraints.map(c => c.name)).toEqual(expect.arrayContaining(['sn_documento_autoria_delimitada','sn_evento_autoria_delimitada']));
  return row.state;
}

suite('PostgreSQL16 — capture and reissue DAS characterization', () => {
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL);
    if (process.env.NODE_ENV !== 'test' || url.hostname !== '127.0.0.1' || url.pathname !== '/altan_piloto_governance_test' || url.search) throw Error('Disposable pilot PostgreSQL required');
    const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username, current_setting('server_version_num') AS version`;
    expect(actual.name).toBe(url.pathname.slice(1));
    expect(actual.username).toBe(decodeURIComponent(url.username));
    expect(Number(actual.version)).toBeGreaterThanOrEqual(160000);
    expect(Number(actual.version)).toBeLessThan(170000);
  });
  beforeEach(() => {
    jest.clearAllMocks(); mockLineGate = null; mockPost.mockReset(); mockOrigins = new Map();
    SerproHttpClient.mockImplementation(() => ({ post: providerWithRealOrigin }));
    generateEntriesFromCircular.mockReset().mockResolvedValue({ ok: true, generatedEntries: [] });
    generateProvisionsFromGuide.mockReset().mockResolvedValue({ skipped: true });
  });
  afterAll(async () => { await db.$disconnect(); }); // Preserve synthetic records in this disposable cluster.

  test('automatic recovery after exclusion uses the real job and call guards without a human, preserving the tombstone', async () => {
    const realDb = db, portal = await company(), r = response();
    const old = await manual(portal, r.bytes);
    await realDb.guide.update({ where: { id: old.id }, data: { emailAttempts: 4, emailLastError: 'SYNTHETIC_OLD_ATTEMPT' } });
    const oldDelivery = await realDb.envioGuia.create({ data: { guideId: old.id, canal: 'EMAIL', destino: 'synthetic@example.test', status: 'pendente' } });
    expect((await cancelGuide(portal, old.id)).status).toBe(200);
    const tombstone = await realDb.guide.findUnique({ where: { id: old.id } });
    const cancelledDelivery = await realDb.envioGuia.findUnique({ where: { id: oldDelivery.id } });
    expect(tombstone.status).toBe('CANCELLED'); expect(cancelledDelivery.status).toBe('cancelado');
    const schemaBefore = await migratedCustodyState(realDb);
    const capabilityRole = 'das45_' + randomUUID().replaceAll('-', '');
    const previousMode = process.env.ALTAN_SN_PERSISTENCIA;
    const rollback = new Error('AUTOMATIC_FIXTURE_ROLLBACK'), requestedIsolation = [];
    const { SerproHttpClient: RealClient } = jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(() => new RealClient({ authService: {
      authenticate: async () => ({ accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' }), buildHttpsAgent: async () => null,
    } }));
    axios.request.mockReset().mockResolvedValue({ status: 200, data: r.payload, headers: {} });
    custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
    try {
      await expect(realDb.$transaction(async tx => {
        await tx.$executeRawUnsafe('REVOKE ALL ON FUNCTION public.sn_contexto_das_rotina(text,text,text,date) FROM PUBLIC');
        await tx.company.update({ where: { id: portal.companyId }, data: { regimeTributario: 'SIMPLES' } });
        await tx.companyRotina.create({ data: { portalClientId: portal.id, rotina: 'das', enabled: true } });
        const runtime = { enabled: true, rotinas: { das: { enabled: true, day: 9, hour: 7 } } };
        await tx.appSetting.upsert({ where: { key: 'serpro_runtime_settings' }, create: { key: 'serpro_runtime_settings', value: runtime }, update: { value: runtime } });
        const key = 'fiscal_schedule:das:synthetic-' + randomUUID(), owner = randomUUID();
        const configuracaoDas = { enabled: true, agenda: runtime.rotinas.das }, agendaResolvidaDas = resolverAutorizacaoRotinaDas(runtime);
        await tx.appSetting.create({ data: { key, value: { routine: 'das', status: 'RUNNING', owner, competencia,
          leaseUntil: new Date(Date.now() + 60000).toISOString(), configuracaoDas, agendaResolvidaDas } } });
        const policy = await lerAutomacaoCicloFiscal(tx);
        // Real Prisma SQL in one enclosing Serializable transaction keeps the
        // fixture data visible and rolls back data/role grants. Nested ReadCommitted
        // scopes are strengthened, not emulated: this is not a concurrency proof.
        const adapter = new Proxy(tx, { get(target, property) {
          if (property !== '$transaction') return target[property];
          return async (fn, options = {}) => {
            if (typeof fn !== 'function' || (options.isolationLevel && !['Serializable', 'ReadCommitted'].includes(options.isolationLevel)))
              throw Error('Unsupported transactional fixture contract');
            requestedIsolation.push(options.isolationLevel || 'default');
            return fn(tx);
          };
        } });
        const replacement = jest.replaceProperty(jest.requireActual('../../../../infrastructure/db/prisma.js'), 'prisma', adapter);
        try {
          await comAutomacaoCicloFiscal({ version: policy.version, scheduledAt: new Date().toISOString(),
            execucaoDas: { key, owner, competencia, configuracaoDas, agendaResolvidaDas } }, () =>
            comAutomacaoEmpresa(portal.id, async () => {
              const action = randomUUID();
              const recover = (acaoId = action) => comContextoSerpro({ userId: null, origem: 'worker:serpro_pgdasd', acaoId }, () =>
                capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', somenteDocumentos: true }));
              process.env.ALTAN_SN_PERSISTENCIA = 'estruturada';
              // Installed capability is unavailable to this restricted caller, not absent from the schema.
              await tx.$executeRawUnsafe(`CREATE ROLE "${capabilityRole}" NOLOGIN NOBYPASSRLS NOINHERIT`);
              await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${capabilityRole}"`);
              await tx.$executeRawUnsafe(`GRANT SELECT ON public."PortalClient",public."Company",public."AppSetting",public.company_rotinas,
                public."Guide",public.parcelas,public.company_monthly_circulars,public.apuracao_snapshots,public.serpro_chamadas TO "${capabilityRole}"`);
              await tx.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION public.sn_contexto_das_rotina(text,text,text,date) TO "${capabilityRole}"`);
              await tx.$executeRawUnsafe(`SET LOCAL ROLE "${capabilityRole}"`);
              try {
                const [capability] = await tx.$queryRaw`SELECT has_function_privilege(current_user,
                  'public.sn_custodiar_documento(text,text,date,text,text,text,text,text,jsonb)','EXECUTE') AS permitido`;
                expect(capability.permitido).toBe(false);
                await expect(recover()).rejects.toMatchObject({ code: 'SN_DAS_AUTORIA_SISTEMA_PENDENTE' });
              } finally { await tx.$executeRawUnsafe('RESET ROLE'); }
              expect(axios.request).not.toHaveBeenCalled();
              expect(await tx.serproChamada.count({ where: { cnpj: portal.cnpj } })).toBe(0);
              // Explicitly exercise the pre-existing legacy profile. Product
              // code never switches profile or impersonates the granting user.
              process.env.ALTAN_SN_PERSISTENCIA = 'legado';
              await tx.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: {
                metadata: { dasRetificacao: { estado: 'PENDENTE', numeroDeclaracaoAnterior: '123' } },
              } });
              await expect(recover()).rejects.toMatchObject({ code: 'SN_RETIFICACAO_PENDENTE' });
              await tx.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: { metadata: {} } });
              await tx.$executeRawUnsafe('SAVEPOINT uncertain_fixture');
              await tx.serproChamada.create({ data: { cnpj: portal.cnpj, competencia, idSistema: 'PGDASD', idServico: 'GERARDAS12',
                rota: '/Emitir', assinatura: 'synthetic-' + randomUUID(), status: 'incerta' } });
              await expect(recover()).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
              expect(axios.request).not.toHaveBeenCalled();
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT uncertain_fixture');
              const result = await recover(), fresh = await tx.guide.findUnique({ where: { id: result.guide.guideId } });
              expect(fresh.id).not.toBe(old.id); expect(fresh.hash).toBe(hashPdf(r.bytes));
              expect(fresh).toMatchObject({ status: 'PROCESSED', emailStatus: null, emailAttempts: 0, emailLastError: null,
                extracted: { novaReferenciaGuia: { anteriorId: old.id, autorId: null } } });
              expect(fresh.extracted.custodiaDas.modo).toBe('legado');
              expect(await tx.envioGuia.count({ where: { guideId: fresh.id } })).toBe(0);
              expect(await tx.guide.findUnique({ where: { id: old.id } })).toEqual(tombstone);
              expect(await tx.envioGuia.findUnique({ where: { id: oldDelivery.id } })).toEqual(cancelledDelivery);
              expect(axios.request).toHaveBeenCalledTimes(1);
              expect(await tx.serproChamada.findMany({ where: { cnpj: portal.cnpj }, select: { userId: true, status: true, origem: true } }))
                .toEqual([{ userId: null, status: 'ok', origem: 'worker:serpro_pgdasd' }]);
              expect((await recover()).guide.guideId).toBe(fresh.id);
              await expect(recover(randomUUID())).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
              expect(axios.request).toHaveBeenCalledTimes(1);
            }, adapter), adapter);
        } finally { replacement.restore(); }
        throw rollback;
      }, { isolationLevel: 'Serializable', timeout: 35000 })).rejects.toBe(rollback);
      expect(requestedIsolation).toEqual(expect.arrayContaining(['Serializable', 'ReadCommitted']));
      expect(await migratedCustodyState(realDb)).toEqual(schemaBefore);
      const [roleAfter] = await realDb.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=${capabilityRole}) AS role_exists`;
      expect(roleAfter.role_exists).toBe(false);
      expect(await realDb.guide.findUnique({ where: { id: old.id } })).toEqual(tombstone);
    } finally {
      if (previousMode === undefined) delete process.env.ALTAN_SN_PERSISTENCIA;
      else process.env.ALTAN_SN_PERSISTENCIA = previousMode;
    }
  }, 45000);

  test('structured automatic recovery after exclusion uses real guards and honest SISTEMA custody', async () => {
    const realDb = db, portal = await company(), r = response();
    const second = await company('MATRIZ', portal.fixtureOrg);
    const old = await manual(portal, r.bytes);
    await realDb.guide.update({ where: { id: old.id }, data: { emailAttempts: 4, emailLastError: 'SYNTHETIC_OLD_ATTEMPT' } });
    const oldDelivery = await realDb.envioGuia.create({ data: { guideId: old.id, canal: 'EMAIL', destino: 'synthetic@example.test', status: 'pendente' } });
    expect((await cancelGuide(portal, old.id)).status).toBe(200);
    const tombstone = await realDb.guide.findUnique({ where: { id: old.id } });
    const cancelledDelivery = await realDb.envioGuia.findUnique({ where: { id: oldDelivery.id } });
    expect(tombstone.status).toBe('CANCELLED'); expect(cancelledDelivery.status).toBe('cancelado');
    const schemaBefore = await migratedCustodyState(realDb);
    const previousMode = process.env.ALTAN_SN_PERSISTENCIA;
    const rollback = new Error('AUTOMATIC_FIXTURE_ROLLBACK'), requestedIsolation = [];
    let revokeAtDispatch = false;
    const { SerproHttpClient: RealClient } = jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(() => new RealClient({ authService: {
      authenticate: async () => ({ accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' }), buildHttpsAgent: async () => null,
    } }));
    axios.request.mockReset().mockResolvedValue({ status: 200, data: r.payload, headers: {} });
    custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
    try {
      await expect(realDb.$transaction(async tx => {
        process.env.ALTAN_SN_PERSISTENCIA = 'estruturada';
        await declarationFixture(tx, portal);
        await declarationFixture(tx, second);
        await tx.$executeRawUnsafe('REVOKE ALL ON FUNCTION public.sn_contexto_das_rotina(text,text,text,date) FROM PUBLIC');
        await tx.company.update({ where: { id: portal.companyId }, data: { regimeTributario: 'SIMPLES' } });
        await tx.companyRotina.create({ data: { portalClientId: portal.id, rotina: 'das', enabled: true } });
        await tx.company.update({ where: { id: second.companyId }, data: { regimeTributario: 'SIMPLES' } });
        await tx.companyRotina.create({ data: { portalClientId: second.id, rotina: 'das', enabled: true } });
        const runtime = { enabled: true, rotinas: { das: { enabled: true, day: 9, hour: 7 } } };
        await tx.appSetting.upsert({ where: { key: 'serpro_runtime_settings' }, create: { key: 'serpro_runtime_settings', value: runtime }, update: { value: runtime } });
        const key = 'fiscal_schedule:das:synthetic-' + randomUUID(), owner = randomUUID();
        const configuracaoDas = { enabled: true, agenda: runtime.rotinas.das }, agendaResolvidaDas = resolverAutorizacaoRotinaDas(runtime);
        await tx.appSetting.create({ data: { key, value: { routine: 'das', status: 'RUNNING', owner, competencia,
          leaseUntil: new Date(Date.now() + 60000).toISOString(), configuracaoDas, agendaResolvidaDas } } });
        const policy = await lerAutomacaoCicloFiscal(tx);
        // Real Prisma SQL in one enclosing Serializable transaction keeps the
        // fixture data visible and rolls back data/role grants. Nested ReadCommitted
        // scopes are strengthened, not emulated: this is not a concurrency proof.
        const adapter = new Proxy(tx, { get(target, property) {
          if (property === 'serproChamada') return new Proxy(target.serproChamada, { get(model, method) {
            if (method !== 'findUnique') return model[method];
            return async args => {
              if (revokeAtDispatch && args.select?.idSistema && args.select?.idServico) {
                revokeAtDispatch = false;
                await target.companyRotina.update({ where: { portalClientId_rotina: { portalClientId: portal.id, rotina: 'das' } }, data: { enabled: false } });
              }
              return model.findUnique(args);
            };
          } });
          if (property !== '$transaction') return target[property];
          return async (fn, options = {}) => {
            if (typeof fn !== 'function' || (options.isolationLevel && !['Serializable', 'ReadCommitted'].includes(options.isolationLevel)))
              throw Error('Unsupported transactional fixture contract');
            requestedIsolation.push(options.isolationLevel || 'default');
            return fn(tx);
          };
        } });
        const replacement = jest.replaceProperty(jest.requireActual('../../../../infrastructure/db/prisma.js'), 'prisma', adapter);
        try {
          await comAutomacaoCicloFiscal({ version: policy.version, scheduledAt: new Date().toISOString(),
            execucaoDas: { key, owner, competencia, configuracaoDas, agendaResolvidaDas } }, () =>
            comAutomacaoEmpresa(portal.id, async () => {
              const action = randomUUID();
              const recover = (acaoId = action) => comContextoSerpro({ userId: null, origem: 'worker:serpro_pgdasd', acaoId }, () =>
                capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', somenteDocumentos: true }));
              await tx.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: {
                metadata: { dasRetificacao: { estado: 'PENDENTE', numeroDeclaracaoAnterior: '123' } },
              } });
              await expect(recover()).rejects.toMatchObject({ code: 'SN_RETIFICACAO_PENDENTE' });
              await tx.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: { metadata: {} } });
              await tx.$executeRawUnsafe('SAVEPOINT uncertain_fixture');
              await tx.serproChamada.create({ data: { cnpj: portal.cnpj, competencia, idSistema: 'PGDASD', idServico: 'GERARDAS12',
                rota: '/Emitir', assinatura: 'synthetic-' + randomUUID(), status: 'incerta' } });
              await expect(recover()).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
              expect(axios.request).not.toHaveBeenCalled();
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT uncertain_fixture');
              await tx.$executeRawUnsafe('SAVEPOINT revocation_before_dispatch');
              revokeAtDispatch = true;
              await expect(recover()).rejects.toMatchObject({ code: 'AUTOMACAO_DAS_CONTEXTO_INVALIDO' });
              expect(axios.request).not.toHaveBeenCalled();
              expect(await tx.serproChamada.findMany({ where: { cnpj: portal.cnpj }, select: { status: true } }))
                .toEqual([{ status: 'abortada_politica' }]);
              expect(await tx.appSetting.count({ where: { key: { startsWith: 'serpro_dispatch:' }, value: { path: ['companyId'], equals: portal.id } } })).toBe(0);
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT revocation_before_dispatch');
              // Same error text after HTTP is not a pre-dispatch refusal.
              await tx.$executeRawUnsafe('SAVEPOINT custody_failure_after_http');
              const afterHttp = Object.assign(new Error('Custodia recusada apos resposta'), { code: 'SN_DAS_ROTINA_NAO_AUTORIZADA' });
              custodyPdf.mockRejectedValueOnce(afterHttp).mockRejectedValueOnce(afterHttp);
              await expect(recover()).rejects.toMatchObject({ code: 'SN_DAS_ROTINA_NAO_AUTORIZADA' });
              expect(axios.request).toHaveBeenCalledTimes(1);
              expect(await tx.serproChamada.findMany({ where: { cnpj: portal.cnpj }, select: { status: true, erroCodigo: true } }))
                .toEqual([{ status: 'incerta', erroCodigo: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA' }]);
              await expect(recover(randomUUID())).rejects.toMatchObject({ code: 'SN_DAS_ROTINA_NAO_AUTORIZADA' });
              expect(axios.request).toHaveBeenCalledTimes(1);
              expect(await tx.serproChamada.count({ where: { cnpj: portal.cnpj, status: 'incerta' } })).toBe(1);
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT custody_failure_after_http');
              axios.request.mockClear();
              const result = await recover(), fresh = await tx.guide.findUnique({ where: { id: result.guide.guideId } });
              expect(fresh.id).not.toBe(old.id); expect(fresh.hash).toBe(hashPdf(r.bytes));
              expect(fresh).toMatchObject({ status: 'PROCESSED', emailStatus: null, emailAttempts: 0, emailLastError: null,
                extracted: { novaReferenciaGuia: { anteriorId: old.id, autorId: null } } });
              expect(fresh.extracted.custodiaDas.modo).toBe('estruturada');
              const [doc] = await tx.$queryRaw`SELECT autor_id FROM sn_documento WHERE guia_id=${fresh.id}`;
              expect(doc.autor_id).toBeNull();
              expect(await tx.envioGuia.count({ where: { guideId: fresh.id } })).toBe(0);
              expect(await tx.guide.findUnique({ where: { id: old.id } })).toEqual(tombstone);
              expect(await tx.envioGuia.findUnique({ where: { id: oldDelivery.id } })).toEqual(cancelledDelivery);
              expect(axios.request).toHaveBeenCalledTimes(1);
              expect(await tx.serproChamada.findMany({ where: { cnpj: portal.cnpj }, select: { userId: true, status: true, origem: true } }))
                .toEqual([{ userId: null, status: 'ok', origem: 'worker:serpro_pgdasd' }]);
              expect((await recover()).guide.guideId).toBe(fresh.id);
              await expect(recover(randomUUID())).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
              expect(axios.request).toHaveBeenCalledTimes(1);
            }, adapter).then(() => comAutomacaoEmpresa(second.id, async () => {
              const r2 = response(); axios.request.mockResolvedValue({ status: 200, data: r2.payload, headers: {} });
              custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${second.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
              const result = await comContextoSerpro({ userId: null, origem: 'worker:serpro_pgdasd', acaoId: randomUUID() }, () =>
                capturePgdasGuideForCompany({ portalClientId: second.id, competencia, serviceId: 'GERARDAS12', somenteDocumentos: true }));
              expect(result.guide.guideId).toBeTruthy();
              const events = await tx.$queryRaw`SELECT e.chave_origem FROM sn_evento e JOIN sn_documento d ON d.id::text=e.chave_interna
                WHERE e.tipo='sn_documento' AND e.autor_id IS NULL AND e.org_id=${portal.fixtureOrg}::uuid`;
              expect(events).toHaveLength(2); expect(new Set(events.map(e => e.chave_origem)).size).toBe(2);
              expect(axios.request).toHaveBeenCalledTimes(2);
            }, adapter)), adapter);
        } finally { replacement.restore(); }
        throw rollback;
      }, { isolationLevel: 'Serializable', timeout: 35000 })).rejects.toBe(rollback);
      expect(requestedIsolation).toEqual(expect.arrayContaining(['Serializable', 'ReadCommitted']));
      expect(await migratedCustodyState(realDb)).toEqual(schemaBefore);
      expect(await realDb.guide.findUnique({ where: { id: old.id } })).toEqual(tombstone);
    } finally {
      if (previousMode === undefined) delete process.env.ALTAN_SN_PERSISTENCIA;
      else process.env.ALTAN_SN_PERSISTENCIA = previousMode;
    }
  }, 45000);

  test.each(['valid-provenance', 'missing-original-dispatch'])('011 P2 completed cache after exclusion: %s', async mode => {
    const realDb = db, portal = await company(), r = response(), previousMode = process.env.ALTAN_SN_PERSISTENCIA;
    const rollback = new Error('P2_FIXTURE_ROLLBACK');
    const { SerproHttpClient: RealClient } = jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(() => new RealClient({ authService: {
      authenticate: async () => ({ accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' }), buildHttpsAgent: async () => null,
    } }));
    axios.request.mockReset().mockResolvedValue({ status: 200, data: r.payload, headers: {} });
    custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
    try {
      await expect(realDb.$transaction(async tx => {
        process.env.ALTAN_SN_PERSISTENCIA = 'estruturada';
        await declarationFixture(tx, portal);
        await tx.company.update({ where: { id: portal.companyId }, data: { regimeTributario: 'SIMPLES' } });
        await tx.companyRotina.create({ data: { portalClientId: portal.id, rotina: 'das', enabled: true } });
        const runtime = { enabled: true, rotinas: { das: { enabled: true, day: 9, hour: 7 } } };
        await tx.appSetting.upsert({ where: { key: 'serpro_runtime_settings' }, create: { key: 'serpro_runtime_settings', value: runtime }, update: { value: runtime } });
        const configuracaoDas = { enabled: true, agenda: runtime.rotinas.das }, agendaResolvidaDas = resolverAutorizacaoRotinaDas(runtime);
        const policy = await lerAutomacaoCicloFiscal(tx);
        // Real SQL and deliberate rollback; this cache/provenance test is not a concurrency proof.
        let savepointSequence = 0;
        const adapter = new Proxy(tx, { get(target, property) {
          if (property !== '$transaction') return target[property];
          return async (fn, options = {}) => {
            if (typeof fn !== 'function' || (options.isolationLevel && !['Serializable', 'ReadCommitted'].includes(options.isolationLevel)))
              throw Error('Unsupported transactional fixture contract');
            const savepoint = 'qa45_cache_' + (++savepointSequence);
            await tx.$executeRawUnsafe('SAVEPOINT ' + savepoint);
            try {
              const result = await fn(tx);
              await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + savepoint);
              return result;
            } catch (error) {
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT ' + savepoint);
              await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + savepoint);
              throw error;
            }
          };
        } });
        const replacement = jest.replaceProperty(jest.requireActual('../../../../infrastructure/db/prisma.js'), 'prisma', adapter);
        try {
          const claims = [];
          const recover = async () => {
            const key = 'fiscal_schedule:das:synthetic-' + randomUUID(), owner = randomUUID();
            claims.push({ key, owner });
            await tx.appSetting.create({ data: { key, value: { routine: 'das', status: 'RUNNING', owner, competencia,
              leaseUntil: new Date(Date.now() + 60000).toISOString(), configuracaoDas, agendaResolvidaDas } } });
            return comAutomacaoCicloFiscal({ version: policy.version, scheduledAt: new Date().toISOString(),
              execucaoDas: { key, owner, competencia, configuracaoDas, agendaResolvidaDas } }, () =>
              comAutomacaoEmpresa(portal.id, () => comContextoSerpro({ userId: null, origem: 'worker:serpro_pgdasd', acaoId: randomUUID() }, () =>
                capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', somenteDocumentos: true })), adapter), adapter);
          };
          const first = await recover();
          await tx.guide.update({ where: { id: first.guide.guideId }, data: { emailAttempts: 4, emailLastError: 'SYNTHETIC_OLD_ATTEMPT' } });
          const delivery = await tx.envioGuia.create({ data: { guideId: first.guide.guideId, canal: 'EMAIL', destino: 'synthetic@example.test', status: 'pendente' } });
          expect((await cancelGuide(portal, first.guide.guideId)).status).toBe(200);
          const tombstone = await tx.guide.findUnique({ where: { id: first.guide.guideId } });
          const callsBefore = await tx.serproChamada.findMany({ where: { portalClientId: portal.id } });
          expect(callsBefore).toHaveLength(1); expect(callsBefore[0].status).toBe('ok');
          const cacheBefore = await tx.serproRespostaCache.findUnique({ where: { chave: callsBefore[0].assinatura } });
          expect(cacheBefore).toBeTruthy(); expect(cacheBefore.expiraEm.getTime()).toBeGreaterThan(Date.now());
          if (mode === 'missing-original-dispatch') {
            const markerKey = 'serpro_dispatch:' + callsBefore[0].id;
            expect(await tx.appSetting.findUnique({ where: { key: markerKey } })).toBeTruthy();
            await tx.appSetting.delete({ where: { key: markerKey } });
          }
          axios.request.mockClear();
          let recovered, failure;
          try { recovered = await recover(); } catch (error) { failure = error; }
          const active = await tx.guide.findMany({ where: { portalClientId: portal.id, status: { not: 'CANCELLED' } } });
          if (mode === 'missing-original-dispatch') {
            expect(failure).toMatchObject({ code: 'SERPRO_REGISTRO_INDETERMINADO' });
            expect(active).toEqual([]); // Refusal must precede a new PENDING preparation.
            expect(await tx.guide.findUnique({ where: { id: tombstone.id } })).toEqual(tombstone);
            expect(await tx.serproChamada.findMany({ where: { portalClientId: portal.id } })).toEqual(callsBefore);
            expect(await tx.serproRespostaCache.findUnique({ where: { chave: callsBefore[0].assinatura } })).toEqual(cacheBefore);
            expect(axios.request).not.toHaveBeenCalled();
          } else {
          expect({ error: failure?.message, states: active.map(g => g.status) }).toEqual({ error: undefined, states: ['PROCESSED'] });
          expect(failure).toBeUndefined(); expect(recovered.guide.guideId).toBe(active[0].id);
          expect(active[0].id).not.toBe(tombstone.id); expect(active[0].hash).toBe(hashPdf(r.bytes));
          expect(active[0]).toMatchObject({ emailStatus: null, emailAttempts: 0, emailLastError: null, extracted: { custodiaDas: { modo: 'estruturada' } } });
          expect(claims[0]).not.toEqual(claims[1]);
          expect(await tx.guide.findUnique({ where: { id: tombstone.id } })).toEqual(tombstone);
          expect(await tx.envioGuia.findUnique({ where: { id: delivery.id } })).toMatchObject({ status: 'cancelado' });
          expect(await tx.envioGuia.count({ where: { guideId: active[0].id } })).toBe(0);
          expect(await tx.serproChamada.findMany({ where: { portalClientId: portal.id } })).toEqual(callsBefore);
          expect(await tx.serproRespostaCache.findUnique({ where: { chave: callsBefore[0].assinatura } })).toEqual(cacheBefore);
          const docs = await tx.$queryRaw`SELECT autor_id FROM sn_documento WHERE guia_id=${active[0].id}`;
          expect(docs).toEqual([{ autor_id: null }]);
          expect(axios.request).not.toHaveBeenCalled();
          }
        } finally { replacement.restore(); }
        throw rollback;
      }, { isolationLevel: 'Serializable', timeout: 35000 })).rejects.toBe(rollback);
    } finally {
      if (previousMode === undefined) delete process.env.ALTAN_SN_PERSISTENCIA; else process.env.ALTAN_SN_PERSISTENCIA = previousMode;
    }
  }, 45000);
  test('012 P1 declaration A cache cannot prepare a guide after confirmed rectification B', async () => {
    const realDb = db, portal = await company(), r = response(), previousMode = process.env.ALTAN_SN_PERSISTENCIA;
    const rollback = new Error('P2_FIXTURE_ROLLBACK');
    const { SerproHttpClient: RealClient } = jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(() => new RealClient({ authService: {
      authenticate: async () => ({ accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' }), buildHttpsAgent: async () => null,
    } }));
    axios.request.mockReset().mockResolvedValue({ status: 200, data: r.payload, headers: {} });
    custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
    try {
      await expect(realDb.$transaction(async tx => {
        process.env.ALTAN_SN_PERSISTENCIA = 'estruturada';
        await declarationFixture(tx, portal, true);
        await tx.company.update({ where: { id: portal.companyId }, data: { regimeTributario: 'SIMPLES' } });
        await tx.companyRotina.create({ data: { portalClientId: portal.id, rotina: 'das', enabled: true } });
        const runtime = { enabled: true, rotinas: { das: { enabled: true, day: 9, hour: 7 } } };
        await tx.appSetting.upsert({ where: { key: 'serpro_runtime_settings' }, create: { key: 'serpro_runtime_settings', value: runtime }, update: { value: runtime } });
        const configuracaoDas = { enabled: true, agenda: runtime.rotinas.das }, agendaResolvidaDas = resolverAutorizacaoRotinaDas(runtime);
        const policy = await lerAutomacaoCicloFiscal(tx);
        // Real SQL and deliberate rollback; this cache/provenance test is not a concurrency proof.
        let savepointSequence = 0;
        const adapter = new Proxy(tx, { get(target, property) {
          if (property !== '$transaction') return target[property];
          return async (fn, options = {}) => {
            if (typeof fn !== 'function' || (options.isolationLevel && !['Serializable', 'ReadCommitted'].includes(options.isolationLevel)))
              throw Error('Unsupported transactional fixture contract');
            const savepoint = 'qa45_cache_' + (++savepointSequence);
            await tx.$executeRawUnsafe('SAVEPOINT ' + savepoint);
            try {
              const result = await fn(tx);
              await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + savepoint);
              return result;
            } catch (error) {
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT ' + savepoint);
              await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + savepoint);
              throw error;
            }
          };
        } });
        const replacement = jest.replaceProperty(jest.requireActual('../../../../infrastructure/db/prisma.js'), 'prisma', adapter);
        try {
          const claims = [];
          const recover = async () => {
            const key = 'fiscal_schedule:das:synthetic-' + randomUUID(), owner = randomUUID();
            claims.push({ key, owner });
            await tx.appSetting.create({ data: { key, value: { routine: 'das', status: 'RUNNING', owner, competencia,
              leaseUntil: new Date(Date.now() + 60000).toISOString(), configuracaoDas, agendaResolvidaDas } } });
            return comAutomacaoCicloFiscal({ version: policy.version, scheduledAt: new Date().toISOString(),
              execucaoDas: { key, owner, competencia, configuracaoDas, agendaResolvidaDas } }, () =>
              comAutomacaoEmpresa(portal.id, () => comContextoSerpro({ userId: null, origem: 'worker:serpro_pgdasd', acaoId: randomUUID() }, () =>
                capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', somenteDocumentos: true })), adapter), adapter);
          };
          const first = await recover();
          await tx.guide.update({ where: { id: first.guide.guideId }, data: { emailAttempts: 4, emailLastError: 'SYNTHETIC_OLD_ATTEMPT' } });
          const delivery = await tx.envioGuia.create({ data: { guideId: first.guide.guideId, canal: 'EMAIL', destino: 'synthetic@example.test', status: 'pendente' } });
          expect((await cancelGuide(portal, first.guide.guideId)).status).toBe(200);
          const tombstone = await tx.guide.findUnique({ where: { id: first.guide.guideId } });
          const callsBefore = await tx.serproChamada.findMany({ where: { portalClientId: portal.id } });
          expect(callsBefore).toHaveLength(1); expect(callsBefore[0].status).toBe('ok');
          const cacheBefore = await tx.serproRespostaCache.findUnique({ where: { chave: callsBefore[0].assinatura } });
          expect(cacheBefore).toBeTruthy(); expect(cacheBefore.expiraEm.getTime()).toBeGreaterThan(Date.now());
          const {contextoSn}=await import('../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js');
          const {hashDespachoSn}=await import('../../../../modules/fiscal/infrastructure/prisma/despachoSn.js');
          const ctx=await contextoSn(tx,{autorId:portal.fixtureActor,portalClientId:portal.id,competencia});
          const hash=hashPdf(Buffer.from(randomUUID())), key=randomUUID(), requestHash=hashPdf(Buffer.from(randomUUID()));
          const snapshot=await tx.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:portal.id,competencia}}});
          const calc=snapshot.idempotencyKey,pa=competencia+'-01';
          const [b]=await tx.$queryRaw`SELECT sn_reservar_despacho(${portal.id},${portal.fixtureActor},${pa}::date,${calc},'RETIFICADORA',${key},${requestHash},null)::text AS id`;
          await tx.$queryRaw`SELECT sn_mudar_despacho(${portal.id},${portal.fixtureActor},${pa}::date,${b.id}::uuid,${calc},${requestHash},'ENVIADO')::text`;
          await tx.$queryRaw`SELECT sn_confirmar_despacho(${portal.id},${portal.fixtureActor},${pa}::date,${key},${calc},null,${portal.cnpj},${hashDespachoSn('456')},'v1:fixtureB',${hash})::text`;
          await tx.apuracaoSnapshot.update({where:{id:snapshot.id},data:{numeroDeclaracao:'456'}});
          await tx.companyMonthlyCircular.update({where:{portalClientId_competencia:{portalClientId:portal.id,competencia}},data:{pgdasNumeroDeclaracao:'456'}});
          await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
          await tx.$queryRaw`SELECT set_config('altan.user_id','',true),set_config('altan.org_id','',true)`;
          axios.request.mockClear();generateEntriesFromCircular.mockClear();
          await expect(recover()).rejects.toMatchObject({code:'SERPRO_CHAMADA_REPETIDA'});
          expect(await tx.guide.findMany({where:{portalClientId:portal.id,status:{not:'CANCELLED'}}})).toEqual([]);
          expect(await tx.serproRespostaCache.findUnique({where:{chave:cacheBefore.chave}})).toBeNull();
          expect(await tx.serproChamada.findUnique({where:{id:callsBefore[0].id}})).toEqual(callsBefore[0]);
          expect(axios.request).not.toHaveBeenCalled();
          // Synthetic passage of the cooldown only; do not force or change production policy.
          const originalAfterTime=await tx.serproChamada.update({where:{id:callsBefore[0].id},data:{createdAt:new Date(Date.now()-360000)}});
          // Restore the exact original, still-valid evidence to exercise A rejection before B again.
          await tx.serproRespostaCache.create({data:cacheBefore});

          const next=response();
          custodyPdf.mockImplementation(async bytes=>({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: ${Buffer.from(bytes).equals(r.bytes)?'123':'456'}`}));
          axios.request.mockImplementationOnce(async()=>{
            // At the new request boundary A has not occupied the monthly position.
            expect(await tx.guide.findMany({where:{portalClientId:portal.id,status:{not:'CANCELLED'}}})).toEqual([]);
            expect(generateEntriesFromCircular).not.toHaveBeenCalled();
            return {status:200,data:next.payload,headers:{}};
          });
          const recovered=await recover();
          const active=await tx.guide.findMany({where:{portalClientId:portal.id,status:{not:'CANCELLED'}}});
          expect(active).toHaveLength(1);
          expect(active[0]).toMatchObject({id:recovered.guide.guideId,status:'PROCESSED',hash:hashPdf(next.bytes),extracted:{pgdasNumeroDeclaracao:'456'}});
          expect(await tx.guide.count({where:{portalClientId:portal.id,hash:hashPdf(r.bytes),status:{not:'CANCELLED'}}})).toBe(0);
          expect(await tx.serproChamada.findUnique({where:{id:callsBefore[0].id}})).toEqual(originalAfterTime);
          expect(await tx.serproChamada.count({where:{portalClientId:portal.id,status:'ok'}})).toBe(2);
          expect(await tx.guide.findUnique({where:{id:tombstone.id}})).toEqual(tombstone);
          expect(axios.request).toHaveBeenCalledTimes(1);
        } finally { replacement.restore(); }
        throw rollback;
      }, { isolationLevel: 'Serializable', timeout: 35000 })).rejects.toBe(rollback);
    } finally {
      if (previousMode === undefined) delete process.env.ALTAN_SN_PERSISTENCIA; else process.env.ALTAN_SN_PERSISTENCIA = previousMode;
    }
  }, 45000);
  test.each(['ttl', 'update-delete', 'same-key-upsert'])('012 P2 pending custody preserves original cache proof: %s', async mode => {
    const realDb = db, portal = await company(), r = response(), previousMode = process.env.ALTAN_SN_PERSISTENCIA;
    const rollback = new Error('P2_FIXTURE_ROLLBACK');
    const { SerproHttpClient: RealClient } = jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(() => new RealClient({ authService: {
      authenticate: async () => ({ accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' }), buildHttpsAgent: async () => null,
    } }));
    axios.request.mockReset().mockResolvedValue({ status: 200, data: r.payload, headers: {} });
    custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
    try {
      await expect(realDb.$transaction(async tx => {
        process.env.ALTAN_SN_PERSISTENCIA = 'estruturada';
        await declarationFixture(tx, portal);
        await tx.company.update({ where: { id: portal.companyId }, data: { regimeTributario: 'SIMPLES' } });
        await tx.companyRotina.create({ data: { portalClientId: portal.id, rotina: 'das', enabled: true } });
        const runtime = { enabled: true, rotinas: { das: { enabled: true, day: 9, hour: 7 } } };
        await tx.appSetting.upsert({ where: { key: 'serpro_runtime_settings' }, create: { key: 'serpro_runtime_settings', value: runtime }, update: { value: runtime } });
        const configuracaoDas = { enabled: true, agenda: runtime.rotinas.das }, agendaResolvidaDas = resolverAutorizacaoRotinaDas(runtime);
        const policy = await lerAutomacaoCicloFiscal(tx);
        // Real SQL and deliberate rollback; this cache/provenance test is not a concurrency proof.
        let savepointSequence = 0;
        const adapter = new Proxy(tx, { get(target, property) {
          if (property !== '$transaction') return target[property];
          return async (fn, options = {}) => {
            if (typeof fn !== 'function' || (options.isolationLevel && !['Serializable', 'ReadCommitted'].includes(options.isolationLevel)))
              throw Error('Unsupported transactional fixture contract');
            const savepoint = 'qa45_cache_' + (++savepointSequence);
            await tx.$executeRawUnsafe('SAVEPOINT ' + savepoint);
            try {
              const result = await fn(tx);
              await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + savepoint);
              return result;
            } catch (error) {
              await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT ' + savepoint);
              await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + savepoint);
              throw error;
            }
          };
        } });
        const replacement = jest.replaceProperty(jest.requireActual('../../../../infrastructure/db/prisma.js'), 'prisma', adapter);
        try {
          const claims = [];
          const recover = async (extra = {}) => {
            const key = 'fiscal_schedule:das:synthetic-' + randomUUID(), owner = randomUUID();
            claims.push({ key, owner });
            await tx.appSetting.create({ data: { key, value: { routine: 'das', status: 'RUNNING', owner, competencia,
              leaseUntil: new Date(Date.now() + 60000).toISOString(), configuracaoDas, agendaResolvidaDas } } });
            return comAutomacaoCicloFiscal({ version: policy.version, scheduledAt: new Date().toISOString(),
              execucaoDas: { key, owner, competencia, configuracaoDas, agendaResolvidaDas } }, () =>
              comAutomacaoEmpresa(portal.id, () => comContextoSerpro({ userId: null, origem: 'worker:serpro_pgdasd', acaoId: randomUUID() }, () =>
                capturePgdasGuideForCompany({ portalClientId: portal.id, competencia, serviceId: 'GERARDAS12', somenteDocumentos: true, ...extra })), adapter), adapter);
          };
          const first = await recover();
          await tx.guide.update({ where: { id: first.guide.guideId }, data: { emailAttempts: 4, emailLastError: 'SYNTHETIC_OLD_ATTEMPT' } });
          const delivery = await tx.envioGuia.create({ data: { guideId: first.guide.guideId, canal: 'EMAIL', destino: 'synthetic@example.test', status: 'pendente' } });
          expect((await cancelGuide(portal, first.guide.guideId)).status).toBe(200);
          const tombstone = await tx.guide.findUnique({ where: { id: first.guide.guideId } });
          const callsBefore = await tx.serproChamada.findMany({ where: { portalClientId: portal.id } });
          expect(callsBefore).toHaveLength(1); expect(callsBefore[0].status).toBe('ok');
          const cacheBefore = await tx.serproRespostaCache.findUnique({ where: { chave: callsBefore[0].assinatura } });
          expect(cacheBefore).toBeTruthy(); expect(cacheBefore.expiraEm.getTime()).toBeGreaterThan(Date.now());
          const custody = await import('../../../../composition/custodiaSn.js');
          const transient = new Error('012_TRANSIENT_CUSTODY');
          const failureOnce = jest.spyOn(custody, 'registrarCustodiaDasPgdas').mockRejectedValueOnce(transient);
          axios.request.mockClear();
          try { await expect(recover()).rejects.toBe(transient); } finally { failureOnce.mockRestore(); }
          const pending = await tx.guide.findFirst({where:{portalClientId:portal.id,status:'PENDING'}});
          expect(pending).toBeTruthy();
          expect(pending.extracted.operacaoDas.reservaId).toBe(callsBefore[0].id);
          expect((await tx.serproChamada.findUnique({where:{id:callsBefore[0].id}})).status).toBe('ok');
          const cache = await import('../SerproRespostaCache.js');
          const op = pending.extracted.operacaoDas;
          if (mode === 'ttl') {
            await tx.serproRespostaCache.update({where:{chave:cacheBefore.chave},data:{expiraEm:new Date(Date.now()-1000)}});
            await cache.guardarResposta({pedidoDados:{idServico:'CONSULTIMADECREC14',dados:randomUUID()}},'/Consultar',
              {status:200,data:{synthetic:true}},adapter);
          } else if (mode === 'update-delete') {
            await expect(comContextoSerpro({userId:portal.fixtureActor,atualizar:true},()=>cache.lerResposta(op.payload,op.rota,adapter)))
              .rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
          } else {
            await expect(cache.guardarResposta(op.payload,op.rota,{status:200,data:response().payload},adapter,{reservaId:callsBefore[0].id}))
              .rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
          }
          const evidenceAfter = await tx.serproRespostaCache.findUnique({where:{chave:cacheBefore.chave}});
          let resumed, resumeError;
          try { resumed = await recover({somenteRecuperacaoLocal:true}); } catch(error) { resumeError=error; }
          const finalGuide = await tx.guide.findUnique({where:{id:pending.id}});
          expect({cacheProof:evidenceAfter?.resposta, error:resumeError?.message, status:finalGuide.status})
            .toEqual({cacheProof:cacheBefore.resposta,error:undefined,status:'PROCESSED'});
          expect(resumed.guide.guideId).toBe(pending.id);
          expect(await tx.serproChamada.findMany({where:{portalClientId:portal.id}})).toEqual(callsBefore);
          expect(await tx.guide.findUnique({where:{id:tombstone.id}})).toEqual(tombstone);
          expect(axios.request).not.toHaveBeenCalled();
        } finally { replacement.restore(); }
        throw rollback;
      }, { isolationLevel: 'Serializable', timeout: 35000 })).rejects.toBe(rollback);
    } finally {
      if (previousMode === undefined) delete process.env.ALTAN_SN_PERSISTENCIA; else process.env.ALTAN_SN_PERSISTENCIA = previousMode;
    }
  }, 45000);

  test.each(['ttl','upsert'].flatMap(mutator=>['preparation-first','mutation-first'].map(order=>({mutator,order}))))
  ('012 race human $mutator $order keeps preparation and cache consistent', async ({mutator,order}) => {
    // Committed human fixture, two actual connections. This is not a SYSTEM authorization race.
    const portal=await company(),r=response(),peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}}));
    axios.request.mockReset().mockResolvedValue({status:200,data:r.payload,headers:{}});
    const first=await capture(portal);
    const original=await db.guide.findUnique({where:{id:first.guide.guideId}});
    expect((await cancelGuide(portal,original.id)).status).toBe(200);
    const tombstone=await db.guide.findUnique({where:{id:original.id}});
    const op=original.extracted.operacaoDas;
    const cache=await import('../SerproRespostaCache.js');
    const key=cache.chaveResposta(op.payload,op.rota);
    if(mutator==='ttl')await db.serproRespostaCache.update({where:{chave:key},data:{expiraEm:new Date(Date.now()-1000)}});
    const before=await db.serproRespostaCache.findUnique({where:{chave:key}});
    const [[a],[b]]=await Promise.all([db.$queryRaw`SELECT pg_backend_pid() AS pid`,peer.$queryRaw`SELECT pg_backend_pid() AS pid`]);
    expect(a.pid).not.toBe(b.pid);
    let release,held,attempted;
    const releaseGate=new Promise(resolve=>{release=resolve;});
    const heldGate=new Promise(resolve=>{held=resolve;});
    const attemptGate=new Promise(resolve=>{attempted=resolve;});
    const winner=order==='preparation-first'?'preparation':'mutation';
    const observe=(client,role)=>{
      const transaction=client.$transaction.bind(client);let seen=false;
      return jest.spyOn(client,'$transaction').mockImplementation((fn,options)=>transaction(async tx=>{
        const observed=new Proxy(tx,{get(target,property){
          if(property!=='$queryRaw')return target[property];
          return async(...args)=>{
            const sql=Array.isArray(args[0])?args[0].join(' '):String(args[0]);
            if(!seen&&sql.includes('73517001')){
              seen=true;if(role!==winner)attempted();
              const result=await target.$queryRaw(...args);
              if(role===winner){held();await releaseGate;}
              return result;
            }
            return target.$queryRaw(...args);
          };
        }});
        return fn(observed);
      },options));
    };
    const observers=[observe(db,'preparation'),observe(peer,'mutation')];
    axios.request.mockClear();
    const prepare=()=>comContextoSerpro({userId:portal.fixtureActor,acaoId:randomUUID()},()=>createOrUpdateGuideFromProcessing({
      portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,source:'SERPRO',sourceFileId:'012:'+randomUUID(),
      parsed:{tipo:'SIMPLES',competencia,cnpj:portal.cnpj,valor:100},pdfBytes:r.bytes,hash:hashPdf(r.bytes),status:'PENDING',
      extracted:{...original.extracted,custodiaDas:undefined,preparacaoCustodiaDas:true},
    }));
    const mutate=()=>mutator==='ttl'
      ?cache.guardarResposta({pedidoDados:{idServico:'CONSULTIMADECREC14',dados:randomUUID()}},'/Consultar',{status:200,data:{synthetic:true}},peer)
      :cache.guardarResposta(op.payload,op.rota,{status:200,data:response().payload},peer,{reservaId:op.reservaId});
    const settle=fn=>fn().then(value=>({value}),error=>({error}));
    try {
      const firstRun=settle(winner==='preparation'?prepare:mutate);
      await heldGate;
      const secondRun=settle(winner==='preparation'?mutate:prepare);
      await attemptGate;release();
      const [one,two]=await Promise.all([firstRun,secondRun]);
      const prep=winner==='preparation'?one:two,mutation=winner==='mutation'?one:two;
      const active=await db.guide.findMany({where:{portalClientId:portal.id,status:{not:'CANCELLED'}}});
      const evidence=await peer.serproRespostaCache.findUnique({where:{chave:key}});
      if(winner==='preparation'){
        expect(prep.error).toBeUndefined();expect(active).toHaveLength(1);
        expect(evidence.resposta).toEqual(before.resposta);
        if(mutator==='upsert')expect(mutation.error).toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
        else expect(mutation.error).toBeUndefined();
        observers.forEach(observer=>observer.mockRestore());
        const resumed=await capture(portal,{somenteRecuperacaoLocal:true,acaoId:randomUUID()});
        expect(resumed.guide.guideId).toBe(active[0].id);
        expect((await db.guide.findUnique({where:{id:active[0].id}})).status).toBe('PROCESSED');
      }else{
        process.stderr.write('QA45_RACE_REFUSAL '+JSON.stringify({mutator,order,code:prep.error?.code,meta:prep.error?.meta,message:prep.error?.message})+'\n');
        expect(mutation.error).toBeUndefined();
        expect(prep.error).toMatchObject({code:'P2010',meta:{code:'40001'}});
        expect(active).toEqual([]);
      }
      expect(await peer.guide.findUnique({where:{id:tombstone.id}})).toEqual(tombstone);
      expect(axios.request).not.toHaveBeenCalled();
    } finally {release();observers.forEach(o=>o.mockRestore());await peer.$disconnect();}
  },45000);

  test('012 P3 human legacy cache without reservation refuses before new custody or accounting', async () => {
    const portal=await company(), r=response();
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}}));
    const {chaveResposta}=await import('../SerproRespostaCache.js');
    const payload={contratante:{numero:'12345678000199',tipo:2},autorPedidoDados:{numero:'12345678000199',tipo:2},
      contribuinte:{numero:portal.cnpj,tipo:2},pedidoDados:{idSistema:'PGDASD',idServico:'GERARDAS12',versaoSistema:'1.0',dados:JSON.stringify({periodoApuracao:'202610'})}};
    await db.serproRespostaCache.create({data:{chave:chaveResposta(payload,'/Emitir'),resposta:r.payload,expiraEm:new Date(Date.now()+60000)}});
    axios.request.mockClear(); let failure;
    try { await capture(portal); } catch(error) {failure=error;}
    const guides=await db.guide.findMany({where:{portalClientId:portal.id}});
    expect({code:failure?.code,states:guides.map(g=>g.status),accounting:generateEntriesFromCircular.mock.calls.length})
      .toEqual({code:'SERPRO_REGISTRO_INDETERMINADO',states:[],accounting:0});
    expect(await db.serproChamada.count({where:{portalClientId:portal.id}})).toBe(0);
    expect(axios.request).not.toHaveBeenCalled();
  });




  test('014 P1 pending DAS cannot become vazio and then be physically deleted',async()=>{
    const portal=await company();mockPost.mockResolvedValue(response().payload);
    const custody=await import('../../../../composition/custodiaSn.js'),transient=Error('014_TRANSIENT_CUSTODY');
    const fault=jest.spyOn(custody,'registrarCustodiaDasPgdas').mockRejectedValueOnce(transient);
    try{await expect(capture(portal)).rejects.toBe(transient);}finally{fault.mockRestore();}
    const before=await db.guide.findFirst({where:{portalClientId:portal.id}});
    expect(before).toMatchObject({status:'PENDING',source:'SERPRO',extracted:{preparacaoCustodiaDas:true}});
    expect(before.pdfBytes.length).toBeGreaterThan(0);expect(before.extracted.operacaoDas.reservaId).toBeTruthy();
    const http=await httpFor(portal),body={portalClientId:portal.id,tipo:'SIMPLES',competencia};
    const marked=await http.post('/firm/guides/vazio').send(body);
    const undone=await http.delete('/firm/guides/vazio').send(body);
    const after=await db.guide.findUnique({where:{id:before.id}});
    console.info('QA45_014_VAZIO',JSON.stringify({marked:marked.status,markedBody:marked.body,undone:undone.status,undoneBody:undone.body,exists:!!after}));
    expect({status:marked.status,guide:after}).toEqual({status:409,guide:before});
    expect(undone.body.removed).toBe(0);
    expect(mockPost).toHaveBeenCalledTimes(1);
    const recovered=await capture(portal);
    expect(recovered.guide.guideId).toBe(before.id);expect(mockPost).toHaveBeenCalledTimes(1);
  },20000);

  test('014 P2 synthetic INSS reference cannot attach a monthly DAS to an installment contract',async()=>{
    const portal=await company(),before=await manual(portal),prior=process.env.PARCELAMENTO_ORIGENS_ENABLED;
    const contract=await db.parcelamento.create({data:{portalClientId:portal.id,label:'SYNTHETIC 014',kind:'INSS'}});
    process.env.PARCELAMENTO_ORIGENS_ENABLED='false';
    try{
      const result=await (await httpFor(portal)).post(`/firm/companies/${portal.id}/entries/synthetic-inss-${before.id}/vincular-parcelamento`).send({parcelamentoId:contract.id});
      const after=await db.guide.findUnique({where:{id:before.id}});
      console.info('QA45_014_LINK',JSON.stringify({status:result.status,body:result.body,parcelamentoId:after.parcelamentoId}));
      expect({status:result.status,guide:after}).toEqual({status:409,guide:before});
      expect(result.body.error).toBe('guide_not_inss');
      const {lerDasMensalParaInclusao}=await import('../../../guides/GuideService.js');
      expect(await lerDasMensalParaInclusao(db,{portalClientId:portal.id,competencia,autorId:portal.fixtureActor})).toEqual(before);
      expect(await db.parcelamento.findUnique({where:{id:contract.id}})).toEqual(contract);
      expect(await db.serproChamada.count({where:{portalClientId:portal.id}})).toBe(0);
      expect(mockPost).not.toHaveBeenCalled();
    }finally{if(prior===undefined)delete process.env.PARCELAMENTO_ORIGENS_ENABLED;else process.env.PARCELAMENTO_ORIGENS_ENABLED=prior;}
  });


  test('014 control pure vazio marker still supports marking and unmarking',async()=>{
    const portal=await company(),http=await httpFor(portal),body={portalClientId:portal.id,tipo:'SIMPLES',competencia,motivo:'SYNTHETIC absence'};
    const marked=await http.post('/firm/guides/vazio').send(body);
    expect(marked.status).toBe(200);
    const marker=await db.guide.findUnique({where:{id:marked.body.guideId}});
    expect(marker).toMatchObject({status:'VAZIO',source:'MANUAL',pdfBytes:null,hash:null,vazioPor:portal.fixtureActor});
    const undone=await http.delete('/firm/guides/vazio').send(body);
    expect(undone.status).toBe(200);expect(undone.body.removed).toBe(1);
    expect(await db.guide.findUnique({where:{id:marker.id}})).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  },20000);

  test('014 control genuine INSS linking preserves its legacy installment relation',async()=>{
    const portal=await company(),before=await manual(portal,response().bytes,{parsed:{tipo:'INSS',competencia,cnpj:portal.cnpj,valor:100}});
    const contract=await db.parcelamento.create({data:{portalClientId:portal.id,label:'SYNTHETIC INSS legitimate',kind:'INSS'}});
    const prior=process.env.PARCELAMENTO_ORIGENS_ENABLED;process.env.PARCELAMENTO_ORIGENS_ENABLED='false';
    try{
      const http=await httpFor(portal),url=`/firm/companies/${portal.id}/entries/synthetic-inss-${before.id}/vincular-parcelamento`;
      const linked=await http.post(url).send({parcelamentoId:contract.id});expect(linked.status).toBe(200);
      const after=await db.guide.findUnique({where:{id:before.id}});
      expect(after).toEqual({...before,parcelamentoId:contract.id,updatedAt:after.updatedAt});
      const installment=await db.parcela.create({data:{portalClientId:portal.id,parcelamentoId:contract.id,guiaId:before.id,numeroParcela:1,competencia}});
      const unlinked=await http.post(url).send({parcelamentoId:null});expect(unlinked.status).toBe(200);
      const final=await db.guide.findUnique({where:{id:before.id}});
      expect(final).toEqual({...before,updatedAt:final.updatedAt});
      expect(await db.parcela.findUnique({where:{id:installment.id}})).toEqual(installment);
      expect(await db.parcelamento.findUnique({where:{id:contract.id}})).toEqual(contract);
    }finally{if(prior===undefined)delete process.env.PARCELAMENTO_ORIGENS_ENABLED;else process.env.PARCELAMENTO_ORIGENS_ENABLED=prior;}
  },20000);

  test('014 P2 locked source recheck refuses INSS changed to monthly DAS by independent peer',async()=>{
    const portal=await company(),before=await manual(portal,response().bytes,{parsed:{tipo:'INSS',competencia,cnpj:portal.cnpj,valor:100}});
    const contract=await db.parcelamento.create({data:{portalClientId:portal.id,label:'SYNTHETIC concurrent INSS',kind:'INSS'}});
    const peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}}),prior=process.env.PARCELAMENTO_ORIGENS_ENABLED;
    const http=await httpFor(portal),transaction=db.$transaction.bind(db);let winner;
    const observed=jest.spyOn(db,'$transaction').mockImplementation(async(...args)=>{
      if(!winner){
        const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
        const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;expect(peerPid.pid).not.toBe(localPid.pid);
        winner=await peer.guide.update({where:{id:before.id},data:{tipo:'SIMPLES'}});
      }
      return transaction(...args);
    });
    process.env.PARCELAMENTO_ORIGENS_ENABLED='false';
    try{
      const result=await http.post(`/firm/companies/${portal.id}/entries/synthetic-inss-${before.id}/vincular-parcelamento`).send({parcelamentoId:contract.id});
      expect(winner).toBeDefined();expect(result.status).toBe(409);expect(result.body.error).toBe('guide_not_inss');
      expect(await peer.guide.findUnique({where:{id:before.id}})).toEqual(winner);
      expect(await peer.parcelamento.findUnique({where:{id:contract.id}})).toEqual(contract);
    }finally{observed.mockRestore();await peer.$disconnect();if(prior===undefined)delete process.env.PARCELAMENTO_ORIGENS_ENABLED;else process.env.PARCELAMENTO_ORIGENS_ENABLED=prior;}
  },20000);


  test('014 GMR65 SYSTEM revocation after HTTP preserves pending custody and local recovery',async()=>{
    const portal=await company(),peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    const custody=await import('../../../../composition/custodiaSn.js'),originalCustody=custody.registrarCustodiaDasPgdas;
    const settingKey='serpro_runtime_settings',previous=await db.appSetting.findUnique({where:{key:settingKey}});
    const previousMode=process.env.ALTAN_SN_PERSISTENCIA,runtime={enabled:true,rotinas:{das:{enabled:true,day:9,hour:7}}};
    const key='fiscal_schedule:das:synthetic-014-custody-'+randomUUID(),owner=randomUUID();
    const configuracaoDas={enabled:true,agenda:runtime.rotinas.das},agendaResolvidaDas=resolverAutorizacaoRotinaDas(runtime);
    const r=response();let observation,pending,cacheBefore,spy;
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate:async()=>({accessToken:'SYNTHETIC',jwtToken:'SYNTHETIC'}),buildHttpsAgent:async()=>null}}));
    axios.request.mockReset().mockResolvedValue({status:200,data:r.payload,headers:{}});
    custodyPdf.mockResolvedValue({numpages:1,text:`CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123`});
    try{
      process.env.ALTAN_SN_PERSISTENCIA='estruturada';
      await db.$transaction(tx=>declarationFixture(tx,portal),{isolationLevel:'Serializable',timeout:35000});
      await db.company.update({where:{id:portal.companyId},data:{regimeTributario:'SIMPLES'}});
      await db.companyRotina.create({data:{portalClientId:portal.id,rotina:'das',enabled:true}});
      await db.appSetting.upsert({where:{key:settingKey},create:{key:settingKey,value:runtime},update:{value:runtime}});
      await db.appSetting.create({data:{key,value:{routine:'das',status:'RUNNING',owner,competencia,
        leaseUntil:new Date(Date.now()+120000).toISOString(),configuracaoDas,agendaResolvidaDas}}});
      const policy=await lerAutomacaoCicloFiscal(db),action=randomUUID();
      spy=jest.spyOn(custody,'registrarCustodiaDasPgdas').mockImplementationOnce(async(...args)=>{
        pending=await db.guide.findUnique({where:{id:args[1].id}});
        expect(pending).toMatchObject({status:'PENDING',extracted:{preparacaoCustodiaDas:true}});
        const reserve=await db.serproChamada.findUnique({where:{id:pending.extracted.operacaoDas.reservaId}});
        expect(reserve).toMatchObject({userId:null,origem:'worker:serpro_pgdasd',status:'reservada'});
        cacheBefore=await db.serproRespostaCache.findUnique({where:{chave:reserve.assinatura}});
        const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
        const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;expect(peerPid.pid).not.toBe(localPid.pid);
        await peer.companyRotina.update({where:{portalClientId_rotina:{portalClientId:portal.id,rotina:'das'}},data:{enabled:false}});
        // Real custody starts its own Serializable transaction after the independent revocation commit.
        try{return await originalCustody(...args);}catch(error){observation={code:error.code,message:error.message};throw error;}
      });
      const run=fn=>comAutomacaoCicloFiscal({version:policy.version,scheduledAt:new Date().toISOString(),
        execucaoDas:{key,owner,competencia,configuracaoDas,agendaResolvidaDas}},()=>comAutomacaoEmpresa(portal.id,fn,db),db);
      const recover=()=>comContextoSerpro({userId:null,origem:'worker:serpro_pgdasd',acaoId:action},()=>
        capturePgdasGuideForCompany({portalClientId:portal.id,competencia,serviceId:'GERARDAS12',somenteDocumentos:true}));
      await run(async()=>{
        await expect(recover()).rejects.toMatchObject({code:'AUTOMACAO_DAS_CONTEXTO_INVALIDO'});
        spy.mockRestore();spy=null;
        console.info('QA45_014_CUSTODY_REVOCATION',JSON.stringify(observation));
        expect(observation.code).toBe('AUTOMACAO_DAS_CONTEXTO_INVALIDO');
        expect(axios.request).toHaveBeenCalledTimes(1);
        expect(await db.guide.findUnique({where:{id:pending.id}})).toEqual(pending);
        expect(await db.serproRespostaCache.findUnique({where:{chave:cacheBefore.chave}})).toEqual(cacheBefore);
        const reservation=await db.serproChamada.findUnique({where:{id:pending.extracted.operacaoDas.reservaId}});
        expect(reservation).toMatchObject({status:'incerta',userId:null,origem:'worker:serpro_pgdasd'});
        const [counts]=await db.$queryRaw`SELECT (SELECT count(*)::int FROM sn_documento WHERE guia_id=${pending.id}) AS documents,
          (SELECT count(*)::int FROM sn_evento WHERE org_id=${portal.fixtureOrg}::uuid AND tipo='sn_documento') AS events`;
        expect(counts).toEqual({documents:0,events:0});
        expect(await db.taxDocument.count({where:{guideId:pending.id}})).toBe(0);
        await expect(recover()).rejects.toMatchObject({code:'AUTOMACAO_DAS_CONTEXTO_INVALIDO'});
        expect(await db.guide.findUnique({where:{id:pending.id}})).toEqual(pending);
        expect(await db.serproChamada.findUnique({where:{id:reservation.id}})).toEqual(reservation);
        expect(axios.request).toHaveBeenCalledTimes(1);
        await peer.companyRotina.update({where:{portalClientId_rotina:{portalClientId:portal.id,rotina:'das'}},data:{enabled:true}});
        const result=await recover(),after=await db.guide.findUnique({where:{id:pending.id}});
        expect(result.guide.guideId).toBe(pending.id);
        expect(after).toMatchObject({status:'PROCESSED',hash:pending.hash,pdfBytes:pending.pdfBytes,extracted:{operacaoDas:pending.extracted.operacaoDas,custodiaDas:{modo:'estruturada'}}});
        expect(axios.request).toHaveBeenCalledTimes(1);
        expect(await db.serproChamada.count({where:{portalClientId:portal.id}})).toBe(1);
        expect(await db.serproChamada.findUnique({where:{id:reservation.id}})).toMatchObject({status:'ok'});
        const [document]=await db.$queryRaw`SELECT autor_id FROM sn_documento WHERE guia_id=${pending.id}`;expect(document.autor_id).toBeNull();
      });
    }finally{
      spy?.mockRestore();await db.appSetting.deleteMany({where:{key}});
      if(previous)await db.appSetting.update({where:{key:settingKey},data:{value:previous.value}});else await db.appSetting.deleteMany({where:{key:settingKey}});
      if(previousMode===undefined)delete process.env.ALTAN_SN_PERSISTENCIA;else process.env.ALTAN_SN_PERSISTENCIA=previousMode;
      await peer.$disconnect();
    }
  },60000);


  test('014 P1 peer documentary update after marker inventory survives DELETE rollback',async()=>{
    const portal=await company(),http=await httpFor(portal),body={portalClientId:portal.id,tipo:'SIMPLES',competencia};
    const marked=await http.post('/firm/guides/vazio').send(body);expect(marked.status).toBe(200);
    const peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}}),bytes=response().bytes;
    const transaction=db.$transaction.bind(db);let winner,rawError,observedInventory=0;
    const observer=jest.spyOn(db,'$transaction').mockImplementation(async(fn,options)=>{
      expect(options.isolationLevel).toBe('Serializable');
      try{return await transaction(async tx=>fn(new Proxy(tx,{get(target,key){
        if(key!=='guide')return target[key];
        return new Proxy(target.guide,{get(model,method){
          if(method!=='findMany')return model[method];
          return async args=>{
            const result=await model.findMany(args);
            if(args.where?.portalClientId===portal.id && args.include?._count && !winner){
              observedInventory++;expect(result.map(g=>g.id)).toEqual([marked.body.guideId]);
              const [localPid]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
              const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;expect(peerPid.pid).not.toBe(localPid.pid);
              // Peer does not request the inventory advisory lock or wait for this command.
              winner=await peer.guide.update({where:{id:marked.body.guideId},data:{status:'PROCESSED',source:'UPLOAD',
                pdfBytes:bytes,hash:hashPdf(bytes),sourceFileId:'upload:'+hashPdf(bytes)}});
            }
            return result;
          };
        }});
      }})),options);}catch(error){rawError={code:error.code,meta:error.meta};console.info('QA45_014_MARKER_RACE',JSON.stringify(rawError));throw error;}
    });
    try{
      const result=await http.delete('/firm/guides/vazio').send(body);
      expect(observedInventory).toBe(1);expect(winner).toBeDefined();
      expect(await peer.guide.findUnique({where:{id:winner.id}})).toEqual(winner);
      expect(await peer.guide.count({where:{portalClientId:portal.id}})).toBe(1);
      expect(rawError.code).toBe('P2034');
      // 43.10: the original serialization conflict remains observable above;
      // HTTP now reports a stale operation, without losing the peer's document.
      expect(result.status).toBe(409);expect(result.body.error).toBe('GUIA_ALTERADA');
      expect(result.body.message).toBe('Esta guia foi alterada durante a operação. Atualize a página e tente novamente.');
      expect(mockPost).not.toHaveBeenCalled();
    }finally{observer.mockRestore();await peer.$disconnect();}
  },20000);

  test('014 P1 revoked company access cannot mark or remove monthly vazio',async()=>{
    const portal=await company();
    const http=await httpFor(portal),body={portalClientId:portal.id,tipo:'SIMPLES',competencia};
    const marked=await http.post('/firm/guides/vazio').send(body);expect(marked.status).toBe(200);
    const before=await db.guide.findUnique({where:{id:marked.body.guideId}});
    await db.user.update({where:{id:portal.fixtureActor},data:{status:'inactive'}});
    await db.companyFirmAccess.update({where:{companyId_userId:{companyId:portal.id,userId:portal.fixtureActor}},data:{status:'REVOKED'}});
    const post=await http.post('/firm/guides/vazio').send(body),del=await http.delete('/firm/guides/vazio').send(body);
    expect([post.status,del.status]).toEqual([403,403]);expect([post.body.error,del.body.error]).toEqual(['forbidden','forbidden']);
    expect(await db.guide.findUnique({where:{id:before.id}})).toEqual(before);
    expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(1);expect(mockPost).not.toHaveBeenCalled();
  },20000);

  test('013 P1 external rectification committed during authentication prevents obsolete HTTP', async () => {
    const portal=await company(), peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    const {registrarIndicacaoRetificacaoExterna}=await import('../../../notas/apuracao/v2/FechamentoService.js');
    let pending;
    const authenticate=jest.fn(async()=>{
      const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
      const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;
      expect(peerPid.pid).not.toBe(localPid.pid);
      const result=await registrarIndicacaoRetificacaoExterna({portalClientId:portal.id,competencia,userId:portal.fixtureActor,
        motivo:'SYNTHETIC external rectification during auth',numeroDeclaracaoEsperado:'123'},peer);
      expect(result.retificacaoExterna.estado).toBe('PENDENTE');
      pending=await peer.companyMonthlyCircular.findUnique({where:{id:portal.fixtureCircular.id}});
      return {accessToken:'SYNTHETIC',jwtToken:'SYNTHETIC'};
    });
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate,buildHttpsAgent:async()=>null}}));
    axios.request.mockReset().mockResolvedValue({status:200,data:response().payload,headers:{}});
    let failure;
    try {
      try {await capture(portal,{somenteDocumentos:true});} catch(error){failure=error;}
      expect(authenticate).toHaveBeenCalledTimes(1);
      expect(pending.pgdasNumeroDeclaracao).toBe('123');
      expect(await db.companyMonthlyCircular.findUnique({where:{id:pending.id}})).toEqual(pending);
      console.info('QA45_013_AUTH',JSON.stringify({code:failure?.code,http:axios.request.mock.calls.length}));
      expect(failure).toMatchObject({code:'SN_RETIFICACAO_PENDENTE'});
      expect(axios.request).not.toHaveBeenCalled();
      expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(0);
      expect(await db.serproChamada.findMany({where:{portalClientId:portal.id},select:{status:true,erroCodigo:true}}))
        .toEqual([{status:'abortada_politica',erroCodigo:'SN_RETIFICACAO_PENDENTE'}]);
      expect(await db.appSetting.count({where:{key:{startsWith:'serpro_dispatch:'},value:{path:['companyId'],equals:portal.id}}})).toBe(0);
    } finally {await peer.$disconnect();}
  },45000);


  test('014 GMR65 SYSTEM routine revoked by independent peer during authentication',async()=>{
    const portal=await company(),peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    const settingKey='serpro_runtime_settings',previous=await db.appSetting.findUnique({where:{key:settingKey}});
    const runtime={enabled:true,rotinas:{das:{enabled:true,day:9,hour:7}}};
    const key='fiscal_schedule:das:synthetic-014-auth-'+randomUUID(),owner=randomUUID();
    const configuracaoDas={enabled:true,agenda:runtime.rotinas.das},agendaResolvidaDas=resolverAutorizacaoRotinaDas(runtime);
    let pending;
    const authenticate=jest.fn(async()=>{
      const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
      const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;
      expect(peerPid.pid).not.toBe(localPid.pid);
      pending=await peer.companyRotina.update({where:{portalClientId_rotina:{portalClientId:portal.id,rotina:'das'}},data:{enabled:false}});
      return {accessToken:'SYNTHETIC',jwtToken:'SYNTHETIC'};
    });
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate,buildHttpsAgent:async()=>null}}));
    axios.request.mockReset().mockResolvedValue({status:200,data:response().payload,headers:{}});
    try{
      // Committed setup, no enclosing transaction; the worker keeps its real authorization context.
      await db.company.update({where:{id:portal.companyId},data:{regimeTributario:'SIMPLES'}});
      await db.companyRotina.create({data:{portalClientId:portal.id,rotina:'das',enabled:true}});
      await db.appSetting.upsert({where:{key:settingKey},create:{key:settingKey,value:runtime},update:{value:runtime}});
      await db.appSetting.create({data:{key,value:{routine:'das',status:'RUNNING',owner,competencia,
        leaseUntil:new Date(Date.now()+60000).toISOString(),configuracaoDas,agendaResolvidaDas}}});
      const policy=await lerAutomacaoCicloFiscal(db);
      await expect(comAutomacaoCicloFiscal({version:policy.version,scheduledAt:new Date().toISOString(),
        execucaoDas:{key,owner,competencia,configuracaoDas,agendaResolvidaDas}},()=>
        comAutomacaoEmpresa(portal.id,()=>comContextoSerpro({userId:null,origem:'worker:serpro_pgdasd',acaoId:randomUUID()},()=>
          capturePgdasGuideForCompany({portalClientId:portal.id,competencia,serviceId:'GERARDAS12',somenteDocumentos:true})),db),db))
        .rejects.toMatchObject({code:'AUTOMACAO_DAS_CONTEXTO_INVALIDO'});
      expect(authenticate).toHaveBeenCalledTimes(1);expect(axios.request).not.toHaveBeenCalled();
      expect(pending.enabled).toBe(false);
      expect(await db.companyRotina.findUnique({where:{portalClientId_rotina:{portalClientId:portal.id,rotina:'das'}}})).toEqual(pending);
      expect(await db.companyMonthlyCircular.findUnique({where:{id:portal.fixtureCircular.id}})).toEqual(portal.fixtureCircular);
      expect(await db.serproChamada.findMany({where:{portalClientId:portal.id},select:{status:true,erroCodigo:true,userId:true,origem:true}}))
        .toEqual([{status:'abortada_auth',erroCodigo:'AUTOMACAO_DAS_CONTEXTO_INVALIDO',userId:null,origem:'worker:serpro_pgdasd'}]);
      expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(0);
      expect(await db.appSetting.count({where:{key:{startsWith:'serpro_dispatch:'},value:{path:['companyId'],equals:portal.id}}})).toBe(0);
    }finally{
      await db.appSetting.deleteMany({where:{key}});
      if(previous)await db.appSetting.update({where:{key:settingKey},data:{value:previous.value}});
      else await db.appSetting.deleteMany({where:{key:settingKey}});
      await peer.$disconnect();
    }
  },45000);

  test('013 P1 automatic worker rejects external rectification committed during authentication',async()=>{
    const portal=await company(),peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    const {registrarIndicacaoRetificacaoExterna}=await import('../../../notas/apuracao/v2/FechamentoService.js');
    const settingKey='serpro_runtime_settings',previous=await db.appSetting.findUnique({where:{key:settingKey}});
    const runtime={enabled:true,rotinas:{das:{enabled:true,day:9,hour:7}}};
    const key='fiscal_schedule:das:synthetic-013-'+randomUUID(),owner=randomUUID();
    const configuracaoDas={enabled:true,agenda:runtime.rotinas.das},agendaResolvidaDas=resolverAutorizacaoRotinaDas(runtime);
    let pending;
    const authenticate=jest.fn(async()=>{
      const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
      const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;
      expect(peerPid.pid).not.toBe(localPid.pid);
      await registrarIndicacaoRetificacaoExterna({portalClientId:portal.id,competencia,userId:portal.fixtureActor,
        motivo:'SYNTHETIC external indication during worker auth',numeroDeclaracaoEsperado:'123'},peer);
      pending=await peer.companyMonthlyCircular.findUnique({where:{id:portal.fixtureCircular.id}});
      return {accessToken:'SYNTHETIC',jwtToken:'SYNTHETIC'};
    });
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate,buildHttpsAgent:async()=>null}}));
    axios.request.mockReset().mockResolvedValue({status:200,data:response().payload,headers:{}});
    try{
      // Committed setup, no enclosing transaction; the worker keeps its real authorization context.
      await db.company.update({where:{id:portal.companyId},data:{regimeTributario:'SIMPLES'}});
      await db.companyRotina.create({data:{portalClientId:portal.id,rotina:'das',enabled:true}});
      await db.appSetting.upsert({where:{key:settingKey},create:{key:settingKey,value:runtime},update:{value:runtime}});
      await db.appSetting.create({data:{key,value:{routine:'das',status:'RUNNING',owner,competencia,
        leaseUntil:new Date(Date.now()+60000).toISOString(),configuracaoDas,agendaResolvidaDas}}});
      const policy=await lerAutomacaoCicloFiscal(db);
      await expect(comAutomacaoCicloFiscal({version:policy.version,scheduledAt:new Date().toISOString(),
        execucaoDas:{key,owner,competencia,configuracaoDas,agendaResolvidaDas}},()=>
        comAutomacaoEmpresa(portal.id,()=>comContextoSerpro({userId:null,origem:'worker:serpro_pgdasd',acaoId:randomUUID()},()=>
          capturePgdasGuideForCompany({portalClientId:portal.id,competencia,serviceId:'GERARDAS12',somenteDocumentos:true})),db),db))
        .rejects.toMatchObject({code:'SN_RETIFICACAO_PENDENTE'});
      expect(authenticate).toHaveBeenCalledTimes(1);expect(axios.request).not.toHaveBeenCalled();
      expect(pending.metadata.dasRetificacao).toMatchObject({estado:'PENDENTE',autorId:portal.fixtureActor,numeroDeclaracaoAnterior:'123'});
      expect(await db.companyMonthlyCircular.findUnique({where:{id:pending.id}})).toEqual(pending);
      expect(await db.serproChamada.findMany({where:{portalClientId:portal.id},select:{status:true,erroCodigo:true,userId:true,origem:true}}))
        .toEqual([{status:'abortada_politica',erroCodigo:'SN_RETIFICACAO_PENDENTE',userId:null,origem:'worker:serpro_pgdasd'}]);
      expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(0);
      expect(await db.appSetting.count({where:{key:{startsWith:'serpro_dispatch:'},value:{path:['companyId'],equals:portal.id}}})).toBe(0);
    }finally{
      await db.appSetting.deleteMany({where:{key}});
      if(previous)await db.appSetting.update({where:{key:settingKey},data:{value:previous.value}});
      else await db.appSetting.deleteMany({where:{key:settingKey}});
      await peer.$disconnect();
    }
  },45000);

  test('013 P1 declaration identity changed during authentication prevents obsolete HTTP', async () => {
    const portal=await company(), peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const {SerproHttpClient:RealClient}=jest.requireActual('../SerproHttpClient.js');
    let pending;
    const authenticate=jest.fn(async()=>{
      const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
      const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;
      expect(peerPid.pid).not.toBe(localPid.pid);
      await peer.companyMonthlyCircular.update({where:{id:portal.fixtureCircular.id},data:{pgdasNumeroDeclaracao:'456'}});
      pending=await peer.companyMonthlyCircular.findUnique({where:{id:portal.fixtureCircular.id}});
      return {accessToken:'SYNTHETIC',jwtToken:'SYNTHETIC'};
    });
    SerproHttpClient.mockImplementation(()=>new RealClient({authService:{authenticate,buildHttpsAgent:async()=>null}}));
    axios.request.mockReset().mockResolvedValue({status:200,data:response().payload,headers:{}});
    let failure;
    try {
      try {await capture(portal,{somenteDocumentos:true});} catch(error){failure=error;}
      expect(authenticate).toHaveBeenCalledTimes(1);
      expect(pending.pgdasNumeroDeclaracao).toBe('456');
      expect(pending.metadata?.dasRetificacao).toBeUndefined();
      expect(await db.companyMonthlyCircular.findUnique({where:{id:pending.id}})).toEqual(pending);
      console.info('QA45_013_AUTH',JSON.stringify({code:failure?.code,http:axios.request.mock.calls.length}));
      expect(failure).toMatchObject({code:'PGDAS_VERSAO_DIVERGENTE'});
      expect(axios.request).not.toHaveBeenCalled();
      expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(0);
      expect(await db.serproChamada.findMany({where:{portalClientId:portal.id},select:{status:true,erroCodigo:true}}))
        .toEqual([{status:'abortada_politica',erroCodigo:'PGDAS_VERSAO_DIVERGENTE'}]);
      expect(await db.appSetting.count({where:{key:{startsWith:'serpro_dispatch:'},value:{path:['companyId'],equals:portal.id}}})).toBe(0);
    } finally {await peer.$disconnect();}
  },45000);

  test('013 P2 individual reupload cannot reclassify active monthly DAS as DARF', async () => {
    const portal=await company(),bytes=response().bytes;
    const original=await manual(portal,bytes);
    const before=await db.guide.update({where:{id:original.id},data:{paymentStatus:'PAID',paymentStatusSource:'MANUAL',
      emailStatus:'SENT',emailAttempts:2,extracted:{...original.extracted,comprovante:{fixture:true}}}});
    const runtime=await import('../../../guides/GuideRuntimeSettings.js');
    const {GuideParserClient}=await import('../../../guides/GuideParserClient.js');
    const {uploadGuideForPortalClient}=await import('../../../guides/GuideUploadService.js');
    const {lerDasMensalParaInclusao}=await import('../../../guides/GuideService.js');
    jest.spyOn(runtime,'getGuideRuntimeSettings').mockResolvedValue({pdfReaderUrl:'https://invalid.test'});
    jest.spyOn(GuideParserClient,'create').mockReturnValue({parsePdf:async received=>{
      expect(received.buffer).toEqual(bytes);
      return {tipo:'SIMPLES',competencia,cnpj:portal.cnpj,valor:100};
    }});
    let failure,result;
    try {result=await uploadGuideForPortalClient({portalClientId:portal.id,fileBuffer:bytes,fileName:'same-das.pdf',
      metadata:{tipo:'DARF',competencia},autorId:portal.fixtureActor});} catch(error){failure=error;}
    const after=await db.guide.findUnique({where:{id:before.id}});
    console.info('QA45_013_REUPLOAD',JSON.stringify({code:failure?.code,id:result?.guideId,before:before.tipo,after:after.tipo}));
    expect({code:failure?.code,guide:after}).toEqual({code:'GUIDE_DUPLICATE_OPERATION',guide:before});
    expect(await lerDasMensalParaInclusao(db,{portalClientId:portal.id,competencia,autorId:portal.fixtureActor})).toEqual(before);
    expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(1);
    expect(await db.serproChamada.count({where:{portalClientId:portal.id}})).toBe(0);
    expect(mockPost).not.toHaveBeenCalled();expect(axios.request).not.toHaveBeenCalled();
  });


  test('013 P2 direct writer cannot reclassify active monthly DAS as DARF', async()=>{
    const portal=await company(),bytes=response().bytes,before=await manual(portal,bytes);
    await expect(createOrUpdateGuideFromProcessing({existingGuideId:before.id,portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,
      parsed:{tipo:'DARF',competencia,cnpj:portal.cnpj,valor:100},source:'UPLOAD',sourceFileId:before.sourceFileId,
      hash:before.hash,pdfBytes:bytes,status:'PROCESSED',extracted:{}})).rejects.toMatchObject({code:'GUIA_IDENTIDADE_IMUTAVEL',status:409});
    expect(await db.guide.findUnique({where:{id:before.id}})).toEqual(before);
    expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(1);
    expect(mockPost).not.toHaveBeenCalled();expect(axios.request).not.toHaveBeenCalled();
  });

  test('013 P2 CAS rereads concurrent monthly source before reclassification',async()=>{
    const portal=await company(),bytes=response().bytes,peer=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});
    const before=await manual(portal,bytes,{parsed:{tipo:'DARF',competencia,cnpj:portal.cnpj,valor:100}});
    await db.$transaction(async tx=>{
    const update=tx.guide.updateMany.bind(tx.guide),read=tx.guide.findUnique.bind(tx.guide);
    let winner,conflictCount;
    const reads=jest.spyOn(tx.guide,'findUnique').mockImplementation(args=>read(args));
    const writes=jest.spyOn(tx.guide,'updateMany').mockImplementation(async args=>{
      if(args.where.id===before.id && !winner){
        const [localPid]=await db.$queryRaw`SELECT pg_backend_pid() AS pid`;
        const [peerPid]=await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;
        expect(peerPid.pid).not.toBe(localPid.pid);
        winner=await peer.guide.update({where:{id:before.id},data:{tipo:'SIMPLES',updatedAt:new Date(before.updatedAt.getTime()+1000)}});
        const result=await update(args);conflictCount=result.count;return result;
      }
      return update(args);
    });
    try{
      await expect(createOrUpdateGuideFromProcessing({transactionClient:tx,existingGuideId:before.id,portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,
        parsed:{tipo:'DARF',competencia,cnpj:portal.cnpj,valor:100},source:'UPLOAD',sourceFileId:before.sourceFileId,
        hash:before.hash,pdfBytes:bytes,status:'PROCESSED',extracted:{}})).rejects.toMatchObject({code:'GUIA_IDENTIDADE_IMUTAVEL',status:409});
      expect(conflictCount).toBe(0);expect(writes).toHaveBeenCalledTimes(1);
      expect(reads.mock.calls.filter(([args])=>args.where.id===before.id && args.include?.parcela===true)).toHaveLength(2);
      expect(await peer.guide.findUnique({where:{id:before.id}})).toEqual(winner);
      expect(mockPost).not.toHaveBeenCalled();expect(axios.request).not.toHaveBeenCalled();
    }finally{writes.mockRestore();reads.mockRestore();}
    },{isolationLevel:'ReadCommitted'}).finally(()=>peer.$disconnect());
  });

  test('016 legacy installment preserves same-type update and rejects reclassification',async()=>{
    const portal=await company(),bytes=response().bytes,guide=await manual(portal,bytes);
    const contract=await db.parcelamento.create({data:{portalClientId:portal.id,label:'SYNTHETIC legacy relation',kind:'SIMPLES'}});
    const installment=await db.parcela.create({data:{portalClientId:portal.id,parcelamentoId:contract.id,guiaId:guide.id,numeroParcela:1,competencia}});
    expect(guide.parcelamentoId).toBeNull();expect(guide.numeroParcela).toBeNull();
    // The legacy relation proves an installment, but a payload without its number
    // describes a monthly DAS. Keep that malformed request rejected and unchanged.
    await expect(createOrUpdateGuideFromProcessing({existingGuideId:guide.id,portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,
      parsed:{tipo:'SIMPLES',competencia,cnpj:portal.cnpj,valor:100},source:'UPLOAD',sourceFileId:guide.sourceFileId,
      hash:guide.hash,pdfBytes:bytes,status:'PROCESSED',extracted:{}})).rejects.toMatchObject({code:'GUIDE_DUPLICATE_OPERATION',status:409});
    expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(guide);
    const result=await createOrUpdateGuideFromProcessing({existingGuideId:guide.id,portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,
      parsed:{tipo:'SIMPLES',competencia,cnpj:portal.cnpj,valor:100,numeroParcela:installment.numeroParcela},source:'UPLOAD',sourceFileId:guide.sourceFileId,
      hash:guide.hash,pdfBytes:bytes,status:'PROCESSED',extracted:{}});
    expect(result).toMatchObject({id:guide.id,tipo:'SIMPLES',hash:guide.hash,sourceFileId:guide.sourceFileId,pdfBytes:bytes,parcelamentoId:null,numeroParcela:null});
    await expect(createOrUpdateGuideFromProcessing({existingGuideId:guide.id,portalClientId:portal.id,autorIdRecuperacao:portal.fixtureActor,
      parsed:{tipo:'DARF',competencia,cnpj:portal.cnpj,valor:100,numeroParcela:installment.numeroParcela},source:'UPLOAD',sourceFileId:guide.sourceFileId,
      hash:guide.hash,pdfBytes:bytes,status:'PROCESSED',extracted:{}})).rejects.toMatchObject({code:'GUIA_IDENTIDADE_IMUTAVEL',status:409});
    expect(await db.guide.findUnique({where:{id:guide.id}})).toEqual(result);
    expect(await db.parcela.findUnique({where:{id:installment.id}})).toEqual(installment);
    expect(await db.parcelamento.findUnique({where:{id:contract.id}})).toEqual(contract);
    expect(await db.guide.count({where:{portalClientId:portal.id}})).toBe(1);
    expect(mockPost).not.toHaveBeenCalled();expect(axios.request).not.toHaveBeenCalled();
  });

  test.each(['manual-wins', 'no-manual'])('011 P3 human pre-dispatch with independent authentication: %s', async mode => {
    const realDb = db, portal = await company(), peer = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    const { SerproHttpClient: RealClient } = jest.requireActual('../SerproHttpClient.js');
    let winner;
    const authenticate = jest.fn(async () => {
      if (mode === 'no-manual') return { accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' };
      // Capture is waiting for auth, with no enclosing test transaction. Manual uses another client/commit.
      const [localPid] = await realDb.$queryRaw`SELECT pg_backend_pid() AS pid`;
      const [peerPid] = await peer.$queryRaw`SELECT pg_backend_pid() AS pid`;
      expect(peerPid.pid).not.toBe(localPid.pid);
      const replacement = jest.replaceProperty(jest.requireActual('../../../../infrastructure/db/prisma.js'), 'prisma', peer);
      try { winner = await manual(portal); } finally { replacement.restore(); }
      return { accessToken: 'SYNTHETIC', jwtToken: 'SYNTHETIC' };
    });
    SerproHttpClient.mockImplementation(() => new RealClient({ authService: { authenticate, buildHttpsAgent: async () => null } }));
    axios.request.mockReset().mockResolvedValue({ status: 200, data: response().payload, headers: {} });
    try {
      if (mode === 'no-manual') {
        const result = await capture(portal, { somenteDocumentos: true });
        expect(authenticate).toHaveBeenCalledTimes(1); expect(axios.request).toHaveBeenCalledTimes(1);
        expect(await realDb.guide.findMany({ where: { portalClientId: portal.id }, select: { id: true, status: true, source: true } }))
          .toEqual([{ id: result.guide.guideId, status: 'PROCESSED', source: 'SERPRO' }]);
        expect(await realDb.serproChamada.findMany({ where: { portalClientId: portal.id }, select: { status: true, userId: true } }))
          .toEqual([{ status: 'ok', userId: portal.fixtureActor }]);
      } else {
      await expect(capture(portal, { somenteDocumentos: true })).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
      expect(authenticate).toHaveBeenCalledTimes(1);
      expect(axios.request).not.toHaveBeenCalled();
      expect(await realDb.guide.findMany({ where: { portalClientId: portal.id } })).toEqual([winner]);
      expect(await realDb.companyMonthlyCircular.findUnique({ where: { id: portal.fixtureCircular.id } })).toEqual(portal.fixtureCircular);
      expect(await realDb.serproChamada.findMany({ where: { portalClientId: portal.id }, select: { status: true, erroCodigo: true } }))
        .toEqual([{ status: 'abortada_politica', erroCodigo: 'GUIDE_DUPLICATE_OPERATION' }]);
      expect(await realDb.appSetting.count({ where: { key: { startsWith: 'serpro_dispatch:' }, value: { path: ['companyId'], equals: portal.id } } })).toBe(0);
      }
    } finally { await peer.$disconnect(); }
  }, 45000);

  test('scheduled DAS context proves current authorization and PJ under a restricted role, with all DDL rolled back', async () => {
    const portal = await company(), filial = await company('FILIAL'), other = await company();
    await db.company.update({ where: { id: portal.companyId }, data: { regimeTributario: 'SIMPLES' } });
    await db.company.update({ where: { id: filial.companyId }, data: { regimeTributario: 'SIMPLES' } });
    const expected = await contextoInclusaoDasMensal({ portalClientId: portal.id, competencia, autorId: portal.fixtureActor }, db);
    const schemaBefore = await migratedCustodyState(db);
    const role = 'das43_' + randomUUID().replaceAll('-', '');
    const rollback = new Error('SYNTHETIC_ROLLBACK');
    await expect(db.$transaction(async tx => {
      await tx.$executeRawUnsafe('REVOKE ALL ON FUNCTION public.sn_contexto_das_rotina(text,text,text,date) FROM PUBLIC');
      await tx.$executeRawUnsafe(`CREATE ROLE "${role}" NOLOGIN NOBYPASSRLS NOINHERIT`);
      const [before] = await tx.$queryRaw`SELECT has_function_privilege(${role},'public.sn_contexto_das_rotina(text,text,text,date)','EXECUTE') AS permitido`;
      expect(before.permitido).toBe(false);
      await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`);
      await tx.$executeRawUnsafe(`GRANT SELECT ON public."AppSetting",public.company_rotinas,public."PortalClient",public."Company",public.sn_vinculo TO "${role}"`);
      await tx.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION public.sn_contexto_das_rotina(text,text,text,date),public.sn_acesso_portal(uuid,text,boolean),public.sn_membro_ativo(uuid,boolean) TO "${role}"`);
      const runtime = { enabled: true, rotinas: { das: { enabled: true, day: 9, hour: 7 } } };
      await tx.appSetting.upsert({ where: { key: 'serpro_runtime_settings' }, create: { key: 'serpro_runtime_settings', value: runtime }, update: { value: runtime } });
      for (const p of [portal, filial]) await tx.companyRotina.create({ data: { portalClientId: p.id, rotina: 'das', enabled: true } });
      const key = 'fiscal_schedule:das:synthetic-' + randomUUID(), owner = randomUUID();
      const configuracaoDas = { enabled: true, agenda: runtime.rotinas.das }, agendaResolvidaDas = resolverAutorizacaoRotinaDas(runtime);
      const claim = { routine: 'das', status: 'RUNNING', owner, competencia, leaseUntil: new Date(Date.now() + 60000).toISOString(), configuracaoDas, agendaResolvidaDas };
      await tx.appSetting.create({ data: { key, value: claim } });
      const policy = await lerAutomacaoCicloFiscal(tx);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`);
      const [identity] = await tx.$queryRaw`SELECT current_user AS executor, current_setting('altan.user_id',true) AS humano,
        (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypass,
        row_security_active('public.sn_vinculo') AS rls`;
      expect(identity).toMatchObject({ executor: role, bypass: false, rls: true });
      expect(identity.humano || '').toBe('');
      expect(await tx.$queryRaw`SELECT id FROM public.sn_vinculo WHERE portal_id=${portal.id}`).toEqual([]);
      const context = await comAutomacaoCicloFiscal({ version: policy.version, scheduledAt: new Date().toISOString(),
        execucaoDas: { key, owner, competencia, configuracaoDas, agendaResolvidaDas } }, () =>
        comAutomacaoEmpresa(portal.id, () => contextoInclusaoDasMensal({ portalClientId: portal.id, competencia }, tx), tx), tx);
      expect(context).toMatchObject({ executor: 'SISTEMA', orgId: expected.orgId, carteiraId: expected.carteiraId,
        portalClientIds: [portal.id] });
      const refuse = async (p, actionOwner = owner, pa = '2026-10-01') => {
        await tx.$executeRawUnsafe('SAVEPOINT refused');
        await expect(tx.$queryRaw`SELECT * FROM public.sn_contexto_das_rotina(${key},${actionOwner},${p},${pa}::date)`)
          .rejects.toThrow(/SN_DAS_/);
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refused');
      };
      await refuse(portal.id, randomUUID()); await refuse(portal.id, owner, '2026-09-01');
      await refuse(filial.id); await refuse(other.id);
      await tx.$executeRawUnsafe('RESET ROLE');
      await tx.companyRotina.update({ where: { portalClientId_rotina: { portalClientId: portal.id, rotina: 'das' } }, data: { enabled: false } });
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`); await refuse(portal.id);
      await tx.$executeRawUnsafe('RESET ROLE');
      await tx.companyRotina.update({ where: { portalClientId_rotina: { portalClientId: portal.id, rotina: 'das' } }, data: { enabled: true } });
      await tx.appSetting.update({ where: { key }, data: { value: { ...claim, leaseUntil: new Date(0).toISOString() } } });
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`); await refuse(portal.id);
      await tx.$executeRawUnsafe('RESET ROLE');
      await tx.appSetting.update({ where: { key }, data: { value: claim } });
      await tx.appSetting.update({ where: { key: 'serpro_runtime_settings' }, data: { value: { ...runtime, enabled: false } } });
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`); await refuse(portal.id);
      throw rollback;
    }, { isolationLevel: 'Serializable', timeout: 30000 })).rejects.toBe(rollback);
    expect(await migratedCustodyState(db)).toEqual(schemaBefore);
    const [after] = await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=${role}) AS role_exists`;
    expect(after.role_exists).toBe(false);
    expect(mockPost).not.toHaveBeenCalled();
  }, 35000);

  test('new recovery intent is refused before transport, while the completed intent replays', async () => {
    const portal = await company(); mockPost.mockResolvedValue(response().payload);
    const first = await capture(portal);
    await expect(capture(portal, { acaoId: randomUUID() })).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION', message: MENSAGEM_DAS_EXISTENTE });
    expect((await capture(portal)).guide.guideId).toBe(first.guide.guideId);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  test('local-only recovery without a stored response cannot fall through to external reissue', async () => {
    const portal = await company(); mockPost.mockResolvedValue(response().payload);
    const first = await capture(portal);
    await expect(capture(portal, { existingGuideId: first.guide.guideId, somenteRecuperacaoLocal: true, acaoId: randomUUID() }))
      .rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
  });

  test('manual monthly blocks SERPRO before transport and another import without mutating the winner', async () => {
    const portal = await company(), winner = await manual(portal);
    await expect(capture(portal)).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    await expect(capture(portal, { existingGuideId: winner.id })).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    await expect(manual(portal)).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    await expect(manual(portal, response().bytes, { existingGuideId: winner.id })).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    expect(await db.guide.findUnique({ where: { id: winner.id } })).toEqual(winner);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('simultaneous manual imports have one winner and no partial duplicate', async () => {
    const portal = await company();
    const results = await Promise.allSettled([manual(portal), manual(portal)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(['P2034', 'GUIDE_DUPLICATE_OPERATION']).toContain(results.find(r => r.status === 'rejected').reason.code);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
    expect(await db.companyMonthlyCircular.findUnique({ where: { id: portal.fixtureCircular.id } })).toEqual(portal.fixtureCircular);
  });

  test('manual import wins while fiscal response is in flight; fiscal persistence rolls back without touching its circular', async () => {
    const portal = await company(); let arrived, release;
    const waiting = new Promise(resolve => { arrived = resolve; });
    const responseGate = new Promise(resolve => { release = resolve; });
    mockPost.mockImplementation(async () => { arrived(); await responseGate; return response().payload; });
    const fiscal = capture(portal);
    await waiting;
    const winner = await manual(portal);
    release();
    await expect(fiscal).rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION' });
    expect(await db.guide.findMany({ where: { portalClientId: portal.id } })).toEqual([winner]);
    expect(await db.companyMonthlyCircular.findUnique({ where: { id: portal.fixtureCircular.id } })).toEqual(portal.fixtureCircular);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  test('missing fiscal link and revoked access refuse inclusion before transport, without changing historical guides', async () => {
    const id = randomUUID();
    const legacy = await db.portalClient.create({ data: { id, razao: 'SYNTHETIC LEGACY', cnpj: id.replace(/\D/g, '').padEnd(14, '0').slice(0,14) } });
    await expect(capture(legacy)).rejects.toMatchObject({ code: 'DAS_VINCULO_FISCAL_NECESSARIO' });
    const portal = await company(), guide = await manual(portal);
    await db.companyFirmAccess.update({ where: { companyId_userId: { companyId: portal.id, userId: portal.fixtureActor } }, data: { status: 'REMOVED' } });
    await expect(manual(portal)).rejects.toMatchObject({ code: 'DAS_VINCULO_FISCAL_NECESSARIO' });
    expect(await db.guide.findUnique({ where: { id: guide.id } })).toEqual(guide);
    expect(await db.guide.count({ where: { portalClientId: legacy.id } })).toBe(0);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('fiscal identity refuses filial, out-of-period links and another organization without inferring role from CNPJ', async () => {
    const filial = await company('FILIAL'); // CNPJ still ends in establishment 0001: role comes from the link.
    await expect(manual(filial)).rejects.toMatchObject({ code: 'DAS_VINCULO_FISCAL_NECESSARIO' });
    const first = await company(), other = await company();
    await expect(contextoInclusaoDasMensal({ portalClientId: first.id, autorId: first.fixtureActor, competencia: '2025-12' }, db))
      .rejects.toMatchObject({ code: 'DAS_VINCULO_FISCAL_NECESSARIO' });
    await expect(contextoInclusaoDasMensal({ portalClientId: first.id, autorId: other.fixtureActor, competencia }, db))
      .rejects.toMatchObject({ code: 'DAS_VINCULO_FISCAL_NECESSARIO' });
    expect(await db.guide.count({ where: { portalClientId: { in: [filial.id, first.id, other.id] } } })).toBe(0);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('HTTP exclusion allows explicit recovery of the identical PDF without inheriting delivery, and blocks old attempts', async () => {
    const portal = await company(), r = response(); mockPost.mockResolvedValue(r.payload);
    const first = await capture(portal), oldId = first.guide.guideId;
    const pending = await db.envioGuia.create({ data: { guideId: oldId, canal: 'EMAIL', destino: 'synthetic@example.test', status: 'pendente' } });
    expect((await cancelGuide(portal, oldId)).status).toBe(200);
    const cancelled = await db.guide.findUnique({ where: { id: oldId } });
    expect(cancelled.status).toBe('CANCELLED');
    expect((await db.envioGuia.findUnique({ where: { id: pending.id } })).status).toBe('cancelado');
    await expect(capture(portal, { autorIdRecuperacao: portal.fixtureActor })).rejects.toMatchObject({ code: 'GUIA_CANCELADA' });
    const nova = await capture(portal, { acaoId: randomUUID(), autorIdRecuperacao: portal.fixtureActor });
    const fresh = await db.guide.findUnique({ where: { id: nova.guide.guideId } });
    expect(fresh.id).not.toBe(oldId);
    expect(fresh.hash).toBe(hashPdf(r.bytes));
    expect(fresh.emailStatus).toBeNull();
    expect(fresh.extracted.novaReferenciaGuia.anteriorId).toBe(oldId);
    expect(await db.envioGuia.count({ where: { guideId: fresh.id } })).toBe(0);
    expect(await db.guide.findUnique({ where: { id: oldId } })).toEqual(cancelled);
    await expect(exigirEnvioDasNaoCancelado(cancelled, db)).rejects.toMatchObject({ code: 'GUIA_CANCELADA' });
    expect(mockPost).toHaveBeenCalledTimes(2);
    // A historical tombstone does not turn completion of g2's stored response
    // into permission to add g3 or require an accountant to impersonate a worker.
    const { custodiaDas, ...preparacao } = fresh.extracted;
    await db.guide.update({ where: { id: fresh.id }, data: {
      status: 'PENDING', extracted: { ...preparacao, preparacaoCustodiaDas: true },
    } });
    const local = await comContextoSerpro({ userId: null, acaoId: randomUUID(), origem: 'worker:serpro_pgdasd' }, () =>
      capturePgdasGuideForCompany({ portalClientId: portal.id, competencia,
        existingGuideId: fresh.id, somenteDocumentos: true, somenteRecuperacaoLocal: true }));
    expect(local.guide.guideId).toBe(fresh.id);
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(await db.guide.findUnique({ where: { id: oldId } })).toEqual(cancelled);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(2);
    expect(await db.envioGuia.count({ where: { guideId: fresh.id } })).toBe(0);
  }, 20000);

  test('HTTP exclusion racing local custody stays terminal; uncertain delivery prevents exclusion', async () => {
    const portal = await company(); mockPost.mockResolvedValue(response().payload);
    const first = await capture(portal), oldId = first.guide.guideId;
    let arrived, release;
    const waiting = new Promise(resolve => { arrived = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const saved = await db.guide.findUnique({ where: { id: oldId } });
    const { custodiaDas, ...preparacao } = saved.extracted;
    await db.guide.update({ where: { id: oldId }, data: { status: 'PENDING', extracted: { ...preparacao, preparacaoCustodiaDas: true } } });
    mockLineGate = async () => { arrived(); await gate; };
    const reissue = capture(portal, { existingGuideId: oldId, somenteRecuperacaoLocal: true, acaoId: randomUUID() });
    await waiting;
    expect((await cancelGuide(portal, oldId)).status).toBe(200);
    release();
    await expect(reissue).rejects.toMatchObject({ code: 'GUIA_CANCELADA' });
    mockLineGate = null;
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect((await db.guide.findUnique({ where: { id: oldId } })).status).toBe('CANCELLED');
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
    const other = await company(), guide = await manual(other);
    await db.envioGuia.create({ data: { guideId: guide.id, canal: 'WHATSAPP', destino: '+5511999990000', status: 'indeterminado' } });
    expect((await cancelGuide(other, guide.id)).status).toBe(409);
    expect(await db.guide.findUnique({ where: { id: guide.id } })).toEqual(guide);
  }, 20000);

  test('HTTP accepted request replays its completed task without executing capture again; a new request reports the existing DAS', async () => {
    const portal = await company(); mockPost.mockResolvedValue(response().payload);
    custodyPdf.mockResolvedValue({ numpages: 1, text: `CNPJ: ${portal.cnpj}\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123` });
    const http = await httpFor(portal), key = randomUUID();
    const post = requestKey => http.post(`/firm/companies/${portal.id}/serpro/pgdasd/capture`)
      .set('Prefer', 'respond-async').set('Idempotency-Key', requestKey).send({ competencia, serviceId: 'GERARDAS12' });
    const first = await post(key);
    expect(first.status).toBe(202);
    const wait = async taskId => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const task = await db.manualTask.findUnique({ where: { id: taskId } });
        if (task.status !== 'running') return task;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Synthetic task did not finish');
    };
    expect((await wait(first.body.taskId)).status).toBe('done');
    const replay = await post(key);
    expect(replay.body.taskId).toBe(first.body.taskId);
    expect(mockPost).toHaveBeenCalledTimes(1);
    const next = await post(randomUUID()), refused = await wait(next.body.taskId);
    expect(refused.result).toMatchObject({ ok: false, error: 'GUIDE_DUPLICATE_OPERATION', reason: MENSAGEM_DAS_EXISTENTE });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
  }, 20000);

  test.each(['GERARDAS12', 'GERARDASCOBRANCA17'])('%s persists company, competence, bytes/hash and reuses after a new invocation', async serviceId => {
    const portal = await company(), other = await company(), r = response();
    mockPost.mockResolvedValue(r.payload);
    const first = await capture(portal, { serviceId });
    const guide = await db.guide.findUnique({ where: { id: first.guide.guideId } });
    expect(guide).toMatchObject({ portalClientId: portal.id, competencia, tipo: 'SIMPLES', source: 'SERPRO', status: 'PROCESSED', storageProvider: 'DATABASE', hash: hashPdf(r.bytes), serproService: serviceId, paymentStatus: 'OPEN' });
    expect(Number(guide.valor)).toBe(100); expect(Number(guide.valorOriginal)).toBe(100);
    expect(Buffer.from(guide.pdfBytes)).toEqual(r.bytes);
    expect(guide.sourceFileId).toContain(`:${portal.cnpj}:${competencia}:`);
    expect(mockPost).toHaveBeenCalledWith('/Emitir', expect.objectContaining({ contribuinte: { numero: portal.cnpj, tipo: 2 }, pedidoDados: expect.objectContaining({ idServico: serviceId, dados: JSON.stringify({ periodoApuracao: '202610' }) }) }));
    expect(await db.guide.count({ where: { portalClientId: other.id } })).toBe(0);
    const replay = await capture(portal, { serviceId });
    expect(replay).toMatchObject({ reutilizado: true, guide: { guideId: guide.id }, integration: { chamadaSerpro: false } });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
  });

  test('explicit reissue requires exclusion and preserves the active PDF, payment and delivery', async () => {
    const portal = await company(), r = response(); mockPost.mockResolvedValue(r.payload);
    const first = await capture(portal);
    const id = first.guide.guideId;
    const paidAt = new Date('2026-11-10T12:00:00Z');
    await db.guide.update({ where: { id }, data: { paymentStatus: 'PAID', paymentStatusSource: 'MANUAL', paymentConfirmedAt: paidAt, emailStatus: 'SENT', emailAttempts: 3, extracted: { comprovante: { fixture: true } } } });
    const changed = response(r.payload.numeroDocumento, 150); changed.bytes = Buffer.concat([changed.bytes, Buffer.from('new revision')]); changed.payload.pdf = changed.bytes.toString('base64'); mockPost.mockResolvedValue(changed.payload);
    const before = await db.guide.findUnique({ where: { id } });
    await expect(capture(portal, { existingGuideId: id, atualizar: true, emailStatusOverride: 'PRESERVE' }))
      .rejects.toMatchObject({ code: 'GUIDE_DUPLICATE_OPERATION', message: MENSAGEM_DAS_EXISTENTE });
    const after = await db.guide.findUnique({ where: { id } });
    expect(after).toEqual(before);
    expect(Number(after.valor)).toBe(100); expect(Number(after.valorOriginal)).toBe(100);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
  });

  test('pending rectification after exclusion blocks recovery of the old declaration before transport', async () => {
    const portal = await company(); mockPost.mockResolvedValue(response().payload);
    const first = await capture(portal);
    expect((await cancelGuide(portal, first.guide.guideId)).status).toBe(200);
    await db.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: {
      metadata: { dasRetificacao: { estado: 'PENDENTE', numeroDeclaracaoAnterior: '123' } },
    } });
    await expect(capture(portal, { acaoId: randomUUID() })).rejects.toMatchObject({ code: 'SN_RETIFICACAO_PENDENTE' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(1);
    expect((await db.guide.findUnique({ where: { id: first.guide.guideId } })).status).toBe('CANCELLED');
  }, 20000);

  test('rectification opened after the response is revalidated inside the write transaction', async () => {
    const portal = await company(); mockPost.mockResolvedValue(response().payload);
    let arrived, release;
    const waiting = new Promise(resolve => { arrived = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    mockLineGate = async () => { arrived(); await gate; };
    const recovery = capture(portal);
    await waiting;
    await db.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: {
      metadata: { dasRetificacao: { estado: 'PENDENTE', numeroDeclaracaoAnterior: '123' } },
    } });
    release();
    await expect(recovery).rejects.toMatchObject({ code: 'SN_RETIFICACAO_PENDENTE' });
    mockLineGate = null;
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(0);
  });

  test('accounting failure after document persistence leaves guide and circular, with explicit accounting error', async () => {
    const portal = await company(), r = response(); mockPost.mockResolvedValue(r.payload);
    await db.companyMonthlyCircular.update({where:{id:portal.fixtureCircular.id},data:{pgdasDeclaracaoFileId:'decl',dasTotal:100}});
    generateEntriesFromCircular.mockRejectedValue(Object.assign(new Error('synthetic accounting failure'), { code: 'SYNTHETIC_ACCOUNTING_FAILURE' }));
    const result = await capture(portal);
    expect(result.accounting).toMatchObject({ ok: false, error: 'SYNTHETIC_ACCOUNTING_FAILURE' });
    expect(await db.guide.findUnique({ where: { id: result.guide.guideId } })).toMatchObject({ hash: hashPdf(r.bytes), status: 'PROCESSED' });
    expect(Number((await db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: portal.id, competencia } } })).dasTotal)).toBe(100);
    const replay = await capture(portal);
    expect(replay.accounting).toEqual({ ok: true, generatedEntries: [] });
    expect(replay.reutilizado).toBe(true); // Legacy reuse does not retry or report the earlier accounting failure.
    expect(generateEntriesFromCircular).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  test('successful external response followed by a real unique-hash failure saves no document for the requested company', async () => {
    const owner = await company(), portal = await company(), r = response();
    await db.guide.create({ data: { portalClientId: owner.id, competencia, tipo: 'SIMPLES', status: 'PROCESSED', hash: hashPdf(r.bytes), pdfBytes: r.bytes } });
    mockPost.mockResolvedValue(r.payload);
    await expect(capture(portal)).rejects.toMatchObject({ code: 'P2002' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(0);
    expect(await db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: portal.id, competencia } } })).toEqual(portal.fixtureCircular);
    expect(generateEntriesFromCircular).not.toHaveBeenCalled();
    expect(await db.guide.count({ where: { portalClientId: owner.id } })).toBe(1);
  });

  test('same historical response races through independent local writers; replay reuses the winner', async () => {
    const portal=await company(),r=response();mockPost.mockResolvedValue(r.payload);
    const captured=await capture(portal),original=await db.guide.findUnique({where:{id:captured.guide.guideId}});
    expect((await cancelGuide(portal,original.id)).status).toBe(200);
    const tombstone=await db.guide.findUnique({where:{id:original.id}});
    const results=await raceHistoricalWriters(portal,[original,original]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    const error=results.find(x=>x.status==='rejected').reason;
    process.stderr.write('QA45_LOCAL_WRITER '+JSON.stringify({scenario:'same',code:error.code,meta:error.meta})+'\n');
    expect(['P2002','P2034']).toContain(error.code);
    const winner=await finishHistoricalWriter(portal,results.find(x=>x.status==='fulfilled').value);
    expect(winner.status).toBe('PROCESSED');
    expect(await db.guide.count({where:{portalClientId:portal.id,status:{not:'CANCELLED'}}})).toBe(1);
    expect(await db.guide.findUnique({where:{id:tombstone.id}})).toEqual(tombstone);
    const replay=await capture(portal,{acaoId:winner.extracted.acaoInclusaoDas});expect(replay.reutilizado).toBe(true);expect(replay.guide.guideId).toBe(winner.id);
    expect(mockPost).toHaveBeenCalledTimes(1); // Only the historical setup uses the provider boundary.
  },30000);

  test('different historical DAS12/DAS17 PDFs compete through independent local writers for one monthly slot', async () => {
    const portal=await company(),first=response(),second=response(),originals=[],tombstones=[];
    for(const [serviceId,responseValue] of [['GERARDAS12',first],['GERARDASCOBRANCA17',second]]){
      mockPost.mockResolvedValue(responseValue.payload);
      const captured=await capture(portal,{serviceId,acaoId:randomUUID()});
      originals.push(await db.guide.findUnique({where:{id:captured.guide.guideId}}));
      expect((await cancelGuide(portal,captured.guide.guideId)).status).toBe(200);
      tombstones.push(await db.guide.findUnique({where:{id:captured.guide.guideId}}));
    }
    expect(originals[0].extracted.operacaoDas.reservaId).not.toBe(originals[1].extracted.operacaoDas.reservaId);
    expect(originals[0].extracted.operacaoDas.payload.pedidoDados.idServico).toBe('GERARDAS12');
    expect(originals[1].extracted.operacaoDas.payload.pedidoDados.idServico).toBe('GERARDASCOBRANCA17');
    const results=await raceHistoricalWriters(portal,originals);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    const error=results.find(x=>x.status==='rejected').reason;
    process.stderr.write('QA45_LOCAL_WRITER '+JSON.stringify({scenario:'different',code:error.code,meta:error.meta})+'\n');
    expect(error.code).toBe('P2034');
    const winner=await finishHistoricalWriter(portal,results.find(x=>x.status==='fulfilled').value);
    expect(winner.status).toBe('PROCESSED');expect([hashPdf(first.bytes),hashPdf(second.bytes)]).toContain(winner.hash);
    expect(await db.guide.count({where:{portalClientId:portal.id,status:{not:'CANCELLED'}}})).toBe(1);
    for(const old of tombstones)expect(await db.guide.findUnique({where:{id:old.id}})).toEqual(old);
    const replay=await capture(portal,{acaoId:winner.extracted.acaoInclusaoDas});expect(replay.reutilizado).toBe(true);expect(replay.guide.guideId).toBe(winner.id);
    expect(mockPost).toHaveBeenCalledTimes(2); // Both real origins predate this local-only race.
  },30000);

  test('real reservation guard serializes independent connections and preserves uncertain result across reconnect', async () => {
    const portal = await company();
    const otherConnection = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    const payload = { contribuinte: { numero: portal.cnpj }, pedidoDados: { idSistema: 'PGDASD', idServico: 'GERARDAS12', dados: JSON.stringify({ periodoApuracao: '202610' }) } };
    try {
      const results = await Promise.allSettled([
        autorizarChamada({ payload, rota: '/Emitir' }, db),
        autorizarChamada({ payload, rota: '/Emitir' }, otherConnection),
      ]);
      expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
      expect(results.find(x => x.status === 'rejected').reason.code).toBe('SERPRO_CHAMADA_EM_ANDAMENTO');
      const authorization = results.find(x => x.status === 'fulfilled').value;
      expect(await db.serproChamada.count({ where: { portalClientId: portal.id, status: 'reservada' } })).toBe(1);
      await concluirChamada(authorization, { erroCodigo: 'SYNTHETIC_TIMEOUT' }, db);
      await otherConnection.$disconnect();
      await expect(autorizarChamada({ payload, rota: '/Emitir' }, otherConnection)).rejects.toMatchObject({ code: 'SERPRO_CHAMADA_EM_ANDAMENTO' });
      expect(await db.serproChamada.findUnique({ where: { id: authorization.id } })).toMatchObject({ status: 'incerta', erroCodigo: 'SYNTHETIC_TIMEOUT' });
      expect(mockPost).not.toHaveBeenCalled();
    } finally { await otherConnection.$disconnect(); }
  });
  test('missing declaration identity refuses before HTTP, custody or accounting', async () => {
    const portal = await company();
    const semIdentidade = await db.companyMonthlyCircular.update({ where: { id: portal.fixtureCircular.id }, data: { pgdasNumeroDeclaracao: null } });
    mockPost.mockResolvedValue(response().payload);
    await expect(capture(portal)).rejects.toMatchObject({ code: 'SN_DAS_CUSTODIA_PENDENTE' });
    expect(mockPost).not.toHaveBeenCalled();
    expect(generateEntriesFromCircular).not.toHaveBeenCalled();
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(0);
    expect(await db.companyMonthlyCircular.findUnique({ where: { id: semIdentidade.id } })).toEqual(semIdentidade);
  });
  test('timeout propagates without creating guide or circular', async () => {
    const portal = await company(); mockPost.mockRejectedValue(Object.assign(new Error('synthetic timeout'), { code: 'ETIMEDOUT' }));
    await expect(capture(portal)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(await db.guide.count({ where: { portalClientId: portal.id } })).toBe(0);
    expect(await db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: portal.id, competencia } } })).toEqual(portal.fixtureCircular);
    expect(generateEntriesFromCircular).not.toHaveBeenCalled();
  });
});

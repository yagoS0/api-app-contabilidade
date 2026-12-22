import { createHash } from 'node:crypto';
import { revisaoConferenciaDas } from '../../../modules/fiscal/publicPgdas.js';
import { contextoPedidoManualEnvio, pedidoManualEnvioAtual } from '../../../application/tasks/ManualTaskService.js';
import express from 'express';
import request from 'supertest';
import PDFDocument from 'pdfkit';
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: { companyFirmAccess: { findUnique: jest.fn() }, user:{findUnique:jest.fn()},guide:{findUnique:jest.fn(),findFirst:jest.fn()},contatoWhatsapp:{findMany:jest.fn()},envioGuia:{findFirst:jest.fn()},appSetting:{findUnique:jest.fn(),update:jest.fn()},$transaction:jest.fn() } }));
jest.mock('../../../application/operacoes/OperationsConsultas.js', () => ({ listarErrosConsultas: jest.fn(), listarEvidenciasOperacoes: jest.fn() }));
jest.mock('../../../application/operacoes/OperationsService.js', () => ({ validarCompetencia: jest.requireActual('../../../application/operacoes/OperationsService.js').validarCompetencia, lerOperacao: jest.fn(), salvarOperacao: jest.fn() }));
jest.mock('../../../application/operacoes/OperationsExecution.js', () => ({ executarOperacao: jest.fn() }));
jest.mock('../../../application/operacoes/OperationsManualInss.js', () => ({ lerInssManual: jest.fn(), listarInssManual: jest.fn(), salvarInssManual: jest.fn() }));
jest.mock('../../../application/operacoes/OperationsBatchService.js', () => ({ createOperationsBatchService: jest.fn() }));
jest.mock('../../../application/tasks/ManualTaskService.js', () => ({ ...jest.requireActual('../../../application/tasks/ManualTaskService.js'),backgroundRoute: (_, handler) => handler,respondWithTask:(_req,res,_spec,fn)=>fn(res,async()=>{}) }));
jest.mock('../../../workers/guideEmailWorker.js',()=>({runGuideEmailWorkerOnce:jest.fn(),runGuideEmailWorkerSelected:jest.fn()}));
jest.mock('../../../application/guides/GuideStorageService.js', () => ({ GuideStorageService: class { static create = jest.fn(); } }));
import { GuideStorageService } from '../../../application/guides/GuideStorageService.js';
import { prisma as accessDb } from '../../../infrastructure/db/prisma.js';
import { requireFirmCompanyAccess } from '../../../middlewares/requireFirmCompanyAccess.js';
import { executarOperacao } from '../../../application/operacoes/OperationsExecution.js';
import { createOperationsRouter } from '../operacoes.js';
import { createFirmPortalRouter } from '../index.js';
import { runGuideEmailWorkerSelected } from '../../../workers/guideEmailWorker.js';
import { createOperationsGuideEvidence } from '../../../application/operacoes/OperationsGuideEvidence.js';
import { lerOperacao } from '../../../application/operacoes/OperationsService.js';
import * as composicaoRbt12 from '../../../composition/composicaoRbt12.js';
import { listarEvidenciasOperacoes } from '../../../application/operacoes/OperationsConsultas.js';

let app, db, storage, user, records;
let fixture;
beforeAll(async () => {
  fixture = await new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ compress: false }), chunks = [];
    pdf.on('data', chunk => chunks.push(chunk)); pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.text('Documento sintetico. CNPJ Matriz: 12.345.678/0001-90 Número da Declaração: 123 Período de Apuração: 01/10/2026 a 31/10/2026'); pdf.end();
  });
});
const versionId = 'a'.repeat(64);
const selection = { companyId: 'a', competencia: '2026-10', releaseId: 'r', versionId, tipo: 'extrato' };
const base = '/companies/a/operacoes/2026-10/transmission-documents';

test('GET evidências solicita preparação consultiva e preserva pendência individual sem dispensar ACL', async () => {
  const wrapper = jest.spyOn(composicaoRbt12, 'comDocumentosAutomaticosRbt12');
  try {
    user.role = 'user';
    accessDb.companyFirmAccess.findMany = jest.fn(async () => [{ companyId: 'a' }, { companyId: 'b' }]);
    db.apuracaoFs12Revisao = { findFirst: jest.fn(async () => null) };
    db.apuracaoSnapshot.findMany = jest.fn(async () => []);
    const items = [{ companyId: 'a', impedimentos: ['FS12_FONTES_ALTERADAS'] }, { companyId: 'b', impedimentos: [] }];
    listarEvidenciasOperacoes.mockResolvedValue({ items });
    const out = await request(app).get('/operacoes/evidencias?competencia=2026-11');
    expect(out.status).toBe(200); expect(out.body.items).toEqual(items);
    expect(wrapper).toHaveBeenCalledWith(db, ['a', 'b'], '2026-11', expect.any(Function), { autorId: user.id, consulta: true });
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead', timeout: 20000 });
    expect(executarOperacao).not.toHaveBeenCalled();
    listarEvidenciasOperacoes.mockRejectedValueOnce(Object.assign(new Error('Acesso negado'), { status: 403 }));
    expect((await request(app).get('/operacoes/evidencias?competencia=2026-11')).status).toBe(403);
  } finally { wrapper.mockRestore(); }
});

function currentDocumentApp() {
  accessDb.portalClient = { findUnique: jest.fn(async () => ({ id: 'a', cnpj: '12345678000190' })) };
  accessDb.companyMonthlyCircular = { findUnique: jest.fn(async () => ({
    portalClientId: 'a', competencia: '2026-10', pgdasNumeroDeclaracao: '123',
    pgdasDeclaracaoFileId: 'serpro/pgdas/a/2026-10/PGDAS_DECLARACAO-extract.pdf',
  })) };
  const router = express();
  const ensureAuthorized = async req => { req.auth = { user: { id: 'u', role: 'contador', accountType: 'FIRM' } }; return true; };
  router.locals.ensureAuthorized = ensureAuthorized;
  router.use(createFirmPortalRouter({ ensureAuthorized, log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
  return router;
}

test.each([[6 * 1024 * 1024, 200], [8 * 1024 * 1024 + 1, 409]])('current PGDAS HTTP download preserves 8 MiB limit (%i bytes)', async (size, status) => {
  const router = currentDocumentApp();
  const bytes = Buffer.concat([fixture, Buffer.alloc(size - fixture.length, 32)]);
  storage.downloadBuffer.mockResolvedValue(bytes);
  const response = await request(router).get('/companies/a/pgdas/2026-10/pdf');
  expect(response.status).toBe(status);
  if (status === 200) {
    expect(Buffer.from(response.body).equals(bytes)).toBe(true);
    expect(response.headers['cache-control']).toBe('private, no-store');
  } else expect(response.body.error).toBe('PDF_MUITO_GRANDE');
  expect(storage.downloadBuffer).toHaveBeenCalledTimes(1);
  expect(executarOperacao).not.toHaveBeenCalled();
});

test('current PGDAS HTTP download retains company ACL and PDF identity', async () => {
  const router = currentDocumentApp();
  accessDb.companyFirmAccess.findUnique.mockResolvedValue(null);
  expect((await request(router).get('/companies/a/pgdas/2026-10/pdf')).status).toBe(403);
  expect(storage.downloadBuffer).not.toHaveBeenCalled();
  expect(accessDb.companyMonthlyCircular.findUnique).not.toHaveBeenCalled();
  accessDb.companyFirmAccess.findUnique.mockResolvedValue({ role: 'ACCOUNTANT', status: 'ACTIVE' });
  accessDb.portalClient.findUnique.mockResolvedValue({ id: 'a', cnpj: '98765432000190' });
  const response = await request(router).get('/companies/a/pgdas/2026-10/pdf');
  expect(response.status).toBe(409);
  expect(response.body.error).toBe('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
  expect(executarOperacao).not.toHaveBeenCalled();
});

beforeEach(() => {
  jest.clearAllMocks(); user = { id: 'u', role: 'contador' };
  accessDb.companyFirmAccess.findUnique.mockResolvedValue({ role: 'ACCOUNTANT', status: 'ACTIVE' });
  const version = { id: versionId, companyId: 'a', competencia: '2026-10', numeroDeclaracao: '123', declaracaoFileId: 'serpro/pgdas/a/2026-10/PGDAS_DECLARACAO-extract.pdf', reciboFileId: null, receitaBruta: 12, dasTotal: 1 };
  records = [{ key: `pgdas_historico:a:2026-10:${versionId}`, value: version }, { key: 'operations_execution:a:2026-10:r', value: { companyId: 'a', competencia: '2026-10', status: 'DONE', evolucaoDocumental: { releaseId: 'r', calculoId: 'calc', proofHash: 'b'.repeat(64), documento: { portalClientId: 'a', competencia: '2026-10', numeroDeclaracao: '123', declaracaoFileId: 'serpro/pgdas/a/2026-10/PGDAS_DECLARACAO-extract.pdf', reciboFileId: null } } } }];
  db = { appSetting: { findMany: jest.fn(async ({ where }) => records.filter(r => r.key.startsWith(where.key.startsWith))), findUnique: jest.fn(async ({ where }) => records.find(r => r.key === where.key)) } };
  db.portalClient = { findUnique: jest.fn(async ({ where }) => ({ id: where.id, cnpj: '12345678000190' })) };
  db.companyMonthlyCircular = {findUnique: jest.fn(async()=>null)};
  db.apuracaoSnapshot = {findUnique: jest.fn(async()=>null)};
  db.$transaction = jest.fn(async fn=>fn(db));
  storage = { downloadBuffer: jest.fn(async () => fixture) };
  GuideStorageService.create.mockReturnValue(storage);
  app = express(); app.use(express.json()); app.use((req, res, next) => { req.auth = { user }; next(); });
  app.use(createOperationsRouter({ prisma: db, requireFirmCompanyAccess, transmissionStorage: () => storage }));
});
test.each(['STAFF', 'ACCOUNTANT', 'FIRM_ADMIN'])('active %s can read linked evidence and stored attachment without fiscal execution', async role => {
  accessDb.companyFirmAccess.findUnique.mockResolvedValue({ role, status: 'ACTIVE' });
  const dto = await request(app).get(base);
  expect(dto.status).toBe(200); expect(dto.body.items).toHaveLength(1);
  expect(JSON.stringify(dto.body)).not.toContain('private/');
  expect(JSON.stringify(dto.body)).not.toContain('serpro/pgdas/');
  const pdf = await request(app).get(`${base}/r/${versionId}/extrato`);
  expect(pdf.status).toBe(200); expect(pdf.headers['content-disposition']).toMatch(/^attachment;/);
  expect(pdf.headers['cache-control']).toContain('no-store');
  expect(executarOperacao).not.toHaveBeenCalled();
});
test.each([null, { role: 'ACCOUNTANT', status: 'INACTIVE' }])('denied company reads neither documents nor storage', async link => {
  accessDb.companyFirmAccess.findUnique.mockResolvedValue(link);
  expect((await request(app).get(base)).status).toBe(403);
  expect((await request(app).get(`${base}/r/${versionId}/extrato`)).status).toBe(403);
  expect(db.appSetting.findMany).not.toHaveBeenCalled(); expect(storage.downloadBuffer).not.toHaveBeenCalled();
});
test('anonymous ZIP and GET do not reach data', async () => {
  user = null;
  expect((await request(app).get(base)).status).toBe(401);
  expect((await request(app).post('/operacoes/transmission-documents/zip').send({ items: [selection] })).status).toBe(401);
  expect(db.appSetting.findMany).not.toHaveBeenCalled(); expect(storage.downloadBuffer).not.toHaveBeenCalled();
});
test('ZIP rechecks the same ACL for each identity and returns no denied PDF', async () => {
  accessDb.companyFirmAccess.findUnique.mockImplementation(async ({ where }) => where.companyId_userId.companyId === 'a' ? { role: 'STAFF', status: 'ACTIVE' } : null);
  const response = await request(app).post('/operacoes/transmission-documents/zip').send({ items: [selection, { ...selection, companyId: 'denied' }] });
  expect(response.status).toBe(200); expect(response.headers['content-type']).toContain('application/zip');
  expect(storage.downloadBuffer).toHaveBeenCalledTimes(1);
  expect(GuideStorageService.create).not.toHaveBeenCalled();
  expect(accessDb.companyFirmAccess.findUnique.mock.calls.map(([args]) => args.where.companyId_userId.companyId)).toEqual(['a', 'a', 'denied', 'a']);
  expect(executarOperacao).not.toHaveBeenCalled();
});

test('ZIP refuses held PDF bytes when access is revoked while preparing later identities', async () => {
  let revoked = false;
  accessDb.companyFirmAccess.findUnique.mockImplementation(async ({ where }) => {
    if (where.companyId_userId.companyId === 'denied') { revoked = true; return null; }
    return revoked ? null : { role: 'STAFF', status: 'ACTIVE' };
  });
  const response = await request(app).post('/operacoes/transmission-documents/zip').send({ items: [selection, { ...selection, companyId: 'denied' }] });
  expect(response.status).toBe(403);
  expect(response.headers['content-type']).toContain('application/json');
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).toEqual({ ok: false, message: 'Seu acesso à empresa mudou.' });
  expect(response.text).not.toContain('%PDF');
  expect(storage.downloadBuffer).toHaveBeenCalledTimes(1);
  expect(accessDb.companyFirmAccess.findUnique.mock.calls.map(([args]) => args.where.companyId_userId.companyId)).toEqual(['a', 'a', 'denied', 'a']);
  expect(GuideStorageService.create).not.toHaveBeenCalled();
  expect(executarOperacao).not.toHaveBeenCalled();
});
test('changed version, wrong period and corrupt storage do not return a PDF', async () => {
  expect((await request(app).get(`${base}/r/${'c'.repeat(64)}/extrato`)).status).toBe(404);
  expect((await request(app).get(base.replace('2026-10', '2026-13'))).status).toBe(422);
  expect(storage.downloadBuffer).not.toHaveBeenCalled();
  storage.downloadBuffer.mockResolvedValue(Buffer.from('corrupt'));
  expect((await request(app).get(`${base}/r/${versionId}/extrato`)).status).toBe(422);
});

test('evidence GET rechecks persisted user and does not issue a preview or send',async()=>{
 db.user={findUnique:jest.fn(async()=>({id:'u',status:'disabled',accountType:'FIRM',role:'contador'}))};
 const response=await request(app).get('/companies/a/operacoes/2026-10/guide-evidence');
 expect(response.status).toBe(403);expect(runGuideEmailWorkerSelected).not.toHaveBeenCalled();
});

test('send-task binds the token to actual selection and propagates its server guard to selected email',async()=>{
 const g={id:'g',portalClientId:'a',competencia:'2026-10',tipo:'SIMPLES',source:'LOCAL',status:'PROCESSED',paymentStatus:'OPEN',valor:100,hash:createHash('sha256').update(fixture).digest('hex'),pdfBytes:fixture,updatedAt:new Date('2026-12-16'),vencimento:new Date('2026-11-20')};
 g.extracted={conferenciaManualDas:{autorId:'u',conferidaEm:'2026-12-16T00:00:00Z',numeroDeclaracao:'123',revisao:revisaoConferenciaDas(g)}};
 accessDb.guide.findMany=jest.fn(async()=>[g]);
 accessDb.apuracaoSnapshot={findUnique:jest.fn(async()=>null)};
 accessDb.companyMonthlyCircular={findUnique:jest.fn(async()=>({portalClientId:'a',competencia:'2026-10',pgdasNumeroDeclaracao:'123',updatedAt:new Date('2026-12-16')}))};
 accessDb.portalClient={findUnique:jest.fn(async()=>({id:'a',cnpj:'12345678000190'}))};
 accessDb.$queryRaw=jest.fn(async(sql,key)=>{if(!sql.join('').includes('INSERT INTO "AppSetting"')||!key?.startsWith('fs12_coord_v1:'))throw Error('SQL não suportado pela fixture');return [{value:{v:1,revision:1}}];});
 const values=new Map();
 accessDb.user.findUnique.mockResolvedValue({id:'u',status:'active',role:'contador',accountType:'FIRM'});
 accessDb.guide.findUnique.mockResolvedValue(g);accessDb.guide.findFirst.mockResolvedValue(g);
 accessDb.contatoWhatsapp.findMany.mockResolvedValue([{id:'contact',email:'synthetic@example.test',ativo:true}]);
 accessDb.envioGuia.findFirst.mockResolvedValue(null);
 accessDb.appSetting.findMany=jest.fn(async({where})=>[...values]
  .filter(([key,value])=>key.startsWith(where.key.startsWith)&&(where.AND||[]).every(condition=>condition.value.path.reduce((current,part)=>current?.[part],value)===condition.value.equals))
  .map(([key,value])=>({key,value:structuredClone(value)})));
 accessDb.appSetting.create=jest.fn(async({data})=>{values.set(data.key,structuredClone(data.value));return data;});
 accessDb.appSetting.findUnique.mockImplementation(async({where})=>values.has(where.key)?{value:structuredClone(values.get(where.key))}:null);
 accessDb.appSetting.update.mockImplementation(async({where,data})=>{values.set(where.key,structuredClone(data.value));return data;});
 accessDb.$transaction.mockImplementation(fn=>fn(accessDb));
 const input={userId:'u',companyId:'a',competencia:'2026-10',items:[{guideId:'g',reenviarConfirmado:true}],whatsappRequested:false};
 const preview=await createOperationsGuideEvidence({db:accessDb}).preview(input);
 expect(preview.refused).toEqual([]);expect(preview.items).toHaveLength(1);expect(preview.token).toEqual(expect.any(String));
 const router=express();router.use(express.json());const ensureAuthorized=async req=>{req.auth={user:{id:'u',role:'contador',accountType:'FIRM'}};return true;};router.locals.ensureAuthorized=ensureAuthorized;
 router.use(createFirmPortalRouter({ensureAuthorized,log:{info:jest.fn(),warn:jest.fn(),error:jest.fn()}}));
 const body={items:input.items,whatsappRequested:false,competencia:'2026-09',operationsPreviewToken:preview.token};
 expect((await request(router).post('/companies/a/guides/send-task').send(body)).status).toBe(409);expect(runGuideEmailWorkerSelected).not.toHaveBeenCalled();
 runGuideEmailWorkerSelected.mockImplementation(async({operationsGuard})=>{expect(operationsGuard).toBeDefined();await operationsGuard.beforeDispatch({guide:g,canal:'EMAIL',destino:'synthetic@example.test',pdfBytes:g.pdfBytes});return {results:[{status:'SENT'}]};});
 const response=await request(router).post('/companies/a/guides/send-task').send({...body,competencia:'2026-10'});
 expect(response.status).toBe(200);expect(response.body.resultados[0].email.sent).toBe(true);expect(runGuideEmailWorkerSelected).toHaveBeenCalledTimes(1);
 expect((await request(router).post('/companies/a/guides/send-task').send({...body,competencia:'2026-10'})).status).toBe(409);expect(runGuideEmailWorkerSelected).toHaveBeenCalledTimes(1);
});

test('historical GET and ZIP without execution use saved documents and retain tenant ACL', async()=>{
 records=records.filter(r=>r.key.startsWith('pgdas_historico:'));
 const dto=await request(app).get(base);
 expect(dto.status).toBe(200);expect(dto.body.items).toEqual([]);
 expect(dto.body.historicalItems).toEqual([expect.objectContaining({origem:'HISTORICO',versionId})]);
 const path=`/companies/a/operacoes/2026-10/transmission-history/${versionId}/extrato`;
 expect((await request(app).get(path)).status).toBe(200);
 expect((await request(app).post('/operacoes/transmission-documents/zip').send({items:[{companyId:'a',competencia:'2026-10',origem:'HISTORICO',versionId,tipo:'extrato'}]})).status).toBe(200);
 expect((await request(app).get(path.replace('2026-10','2026-09'))).status).toBe(404);
 accessDb.companyFirmAccess.findUnique.mockResolvedValue(null);
 storage.downloadBuffer.mockClear();
 expect((await request(app).get(path)).status).toBe(403);
 expect(storage.downloadBuffer).not.toHaveBeenCalled();expect(executarOperacao).not.toHaveBeenCalled();
});

test('legacy circular document remains consultable without writing a historical version',async()=>{
 records=[];
 db.companyMonthlyCircular.findUnique.mockResolvedValue({pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'serpro/pgdas/a/2026-10/PGDAS_DECLARACAO-legacy.pdf',receitaBruta:0,dasTotal:0});
 const dto=await request(app).get(base);
 expect(dto.status).toBe(200);expect(dto.body.items).toEqual([]);
 expect(dto.body.historicalItems[0]).toMatchObject({legado:true,origem:'HISTORICO',receitaBruta:0});
 const id=dto.body.historicalItems[0].versionId;
 expect((await request(app).get(`/companies/a/operacoes/2026-10/transmission-history/${id}/extrato`)).status).toBe(200);
 expect(db.companyMonthlyCircular.findUnique).toHaveBeenCalledWith({where:{portalClientId_competencia:{portalClientId:'a',competencia:'2026-10'}}});
 expect(executarOperacao).not.toHaveBeenCalled();
});

test('period regime read uses mapped Company history, rejects absent permission and does not infer cadastro',async()=>{
 db.portalClient={findUnique:jest.fn(async()=>({companyId:'legacy-a'}))};
 db.regimeHistorico={findMany:jest.fn(async()=>[{regime:'SIMPLES',vigenciaInicio:'2020-01-01'}])};
 db.company={findUnique:jest.fn(async()=>({id:'legacy-a',regimeTributario:'LUCRO_PRESUMIDO'}))};
 db.cadastroFiscal={findUnique:jest.fn(async()=>null)};
 const path='/companies/a/operacoes/2026-10/regime';
 expect((await request(app).get(path)).body).toMatchObject({ok:true,companyId:'a',competencia:'2026-10',regime:'SIMPLES'});
 expect(db.regimeHistorico.findMany).toHaveBeenCalledWith({where:{companyId:'legacy-a'},orderBy:{vigenciaInicio:'asc'}});
 db.regimeHistorico.findMany.mockResolvedValue([]);
 expect((await request(app).get(path)).body.regime).toBeNull();
 accessDb.companyFirmAccess.findUnique.mockResolvedValue(null);db.portalClient.findUnique.mockClear();
 expect((await request(app).get(path)).status).toBe(403);expect(db.portalClient.findUnique).not.toHaveBeenCalled();
 expect(executarOperacao).not.toHaveBeenCalled();
});

test.each([
 ['historical Simples despite current Presumido', '2026-10', [{ companyId: 'legacy-a', regime: 'SIMPLES', vigenciaInicio: '2020-01-01', vigenciaFim: '2026-10-31' }, { companyId: 'legacy-a', regime: 'LUCRO_REAL', vigenciaInicio: '2026-11-01' }], 'SIMPLES'],
 ['following period is Real despite current Presumido', '2026-11', [{ companyId: 'legacy-a', regime: 'SIMPLES', vigenciaInicio: '2020-01-01', vigenciaFim: '2026-10-31' }, { companyId: 'legacy-a', regime: 'LUCRO_REAL', vigenciaInicio: '2026-11-01' }], 'REAL'],
 ['missing period evidence does not borrow cadastro', '2026-10', [], null],
])('individual HTTP regime agrees with real Operations projection: %s', async (_name, competencia, history, expected) => {
 const portal = { id: 'a', companyId: 'legacy-a' };
 const company = { id: 'legacy-a', regimeTributario: 'LUCRO_PRESUMIDO' };
 const cadastro = { portalClientId: 'a', regime: 'LUCRO_PRESUMIDO' };
 const table = row => ({ findUnique: jest.fn(async () => row), findMany: jest.fn(async () => row ? [row] : []) });
 db.portalClient = table(portal); db.company = table(company); db.cadastroFiscal = table(cadastro);
 db.regimeHistorico = { findMany: jest.fn(async () => history) };
 for (const name of ['portalInvoice', 'rbtExtratoCache', 'accountingEntry', 'apuracaoSnapshot', 'pendenciaPosFechamento', 'appSetting', 'companyMonthlyCircular']) db[name] = table(null);
 // The operation state is orthogonal to regime resolution. Keep commands/providers
 // mocked, but exercise the actual batch projection and actual individual reader.
 lerOperacao.mockResolvedValue({ companyId: 'a', competencia, fingerprint: 'synthetic', status: 'PENDING' });
 const { listarEvidenciasOperacoes: project } = jest.requireActual('../../../application/operacoes/OperationsConsultas.js');
 const operations = await project(db, ['a'], competencia, { autorId: 'u' });
 const individual = await request(app).get(`/companies/a/operacoes/${competencia}/regime`);
 expect(individual.status).toBe(200);
 expect(operations.items).toHaveLength(1);
 expect(operations.items[0]).toMatchObject({ companyId: 'a', competencia, regime: expected });
 expect(individual.body).toMatchObject({ ok: true, companyId: 'a', competencia, regime: operations.items[0].regime });
 expect(db.regimeHistorico.findMany).toHaveBeenCalledWith({ where: { companyId: { in: ['legacy-a'] } } });
 expect(db.regimeHistorico.findMany).toHaveBeenCalledWith({ where: { companyId: 'legacy-a' }, orderBy: { vigenciaInicio: 'asc' } });
 expect(executarOperacao).not.toHaveBeenCalled();
 expect(storage.downloadBuffer).not.toHaveBeenCalled();
});

 test('falha DB na captura do pedido retorna500 sem despacho e não vaza contexto para nova solicitação',async()=>{
 let rejeitadoId,aceitoId;const executar=jest.fn((_req,res)=>{aceitoId=pedidoManualEnvioAtual().id;return res.json({ok:true});});
 accessDb.guide.findMany=jest.fn().mockImplementationOnce(async()=>{rejeitadoId=pedidoManualEnvioAtual().id;throw Error('DB sintético indisponível');}).mockResolvedValue([]);
 const api=express();api.use((req,_res,next)=>{req.auth={user:{id:'u'}};next();});
 api.post('/companies/:companyId/send',contextoPedidoManualEnvio,executar);
 api.use((err,_req,res,_next)=>res.status(500).json({ok:false,error:'DB_UNAVAILABLE'}));
 const first=await request(api).post('/companies/a/send');expect(first.status).toBe(500);expect(executar).not.toHaveBeenCalled();expect(runGuideEmailWorkerSelected).not.toHaveBeenCalled();expect(accessDb.$transaction).not.toHaveBeenCalled();expect(pedidoManualEnvioAtual()).toBeUndefined();
 const second=await request(api).post('/companies/a/send');expect(second.status).toBe(200);expect(executar).toHaveBeenCalledTimes(1);expect(aceitoId).not.toBe(rejeitadoId);expect(pedidoManualEnvioAtual()).toBeUndefined();
 });

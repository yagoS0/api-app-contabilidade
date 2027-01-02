import request from 'supertest';
import express from 'express';
import { createClientPortalRouter } from '../../../routes/client/index.js';
import { createFirmPortalRouter } from '../../../routes/firm/index.js';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import { prisma as db } from '../../../infrastructure/db/prisma.js';
import { assertDisposablePostgres } from '../../../test-support/disposablePostgresGuard.js';
// Pré-requisito de cadastro sintético. Persistência e autorização usam o banco real.
jest.mock('../../../application/accounting/globalChartStatus.js', () => ({getGlobalChartStatus:async()=>({isConfigured:true})}));
// O worker lê o PDF real,
// revalida a empresa e persiste reservas e desfechos no banco descartável.
jest.mock('../../../infrastructure/mail/EmailService.js', () => ({
  EmailService: jest.fn().mockImplementation(() => ({ send: payload => mockEmail(payload) })),
}));
jest.mock('../../../application/guides/GuideLockService.js', () => ({
  tryAcquireGuideLock: async () => true, releaseGuideLock: async () => {},
}));

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
async function checkDatabase() {
  const raw = process.env.DATABASE_URL;
  const url = new URL(raw);
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '55490'
      || url.pathname !== '/altan_piloto_governance_test' || url.search || url.hash) {
    throw new Error('PostgreSQL descartável do piloto obrigatório');
  }
  const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username,
    host(inet_server_addr()) AS address, inet_server_port() AS port,
    current_setting('server_version_num') AS "versionNumber"`;
  assertDisposablePostgres({ raw, actual });
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let mockBeforeDispatch;
const mockTransport = jest.fn();
const mockEmail = async payload => {
  const bytes = await readFile(payload.attachments[0].path);
  await mockBeforeDispatch?.();
  await payload.beforeDispatch();
  await mockTransport(payload.to, hash(bytes));
  return { id: randomUUID(), accepted: [payload.to] };
};

const pdf = text => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ compress: false });
  const buffers = [];
  doc.on('data', part => buffers.push(part));
  doc.on('error', reject);
  doc.on('end', () => resolve(Buffer.concat(buffers)));
  doc.text(text);
  doc.end();
});

const competencia = '2026-10';
const anterior = new Date('2026-11-01T10:00:00Z');
  async function guide(portal, text = 'CNPJ ' + portal.cnpj + ' Período de Apuração 10/2026') {
    const bytes = await pdf(text);
    const data = {
      id: randomUUID(), portalClientId: portal.id, competencia, cnpj: portal.cnpj, tipo: 'INSS',
      status: 'PROCESSED', source: 'SERPRO', paymentStatus: 'OPEN', valor: 100, hash: hash(bytes),
      pdfBytes: bytes, vencimento: new Date('2026-11-20'), emailAttempts: 1, emailSentAt: anterior, emailStatus: 'SENT',
    };
    guides.push(data.id);
    return db.guide.create({ data });
  }
import { criarEmpresaFiscalDas } from '../../../test-support/dasFiscalFixture.js';
import { contextoSn } from '../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js';

const probe={};
const one=(obj)=>({id:obj.id});
const link=(user,p)=>({companyId:p.id,userId:user.id});
const setLink=(u,p,data)=>db.companyFirmAccess.update({where:{companyId_userId:link(u,p)},data});
const sn=(u,p)=>db.$transaction(tx=>contextoSn(tx,{autorId:u.id,portalClientId:p.id,competencia}),{isolationLevel:'Serializable'});
function client(user) {
  const app = express();
  app.use(express.json());
  const ensureAuthorized = async (req,res) => {
    const atual = await db.user.findUnique({where:one(user)});
    if (atual?.status !== 'active') { res.status(403).json({error:'user_not_active'}); return false; }
    req.auth={user:atual};return true;
  };
  app.locals.ensureAuthorized=ensureAuthorized;
  app.use('/firm',createFirmPortalRouter({ensureAuthorized,log:console}));
  app.use('/client',createClientPortalRouter({ensureAuthorized,log:console}));
  return request(app);
}
const route=p=>'/firm/companies/'+p.id+'/guides';
const send=(u,gs)=>gs.length>1?client(u).post('/firm/guides/emails/send-selected').send({guideIds:gs.map(g=>g.id)}):client(u).post('/firm/guides/'+gs[0].id+'/resend-email').send({});
async function doc(u,p,g,status){
  for(const suffix of ['file','download']){
    const res=await client(u).get(route(p)+'/'+g.id+'/'+suffix);
    expect(res.status).toBe(status);
    if(status===200) expect(hash(suffix==='file'?res.body:Buffer.from(res.body.contentBase64,'base64'))).toEqual(g.hash);
    else {expect(res.text).not.toContain(g.cnpj);expect(res.text).not.toContain(g.id);}
  }
}
let A,B,a,b,g,h,staff,admin;
const guides=[];
const current=g=>db.guide.findUnique({where:one(g)});
const versao=async g=>{const {updatedAt,hash}=await current(g);return {updatedAt,hash};};
async function actor(role){
  return db.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',role,status:'active',accountType:'FIRM'}});
}
suite('Acesso empresarial em escritório único', () => {
beforeEach(()=>{mockTransport.mockClear();mockPagto.mockClear();mockBeforeDispatch=null});
beforeAll(async()=>{
  await checkDatabase();
  A=await criarEmpresaFiscalDas(db); B=await criarEmpresaFiscalDas(db);
  a=await db.user.findUnique({where:{id:A.fixtureActor}});
  b=await db.user.findUnique({where:{id:B.fixtureActor}});
  staff=await actor('assistente');admin=await actor('admin');
  await db.companyFirmAccess.create({data:{...link(staff,A),role:'STAFF',status:'ACTIVE'}});
  for (const p of [A,B]) await db.contatoWhatsapp.create({data:{portalClientId:p.id,nome:'QA78',email:p.id+'@example.test',ativo:true}});
  g=await guide(A);h=await guide(B);
  Object.assign(probe,{portals:[A.id,B.id],companies:[A.companyId,B.companyId],users:[a.id,b.id,staff.id,admin.id],guides});
},20000);
afterAll(async()=>{await db.$disconnect()});
test('SN org A/B distintas, carteiras e usuários próprios, acesso cruzado negado nas duas direções',async()=>{
  const l=await sn(a,A),r=await sn(b,B);
  probe.org=[l.orgId,r.orgId]; probe.carteira=[l.carteiraId,r.carteiraId];
  for(const ids of Object.values(probe)) {expect(ids.every(Boolean)).toBe(true);expect(new Set(ids).size).toBe(ids.length)}
  await expect(sn(a,B)).rejects.toThrow(/SN_CONTEXTO_AUSENTE_OU_AMBIGUO/);
  await expect(sn(b,A)).rejects.toThrow(/SN_CONTEXTO_AUSENTE_OU_AMBIGUO/);
});
test('Mestre e contador veem A e B, assistente vê somente A',async()=>{
  for (const u of [staff,a,admin]) {
    const res=await client(u).get('/firm/companies?competencia='+competencia).expect(200);
    expect(res.text).toContain(A.id);
    expect(res.text.includes(B.id)).toBe(u!==staff);
    expect(res.text.includes(B.cnpj)).toBe(u!==staff);
  }
},30000);
test('atribuição administrativa legada não anuncia mestre ao assistente', async()=>{
  const where=link(staff,A);
  await db.companyFirmAccess.updateMany({where,data:{role:'FIRM_ADMIN'}});
  try {
    const res=await client(staff).get('/firm/companies?competencia='+competencia).expect(200);
    expect(res.text).toContain('"myRole":"ACCOUNTANT"');
    expect(res.text).not.toContain(B.id);
  } finally {
    await db.companyFirmAccess.updateMany({where,data:{role:'STAFF'}});
  }
});
test('Guias por id, lista, arquivo e download respeitam empresa e atribuição',async()=>{
  for (const [u,P,G,Q,H] of [[a,A,g,B,h],[b,B,h,A,g],[staff,A,g,B,h],[admin,A,g,B,h]]) {
    const list=await client(u).get(route(P)+'?competencia='+competencia).expect(200);
    expect(list.text).toContain(G.id);expect(list.text).not.toContain(H.id);
    await client(u).get(route(Q)).expect(u===staff?403:200);
    await doc(u,P,G,200);await doc(u,Q,H,u===staff?403:200);await doc(u,P,H,404);
  }
},30000);
test('Sem atribuição em B o assistente não altera nem envia a guia',async()=>{
  await client(staff).post('/firm/guides/'+h.id+'/confirm-payment').send({role:'admin'}).expect(403);
  await send(staff,[h]).expect(403);
  expect(mockTransport).not.toHaveBeenCalled();
  expect(await current(h)).toEqual(h);expect(await current(g)).toEqual(g);
});
test('Mestre atribui e revoga uma empresa sem remover o acesso à outra nem conceder mandato SN',async()=>{
  const url='/firm/companies/'+B.id+'/access';
  const assignment={userId:staff.id,role:'STAFF'};
  for (const u of [a,staff]) {
    await client(u).post(url).send({...assignment,role:'FIRM_ADMIN',actorUserId:admin.id}).expect(403);
    expect(await db.companyFirmAccess.findUnique({where:{companyId_userId:link(staff,B)}})).toBeNull();
  }
  await client(admin).post(url).send(assignment).expect(201);
  await doc(staff,B,h,200);await send(staff,[h]).expect(403);
  await expect(sn(staff,B)).rejects.toThrow(/SN_CONTEXTO_AUSENTE_OU_AMBIGUO/);
  await client(a).delete(url+'/'+staff.id).expect(403);
  await client(admin).delete(url+'/'+staff.id).expect(200);
  expect(await db.companyFirmAccess.findUnique({where:{companyId_userId:link(staff,B)}})).toMatchObject({status:'REMOVED'});
  await doc(staff,B,h,403);await client(staff).get(route(B)).expect(403);
  await send(staff,[h]).expect(403);await doc(staff,A,g,200);
  expect(mockTransport).not.toHaveBeenCalled();expect(await current(h)).toEqual(h);
},20000);
test('Contador inativado após reserva não transporta nem altera a guia',async()=>{
  mockBeforeDispatch=jest.fn(()=>db.user.update({where:one(a),data:{status:'inactive'}}));
  try {
    await send(a,[g]).expect(403);
    expect(mockBeforeDispatch).toHaveBeenCalledTimes(1);
    expect(mockTransport).not.toHaveBeenCalled();
    await doc(a,A,g,403);await expect(sn(a,A)).rejects.toThrow(/SN_CONTEXTO_AUSENTE_OU_AMBIGUO/);
    await send(a,[g]).expect(403);expect(await current(g)).toEqual(g);
  } finally {
    await db.user.update({where:one(a),data:{status:'active'}});
    mockBeforeDispatch=null;
  }
});
test('Mestre sem atribuições acessa as guias e reenvia o PDF do destinatário escolhido',async()=>{
  expect(await db.companyFirmAccess.count({where:{userId:admin.id}})).toBe(0);
  await doc(admin,A,g,200);await doc(admin,B,h,200);
  await expect(sn(admin,B)).rejects.toThrow(/SN_CONTEXTO_AUSENTE_OU_AMBIGUO/);
  await send(admin,[h]).expect(200);
  expect(mockTransport.mock.calls).toEqual([[B.id+'@example.test',h.hash]]);
  expect((await current(h)).emailAttempts).toBe(2);
});
test('Cadastro por contador inclui a nova empresa na carteira do mestre e preserva o contexto do cliente',async()=>{
  let cnpj=BigInt('0x'+randomUUID().slice(0,8)).toString().slice(-8).padStart(8,'0')+'0001';
  for (const weights of ['543298765432','6543298765432']) {
    const resto=[...cnpj].reduce((sum,d,i)=>sum+Number(d)*Number(weights[i]),0)%11;
    cnpj+=resto<2?'0':String(11-resto);
  }
  const body={ownerEmail:randomUUID()+'@example.test',ownerName:'Cliente sintético',ownerPassword:'Teste@85'+randomUUID(),
    company:{cnpj,razaoSocial:'QA85 SINTETICA LTDA',regimeTributario:'SIMPLES',cnaePrincipal:'6201-5/01',
      endereco:{rua:'Rua de Teste',numero:'100',bairro:'Centro',cidade:'São Paulo',uf:'SP',cep:'01001-000'}}};
  await client(staff).post('/firm/companies').send({...body,role:'admin',actorUserId:admin.id}).expect(403);
  expect(await db.portalClient.count({where:{cnpj}})).toBe(0);
  await client(a).post('/firm/companies').send({...body,ownerEmail:staff.email}).expect(409);
  expect(await db.portalClient.count({where:{cnpj}})).toBe(0);
  const created=await client(a).post('/firm/companies').send(body).expect(201);
  const portal=await db.portalClient.findUniqueOrThrow({where:{id:created.body.portalId}});
  const owner=await db.user.findUniqueOrThrow({where:{id:created.body.ownerUserId}});
  expect(portal.cnpj).toBe(cnpj);
  expect(owner.accountType).toBe('CLIENT');
  expect(await db.companyFirmAccess.count({where:link(admin,portal)})).toBe(0);
  expect(await db.companyFirmAccess.findUnique({where:{companyId_userId:link(a,portal)}})).toMatchObject({role:'ACCOUNTANT',status:'ACTIVE'});
  expect(await db.companyFirmAccess.count({where:link(owner,portal)})).toBe(0);
  for (const u of [admin,a]) {
    const list=await client(u).get('/firm/companies?competencia='+competencia).expect(200);
    expect(list.text).toContain(portal.id);
    await client(u).get(route(portal)).expect(200);
  }
  await client(a).post('/firm/companies/'+portal.id+'/access').send({userId:a.id,role:'FIRM_ADMIN'}).expect(403);
  await client(owner).get(route(portal)).expect(403);
  await client(owner).post('/firm/companies').send({...body,role:'admin'}).expect(403);
  const clientes=await client(owner).get('/client/companies').expect(200);
  expect(clientes.text).toContain(portal.id);expect(clientes.text).not.toContain(A.id);
  const documento=await guide(portal);
  await db.guide.update({where:one(documento),data:{liberadaCliente:true}});
  const download='/client/companies/'+portal.id+'/guides/'+documento.id+'/download';
  await client(admin).get(download).expect(403);
  await client(owner).get('/client/companies/'+A.id+'/guides/'+g.id+'/download').expect(403);
  const file=await client(owner).get(download).expect(200);
  expect(hash(Buffer.from(file.body.contentBase64,'base64'))).toBe(documento.hash);
  await db.companyClientUser.update({where:{companyId_userId:link(owner,portal)},data:{status:'REMOVED'}});
  await client(owner).get(download).expect(403);
},30000);

const mockPagto=jest.fn(async()=>({pago:false,mensagem:'QA78 simulado'}));
jest.mock('../../../application/fiscal/serpro/SerproPagtoWebService.js',()=>({confirmarPagamento:(...args)=>mockPagto(...args)}));
test('Revogação de STAFF deve impedir confirmação manual por ID, consulta e mutação',async()=>{
  const x=await guide(A,'CNPJ '+A.cnpj+' Período de Apuração 10/2026 QA78');
  await db.guide.update({where:one(x),data:{extracted:{numeroDocumento:'QA78-SINTETICO'}}});
  await setLink(staff,A,{status:'REMOVED'});
  await doc(staff,A,x,403);
  const res=await client(staff).post('/firm/guides/'+x.id+'/confirm-payment').send(await versao(x));
  const now=await current(x);
  const actual={status:res.status,payment:now.paymentStatus,byStaff:now.paymentConfirmedByUserId===staff.id,simulatedCalls:mockPagto.mock.calls.length,returnedGuide:res.text.includes(x.id)};

  expect(actual).toEqual({status:403,payment:'OPEN',byStaff:false,simulatedCalls:0,returnedGuide:false});
});

test('Revogação após consulta impede gravação e retorno de dados', async()=>{
  const x=await guide(A);
  await db.guide.update({where:one(x),data:{extracted:{numeroDocumento:'SINTETICO'}}});
  await setLink(staff,A,{status:'ACTIVE'});
  mockPagto.mockImplementationOnce(async()=>{await setLink(staff,A,{status:'REMOVED'});return {pago:false}});
  const res=await client(staff).post('/firm/guides/'+x.id+'/confirm-payment').send(await versao(x));
  expect(mockPagto).toHaveBeenCalledTimes(1);
  expect(res.status).toBe(403);
  expect(res.text).not.toContain(x.id);
  expect((await current(x)).paymentStatus).toBe('OPEN');
});
test('Confirmação por contador vinculado preserva o outro documento',async()=>{
  const x=await guide(B);
  await client(b).post('/firm/guides/'+x.id+'/confirm-payment').send(await versao(x)).expect(200);
  expect((await current(x)).paymentStatus).toBe('PAID');
  expect((await current(g)).paymentStatus).toBe('OPEN');
});
});

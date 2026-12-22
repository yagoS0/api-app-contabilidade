// Real PostgreSQL reservations, dispatch markers and response cache. No HTTP/authentication
// or credentials leave this process. Guide/accounting persistence is covered by 44/442/443.
jest.mock('axios', () => ({ request: jest.fn(), isAxiosError: error => error?.isAxiosError === true }));
jest.mock('../SerproAuthService.js', () => ({ SerproAuthService: jest.fn(() => ({
  authenticate: jest.fn(async () => ({ accessToken: 'synthetic', jwtToken: 'synthetic' })),
  buildHttpsAgent: jest.fn(async () => null),
})) }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn(async () => ({ baseUrl: 'https://invalid.test', timeoutMs: 10 })) }));

import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import axios from 'axios';
import { prisma as db } from '../../../../infrastructure/db/prisma.js';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { autorizarChamada, autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { chaveResposta, lerResposta, guardarResposta } from '../SerproRespostaCache.js';
import { criarEmpresaFiscalDas } from '../../../../test-support/dasFiscalFixture.js';
import { comContextoSerpro } from '../serproCallContext.js';

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
const databaseUrl = process.env.TEST_CICLO_PG_URL || process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const route = '/Emitir';
const response = () => ({ status: 200, data: { pdf: Buffer.from('%PDF-SYNTHETIC-' + randomUUID()).toString('base64'), numeroDocumento: randomUUID() }, headers: {} });
let connections = [];
function connection() {
  const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  connections.push(client); return client;
}
async function fixture(serviceId) {
  // Real human fiscal identity; immutable audit/identity stays in the disposable database.
  const portal = await criarEmpresaFiscalDas(db), cnpj = portal.cnpj;
  const circular=await db.companyMonthlyCircular.create({data:{portalClientId:portal.id,competencia:'2026-10',pgdasNumeroDeclaracao:'123'}});
  portal.fixtureReference={portalClientId:portal.id,competencia:circular.competencia,cnpj,numeroDeclaracao:circular.pgdasNumeroDeclaracao};
  const payload = { contribuinte: { numero: cnpj, tipo: 2 }, pedidoDados: {
    idSistema: 'PGDASD', idServico: serviceId, dados: JSON.stringify({ periodoApuracao: '202610' }),
  } };
  return { portal, payload, signature: chaveResposta(payload, route) };
}
const rows = (client, signature) => client.serproChamada.findMany({ where: { assinatura: signature }, orderBy: { createdAt: 'asc' } });
const postHuman = (portal, payload, options) => comContextoSerpro(
  { userId: portal.fixtureActor, acaoId: portal.fixtureAction, referenciaDas: portal.fixtureReference },
  () => new SerproHttpClient().post(route, payload, options),
);
const reserve = (payload, client = db) => autorizarChamada({ payload, rota: route }, client);


suite('006 real PostgreSQL uncertain gateway emission',()=>{
 beforeAll(async()=>{const u=new URL(databaseUrl);if(process.env.NODE_ENV!=='test'||databaseUrl!==process.env.DATABASE_URL||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test')throw Error('isolated pilot required');expect((await db.$queryRawUnsafe('SELECT current_database() AS name'))[0].name).toBe('altan_piloto_governance_test');});
 beforeEach(()=>{jest.restoreAllMocks();axios.request.mockReset();});
 afterEach(async()=>{await Promise.all(connections.map(c=>c.$disconnect()));connections=[];});
 afterAll(async()=>{await db.$disconnect();});
 test.each(['GERARDAS12','GERARDASCOBRANCA17'].flatMap(service=>[502,503,504].flatMap(status=>['reject','resolve','raw'].map(mode=>({service,status,mode})))))('$service $status $mode remains uncertain after reconnection and blocks alternate signature',async({service,status,mode})=>{
  const {portal,payload,signature}=await fixture(service);const received={status,data:{status},headers:{}};
  if(mode==='reject')axios.request.mockRejectedValue(Object.assign(Error('synthetic gateway'),{isAxiosError:true,response:received}));else axios.request.mockResolvedValue(received);
  const validarDocumento=jest.fn();await expect(postHuman(portal,payload,{raw:mode==='raw',validarDocumento})).rejects.toMatchObject({code:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'});
  const [saved]=await rows(db,signature);expect(saved).toMatchObject({status:'incerta',httpStatus:status});expect(validarDocumento).not.toHaveBeenCalled();
  await db.$disconnect();const fresh=connection();expect((await rows(fresh,signature))[0].id).toBe(saved.id);
  const alternate={...payload,pedidoDados:{...payload.pedidoDados,idServico:service==='GERARDAS12'?'GERARDASCOBRANCA17':'GERARDAS12',dados:JSON.stringify({periodoApuracao:'202610',dataConsolidacao:'20261121'})}};
  await expect(comContextoSerpro({forcar:true,origem:'006-synthetic',userId:portal.fixtureActor,acaoId:portal.fixtureAction},()=>reserve(alternate,fresh))).rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
  await expect(postHuman(portal,alternate,{validarDocumento})).rejects.toMatchObject({code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
  expect(axios.request).toHaveBeenCalledTimes(1);expect(await fresh.guide.count({where:{portalClientId:portal.id}})).toBe(0);
 });
 test('definitive HTTP400 refusal retains its error classification',async()=>{
  const {portal,payload,signature}=await fixture('GERARDAS12');axios.request.mockRejectedValue(Object.assign(Error('synthetic refusal'),{isAxiosError:true,response:{status:400,data:{status:400},headers:{}}}));
  await expect(postHuman(portal,payload)).rejects.toBeTruthy();expect((await rows(db,signature))[0].status).toBe('erro');expect(axios.request).toHaveBeenCalledTimes(1);
 });
});

import express from 'express';
import request from 'supertest';
jest.mock('../../../infrastructure/db/prisma.js',()=>({prisma:{companyFirmAccess:{findUnique:jest.fn()},apuracaoSnapshot:{findUnique:jest.fn()}}}));
jest.mock('../../../composition/grupoEstabelecimentosPgdas.js',()=>({consultarGrupoEstabelecimentos:jest.fn(),confirmarGrupoEstabelecimentos:jest.fn(),autorizarLeituraGrupo:jest.fn()}));
import {createApuracaoV2Router} from '../apuracaoV2.js';
import {prisma} from '../../../infrastructure/db/prisma.js';
import {confirmarGrupoEstabelecimentos,autorizarLeituraGrupo} from '../../../composition/grupoEstabelecimentosPgdas.js';
function app() {const a=express();a.use(express.json());a.use((req,res,next)=>{req.auth={user:{id:'real-session',role:'contador'}};next();});a.use('/firm/companies/:companyId',createApuracaoV2Router());return a;}
beforeEach(()=>{jest.clearAllMocks();prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'ACCOUNTANT',status:'ACTIVE',scopes:[]});});
test('autor e contexto vêm da sessão e rota, nunca do corpo',async()=>{
  confirmarGrupoEstabelecimentos.mockResolvedValue({revisao:1});
  expect((await request(app()).post('/firm/companies/p1/fechamento/2026-10/estabelecimentos').send({autorId:'forjado',portalClientId:'outra',competencia:'2020-01'})).status).toBe(200);
  expect(confirmarGrupoEstabelecimentos).toHaveBeenCalledWith(expect.objectContaining({autorId:'real-session',portalClientId:'p1',competencia:'2026-10'}));
});
test('snapshot não lê nem expõe valores após perder acesso ao grupo',async()=>{
  autorizarLeituraGrupo.mockRejectedValue(Object.assign(Error('Composição não autorizada.'),{status:403,code:'GRUPO_ACESSO_NEGADO'}));
  const r=await request(app()).get('/firm/companies/p1/apuracao-snapshot/2026-10');
  expect(r.status).toBe(403);expect(r.body.snapshot).toBeUndefined();expect(prisma.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
});

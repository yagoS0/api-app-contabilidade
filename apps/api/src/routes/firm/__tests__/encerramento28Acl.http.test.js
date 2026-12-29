jest.mock("../../../infrastructure/db/prisma.js", () => {
  const models = {};
  const raiz = {};
  const proxy = new Proxy(raiz, {
    get(alvo, prop) {
      if (typeof prop === "symbol") return alvo[prop];
      if (prop === "$transaction") return alvo.$transaction;
      if (prop === "$connect" || prop === "$disconnect") {
        if (!alvo[prop]) alvo[prop] = jest.fn(async () => {});
        return alvo[prop];
      }
      if (!models[prop]) {
        const metodos = {};
        models[prop] = new Proxy(metodos, {
          get(m, metodo) {
            if (typeof metodo === "symbol") return m[metodo];
            if (!m[metodo]) m[metodo] = jest.fn();
            return m[metodo];
          },
        });
      }
      return models[prop];
    },
  });
  raiz.$transaction = jest.fn(async (arg) => {
    if (typeof arg === "function") return arg(proxy);
    return Promise.all(arg);
  });
  return { prisma: proxy };
});


jest.mock('../../../composition/conferenciaManualDas.js',()=>({conferirDasManual:jest.fn(async()=>({ok:true}))}));
jest.mock('../../../application/notas/apuracao/v2/FechamentoService.js',()=>({...jest.requireActual('../../../application/notas/apuracao/v2/FechamentoService.js'),reabrirFechamento:jest.fn(async()=>({ok:true})),cancelarRetificacaoFechamento:jest.fn(async()=>({ok:true}))}));
import request from 'supertest';
import express from 'express';
import {createFirmPortalRouter} from '../index.js';
import {createApuracaoV2Router} from '../apuracaoV2.js';
import {prisma} from '../../../infrastructure/db/prisma.js';
import {conferirDasManual} from '../../../composition/conferenciaManualDas.js';
import {reabrirFechamento,cancelarRetificacaoFechamento} from '../../../application/notas/apuracao/v2/FechamentoService.js';
const user={id:'contador',role:'contador',accountType:'FIRM',status:'active'};
function app(){const a=express();a.use(express.json());const ensureAuthorized=async req=>{req.auth={user};return true;};a.locals.ensureAuthorized=ensureAuthorized;a.use('/firm',createFirmPortalRouter({ensureAuthorized,log:{warn:jest.fn(),info:jest.fn(),error:jest.fn()}}));return a;}
beforeEach(()=>{jest.clearAllMocks();prisma.user.findUnique.mockResolvedValue(user);prisma.guide.findUnique.mockResolvedValue({id:'g',portalClientId:'empresa-real'});prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'ACCOUNTANT',status:'ACTIVE'});});
test.each([null,{role:'ACCOUNTANT',status:'REVOKED'},{role:'STAFF',status:'ACTIVE'}])('conferência recusa perfil inativo com atribuição %j antes de efeito',async link=>{prisma.user.findUnique.mockResolvedValue({...user,status:'inactive'});prisma.companyFirmAccess.findUnique.mockResolvedValue(link);const r=await request(app()).post('/firm/guides/g/conferir-das').send({companyId:'empresa-forjada',autorId:'admin',confirmado:true,hash:'h',revisao:'r'});expect(r.status).toBe(403);expect(conferirDasManual).not.toHaveBeenCalled();});
test('conferência usa identidade autenticada e empresa da guia, ignora corpo forjado',async()=>{const r=await request(app()).post('/firm/guides/g/conferir-das').send({companyId:'empresa-forjada',portalClientId:'outra',autorId:'admin',user:{role:'admin'},confirmado:true,hash:'h',revisao:'r'});expect(r.status).toBe(200);expect(conferirDasManual).toHaveBeenCalledWith(expect.objectContaining({portalClientId:'empresa-real',autorId:'contador',user}));expect(prisma.companyFirmAccess.findUnique).toHaveBeenCalledWith(expect.objectContaining({where:{companyId_userId:{companyId:'empresa-real',userId:'contador'}}}));});
test.each(['reabrir','cancelar-retificacao'])('retificação %s recusa vínculo revogado',async action=>{prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'ACCOUNTANT',status:'REVOKED'});const a=express();a.use(express.json());a.use((req,res,next)=>{req.auth={user:{...user,role:"assistente"}};next();});a.use('/firm/companies/:companyId',createApuracaoV2Router());const r=await request(a).post('/firm/companies/p/fechamento/2026-11/'+action).send({externa:true,confirmCompetencia:'2026-11',confirmarValidadeAnterior:true});expect(r.status).toBe(403);expect(reabrirFechamento).not.toHaveBeenCalled();expect(cancelarRetificacaoFechamento).not.toHaveBeenCalled();});

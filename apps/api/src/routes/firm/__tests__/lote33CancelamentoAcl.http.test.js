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



jest.mock('../../../composition/envioDas.js',()=>({...jest.requireActual('../../../composition/envioDas.js'),cancelarEnvioDas:jest.fn()}));
jest.mock('../../../application/notas/apuracao/v2/FechamentoService.js',()=>({...jest.requireActual('../../../application/notas/apuracao/v2/FechamentoService.js'),reabrirFechamento:jest.fn()}));
import request from 'supertest';import express from 'express';
import {createApuracaoV2Router} from '../apuracaoV2.js';
import {prisma} from '../../../infrastructure/db/prisma.js';
import {cancelarEnvioDas} from '../../../composition/envioDas.js';
import {reabrirFechamento} from '../../../application/notas/apuracao/v2/FechamentoService.js';
const user={id:'contador-real',role:'contador',accountType:'FIRM'};
const route='/firm/companies/empresa-real/fechamento/2026-11/';
const body={confirmCompetencia:'2026-11',guideId:'g-real',revisaoDocumento:'rev-real',requestId:'f31a5472-e239-4d3f-b3d1-3bce61fe73c4'};
function app(actor=user){const a=express();a.use(express.json());a.use((req,res,next)=>{if(actor)req.auth={user:actor};next();});a.use('/firm/companies/:companyId',createApuracaoV2Router());return a;}
beforeEach(()=>{jest.clearAllMocks();prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'ACCOUNTANT',status:'ACTIVE'});cancelarEnvioDas.mockResolvedValue({ok:true,cancelamentoConfirmado:true,guideId:'g-real'});});
test('cancelamento exige sessão mesmo com ator forjado no corpo',async()=>{const r=await request(app(null)).post(route+'cancelar-envio').send({...body,userId:'admin',user:{role:'admin'}});expect(r.status).toBe(401);expect(cancelarEnvioDas).not.toHaveBeenCalled();});
test.each([null,{role:'ACCOUNTANT',status:'REVOKED'},{role:'STAFF',status:'ACTIVE'}])('cancelamento recusa vínculo insuficiente %j',async link=>{prisma.companyFirmAccess.findUnique.mockResolvedValue(link);const r=await request(app()).post(route+'cancelar-envio').send(body);expect(r.status).toBe(403);expect(cancelarEnvioDas).not.toHaveBeenCalled();});
test('cancelamento exige competência confirmada e não executa em divergência',async()=>{const r=await request(app()).post(route+'cancelar-envio').send({...body,confirmCompetencia:'2026-10'});expect(r.status).toBe(400);expect(cancelarEnvioDas).not.toHaveBeenCalled();});
test('fronteira fixa ator e empresa da rota, sem aceitar lote ou dados fiscais forjados',async()=>{const r=await request(app()).post(route+'cancelar-envio').send({...body,userId:'admin',portalClientId:'outra',companyId:'outra',competencia:'2026-09',loteId:'lote-alheio',cancelamentoConfirmado:true});expect(r.status).toBe(200);expect(cancelarEnvioDas).toHaveBeenCalledWith({portalClientId:'empresa-real',competencia:'2026-11',userId:'contador-real',guideId:'g-real',revisaoDocumento:'rev-real',requestId:'f31a5472-e239-4d3f-b3d1-3bce61fe73c4'},prisma);expect(prisma.companyFirmAccess.findUnique).toHaveBeenCalledWith(expect.objectContaining({where:{companyId_userId:{companyId:'empresa-real',userId:'contador-real'}}}));});
test('resultado incerto não é promovido a cancelamento confirmado pela rota',async()=>{cancelarEnvioDas.mockRejectedValue(Object.assign(Error('Envio em andamento. Aguarde a conclusão para retificar.'),{status:409,code:'SN_DAS_ENVIO_EM_ANDAMENTO',details:{envios:[{guideId:'g-real',podeCancelar:false}]}}));const r=await request(app()).post(route+'cancelar-envio').send(body);expect(r.status).toBe(409);expect(r.body.cancelamentoConfirmado).not.toBe(true);expect(r.body.details.envios[0].podeCancelar).toBe(false);});
test('reabertura devolve impedimento e detalhes, preservando identidade autenticada',async()=>{const details={envios:[{guideId:'g-real',revisaoDocumento:'rev-real',requestId:'f31a5472-e239-4d3f-b3d1-3bce61fe73c4',podeCancelar:true}]};reabrirFechamento.mockRejectedValue(Object.assign(Error('Esta guia possui um envio pendente.'),{status:409,code:'SN_DAS_ENVIO_PENDENTE',details}));const r=await request(app()).post(route+'reabrir').send({confirmCompetencia:'2026-11',motivo:'Correção sintética',userId:'admin'});expect(r.status).toBe(409);expect(r.body.details).toEqual(details);expect(reabrirFechamento).toHaveBeenCalledWith(expect.objectContaining({portalClientId:'empresa-real',competencia:'2026-11',userId:'contador-real'}));});

import { revisaoCancelamentoEnvioDas } from '../../../composition/envioDas.js';
import { pedidoManualEnvioAtual } from '../../tasks/ManualTaskService.js';
import {createHash} from 'node:crypto';
import {revisaoConferenciaDas} from '../../../modules/fiscal/publicPgdas.js';
// Executa serviços, worker e rotas reais. Somente banco, PDF e transporte são substituídos.
jest.mock("../../../infrastructure/db/prisma.js", () => {
  const models = {};
  return { prisma: new Proxy({}, { get(_target, model, receiver) {
    if (typeof model === "symbol") return undefined;
    if (model === '$transaction') return async run => run(receiver);
    if(model==='$queryRaw') return async()=>[{value:{v:1,revision:1}}];
    if (!models[model]) models[model] = new Proxy({}, { get(target, method) {
      if (typeof method === "symbol") return undefined;
      return target[method] || (target[method] = jest.fn());
    } });
    return models[model];
  } }) };
});
jest.mock("../../../infrastructure/mail/EmailService.js", () => ({
  EmailService: class { send(payload) { return mockSend(payload); } },
}));
jest.mock("../../../application/guides/GuideService.js", () => ({
  ...jest.requireActual("../../../application/guides/GuideService.js"),
  getGuidePdfBuffer: jest.fn(),
}));

import express from "express";
import request from "supertest";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { getGuidePdfBuffer } from "../../../application/guides/GuideService.js";
import { sendLatestGuidesEmailByCompany, sendCompanyGuidesEmail } from "../../../application/guides/GuideCompanyEmailService.js";
import { runGuideEmailWorkerSelected } from "../../../workers/guideEmailWorker.js";
import { createFirmPortalRouter } from "../../../routes/firm/index.js";
import { manualTasks } from "../../../application/tasks/ManualTaskService.js";

jest.mock('../../../routes/firm/whatsappGuias.js', () => ({
  ...jest.requireActual('../../../routes/firm/whatsappGuias.js'),
  createIndividualGuideHandler: () => async (req, res) => res.json(await mockWhatsapp(req.body)),
}));
const mockWhatsapp = jest.fn();

const mockSend = jest.fn();
const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
let guias;
let contatos;
let app;
let fetchOriginal;
const guia = (id = "g1", empresa = "emp1") => { const pdfBytes=Buffer.from("%PDF-1.4 teste"); const row={ id, portalClientId: empresa, source: "LOCAL", status: "PROCESSED", tipo: "SIMPLES", competencia: "2026-08", emailStatus: "PENDING", emailAttempts: 0, emailSentAt: null }; Object.assign(row,{pdfBytes,hash:createHash('sha256').update(pdfBytes).digest('hex'),updatedAt:new Date('2026-08-01')});row.extracted={conferenciaManualDas:{autorId:'u1',conferidaEm:'2026-08-01T00:00:00Z',numeroDeclaracao:'',revisao:revisaoConferenciaDas(row)}};return row; };
const contato = (email, extra = {}) => ({ id: "contato1", portalClientId: "emp1", nome: "Teste", email, ativo: true, ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  guias = [guia()];
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(null);
  prisma.apuracaoSnapshot.findUnique.mockResolvedValue(null);
  prisma.appSetting.findMany.mockResolvedValue([]);
  contatos = [];
  mockSend.mockResolvedValue({});
  // Não carregar uma remoção programada para o teste seguinte se a execução falhar antes do PDF.
  getGuidePdfBuffer.mockReset().mockResolvedValue(Buffer.from("%PDF-1.4 teste"));
  // A conferência/reserva também lê evidências de entrega externa antes do transporte.
  prisma.envioGuia.findMany.mockResolvedValue([]);
  prisma.envioGuia.findUnique.mockResolvedValue(null);
  prisma.companyFirmAccess.findUnique.mockResolvedValue(null);
  prisma.portalClient.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, razao: "Empresa sintética", cnpj: "00000000000000", guideNotificationEmail: "legado@example.com" }));
  prisma.contatoWhatsapp.findMany.mockImplementation(async ({ where }) => contatos.filter((c) => c.portalClientId === where.portalClientId && (where.ativo === undefined || c.ativo === where.ativo)));
  prisma.guide.findUnique.mockImplementation(async ({ where }) => guias.find((g) => g.id === where.id) || null);
  prisma.guide.findMany.mockImplementation(async ({ where, take }) => guias.filter((g) => {
    if (typeof where.portalClientId==='string' && g.portalClientId !== where.portalClientId) return false;
    if(where.portalClientId?.in && !where.portalClientId.in.includes(g.portalClientId))return false;
    if (where.id?.in && !where.id.in.includes(g.id)) return false;
    if (where.id?.notIn?.includes(g.id)) return false;
    if ((where.OR || where.NOT) && ["SENT", "SENDING"].includes(g.emailStatus)) return false;
    return true;
  }).slice(0, take || 100));
  prisma.guide.update.mockImplementation(async ({ where, data }) => {
    const row = guias.find((g) => g.id === where.id);
    Object.assign(row, data);
    return { ...row };
  });
  prisma.guide.updateMany.mockResolvedValue({ count: 1 });
  prisma.guideIngestionLock.create.mockResolvedValue({ id: "lock" });
  prisma.guideIngestionLock.update.mockResolvedValue({});
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = jest.fn(() => { throw new Error("REDE EXTERNA PROIBIDA NO TESTE"); });
  app = express();
  app.use(express.json());
  const ensureAuthorized = async (req) => { req.auth = { user: { id: "u1", role: "admin", accountType: "FIRM" } }; return true; };
  app.locals.ensureAuthorized = ensureAuthorized;
  app.use("/firm", createFirmPortalRouter({ ensureAuthorized, log }));
});


afterEach(()=>{globalThis.fetch=fetchOriginal;});
test('008-P1: reabertura durante autenticação impede efeito externo do email comum',async()=>{
 contatos=[contato('cliente@example.test')];prisma.envioGuia.findFirst.mockResolvedValue(null);
 const transport=jest.fn();
 mockSend.mockImplementation(async payload=>{
  prisma.apuracaoSnapshot.findUnique.mockResolvedValue({portalClientId:'emp1',competencia:'2026-08',estado:'aberta',numeroDeclaracao:'A',idempotencyKey:'reaberta:A'});
  await payload.beforeDispatch?.();transport();return {messageId:'synthetic-only'};
 });
 await sendLatestGuidesEmailByCompany({portalClientId:'emp1',to:'cliente@example.test'}).catch(()=>{});
 expect(mockSend).toHaveBeenCalledTimes(1);expect(transport).not.toHaveBeenCalled();
});

 test.each([['sem recibo',{id:null}],['aceite parcial',{messageId:'synthetic',accepted:['outro@example.test'],rejected:[]}],['timeout',null]])('09: email manual %s conserva resultado incerto sem retentativa',async(_label,receipt)=>{
 contatos=[contato('cliente@example.test')];prisma.envioGuia.findFirst.mockResolvedValue(null);
 mockSend.mockImplementation(async payload=>{await payload.beforeDispatch();if(!receipt)throw Error('timeout sintético');return receipt;});
 await sendLatestGuidesEmailByCompany({portalClientId:'emp1',to:'cliente@example.test'}).catch(()=>{});
 expect(mockSend).toHaveBeenCalledTimes(1);
 expect(prisma.guide.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({emailStatus:'SENDING',emailLastError:expect.stringMatching(/^ENVIO_RESULTADO_INCERTO:/),emailNextRetryAt:null})}));
 });

 test.each([['sem recibo',{id:null}],['aceite parcial',{messageId:'synthetic',accepted:['outro@example.test'],rejected:[]}],['timeout',null]])('09: worker %s conserva resultado incerto sem retentativa',async(_label,receipt)=>{
 contatos=[contato('cliente@example.test')];prisma.envioGuia.findFirst.mockResolvedValue(null);
 mockSend.mockImplementation(async payload=>{await payload.beforeDispatch();if(!receipt)throw Error('timeout sintético');return receipt;});
 const result=await runGuideEmailWorkerSelected({guideIds:['g1']});
 expect(mockSend).toHaveBeenCalledTimes(1);expect(result.results[0].willRetry).toBe(false);
 expect(guias[0]).toMatchObject({emailStatus:'SENDING',emailNextRetryAt:null});expect(guias[0].emailLastError).toMatch(/^ENVIO_RESULTADO_INCERTO:/);
 });

 test.each([
 ['/firm/companies/emp1/guides/send-email-latest',{}],
 ['/firm/guides/batch-send',{items:[{portalClientId:'emp1',competencia:'2026-08'}]}],
 ['/firm/companies/emp1/guides/send-task',{items:[{guideId:'g1'}],whatsappRequested:false}]
 ])('11 HTTP %s: nova solicitação captura cancelamento e permite transporte simulado',async(url,body)=>{
 const g=guias[0];g.emailStatus='CANCELLED';g.extracted.cancelamentoEnvioDas={id:'cancelamento-anterior',revisaoDocumento:revisaoCancelamentoEnvioDas(g),autorId:'u1',canceladoEm:'2020-01-01T00:00:00Z'};
 contatos=[contato('cliente@example.test')];prisma.envioGuia.findFirst.mockResolvedValue(null);
 prisma.user.findUnique.mockResolvedValue({id:'u1',role:'admin',accountType:'FIRM',status:'active'});
 prisma.portalClient.findMany.mockResolvedValue([{id:'emp1'}]);
 prisma.guide.findFirst.mockImplementation(async({where})=>guias.find(g=>g.id===where.id)||null);
 prisma.companyFirmAccess.findMany.mockResolvedValue([{companyId:'emp1',status:'ACTIVE',role:'ACCOUNTANT'}]);
 mockSend.mockImplementation(async payload=>{expect(pedidoManualEnvioAtual().cancelamentos.get('g1')).toBe('cancelamento-anterior');await payload.beforeDispatch();return {id:'synthetic-accepted'};});
 const result=await request(app).post(url).send({...body,autorId:'forged',aceitoEm:'2099-01-01'});
 expect(result.status).toBe(200);expect(mockSend).toHaveBeenCalledTimes(1);
 if (url.endsWith('/send-task')) {
   expect(prisma.guide.updateMany).toHaveBeenCalledWith(expect.objectContaining({
     where: expect.objectContaining({ id: g.id, portalClientId: 'emp1', hash: g.hash, liberadaCliente: false }),
     data: expect.objectContaining({ liberadaCliente: true, liberadaPor: 'u1' }),
   }));
 }
 expect(guias[0].extracted.cancelamentoEnvioDas.id).toBe('cancelamento-anterior');
 });

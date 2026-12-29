import {createHash} from 'node:crypto';
import {revisaoConferenciaDas} from '../../../modules/fiscal/publicPgdas.js';
// Executa serviços, worker e rotas reais. Somente banco, PDF e transporte são substituídos.
jest.mock("../../../infrastructure/db/prisma.js", () => {
  const models = {};
  return { prisma: new Proxy({}, { get(_target, model) {
    if (typeof model === "symbol") return undefined;
    if (model === '$queryRaw') return async(sql,key)=>{
      if(!sql.join('').includes('INSERT INTO "AppSetting"') || !key?.startsWith('fs12_coord_v1:'))throw Error('SQL não suportado pela fixture');
      return [{value:{v:1,revision:1}}];
    };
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
import { createFirmPortalRouter } from "../index.js";
import { manualTasks } from "../../../application/tasks/ManualTaskService.js";

jest.mock('../whatsappGuias.js', () => ({
  ...jest.requireActual('../whatsappGuias.js'),
  createIndividualGuideHandler: () => async (req, res) => res.json(await mockWhatsapp(req.body)),
}));
const mockWhatsapp = jest.fn();

const mockSend = jest.fn();
const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
let usuario;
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
  mockSend.mockImplementation(async payload=>{await payload.beforeDispatch?.();return {id:'synthetic-accepted'};});
  // Não carregar uma remoção programada para o teste seguinte se a execução falhar antes do PDF.
  getGuidePdfBuffer.mockReset().mockResolvedValue(Buffer.from("%PDF-1.4 teste"));
  // A conferência/reserva também lê evidências de entrega externa antes do transporte.
  prisma.envioGuia.findMany.mockResolvedValue([]);
  prisma.envioGuia.findUnique.mockResolvedValue(null);
  prisma.companyFirmAccess.findUnique.mockResolvedValue({status:'ACTIVE',role:'FIRM_ADMIN'});
  prisma.companyFirmAccess.findMany.mockResolvedValue([{companyId:'emp1'}]);
  prisma.portalClient.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, razao: "Empresa sintética", cnpj: "00000000000000", guideNotificationEmail: "legado@example.com" }));
  prisma.contatoWhatsapp.findMany.mockImplementation(async ({ where }) => contatos.filter((c) => c.portalClientId === where.portalClientId && (where.ativo === undefined || c.ativo === where.ativo)));
  prisma.guide.findUnique.mockImplementation(async ({ where }) => guias.find((g) => g.id === where.id) || null);
  prisma.guide.findMany.mockImplementation(async ({ where, take }) => guias.filter((g) => {
    if (where.portalClientId?.in ? !where.portalClientId.in.includes(g.portalClientId)
      : where.portalClientId && g.portalClientId !== where.portalClientId) return false;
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
  prisma.guide.updateMany.mockImplementation(async ({where,data}) => {
    if (where.emailStatus === 'SENDING' && typeof where.id === 'string') {
      const row = guias.find(g => g.id === where.id);
      if (!row || Object.entries(where).some(([k,v])=>row[k] !== v)) return {count:0};
      Object.assign(row, data);
    }
    return {count:1};
  });
  prisma.guideIngestionLock.create.mockResolvedValue({ id: "lock" });
  prisma.guideIngestionLock.update.mockResolvedValue({});
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = jest.fn(() => { throw new Error("REDE EXTERNA PROIBIDA NO TESTE"); });
  app = express();
  app.use(express.json());
  usuario = { id: "u1", role: "admin", accountType: "FIRM", status: "active" };
  prisma.user.findUnique.mockImplementation(async () => ({ ...usuario }));
  const ensureAuthorized = async (req) => { req.auth = { user: { ...usuario } }; return true; };
  app.locals.ensureAuthorized = ensureAuthorized;
  app.use("/firm", createFirmPortalRouter({ ensureAuthorized, log }));
});

test.each([true, false])('reenvio com WhatsApp (%s) não repete e-mail já enviado', async aceito => {
  guias = [{ ...guia(), emailStatus: 'SENT' }];
  contatos = [contato('cliente@example.com')];
  mockWhatsapp.mockResolvedValue({ ok: aceito, message: aceito ? null : 'Falha no WhatsApp' });
  let executar;
  const start = jest.spyOn(manualTasks, 'start').mockImplementation(async (_d, run) => {
    executar = run; return { id: 'task-test', newlyStarted: true };
  });
  try {
    const response = await request(app).post('/firm/companies/emp1/guides/send-task')
      .set('Prefer', 'respond-async').send({ items: [{ guideId: 'g1', reenviarConfirmado: true }], whatsappRequested: true });
    expect(response.status).toBe(202);
    const result = await executar(jest.fn());
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockWhatsapp).toHaveBeenCalledWith({ reenviar: true });
    expect(guias[0].emailStatus).toBe('SENT');
    expect(result.body.resultados[0]).toMatchObject({ ok: aceito, tom: aceito ? 'pendente' : 'erro' });
    expect(result.body.resultados[0].texto).toContain('E-mail não reenviado');
    expect(result.body.resultados[0].texto).not.toContain('reenviada com sucesso');
  } finally { start.mockRestore(); }
});
afterEach(() => { globalThis.fetch = fetchOriginal; });

describe("serviço de última competência confere todos os destinatários", () => {
  it("não aceita endereço pronto quando não existe cadastro, mesmo havendo e-mail legado", async () => {
    await expect(sendLatestGuidesEmailByCompany({ portalClientId: "emp1", to: "legado@example.com" })).rejects.toMatchObject({ code: "COMPANY_EMAIL_NOT_FOUND" });
    expect(mockSend).not.toHaveBeenCalled();
    expect(prisma.guide.updateMany).not.toHaveBeenCalled();
  });
  it.each(["fora@example.com", "permitido@example.com, fora@example.com", "inativo@example.com", "outra@example.com"])("recusa destinatário não cadastrado/ativo nesta empresa: %s", async (to) => {
    contatos = [contato("permitido@example.com"), contato("inativo@example.com", { ativo: false }), contato("outra@example.com", { portalClientId: "emp2" })];
    await expect(sendLatestGuidesEmailByCompany({ portalClientId: "emp1", to })).rejects.toMatchObject({ code: "GUIDE_EMAIL_RECIPIENT_NOT_REGISTERED" });
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("envia somente destinatários permitidos, normalizados e sem repetição", async () => {
    contatos = [contato("primeiro@example.com"), contato("segundo@example.com")];
    const r = await sendLatestGuidesEmailByCompany({ portalClientId: "emp1", to: " PRIMEIRO@example.com, segundo@example.com, primeiro@example.com " });
    expect(r.status).toBe("sent");
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0].to).toBe("primeiro@example.com, segundo@example.com");
  });
  it("remoção enquanto carrega PDF impede envio ao cadastro antigo", async () => {
    contatos = [contato("permitido@example.com")];
    getGuidePdfBuffer.mockImplementationOnce(async () => { contatos = []; return Buffer.from("%PDF"); });
    await expect(sendLatestGuidesEmailByCompany({ portalClientId: "emp1", to: "permitido@example.com" })).rejects.toMatchObject({ code: "COMPANY_EMAIL_NOT_FOUND" });
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("lote por competência também recusa contato removido durante leitura do PDF", async () => {
    contatos = [contato("permitido@example.com")];
    getGuidePdfBuffer.mockImplementationOnce(async () => { contatos = []; return Buffer.from("%PDF"); });
    await expect(sendCompanyGuidesEmail({ portalClientId: "emp1", competencia: "2026-08" })).rejects.toMatchObject({ code: "COMPANY_EMAIL_NOT_FOUND" });
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("lote por competência envia destinatário ainda ativo", async () => {
    contatos = [contato("permitido@example.com")];
    const r = await sendCompanyGuidesEmail({ portalClientId: "emp1", competencia: "2026-08" });
    expect(r.status).toBe("sent");
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0].to).toBe("permitido@example.com");
  });
});

describe("worker e reenvio não inventam canal nem apagam histórico sem destinatário", () => {
  it("worker sem e-mail retorna SKIPPED e não toca na guia nem no transporte", async () => {
    const r = await runGuideEmailWorkerSelected({ guideIds: ["g1"] });
    expect(r).toMatchObject({ sent: 0, errors: 0, results: [{ status: "SKIPPED", naoSeAplica: true }] });
    expect(prisma.guide.update).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("reenvio sem e-mail preserva SENT, data e tentativas anteriores", async () => {
    Object.assign(guias[0], { emailStatus: "SENT", emailAttempts: 3, emailSentAt: new Date("2026-08-05") });
    const anterior = { ...guias[0] };
    const r = await request(app).post("/firm/guides/g1/resend-email").send({});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sent: false, emailStatus: "SENT", envio: { feito: false, naoSeAplica: true } });
    expect(guias[0]).toEqual(anterior);
    expect(prisma.guide.update).not.toHaveBeenCalled();
    expect(prisma.guideIngestionLock.create).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("falha ao conferir destinatários recusa antes de mutar ou enviar", async () => {
    prisma.contatoWhatsapp.findMany.mockRejectedValueOnce(new Error("banco indisponível"));
    const r = await request(app).post("/firm/guides/g1/resend-email").send({});
    expect(r.status).toBe(503);
    expect(r.body.sent).toBe(false);
    expect(prisma.guide.update).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("contato removido entre precheck e worker preserva histórico anterior", async () => {
    Object.assign(guias[0], { emailStatus: "SENT", emailAttempts: 3, emailSentAt: new Date("2026-08-05") });
    const anterior = { ...guias[0] };
    prisma.contatoWhatsapp.findMany.mockResolvedValueOnce([contato("permitido@example.com")]);
    const r = await request(app).post("/firm/guides/g1/resend-email").send({});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sent: false, emailStatus: "SENT", envio: { naoSeAplica: true } });
    expect(guias[0]).toEqual(anterior);
    expect(prisma.guide.update).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("worker recusa contato removido durante leitura do PDF", async () => {
    contatos = [contato("permitido@example.com")];
    getGuidePdfBuffer.mockImplementationOnce(async () => { contatos = []; return Buffer.from("%PDF"); });
    const r = await runGuideEmailWorkerSelected({ guideIds: ["g1"] });
    expect(r).toMatchObject({ sent: 0, errors: 1, results: [{ status: "ERROR", code: "COMPANY_EMAIL_NOT_FOUND" }] });
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("reenvio válido chega ao transporte e só então responde sent:true", async () => {
    contatos = [contato("permitido@example.com")];
    Object.assign(guias[0], { emailStatus: "SENT", emailAttempts: 3 });
    const r = await request(app).post("/firm/guides/g1/resend-email").send({});
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(true);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0].to).toBe("permitido@example.com");
    expect(guias[0].emailAttempts).toBe(4);
  });
});

describe("lote pendente informa e deixa para trás as guias sem e-mail", () => {
  it("sem destinatário processa uma vez e não anuncia sucesso de envio", async () => {
    const r = await request(app).post("/firm/guides/emails/send-pending").send({ batchSize: 1, maxBatches: 10 });
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({ sent: 0, skipped: 1, totalProcessed: 1 });
    expect(r.body.message).toMatch(/Nenhum e-mail foi enviado/);
    expect(prisma.guide.findMany).toHaveBeenCalledTimes(2);
    expect(mockSend).not.toHaveBeenCalled();
  });
  it("guia sem canal na primeira página não impede envio válido da página seguinte", async () => {
    guias.push(guia("g2", "emp2"));
    prisma.companyFirmAccess.findMany.mockResolvedValue([{companyId:'emp1'},{companyId:'emp2'}]);
    contatos = [contato("permitido@example.com", { portalClientId: "emp2" })];
    const r = await request(app).post("/firm/guides/emails/send-pending").send({ batchSize: 1, maxBatches: 10 });
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({ sent: 1, skipped: 1, totalProcessed: 2 });
    expect(r.body.result.skippedItems[0].guideId).toBe("g1");
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(prisma.guide.findMany).toHaveBeenCalledTimes(3);
  });
  it("lote vazio informa que nada foi enviado", async () => {
    guias = [];
    const r = await request(app).post("/firm/guides/emails/send-pending").send({});
    expect(r.status).toBe(200);
    expect(r.body.message).toMatch(/Nenhum e-mail foi enviado/);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('Focal69 — autorização de reenvio direto', () => {
  beforeEach(() => {
    usuario.role = 'contador';
    contatos = [contato('cliente@example.com')];
    Object.assign(guias[0], { emailStatus: 'SENT', emailAttempts: 3, emailSentAt: new Date('2026-08-12') });
    prisma.companyFirmAccess.findUnique.mockResolvedValue({ status: 'ACTIVE', role: 'ACCOUNTANT' });
  });
  const enviar = lote => lote
    ? request(app).post('/firm/guides/emails/send-selected').send({ guideIds: guias.map(g => g.id) })
    : request(app).post('/firm/guides/g1/resend-email').send({});
  describe.each([true, false])('lote %s', lote => {
    test.each([
      ['assistente sem atribuição', { role: 'assistente' }, null],
      ['conta revogada durante a sessão', {status:'inactive'}, {status:'ACTIVE',role:'ACCOUNTANT'}],
      ['cliente com papel autodeclarado', {accountType:'CLIENT',role:'admin'}, {status:'ACTIVE',role:'FIRM_ADMIN'}],
    ])('nega %s antes da reserva', async (_, atual, link) => {
      prisma.user.findUnique.mockResolvedValue({ ...usuario, ...atual });
      prisma.companyFirmAccess.findUnique.mockResolvedValue(link);
      const r = await enviar(lote);
      expect(r.status).toBe(403);
      expect(mockSend).not.toHaveBeenCalled();
      expect(prisma.guide.update).not.toHaveBeenCalled();
    });
    test('revalida usuário antes do transporte, sem nova tentativa automática', async () => {
      let transported = false;
      mockSend.mockImplementationOnce(async payload => {
        usuario.status = 'inactive';
        await payload.beforeDispatch();
        transported = true;
        return { id: 'synthetic' };
      });
      const r = await enviar(lote);
      expect(transported).toBe(false);
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('forbidden');
      expect(guias[0].emailAttempts).toBe(3);
      expect(guias[0].emailStatus).toBe('SENT');
      expect(guias[0].emailSentAt).toEqual(new Date('2026-08-12'));
      expect(guias[0].emailNextRetryAt).toBeFalsy();
    });
    test.each(['admin','contador'])('preserva o caminho autorizado de %s sem atribuição', async role => {
      usuario.role = role;
      prisma.companyFirmAccess.findUnique.mockResolvedValue(null);
      const r = await enviar(lote);
      expect(r.status).toBe(200);
      expect(lote ? r.body.result.sent : r.body.sent).toBe(lote ? 1 : true);
      expect(mockSend).toHaveBeenCalledTimes(1);
    });
  });
  test('contador retoma ERROR das empresas do escritório sem atribuição prévia', async () => {
    guias = [guia('g1'),guia('g2','emp2')].map(g=>({...g,emailStatus:'ERROR',emailNextRetryAt:new Date(0)}));
    contatos.push(contato('outra@example.com',{portalClientId:'emp2'}));
    prisma.companyFirmAccess.findMany.mockResolvedValue([{companyId:'emp1'}]);
    const r = await request(app).post('/firm/guides/emails/send-pending').send({});
    expect(r.status).toBe(200);
    expect(r.body.result.totalProcessed).toBe(2);
    expect(guias.map(g=>g.emailStatus)).toEqual(['SENT','SENT']);
    expect(mockSend).toHaveBeenCalledTimes(2);
  });
  test.each([
    {paymentStatus:'PAID'}, {clienteConfirmouEm:new Date()}, {baixada:true},
    {emailStatus:'SENDING'}, {extracted:{ordemDeclaracaoLpPendente:true}},
  ])('não transporta guia inelegível %j', async dados => {
    Object.assign(guias[0],dados);
    await enviar(true);
    expect(mockSend).not.toHaveBeenCalled();
    expect(guias[0].emailSentAt).toEqual(new Date('2026-08-12'));
  });
  test.each([{paymentStatus:'PAID'},{competencia:'2026-09'},{portalClientId:'emp2'},{hash:'substituido'}])(
    'interrompe alteração após reserva %j', async dados => {
      let transported = false;
      mockSend.mockImplementationOnce(async payload => {
        Object.assign(guias[0],dados);
        await payload.beforeDispatch();
        transported = true;
      });
      await enviar(false);
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(transported).toBe(false);
      expect(guias[0].emailSentAt).toEqual(new Date('2026-08-12'));
    });
  test('isola a recusa no lote misto e envia somente o item autorizado', async () => {
    guias.push(guia('g2', null));
    const r = await enviar(true);
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({sent:1,failed:1,items:[
      {guideId:'g1',status:'SENT'},{guideId:'g2',status:'ERROR',code:'forbidden',willRetry:false},
    ]});
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(guias[1].emailAttempts).toBe(0);
  });
});

describe('Focal69Agendado — execução manual', () => {
  const executar = dryRun => request(app).post('/firm/guides/emails/run-scheduled').send({day:13,dryRun});
  beforeEach(() => {
    usuario.role = 'contador';
    guias[0].emailStatus = 'ERROR';
    contatos = [contato('cliente@example.com'),contato('outra@example.com',{portalClientId:'emp2'})];
    const empresas = [{id:'emp1'},{id:'emp2'}];
    prisma.portalClient.findMany.mockImplementation(async ({where})=>empresas.filter(e=>!where?.id?.in || where.id.in.includes(e.id)));
    prisma.companyFirmAccess.findUnique.mockResolvedValue({status:'ACTIVE',role:'ACCOUNTANT'});
    prisma.companyFirmAccess.findMany.mockImplementation(async ({where})=>where.role?.in?.includes('STAFF') || !where.role ? [] : [{companyId:'emp1'}]);
  });
  test('prévia oferece todas as empresas do escritório ao contador ativo', async () => {
    const r = await executar(true);
    expect(r.status).toBe(200);
    expect(r.body.results.map(x=>x.companyId)).toEqual(['emp1','emp2']);
    expect(r.text).toContain('outra@example.com');
    expect(mockSend).not.toHaveBeenCalled();
  });
  test('revogação depois da seleção de ERROR bloqueia o transporte', async () => {
    let transported = false;
    mockSend.mockImplementationOnce(async payload=>{
      usuario.role = 'assistente';
      await payload.beforeDispatch();
      transported = true;
      return {id:'synthetic'};
    });
    const r = await executar(false);
    expect(r.text).not.toContain('cliente@example.com');
    expect(r.text).not.toContain('outra@example.com');
    expect(r.body.results).toEqual(Array(2).fill({status:'error',error:'forbidden'}));
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(transported).toBe(false);
  });
});

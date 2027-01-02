// ORDEM DE REGISTRO — a literal `DELETE /firm/guides/vazio` tem que vir ANTES do curinga
// `DELETE /firm/guides/:guideId`.
//
// ⚠ O defeito original: o curinga estava registrado primeiro. O Express casa na ORDEM DE REGISTRO, e
// o handler do curinga responde `404 guide_not_found` quando não acha a guia — nunca chama `next()`.
// Então TODO `DELETE /firm/guides/vazio` era lido como "excluir a guia de id `vazio`", não achava
// nada e devolvia um 404 que falava de uma guia inexistente. **Marcar funcionava; desmarcar nunca
// funcionou.**
//
// O sintoma não parecia de roteamento: o marcador VAZIO ficava preso, `computeGuideComplianceMap`
// seguia respondendo `ok: true` para aquele tributo, a empresa sumia do filtro de pendências e o
// card podia condensar em "✓ Guias concluídas" — com a guia que faltava de verdade nunca sendo
// cobrada. A guarda `mes_fechado` da rota literal também nunca chegava a rodar.
//
// Mesmo defeito e mesmo espírito de `parcelamentosRotasLiterais.test.js`
// (`/parcelamentos/contas-provisao` engolida por `/parcelamentos/:parcId`). Este teste guarda DUAS
// coisas: que a literal responde, e que o CURINGA CONTINUA FUNCIONANDO para um id de verdade — o
// conserto é a ordem, não a remoção de rota.
//
// ⚠ A PROVA DE QUE FOI A LITERAL QUE ATENDEU não é o status: é `prisma.guide.findFirst` NÃO ter sido
// chamado. Ele é a primeira coisa que o handler do curinga faz, e a literal não o usa. Reintroduzindo
// o curinga na frente, o 200 vira 404 e essa asserção quebra junto.

jest.mock("../../../infrastructure/db/prisma.js", () => {
  const models = {};
  const raiz = {};
  const proxy = new Proxy(raiz, {
    get(alvo, prop) {
      if (typeof prop === "symbol") return alvo[prop];
      if (["$transaction", "$queryRaw", "$executeRaw"].includes(prop)) return alvo[prop];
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
  raiz.$queryRaw = jest.fn();
  raiz.$executeRaw = jest.fn();
  raiz.$transaction = jest.fn(async (arg) => {
    if (typeof arg === "function") return arg(proxy);
    return Promise.all(arg);
  });
  return { prisma: proxy };
});

// O fechamento contábil é uma pergunta ao banco que não tem nada a dizer sobre ORDEM DE ROTA —
// fica fixo em "mês aberto" para o teste falar de roteamento.
jest.mock("../../../application/accounting/fechamentoContabil.js", () => {
  const real = jest.requireActual("../../../application/accounting/fechamentoContabil.js");
  return { ...real, isMonthClosed: jest.fn(async () => false) };
});

import request from "supertest";
jest.mock("../../../application/notas/apuracao/v2/FechamentoService.js", () => ({
  ...jest.requireActual("../../../application/notas/apuracao/v2/FechamentoService.js"),
  faturamentoEmitDaCompetencia: jest.fn(async () => 17640),
}));
import express from "express";
import { createFirmPortalRouter } from "../index.js";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { isMonthClosed } from "../../../application/accounting/fechamentoContabil.js";

const CONTADOR = { id: "user-contador", role: "contador", accountType: "FIRM", email: "contador@escritorio.com" };

// This literal-route double supplies the real guard's precise human/marker preconditions.
// It does not prove PostgreSQL isolation; independent PostgreSQL014 tests cover that boundary.
const documentaryFields = ['pdfBytes','hash','sourceFileId','sourcePath','storageKey','storageUrl','storageProvider',
  'driveFinalFileId','driveInboxFolderId','driveFinalFolderId','comprovantePdfFileId','serproService','serproLastCheckedAt',
  'serproLastSeenAt','serproLastCheckResult','valor','valorOriginal','vencimento','cnpj','linhaDigitavel','linhaDigitavelLidaEm',
  'linhaDigitavelMotivo','linhaDigitavelValorLidoCentavos','emailStatus','emailSentAt','emailLastError','emailNextRetryAt',
  'paymentStatusSource','paymentConfirmedAt','paymentConfirmedByUserId','clienteConfirmouEm','clienteConfirmouPorUserId',
  'lancamentoId','dataBaixa','quantidadeParcelas','anoMesParcela','parcelaEstado','liberadaEm','liberadaPor'];
const markerRelations = ['taxDocuments','accountingEntries','envios','tributosParcela','composicoesParcelamento'];
const emptyDocument = Object.fromEntries(documentaryFields.map(key=>[key,null]));
beforeEach(()=>{
  prisma.$queryRaw.mockImplementation(async(strings)=>{
    expect(strings.join(' ')).toContain('pg_advisory_xact_lock(73517001)');return [{locked:1}];
  });
  prisma.$executeRaw.mockImplementation(async(strings,companyId)=>{
    expect(strings.join(' ')).toContain('UPDATE "PortalClient" SET "razao" = "razao"');
    expect(companyId).toBe('portal-1');return 1;
  });
  prisma.user.findUnique.mockImplementation(async query=>{
    expect(query).toEqual({where:{id:CONTADOR.id}});return {...CONTADOR,status:'active'};
  });
  prisma.companyFirmAccess.findUnique.mockImplementation(async query=>{
    expect(query).toEqual({where:{companyId_userId:{companyId:'portal-1',userId:CONTADOR.id}}});
    return {role:'ACCOUNTANT',status:'ACTIVE',scopes:[]};
  });
  prisma.guide.findMany.mockResolvedValue([]);
});

function montarApp(user = CONTADOR) {
  const app = express();
  app.use(express.json());
  app.locals.ensureAuthorized = async (req) => {
    req.auth = { user: { ...user } };
    return true;
  };
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  app.use("/firm", createFirmPortalRouter({ ensureAuthorized: app.locals.ensureAuthorized, log }));
  return app;
}

describe("DELETE /firm/guides/vazio — a literal não é engolida pelo curinga /guides/:guideId", () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    isMonthClosed.mockResolvedValue(false);
    app = montarApp();
  });

  test("desmarcar o VAZIO chega ao handler literal e remove o marcador", async () => {
    prisma.guide.deleteMany.mockResolvedValue({ count: 1 });
    const marker = {id:'pure-marker',updatedAt:new Date('2026-07-01T00:00:00Z'),portalClientId:'portal-1',
      tipo:'SIMPLES',competencia:'2026-07',status:'VAZIO',source:'MANUAL',parcela:null,parcelamentoId:null,numeroParcela:null,
      ...emptyDocument,extracted:null,errors:null,emailAttempts:0,liberadaCliente:false,baixada:false,
      _count:Object.fromEntries(markerRelations.map(key=>[key,0]))};
    prisma.guide.findMany.mockResolvedValue([marker]);

    const res = await request(app)
      .delete("/firm/guides/vazio")
      .send({ portalClientId: "portal-1", tipo: "SIMPLES", competencia: "2026-07" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, removed: 1 });
    //014 supersedes the broad delete: the literal now deletes only its inventoried pure marker/version.
    expect(prisma.guide.deleteMany).toHaveBeenCalledWith({
      where: { portalClientId: "portal-1", tipo: "SIMPLES", competencia: "2026-07", status: "VAZIO",
        parcelamentoId:null,numeroParcela:null,parcela:null,id:marker.id,updatedAt:marker.updatedAt,source:'MANUAL',
        ...emptyDocument,...Object.fromEntries(markerRelations.map(key=>[key,{none:{}}])) },
    });
    // ⚠ A prova de ordem: o curinga começa por aqui, e ele não chegou a rodar.
    expect(prisma.guide.findFirst).not.toHaveBeenCalled();
  });

  test("a guarda `mes_fechado` da literal volta a existir (antes ela era inalcançável)", async () => {
    isMonthClosed.mockResolvedValue(true);

    const res = await request(app)
      .delete("/firm/guides/vazio")
      .send({ portalClientId: "portal-1", tipo: "SIMPLES", competencia: "2026-07" });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("mes_fechado");
    expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
    expect(prisma.guide.findFirst).not.toHaveBeenCalled();
  });

  test("`vazio` no corpo/query também funciona pela querystring (o front manda assim)", async () => {
    prisma.guide.deleteMany.mockResolvedValue({ count: 0 });

    const res = await request(app)
      .delete("/firm/guides/vazio?portalClientId=portal-1&tipo=INSS&competencia=2026-07");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, removed: 0 });
    expect(prisma.guide.findFirst).not.toHaveBeenCalled();
  });

  // ⚠ O CAMINHO LEGÍTIMO DO CURINGA: mover a literal para a frente não pode ter tirado do ar a
  // exclusão de guia por id. Um id qualquer continua caindo no curinga.
  test("o curinga continua atendendo um guideId de verdade", async () => {
    prisma.guide.findFirst.mockResolvedValue(null);

    const res = await request(app).delete("/firm/guides/guide-123");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ ok: false, error: "guide_not_found" });
    expect(prisma.guide.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "guide-123" } }),
    );
    expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  });
});

describe("POST /firm/guides/vazio com faturamento", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isMonthClosed.mockResolvedValue(false);
    prisma.guide.findFirst.mockResolvedValue(null);
    prisma.guide.create.mockImplementation(async ({ data }) => ({ id: "marcador-1", ...data }));
  });

  test.each(["SIMPLES", "INSS", "IRPJ", "CSLL", "PIS", "ISS"])("contador marca %s sem motivo obrigatório nem confirmação extra", async (tipo) => {
    const res = await request(montarApp()).post("/firm/guides/vazio")
      .send({ portalClientId: "portal-1", tipo, competencia: "2026-08" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: "VAZIO", vazioPor: CONTADOR.id, vazioMotivo: null });
    expect(prisma.guide.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      portalClientId: "portal-1", competencia: "2026-08", status: "VAZIO", source: "MANUAL",
      vazioPor: CONTADOR.id, vazioEm: expect.any(Date),
    }) });
  });

  test("mantém motivo opcional e não sobrescreve uma guia processada", async () => {
    const app = montarApp();
    const res = await request(app).post("/firm/guides/vazio")
      .send({ portalClientId: "portal-1", tipo: "IRPJ", competencia: "2026-08", motivo: "Retenção integral" });
    expect(res.body.vazioMotivo).toBe("Retenção integral");
    prisma.guide.findFirst.mockResolvedValue({ id: "real", status: "PROCESSED" });
    const bloqueado = await request(app).post("/firm/guides/vazio")
      .send({ portalClientId: "portal-1", tipo: "IRPJ", competencia: "2026-08" });
    expect(bloqueado.status).toBe(409);
    expect(bloqueado.body.error).toBe("guide_already_present");
    expect(prisma.guide.update).not.toHaveBeenCalled();
    expect(prisma.guide.create).toHaveBeenCalledTimes(1);
  });

  test("mantém o bloqueio de competência fechada", async () => {
    isMonthClosed.mockResolvedValue(true);
    const res = await request(montarApp()).post("/firm/guides/vazio")
      .send({ portalClientId: "portal-1", tipo: "SIMPLES", competencia: "2026-08" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("mes_fechado");
    expect(prisma.guide.create).not.toHaveBeenCalled();
  });
});

describe('AEV01–AEV06 autorização empresarial VAZIO não-SIMPLES', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isMonthClosed.mockResolvedValue(false);
    prisma.guide.findFirst.mockResolvedValue(null);
    prisma.guide.create.mockImplementation(async ({data}) => ({id:'marker',...data}));
    prisma.guide.deleteMany.mockResolvedValue({count:1});
  });
  const call = (method, company = 'portal-1') => request(montarApp())[method]('/firm/guides/vazio')
    .send({portalClientId:company,tipo:'INSS',competencia:'2026-08'});
  const noWrites = () => {
    for (const method of ['create','update','updateMany','delete','deleteMany'])
      expect(prisma.guide[method]).not.toHaveBeenCalled();
  };
  test.each(['post','delete'])('%s recusa vínculo ausente antes de ler dados fiscais', async method => {
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active',role:'assistente'});
    prisma.companyFirmAccess.findUnique.mockResolvedValue(null);
    expect((await call(method)).status).toBe(403);
    noWrites();
    expect(isMonthClosed).not.toHaveBeenCalled();
    expect(prisma.guide.findFirst).not.toHaveBeenCalled();
  });
  test.each(['post','delete'])('%s recusa vínculo revogado e papel insuficiente', async method => {
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active',role:'assistente'});
    for (const link of [{role:'ACCOUNTANT',status:'REMOVED'}, {role:'STAFF',status:'ACTIVE'}]) {
      prisma.companyFirmAccess.findUnique.mockResolvedValue(link);
      expect((await call(method)).status).toBe(403);
      noWrites();
    }
  });
  test.each(['post','delete'])('%s restringe assistente e admite contador sem atribuição', async method => {
    prisma.companyFirmAccess.findUnique.mockImplementation(async ({where}) =>
      where.companyId_userId.companyId === 'portal-1' && where.companyId_userId.userId === CONTADOR.id
        ? {role:'ACCOUNTANT',status:'ACTIVE'} : null);
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active',role:'assistente'});
    for (const company of ['outra-empresa','empresa-outro-escritorio']) {
      expect((await call(method,company)).status).toBe(403);
      noWrites();
    }
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'active'});
    expect((await call(method,'outra-empresa')).status).toBe(200);
  });
  test.each(['post','delete'])('%s revalida revogação durante preparação', async method => {
    isMonthClosed.mockImplementation(async () => {
      prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'inactive'}); return false;
    });
    expect((await call(method)).status).toBe(403);
    noWrites();
  });
  test.each(['post','delete'])('%s mestre ativo independe do papel no vínculo', async method => {
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,role:'admin',status:'active'});
    prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'STAFF',status:'ACTIVE'});
    expect((await call(method)).status).toBe(200);
    prisma.companyFirmAccess.findUnique.mockResolvedValue({role:'FIRM_ADMIN',status:'ACTIVE'});
    expect((await call(method)).status).toBe(200);
  });
});


describe('VAZIO revalidação no CAS e sessão administrativa', () => {
  beforeEach(() => { jest.clearAllMocks(); isMonthClosed.mockResolvedValue(false); });
  test('sessão admin sem vínculo é aceita', async () => {
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,role:'admin',status:'active'});
    prisma.companyFirmAccess.findUnique.mockResolvedValue(null);
    const res = await request(montarApp({...CONTADOR,role:'admin'})).post('/firm/guides/vazio')
      .send({portalClientId:'portal-1',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(200); expect(prisma.guide.create).toHaveBeenCalled();
  });
  test.each(['active-client','inactive'])('identidade revogada %s é recusada', async state => {
    prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:state === 'inactive' ? 'inactive' : 'active',accountType:state === 'active-client' ? 'CLIENT' : 'FIRM'});
    const res = await request(montarApp()).delete('/firm/guides/vazio')
      .send({portalClientId:'portal-1',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(403); expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
  });
  test.each([false,true])('atualização existente revalida no CAS, revogado=%s', async revoked => {
    const marker={id:'marker',portalClientId:'portal-1',tipo:'INSS',competencia:'2026-08',status:'VAZIO',updatedAt:new Date()};
    prisma.guide.findFirst.mockResolvedValue(marker);
    prisma.guide.findUnique.mockImplementation(async () => {
      if (revoked) prisma.user.findUnique.mockResolvedValue({...CONTADOR,status:'inactive'});
      return marker;
    });
    prisma.guide.updateMany.mockResolvedValue({count:1});
    const res=await request(montarApp()).post('/firm/guides/vazio')
      .send({portalClientId:'portal-1',tipo:'INSS',competencia:'2026-08'});
    expect(res.status).toBe(revoked ? 403 : 200);
    expect(prisma.guide.updateMany).toHaveBeenCalledTimes(revoked ? 0 : 1);
    expect(prisma.guide.create).not.toHaveBeenCalled();
  });
});

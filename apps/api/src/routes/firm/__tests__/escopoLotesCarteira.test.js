// O ESCOPO DOS LOTES — quem pode DISPARAR e quem pode LER um job de lote.
//
// ⚠ Dois furos distintos, consertados juntos porque são o mesmo erro em dois sentidos:
//
// 1. ESCRITA — `POST /firm/apuracao/batch` lia `portalClientIds` CRU do corpo e o repassava a
//    `criarBatchJob`. O worker (`apuracaoBatchWorker`) só confere `apuracaoSnapshot.estado ===
//    "fechada"`: valida o ESTADO da apuração, nunca DE QUEM é a empresa. Com o `run-now` logo ao
//    lado transmitindo de verdade (`indicadorTransmissao: true`), isso é ato fiscal IRREVERSÍVEL
//    numa empresa que o usuário não pode nem listar. Faltavam as duas guardas que
//    `/guides/batch-send`, `/guides/liberar-cliente` e `/guides/vazio` já tinham.
//
// 2. LEITURA — `GET /firm/notas-download` fazia `findMany({ orderBy, take: 10 })` **sem `where`**
//    (os 10 jobs mais recentes do sistema inteiro) e `/arquivo` fazia `findUnique({ where: { id } })`,
//    servindo o ZIP a quem conhecesse o jobId. Isso desfazia pelo lado da leitura a guarda
//    `idsDaCarteira` da criação: o escopo já era GRAVADO (`companyIds`, `triggeredBy`) e nunca era
//    consultado. Mesmo furo nas gêmeas (`/sitfis-download`, `/notas-captura`).
//
// ⚠ ESTES TESTES PROVAM A RECUSA, não o caminho feliz — e provam também que o caminho feliz
// continua de pé: admin/contador ativos passam, e o
// STAFF com `CompanyFirmAccess` em TODAS as empresas do job também.
//
// ⚠ 404, NUNCA 403, nas rotas por id: 403 confirmaria que aquele jobId existe.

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

// A fila em si não é o assunto: o que se mede é O QUE CHEGA a ela e QUEM consegue rodá-la.
jest.mock("../../../workers/apuracaoBatchWorker.js", () => ({
  criarBatchJob: jest.fn(async () => ({ jobId: "job-apuracao-1", totalEmpresas: 1, ignoradas: 0 })),
  runApuracaoBatchOnce: jest.fn(async () => ({ processados: 0 })),
}));

// O cleanup varre e atualiza jobs vencidos — ruído para uma pergunta de escopo.
jest.mock("../../../application/notas/download/NotasDownloadService.js", () => {
  const real = jest.requireActual("../../../application/notas/download/NotasDownloadService.js");
  return { ...real, cleanupNotasDownloadJobs: jest.fn(async () => {}) };
});

import request from "supertest";
jest.mock("../../../application/accounting/parcelamento/ParcelamentoAcompanhamentoService.js", () => ({ listarPendenciasParcelamento: jest.fn(async () => []) }));
import { listarPendenciasParcelamento } from "../../../application/accounting/parcelamento/ParcelamentoAcompanhamentoService.js";
import express from "express";
import { createFirmPortalRouter } from "../index.js";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { criarBatchJob, runApuracaoBatchOnce } from "../../../workers/apuracaoBatchWorker.js";

const MINHA = "portal-minha";
const OUTRA = "portal-de-outro-escritorio";

const STAFF = { id: "user-staff", role: "staff", accountType: "FIRM", status: "active", email: "staff@escritorio.com" };
const CONTADOR = { id: "user-contador", role: "contador", accountType: "FIRM", status: "active", email: "contador@escritorio.com" };
const ADMIN = { id: "user-admin", role: "admin", accountType: "FIRM", status: "active", email: "admin@escritorio.com" };

// As duas empresas existem no banco; o STAFF só tem `CompanyFirmAccess` na primeira.
const EXISTEM = new Set([MINHA, OUTRA]);
const VINCULOS = new Map([[MINHA, "ACTIVE"]]);

function montarApp(usuario) {
  const app = express();
  app.use(express.json());
  app.locals.ensureAuthorized = async (req) => {
    req.auth = { user: { ...usuario } };
    return true;
  };
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  app.use("/firm", createFirmPortalRouter({ ensureAuthorized: app.locals.ensureAuthorized, log }));
  return app;
}

// O dublê de `portalClient.findMany` responde às DUAS formas de `where` do arquivo: a de
// `idsDaCarteira` (com `companyFirmAccess` ativo, o filtro de carteira) e a do enriquecimento por razão social
// (sem ele). O assistente depende de atribuição ativa.
function bancoDeEmpresas() {
  prisma.portalClient.findMany.mockImplementation(async ({ where }) => {
    if (where && Object.prototype.hasOwnProperty.call(where, 'firmAccess')) throw Error('Unknown argument firmAccess: PortalClient uses companyFirmAccess');
    const pedidos = where?.id?.in || [...EXISTEM];
    const filtro = where?.companyFirmAccess?.some;
    if (where?.companyFirmAccess && (!filtro || ![STAFF,ADMIN,CONTADOR].some(u=>u.id===filtro.userId) || filtro.status !== 'ACTIVE' || filtro.user?.status !== 'active' || filtro.user.accountType !== 'FIRM')) throw Error('Carteira requires current user and ACTIVE link');
    return pedidos
      .filter(id => EXISTEM.has(id) && (!filtro || VINCULOS.get(id) === filtro.status))
      .map(id => ({ id, razao: `Razão de ${id}` }));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  VINCULOS.clear(); VINCULOS.set(MINHA, "ACTIVE");
  bancoDeEmpresas();
});

describe("central de tarefas preserva carteira e usuário", () => {
  beforeEach(() => {
    prisma.manualTask.updateMany.mockResolvedValue({ count: 0 });
    prisma.manualTask.findMany.mockResolvedValue([]);
    prisma.notasDownloadJob.findMany.mockResolvedValue([]);
    prisma.sitfisDownloadJob.findMany.mockResolvedValue([]);
    prisma.notasCapturaJob.findMany.mockResolvedValue([]);
  });
  test("lista somente jobs inteiramente autorizados, sem iniciar processamento", async () => {
    prisma.notasDownloadJob.findMany.mockResolvedValue([
      { id: "meu", companyIds: [MINHA], status: "processando" },
      { id: "misto", companyIds: [MINHA, OUTRA], status: "processando" },
    ]);
    const res = await request(montarApp(STAFF)).get("/firm/jobs/ativos").expect(200);
    expect(res.body.jobs.map(j => j.jobId)).toEqual(["meu"]);
    expect(runApuracaoBatchOnce).not.toHaveBeenCalled(); expect(criarBatchJob).not.toHaveBeenCalled();
    expect(prisma.manualTask.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ ownerId: STAFF.id }) }));
  });
  test("detalhe requer dono e acesso a todas as empresas", async () => {
    prisma.manualTask.findFirst.mockResolvedValue({ id: "a", companyIds: [OUTRA], result: { private: "segredo" } });
    const res = await request(montarApp(STAFF)).get("/firm/jobs/tarefas/a").expect(404);
    expect(JSON.stringify(res.body)).not.toContain("segredo");
    expect(prisma.manualTask.findFirst).toHaveBeenCalledWith({ where: { id: "a", ownerId: STAFF.id } });
  });
  test("falha de banco não é apresentada como nenhuma tarefa", async () => {
    prisma.manualTask.findMany.mockRejectedValueOnce(new Error("offline"));
    const res = await request(montarApp(CONTADOR)).get("/firm/jobs/ativos").expect(503);
    expect(res.body.ok).toBe(false); expect(res.body.jobs).toBeUndefined();
  });
});

describe("conferência de vencimentos dentro da empresa", () => {
  test("sem vínculo ativo não consulta documentos nem parcelas", async () => {
    prisma.companyFirmAccess.findUnique.mockResolvedValueOnce(null);
    const res = await request(montarApp(STAFF)).get(`/firm/companies/${OUTRA}/guides/due-report?mesVencimento=2026-09`);
    expect(res.status).toBe(403);
    expect(prisma.guide.findMany).not.toHaveBeenCalled();
    expect(prisma.parcela.findMany).not.toHaveBeenCalled();
  });
  test("consulta somente a empresa autorizada, sem restringir competência", async () => {
    prisma.companyFirmAccess.findUnique.mockResolvedValueOnce({ status: "ACTIVE", role: "STAFF", scopes: [] });
    prisma.portalClient.findUnique.mockResolvedValueOnce({ id: MINHA, razao: "Minha" });
    prisma.guide.findMany.mockResolvedValueOnce([]);
    prisma.parcela.findMany.mockResolvedValueOnce([]);
    const res = await request(montarApp(STAFF)).get(`/firm/companies/${MINHA}/guides/due-report?mesVencimento=2026-09`);
    expect(res.status).toBe(200);
    expect(res.body.mesVencimento).toBe("2026-09");
    for (const model of [prisma.guide]) {
      const where = model.findMany.mock.calls[0][0].where;
      expect(where.portalClientId).toEqual({ in: [MINHA] });
      expect(where.competencia).toBeUndefined();
    }
    expect(listarPendenciasParcelamento).toHaveBeenCalledWith({ portalClientIds: [MINHA], mesOperacional: "2026-09" });
  });
});

describe("A — POST /firm/apuracao/batch: transmissão em lote", () => {
  test("STAFF não dispara lote — 403, e nada entra na fila", async () => {
    const res = await request(montarApp(STAFF))
      .post("/firm/apuracao/batch")
      .send({ portalClientIds: [MINHA], competencia: "2026-07" });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden_admin_or_contador_only");
    expect(criarBatchJob).not.toHaveBeenCalled();
  });

  test("o corpo PEDE, a carteira DECIDE: id fora dela é descartado antes de virar fila", async () => {
    // Empresa que não existe na base do escritório: a interseção a deixa de fora em silêncio.
    const res = await request(montarApp(CONTADOR))
      .post("/firm/apuracao/batch")
      .send({ portalClientIds: [MINHA, "portal-inexistente"], competencia: "2026-07" });

    expect(res.status).toBe(200);
    expect(criarBatchJob).toHaveBeenCalledTimes(1);
    expect(criarBatchJob.mock.calls[0][0].portalClientIds).toEqual([MINHA]);
  });

  test("pedindo SÓ o que não é da carteira, a fila recebe lista vazia (e a rota recusa)", async () => {

    const res = await request(montarApp(CONTADOR))
      .post("/firm/apuracao/batch")
      .send({ portalClientIds: ["portal-inexistente"], competencia: "2026-07" });

    expect(criarBatchJob).not.toHaveBeenCalled();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("NO_COMPANIES");
  });

  test("caminho legítimo: contador enfileira a própria carteira", async () => {
    VINCULOS.set(OUTRA, "ACTIVE");
    const res = await request(montarApp(CONTADOR))
      .post("/firm/apuracao/batch")
      .send({ portalClientIds: [MINHA, OUTRA], competencia: "2026-07" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, jobId: "job-apuracao-1" });
    expect(criarBatchJob.mock.calls[0][0].portalClientIds).toEqual([MINHA, OUTRA]);
  });
});

describe("A — POST /firm/apuracao/batch/:jobId/run-now: aqui a declaração SAI", () => {
  test("STAFF não roda a fila — 403, e nenhum ciclo é executado", async () => {
    prisma.apuracaoBatchJob.findUnique.mockResolvedValue({ id: "job-1", status: "running" });
    prisma.apuracaoBatchItem.findMany.mockResolvedValue([{ portalClientId: MINHA }]);

    const res = await request(montarApp(STAFF)).post("/firm/apuracao/batch/job-1/run-now");

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden_admin_or_contador_only");
    expect(runApuracaoBatchOnce).not.toHaveBeenCalled();
  });

  test("caminho legítimo: contador roda o lote", async () => {
    prisma.apuracaoBatchJob.findUnique.mockResolvedValue({ id: "job-1", status: "running", competencia: "2026-07" });
    prisma.apuracaoBatchItem.findMany.mockResolvedValue([{ portalClientId: MINHA }]);
    prisma.apuracaoBatchItem.count.mockResolvedValue(0); // nada pendente: o laço encerra na hora

    const res = await request(montarApp(CONTADOR)).post("/firm/apuracao/batch/job-1/run-now");

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe("A — GET /firm/apuracao/batch/:jobId: o progresso do lote", () => {
  beforeEach(() => {
    prisma.apuracaoBatchJob.findUnique.mockResolvedValue({ id: "job-1", status: "running", competencia: "2026-07" });
  });

  test("lote de empresa alheia responde 404 — não 403, que confirmaria o jobId", async () => {
    prisma.apuracaoBatchItem.findMany.mockResolvedValue([{ portalClientId: OUTRA, status: "pendente" }]);

    const res = await request(montarApp(STAFF)).get("/firm/apuracao/batch/job-1");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ ok: false, error: "job_not_found" });
  });

  test("com acesso a TODAS as empresas do lote, o STAFF acompanha normalmente", async () => {
    prisma.apuracaoBatchItem.findMany.mockResolvedValue([{ portalClientId: MINHA, status: "ok" }]);

    const res = await request(montarApp(STAFF)).get("/firm/apuracao/batch/job-1");

    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
  });

  // ⚠ CONTENÇÃO, NÃO INTERSEÇÃO: o progresso é do lote INTEIRO. Uma empresa alheia dentro dele
  // fecha o job todo — devolver "a parte que é sua" inventaria um lote que não existe.
  test("uma empresa alheia no meio do lote fecha o lote inteiro", async () => {
    prisma.apuracaoBatchItem.findMany.mockResolvedValue([
      { portalClientId: MINHA, status: "ok" },
      { portalClientId: OUTRA, status: "ok" },
    ]);

    const res = await request(montarApp(STAFF)).get("/firm/apuracao/batch/job-1");

    expect(res.status).toBe(404);
  });
});

describe("B — o ZIP das notas e as rotas gêmeas", () => {
  const jobDeOutro = { id: "job-zip", status: "processando", companyIds: [OUTRA], arquivoPath: null };
  const jobMeu = { id: "job-zip", status: "processando", companyIds: [MINHA], arquivoPath: null };

  test("baixar o ZIP de um lote alheio: 404", async () => {
    prisma.notasDownloadJob.findUnique.mockResolvedValue(jobDeOutro);

    const res = await request(montarApp(STAFF)).get("/firm/notas-download/job-zip/arquivo");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ ok: false, error: "job_not_found" });
  });

  test("mesmo lote misto (uma minha, uma alheia): 404 — o ZIP é um só", async () => {
    prisma.notasDownloadJob.findUnique.mockResolvedValue({ ...jobMeu, companyIds: [MINHA, OUTRA] });

    const res = await request(montarApp(STAFF)).get("/firm/notas-download/job-zip/arquivo");

    expect(res.status).toBe(404);
  });

  // Com acesso, a guarda de escopo deixa passar e quem responde é a regra de NEGÓCIO (o zip ainda
  // está sendo gerado) — 409, não 404. É o que separa "não é seu" de "ainda não ficou pronto".
  test("com acesso, o STAFF passa da guarda e cai na regra de negócio (409 nao_concluido)", async () => {
    prisma.notasDownloadJob.findUnique.mockResolvedValue(jobMeu);

    const res = await request(montarApp(STAFF)).get("/firm/notas-download/job-zip/arquivo");

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("nao_concluido");
  });

  test("admin alcança regra do ZIP sem atribuição", async () => {
    prisma.notasDownloadJob.findUnique.mockResolvedValue(jobDeOutro);

    const res = await request(montarApp(ADMIN)).get("/firm/notas-download/job-zip/arquivo");

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("nao_concluido");
  });

  test("o progresso do job alheio também é 404", async () => {
    prisma.notasDownloadJob.findUnique.mockResolvedValue(jobDeOutro);

    const res = await request(montarApp(STAFF)).get("/firm/notas-download/job-zip");

    expect(res.status).toBe(404);
  });

  test("a lista de 'Downloads recentes' mostra só os lotes da carteira de quem pede", async () => {
    prisma.notasDownloadJob.findMany.mockResolvedValue([
      { id: "job-alheio", status: "concluido", companyIds: [OUTRA] },
      { id: "job-meu", status: "concluido", companyIds: [MINHA] },
    ]);

    const res = await request(montarApp(STAFF)).get("/firm/notas-download");

    expect(res.status).toBe(200);
    expect(res.body.jobs.map((j) => j.id)).toEqual(["job-meu"]);
  });

  test("a lista do mestre contém todas as empresas", async () => {
    prisma.notasDownloadJob.findMany.mockResolvedValue([
      { id: "job-alheio", status: "concluido", companyIds: [OUTRA] },
      { id: "job-meu", status: "concluido", companyIds: [MINHA] },
    ]);

    const res = await request(montarApp(ADMIN)).get("/firm/notas-download");

    expect(res.body.jobs.map((j) => j.id)).toEqual(["job-alheio","job-meu"]);
  });

  test("gêmea SITFIS: o ZIP das situações fiscais alheias é 404", async () => {
    prisma.sitfisDownloadJob.findUnique.mockResolvedValue({ id: "job-sitfis", status: "processando", companyIds: [OUTRA] });

    const res = await request(montarApp(STAFF)).get("/firm/sitfis-download/job-sitfis/arquivo");

    expect(res.status).toBe(404);
  });

  test("gêmea SITFIS: com acesso, passa da guarda (409 nao_concluido)", async () => {
    prisma.sitfisDownloadJob.findUnique.mockResolvedValue({ id: "job-sitfis", status: "processando", companyIds: [MINHA] });

    const res = await request(montarApp(STAFF)).get("/firm/sitfis-download/job-sitfis/arquivo");

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("nao_concluido");
  });

  test("gêmea SITFIS: o progresso alheio é 404", async () => {
    prisma.sitfisDownloadJob.findUnique.mockResolvedValue({ id: "job-sitfis", status: "concluido", companyIds: [OUTRA] });

    const res = await request(montarApp(STAFF)).get("/firm/sitfis-download/job-sitfis");

    expect(res.status).toBe(404);
  });

  test("gêmea da CAPTURA: o job alheio (com razão social e CNPJ nos itens) é 404", async () => {
    prisma.notasCapturaJob.findUnique.mockResolvedValue({
      id: "job-captura", status: "concluido", alvos: ["NFSE"], companyIds: [OUTRA],
      itens: [{ portalClientId: OUTRA, razao: "EMPRESA ALHEIA LTDA", cnpj: "11222333000181", alvo: "NFSE", status: "capturou" }],
    });

    const res = await request(montarApp(STAFF)).get("/firm/notas-captura/job-captura");

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("EMPRESA ALHEIA");
  });

  test("gêmea da CAPTURA: com acesso, o job é entregue", async () => {
    prisma.notasCapturaJob.findUnique.mockResolvedValue({
      id: "job-captura", status: "concluido", alvos: ["NFSE"], companyIds: [MINHA],
      itens: [{ portalClientId: MINHA, razao: "EMPRESA DO STAFF LTDA", cnpj: "11222333000181", alvo: "NFSE", status: "capturou" }],
    });

    const res = await request(montarApp(STAFF)).get("/firm/notas-captura/job-captura");

    expect(res.status).toBe(200);
    expect(res.body.job.jobId).toBe("job-captura");
  });

  test("gêmea da CAPTURA: a lista de consultas recentes também é filtrada", async () => {
    prisma.notasCapturaJob.findMany.mockResolvedValue([
      { id: "captura-alheia", status: "concluido", alvos: ["NFSE"], companyIds: [OUTRA] },
      { id: "captura-minha", status: "concluido", alvos: ["NFSE"], companyIds: [MINHA] },
    ]);

    const res = await request(montarApp(STAFF)).get("/firm/notas-captura");

    expect(res.status).toBe(200);
    expect(res.body.jobs.map((j) => j.jobId)).toEqual(["captura-minha"]);
  });
});


describe('relação Prisma e vigência de acesso no polling', () => {
  beforeEach(() => {
    prisma.manualTask.updateMany.mockResolvedValue({ count: 0 });
  });
  test('dublê rejeita o nome inexistente em vez de validar um contrato fictício', async () => {
    await expect(prisma.portalClient.findMany({where:{firmAccess:{some:{userId:STAFF.id}}}})).rejects.toThrow('Unknown argument firmAccess');
  });
  test.each(['REMOVED', 'INACTIVE', null])('tarefa aceita fica indisponível após vínculo %s, sem perder resultado', async status => {
    const persisted={id:'accepted-task',ownerId:STAFF.id,companyIds:[MINHA],status:'done',result:{ok:true,saved:'evidence'},responseStatus:200};
    prisma.manualTask.findFirst.mockImplementation(async ({where}) => where.ownerId===persisted.ownerId ? persisted : null);
    const app=montarApp(STAFF);
    const valid=await request(app).get('/firm/jobs/tarefas/accepted-task').expect(200);
    expect(valid.body.task.result).toEqual(persisted.result);
    expect(prisma.portalClient.findMany).toHaveBeenCalledWith({where:{id:{in:[MINHA]},companyFirmAccess:{some:expect.objectContaining({userId:STAFF.id,status:'ACTIVE'})}},select:{id:true}});
    if(status)VINCULOS.set(MINHA,status);else VINCULOS.delete(MINHA);
    const denied=await request(app).get('/firm/jobs/tarefas/accepted-task').expect(404);
    expect(denied.body).toEqual({ok:false,error:'task_not_found'});
    expect(persisted.result).toEqual({ok:true,saved:'evidence'});
    expect(prisma.manualTask.findFirst).toHaveBeenLastCalledWith({where:{id:'accepted-task',ownerId:STAFF.id}});
    expect(criarBatchJob).not.toHaveBeenCalled();expect(runApuracaoBatchOnce).not.toHaveBeenCalled();
  });
  test('um vínculo removido em job misto impede revelar o resultado inteiro', async () => {
    VINCULOS.set(OUTRA,'REMOVED');
    prisma.manualTask.findFirst.mockResolvedValue({id:'mixed',ownerId:STAFF.id,companyIds:[MINHA,OUTRA],status:'done',result:{private:'do-not-leak'}});
    const res=await request(montarApp(STAFF)).get('/firm/jobs/tarefas/mixed').expect(404);
    expect(JSON.stringify(res.body)).not.toContain('do-not-leak');
  });
  test('dono diferente é recusado mesmo com empresa autorizada', async () => {
    const persisted={id:'other-owner',ownerId:CONTADOR.id,companyIds:[MINHA],status:'done'};
    prisma.manualTask.findFirst.mockImplementation(async ({where}) => where.ownerId===persisted.ownerId ? persisted : null);
    await request(montarApp(STAFF)).get('/firm/jobs/tarefas/other-owner').expect(404);
    expect(prisma.manualTask.findFirst).toHaveBeenCalledWith({where:{id:'other-owner',ownerId:STAFF.id}});
  });
  test.each([ADMIN,CONTADOR])('papel global $role conserva leitura da tarefa própria sem atribuição', async user => {
    VINCULOS.clear();
    prisma.manualTask.findFirst.mockResolvedValue({id:'global',ownerId:user.id,companyIds:[OUTRA],status:'done',result:{ok:true},responseStatus:200});
    const res=await request(montarApp(user)).get('/firm/jobs/tarefas/global').expect(200);
    expect(res.body.task.result).toEqual({ok:true});
    expect(prisma.manualTask.findFirst).toHaveBeenCalledWith({where:{id:'global',ownerId:user.id}});
    expect(prisma.portalClient.findMany).toHaveBeenCalled();
  });
});

describe('lista de apuração usa vínculo ativo existente no schema', () => {
  beforeEach(() => {
    for(const model of [prisma.apuracaoSnapshot,prisma.companyMonthlyCircular,prisma.portalInvoice,prisma.portalSyncState]) model.findMany.mockResolvedValue([]);
    prisma.pendenciaPosFechamento.groupBy.mockResolvedValue([]);
  });
  test.each(['ACTIVE','REMOVED','INACTIVE'])('STAFF com vínculo %s recebe somente carteira vigente', async status => {
    VINCULOS.set(MINHA,status);
    const res=await request(montarApp(STAFF)).get('/firm/apuracao?competencia=2026-10').expect(200);
    expect(res.body.items.map(item=>item.portalClientId)).toEqual(status==='ACTIVE'?[MINHA]:[]);
    expect(prisma.portalClient.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{status:{not:'SUSPENSA'},companyFirmAccess:{some:expect.objectContaining({userId:STAFF.id,status:'ACTIVE'})}}}));
    expect(criarBatchJob).not.toHaveBeenCalled();expect(runApuracaoBatchOnce).not.toHaveBeenCalled();
  });
  test.each([ADMIN,CONTADOR])('lista $role usa o escritório único sem atribuição', async user => {
    VINCULOS.clear();
    const res=await request(montarApp(user)).get('/firm/apuracao?competencia=2026-10').expect(200);
    expect(res.body.items.map(item=>item.portalClientId)).toEqual([MINHA,OUTRA]);
    expect(prisma.portalClient.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{status:{not:'SUSPENSA'}}}));
  });
});

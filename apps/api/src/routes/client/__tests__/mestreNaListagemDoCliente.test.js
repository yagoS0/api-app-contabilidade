import express from "express";
import request from "supertest";
import { createClientPortalRouter } from "../index.js";
import { prisma } from "../../../infrastructure/db/prisma.js";

jest.mock("../../../infrastructure/db/prisma.js", () => ({ prisma: {
  portalClient: { findUnique: jest.fn() },
  nfseRecorrencia: { findMany: jest.fn() },
  $transaction: jest.fn(queries => Promise.all(queries)),
  companyClientUser: { findMany: jest.fn(), findUnique: jest.fn() },
  companyFirmAccess: { findMany: jest.fn(), findUnique: jest.fn() },
} }));

test("PV01–PV05 — lista, seleção e notas seguem os vínculos da sessão", async () => {
  const app = express();
  const user = { id: "mestre", role: "admin", accountType: "FIRM", podeAbrirPortalDoCliente: true };
  app.locals.ensureAuthorized = async req => { req.auth = { user }; return true; };
  app.use("/client", createClientPortalRouter({ ensureAuthorized: app.locals.ensureAuthorized, log: {} }));
  const url = "/client/companies";
  const a = { id: "a", emissaoClienteLiberada: false };
  const b = { id: "b", emissaoClienteLiberada: true };
  prisma.companyClientUser.findMany.mockResolvedValueOnce([{ company: a, role: "CLIENT_ADMIN" }]).mockResolvedValue([]);
  prisma.companyFirmAccess.findMany.mockResolvedValueOnce([{ company: a }, { company: b }]).mockResolvedValue([]);
  const resposta = await request(app).get(url).expect(200);
  for (const model of [prisma.companyClientUser, prisma.companyFirmAccess]) {
    expect(model.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: user.id, status: "ACTIVE" },
    }));
  }
  expect(resposta.body.data).toEqual([
    expect.objectContaining({ companyId: "a", myRole: "CLIENT_ADMIN", emissaoNfseLiberada: false, visitaDoEscritorio: false }),
    expect.objectContaining({ companyId: "b", myRole: "FINANCEIRO", visitaDoEscritorio: true }),
  ]);
  expect((await request(app).get(url).expect(200)).body.data).toEqual([]);
  for (const rota of ["/a/invoices", "/b/invoices/sync", "/outro/invoices/documento/xml", "/a/nfse/recorrencias"]) {
    await request(app).get(url + rota).expect(403);
  }
});

test("PV06–PV07 — histórico da empresa sem emissão, gestão ou acesso após revogação", async () => {
  const app = express();
  const user = { id: "mestre", role: "admin", accountType: "FIRM" };
  app.locals.ensureAuthorized = async req => { req.auth = { user }; return true; };
  app.use("/client", createClientPortalRouter({ ensureAuthorized: app.locals.ensureAuthorized, log: {} }));
  const url = "/client/companies/a/nfse/recorrencias";
  const items = [
    { id: "antiga", autorizadoPor: "outra-pessoa", modelo: {} },
    { id: "portal", autorizadoPor: "cliente", modelo: { portalClienteId: "a" } },
  ];
  prisma.portalClient.findUnique.mockResolvedValue({ id: "a", companyId: "legada", emissaoClienteLiberada: false });
  prisma.nfseRecorrencia.findMany.mockResolvedValue(items);
  prisma.companyClientUser.findUnique.mockResolvedValue({ status: "ACTIVE", role: "FINANCEIRO" });
  const resposta = await request(app).get(url + "?companyId=b").expect(200);
  expect(resposta.body.items).toEqual(items);
  expect(prisma.nfseRecorrencia.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { companyId: "legada" },
  }));
  for (const acao of ["", "/antiga/pausar", "/antiga/retomar"]) {
    await request(app).post(url + acao).expect(403);
  }
  prisma.companyClientUser.findUnique.mockResolvedValue({ status: "ACTIVE", role: "CLIENT_ADMIN" });
  await request(app).get(url).expect(200);
  await request(app).post(url).expect(403);
  prisma.companyClientUser.findUnique.mockResolvedValue(null);
  await request(app).get(url).expect(403);
  expect(prisma.nfseRecorrencia.findMany).toHaveBeenCalledTimes(2);
});

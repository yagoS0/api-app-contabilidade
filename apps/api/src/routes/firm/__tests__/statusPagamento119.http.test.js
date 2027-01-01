import express from "express";
import request from "supertest";
import { createStatusRouter } from "../../status.js";
import { createFirmPortalRouter } from "../index.js";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { getRoutineExecutionStatus } from "../../../workers/scheduledRoutineService.js";

jest.mock("../../../infrastructure/db/prisma.js", () => ({ prisma: { appSetting: { findFirst: jest.fn() } } }));
jest.mock("../../../workers/scheduledRoutineService.js", () => ({ getRoutineExecutionStatus: jest.fn() }));
jest.mock("../../../application/fiscal/serpro/SerproRuntimeSettings.js", () => ({ getSerproRuntimeSettings: async () => ({}) }));

function app(user) {
  const instance = express();
  const ensureAuthorized = async req => { req.auth = { user }; return true; };
  instance.locals.ensureAuthorized = ensureAuthorized;
  instance.use(createStatusRouter({ ensureAuthorized }));
  instance.use("/firm", createFirmPortalRouter({ ensureAuthorized, log: { info: jest.fn(), error: jest.fn() } }));
  return instance;
}

beforeEach(() => {
  const item = { companyId:"empresa-externa", razao:"Sigilosa", parcelaId:"p-externa",
    status:"intervalo_minimo", consultadoEm:"2026-09-23", motivo:"TOTAL_DIVERGENTE" };
  const summary = { results:[item], parcelas:{results:[item]} };
  prisma.appSetting.findFirst.mockResolvedValue({ key:"serpro_pgdasd_log:1",value:{ worker:"serpro_payment_confirmation", summary } });
  getRoutineExecutionStatus.mockResolvedValue([{routine:"pagamento",enabled:true,lastRun:{result:summary}}]);
});

test.each([["/status","CLIENT","admin"],["/status","FIRM","assistente"],["/firm/serpro/status","FIRM","assistente"]])(
  "%s impede projeção global de parcelas para %s %s", async (path,accountType,role)=>{
    const response = await request(app({ accountType, role, status:"active", id:"u" })).get(path+"?role=admin").expect(200);
    expect(response.text).not.toMatch(/Sigilosa|externa|DIVERGENTE|2026-09-23/);
  });
test.each(["admin","contador"])("perfil global %s preserva os resultados autorizados",async role=>{
  const response = await request(app({ accountType:"FIRM", role, status:"active", id:"u" })).get("/firm/serpro/status").expect(200);
  expect(response.body.routines[0].lastRun.result.results[0].companyId).toBe("empresa-externa");
  expect(response.body.lastRun.value.summary.parcelas.results[0].razao).toBe("Sigilosa");
});

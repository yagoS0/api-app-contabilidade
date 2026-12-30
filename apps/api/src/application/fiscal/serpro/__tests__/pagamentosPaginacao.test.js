jest.mock("../../../../config.js", () => ({ ...jest.requireActual("../../../../config.js"), INTEGRACAO_SERPRO_PARCELAMENTO: true }));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: { guide: { findMany: jest.fn() } } }));
jest.mock("../../../accounting/parcelamento/ParcelamentoV2Service.js", () => ({ recalcularEstadosParcelasEmAberto: jest.fn(async () => ({})), gerarPagamentoParcelaFromGuide: jest.fn() }));
jest.mock("../CompanyRotinasService.js", () => ({ idsComRotinaAtiva: jest.fn(async () => new Set(["empresa"])) }));
jest.mock("../SerproParcelaPagamentoService.js", () => ({ confirmarPagamentoParcela: jest.fn(), confirmarPagamentosParcelasEmLote: jest.fn(async () => ({ total: 0, results: [] })) }));
import { idsComRotinaAtiva } from "../CompanyRotinasService.js";
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { runPaymentConfirmationOnce } from "../SerproPaymentConfirmationService.js";
test("guias sem documento no primeiro lote não ocultam a guia 501", async () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({ id: `g${String(i).padStart(4, "0")}`, tipo: "INSS", extracted: {}, portalClientId: "empresa" }));
  prisma.guide.findMany.mockImplementation(async ({ where, take }) => rows.filter(r => !where.id?.gt || r.id > where.id.gt).slice(0, take));
  const r = await runPaymentConfirmationOnce({ portalClientId: "empresa" });
  expect(r.total).toBe(501);
  expect(r.semDoc).toBe(501);
  expect(prisma.guide.findMany).toHaveBeenCalledTimes(2);
  expect(prisma.guide.findMany.mock.calls[1][0].where).toMatchObject({ portalClientId: "empresa", id: { gt: "g0499" }, parcelamentoId: null });
});

import { confirmarPagamentosParcelasEmLote } from "../SerproParcelaPagamentoService.js";
import { recalcularEstadosParcelasEmAberto } from "../../../accounting/parcelamento/ParcelamentoV2Service.js";

test("competência e autorização transacional alcançam o calendário e a consulta de parcelas", async () => {
  const authorizeCompany = jest.fn();
  const escopo = { portalClientId: "empresa", competencia: "2026-09" };
  prisma.guide.findMany.mockResolvedValue([]);
  await runPaymentConfirmationOnce({ ...escopo, authorizeCompany, userId: "contador" });
  expect(prisma.guide.findMany.mock.calls.at(-1)[0].where).toMatchObject(escopo);
  expect(confirmarPagamentosParcelasEmLote).toHaveBeenLastCalledWith(expect.objectContaining({
    competencia: escopo.competencia, portalClientIds: ["empresa"], authorizeCompany,
  }));
  const rec = recalcularEstadosParcelasEmAberto.mock.calls.at(-1)[0];
  expect(rec).toMatchObject(escopo);
  const tx = {};
  await rec.assertActive(tx);
  expect(authorizeCompany).toHaveBeenLastCalledWith("empresa", tx);
});

test("revogação sob trava interrompe a confirmação por empresa", async () => {
  const erro = Object.assign(new Error("revogada"), { status: 403 });
  recalcularEstadosParcelasEmAberto.mockRejectedValueOnce(erro);
  await expect(runPaymentConfirmationOnce({ portalClientId: "empresa", authorizeCompany: jest.fn() })).rejects.toBe(erro);
});

test("revogação no recálculo de uma empresa não impede o calendário das demais", async () => {
  idsComRotinaAtiva.mockResolvedValueOnce(new Set(["revogada", "ativa"]));
  recalcularEstadosParcelasEmAberto.mockRejectedValueOnce(Object.assign(new Error("negado"), { status: 403 }));
  await runPaymentConfirmationOnce({ authorizeCompany: jest.fn(), competencia: "2026-09" });
  expect(recalcularEstadosParcelasEmAberto).toHaveBeenLastCalledWith(expect.objectContaining({
    portalClientId: "ativa", competencia: "2026-09",
  }));
});

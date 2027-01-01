jest.mock("../SerproPagtoWebService.js", () => ({ confirmarPagamento: jest.fn() }));
jest.mock("../../../guides/GuidePaymentStatusService.js", () => ({
  isGuidePaid: () => false, markGuideOpenBySerpro: jest.fn(), markGuidePaidByComprovante: jest.fn(),
}));
import { confirmarPagamento } from "../SerproPagtoWebService.js";
import { markGuideOpenBySerpro, markGuidePaidByComprovante } from "../../../guides/GuidePaymentStatusService.js";
jest.mock("../../../../config.js", () => ({ ...jest.requireActual("../../../../config.js"), INTEGRACAO_SERPRO_PARCELAMENTO: true }));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: { guide: { findMany: jest.fn(), findUnique: jest.fn() } } }));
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

test.each([
  [["paid", "NAO_LOCALIZADO", "DIVERGENTE", "error", "intervalo_minimo"], false, [1, 1, 1, 1, 1]],
  [["DIVERGENTE"], false, [0, 0, 1, 0, 0]],
  [["paid"], true, [1, 0, 0, 0, 0]],
  [["NAO_LOCALIZADO"], false, [0, 1, 0, 0, 0]],
])("consolida parcelas sem confundir pendências com erros ou quitação %j", async (statuses, truncado, contagens) => {
  prisma.guide.findMany.mockResolvedValue([]);
  const results = statuses.map(status => ({ status, competencia: "202609", ...(status === "DIVERGENTE" ? { motivo: "TOTAL_DIVERGENTE" } : {}) }));
  confirmarPagamentosParcelasEmLote.mockResolvedValueOnce({ total: results.length, results, truncado });
  const r = await runPaymentConfirmationOnce({ portalClientId: "empresa", competencia: "2026-09" });
  const [paid, naoLocalizado, divergentes, errors, pendentes] = contagens;
  expect(r).toMatchObject({ total: results.length, paid, naoLocalizado, divergentes, errors, pendentes, truncado, results });
  expect(r.partial).toBe(truncado || divergentes + errors + pendentes > 0);
  if (divergentes) expect(r.mensagem).toMatch(/diverg/i);
  if (truncado) expect(r.mensagem).toMatch(/limite/i);
  if (pendentes) expect(r.mensagem).toMatch(/sem consulta/i);
});
test.each([{}, { pago: "false" }, new Error("privado")])("resposta inválida preserva estado e diagnostica sem dados internos %j", async resposta => {
  jest.clearAllMocks();
  const g = { id: "g", updatedAt: new Date("2026-09-20"), portalClientId: "c", cnpj: "12345678000190", status: "PROCESSED", tipo: "INSS", competencia: "2026-09", extracted: { numeroDocumento: "123" } };
  prisma.guide.findMany.mockResolvedValueOnce([g]);
  prisma.guide.findUnique.mockResolvedValueOnce(g);
  if (resposta instanceof Error) confirmarPagamento.mockRejectedValueOnce(Object.assign(resposta, { code: "privado", details: { codigoSerpro: "privado" } }));
  else confirmarPagamento.mockResolvedValueOnce(resposta);
  const r = await runPaymentConfirmationOnce({ portalClientId: "c" });
  expect(confirmarPagamento).toHaveBeenCalled();
  expect(r).toMatchObject({ errors: 1, paid: 0, naoLocalizado: 0 });
  expect(JSON.stringify(r)).not.toContain("privado");
  expect(markGuideOpenBySerpro).not.toHaveBeenCalled();
  expect(markGuidePaidByComprovante).not.toHaveBeenCalled();
});

test("fora da janela não equivale a consulta nem falha técnica", async () => {
  prisma.guide.findMany.mockResolvedValueOnce([]);
  const results = ["ainda_nao_vencida", "fora_da_janela_d2", "acompanhamento_exclusivo", "guia_recalculada"].map(status => ({ status }));
  confirmarPagamentosParcelasEmLote.mockResolvedValueOnce({ total: results.length, results, truncado: false });
  const r = await runPaymentConfirmationOnce({ scheduledAt: "2026-09-24T11:00:00Z" });
  expect(r).toMatchObject({ partial: false, foraDaAgenda: 4, pendentes: 0, errors: 0, paid: 0, naoLocalizado: 0 });
});

test("lote informa que parcelas ficaram fora da consulta",async()=>{
  prisma.guide.findMany.mockResolvedValue([]);
  confirmarPagamentosParcelasEmLote.mockResolvedValueOnce({ total:0,results:[],skipped:"integracao_parcelamento_desabilitada" });
  const r=await runPaymentConfirmationOnce({portalClientId:"empresa"});
  expect(r.mensagem).toMatch(/parcelas não consultadas/i);
  expect(r.partial).toBe(true);
});

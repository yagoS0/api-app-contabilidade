import { act, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { createBackgroundTaskClient } from "../../../api/real/backgroundTasks";
import { useManageCompaniesWorkspace } from "../useManageCompaniesWorkspace";
import { resultadoExtrato, resultadoPagamento } from "../../../features/fiscal/serpro/lib/consultaResultado";

test.each([undefined, {}, { ok: true }, { result: {} }, { result: { total: 0 } }])("pagamento não transforma contrato inválido em zero: %j", p => {
  expect(resultadoPagamento(p)).toMatchObject({ ok: false, message: expect.stringMatching(/sem confirmação/) });
});
test("pagamento parcialmente confirmado conserva a falha", () => {
  expect(resultadoPagamento({ result: { total: 2, paid: 1, errors: 1, mensagem: "1 paga; 1 com erro" } })).toEqual({ ok: false, message: "1 paga; 1 com erro" });
});
test.each([
  [{ ok: false, reason: "mes_fechado" }, /Mês contábil fechado/],
  [{ ok: true, skipped: [{ eventType: "RECEITA", reason: "missing_rule" }] }, /Regra contábil ausente/],
  [{ ok: true, divergences: [{ message: "Contas pendentes de classificação" }] }, /Contas pendentes/],
])("extrato preserva motivo da pendência %j", (accounting, texto) => {
  expect(resultadoExtrato({ result: { circular: { serproSyncStatus: "SUCCESS" }, accounting } })).toMatchObject({ ok: false, message: expect.stringMatching(texto) });
});
test("menu executa extrato com reaproveitamento e retorna pendência, sem repetir", async () => {
  const api = { listCompanies: jest.fn(async () => []), getCompanyGuides: jest.fn(async () => []), getSerproSettings: jest.fn(async () => ({})), syncPgdasCircular: jest.fn(async () => ({ result: { reutilizado: true, circular: { serproSyncStatus: "SUCCESS" }, accounting: { ok: false, reason: "mes_fechado" } } })) };
  const feedback = { clearFeedback: jest.fn(), setError: jest.fn(), setMessage: jest.fn() };
  const wrapper = ({ children }) => <MemoryRouter>{children}</MemoryRouter>;
  const { result } = renderHook(() => useManageCompaniesWorkspace({ api, page: "companyDetail", setPage: jest.fn(), feedback }), { wrapper });
  let r;
  await act(async () => { r = await result.current.runSerproOp("extrato", "c", "2026-09"); });
  expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/reaproveitado.*Mês contábil fechado/) });
  expect(api.syncPgdasCircular).toHaveBeenCalledTimes(1);
  expect(api.syncPgdasCircular).toHaveBeenCalledWith("c", "2026-09", { atualizar: false });
});

test.each([
  { divergentes: 1 },
  { results: [{ status: "DIVERGENTE" }] },
  { truncado: true, paid: 1 },
  { partial: true, paid: 1 },
  { parcelas: { truncado: true }, paid: 1 },
  { pendentes: 1 },
  { paid: 1, results: [] },
  { paid: 1, results: [{ status: "DIVERGENTE" }] },
  {},
])("pagamento parcial ou inconclusivo não comunica sucesso %j", campos => {
  expect(resultadoPagamento({ ok: true, result: { total: 1, paid: 0, errors: 0, ...campos } }).ok).toBe(false);
});
test("negativa válida não comunica quitação nem falha técnica", () => {
  const r = resultadoPagamento({ ok: true, result: { total: 1, paid: 0, errors: 0, naoLocalizado: 1 } });
  expect(r.message).toMatch(/1 não localizado/);
});

test.each([
  [200, "forbidden", /autorização/i, false, true],
  [200, "GUIA_ALTERADA", /guia.*alterada/i, true, true],
  [200, "DAS_PAGAMENTO_INDISPONIVEL", /pagamento do DAS/i, true, false],
  [200, "FALHA_INTERNA", /guia do DAS/i, false, false],
  [403, "forbidden", /autorização/i, false, false],
  [409, "GUIA_ALTERADA", /guia.*alterada/i, false, false],
  [409, "SN_DAS_CUSTODIA_PENDENTE", /documentos do DAS/i, false, false],
])("extrato individual e lote preservam pendência HTTP %i %s", async (responseStatus, code, motivo, reutilizado, ok) => {
  const payload = responseStatus === 200 ? { ok, result: {
    reutilizado, circular: { serproSyncStatus: "SUCCESS" },
    accounting: { ok: true, generatedEntries: [{ action: "created" }] },
    guideFetchError: { code, message: "interno" },
  } } : { error: code, message: "interno" };
  const request = jest.fn(async () => ({ task: { responseStatus, status: "error", result: payload } }));
  const client = createBackgroundTaskClient(request);
  const api = { listCompanies: jest.fn(async () => []), getCompanyGuides: jest.fn(async () => []),
    getSerproSettings: jest.fn(async () => ({})), syncPgdasCircular: jest.fn(() => client.result({ taskId: "t" })) };
  const feedback = { clearFeedback: jest.fn(), setError: jest.fn(), setMessage: jest.fn() };
  const wrapper = ({ children }) => <MemoryRouter>{children}</MemoryRouter>;
  const { result } = renderHook(() => useManageCompaniesWorkspace({ api, page: "companyDetail", setPage: jest.fn(), feedback }), { wrapper });
  let individual, lote;
  await act(async () => { individual = await result.current.handleSyncSerproPgdas("c", { competencia: "2026-09" }); });
  await act(async () => { lote = await result.current.runSerproOp("extrato", "c", "2026-09"); });
  expect(feedback.setMessage).not.toHaveBeenCalled();
  expect(feedback.setError).toHaveBeenCalledWith(expect.stringMatching(motivo));
  for (const resumo of [individual, lote]) {
    expect(resumo).toMatchObject({ ok: false, message: expect.stringMatching(motivo) });
    expect(resumo.message).not.toMatch(/interno/);
    if (responseStatus === 200) expect(resumo.message).toMatch(reutilizado ? /reaproveitado.*criados/ : /obtido.*criados/);
  }
  expect(api.syncPgdasCircular).toHaveBeenCalledTimes(2);
});

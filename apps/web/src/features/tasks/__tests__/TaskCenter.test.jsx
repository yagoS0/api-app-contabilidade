import { fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TaskCenter } from "../TaskCenter";
import { TaskCenterPlacement } from "../TaskCenterPlacement";
import { OfficeNavigation } from "../../../app/navigation/OfficeNavigation";
import { useBackgroundJobs } from "../../companies/list/hooks/useBackgroundJobs";
import { renderHook } from "@testing-library/react";

test.each([
  { error: 'TRANSMISSAO_RESULTADO_INCERTO' },
  { code: 'TRANSMISSAO_PENDENTE_CONFERENCIA' },
  { estado: 'DESCONHECIDA' },
])('pendência no envelope prevalece sobre declaração anterior aninhada: %j', pendencia => {
  const api = { getBackgroundTask: jest.fn() };
  const result = { ...pendencia, result: { transmissao: { confirmada: true, numeroDeclaracao: 'anterior' } } };
  render(<MemoryRouter><TaskCenter api={api} background={{ tarefas: [{ jobId: 'retificacao', tipo: 'apuracao-retificacao', status: 'done', result }] }} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Tarefas/ }));
  expect(screen.getByText('Transmissão aguardando confirmação.')).toBeInTheDocument();
  expect(screen.queryByText(/Declaração confirmada:/)).not.toBeInTheDocument();
  expect(api.getBackgroundTask).not.toHaveBeenCalled();
});

test.each([
  ['apuracao-calculo', { calculoId: 'c1', dasValor: 248.92 }, /DAS estimado: R\$\s*248,92/],
  ['apuracao-transmissao', { numeroDeclaracao: '123', transmissao: { confirmada: true, numeroDeclaracao: '123' }, posTransmissao: { guia: { skipped: true } } }, /Guia pendente/],
  ['consulta-fiscal', { ok: true, totalDocs: 2, warning: 'HTTP_429' }, /incompleta/i],
  ['consulta-fiscal', { ok: false, totalDocs: 0, message: 'SSL routines:decryption failed or bad record mac' }, /conexão/i],
])('resultado %s explica efeito confirmado sem nova operação', (tipo, result, expected) => {
  const api = { getBackgroundTask: jest.fn() };
  render(<MemoryRouter><TaskCenter api={api} background={{ tarefas: [{ jobId: 'fiscal', tipo, descricao: tipo === 'consulta-fiscal' ? 'Consulta de NFS-e' : '', status: 'done', result: { ok: true, result } }] }} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Tarefas/ }));
  expect(screen.getByText(expected)).toBeInTheDocument();
  expect(screen.queryByText(/SSL routines/)).not.toBeInTheDocument();
  expect(api.getBackgroundTask).not.toHaveBeenCalled();
});

test("lista múltiplas tarefas sem modal e conserva resultados após navegação", async () => {
  const jobs = [{ jobId: "a", tipo: "notas", total: 3, processadas: 1, status: "processando" }];
  const local = [{ jobId: "send-a", tipo: "envio-guias", status: "running", companyName: "Empresa A", total: 2, processadas: 0 }];
  const ui = props => <MemoryRouter><TaskCenter api={{}} background={{ tarefas: jobs }} {...props} /></MemoryRouter>;
  const { rerender } = render(ui({ localTasks: local }));
  fireEvent.click(screen.getByRole("button", { name: /Tarefas \(2\)/ }));
  expect(screen.getByText("Download de notas")).toBeInTheDocument(); expect(screen.getByText("Empresa A")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  rerender(ui({ localTasks: [{ ...local[0], status: "partial", processadas: 2, result: { resultados: [{ rotulo: "INSS", texto: "Confira a entrega." }] } }] }));
  expect(screen.getByText("Confira a entrega.")).toBeInTheDocument();
  rerender(ui({ localTasks: [] }));
  expect(screen.getByText("Empresa A")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Lista de tarefas" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Tarefas \(1\)/ })).toHaveFocus();
});

test("falha de monitoramento conserva tarefas e não repete ações; resposta de sessão antiga é descartada", async () => {
  const api = { getJobsAtivos: jest.fn().mockResolvedValueOnce({ jobs: [{ jobId: "a", status: "running" }] }).mockRejectedValueOnce(new Error("offline")) };
  const { result, rerender } = renderHook(props => useBackgroundJobs({ api, ...props }), { initialProps: { enabled: true, sessionKey: "a" } });
  await waitFor(() => expect(result.current.total).toBe(1));
  await act(async () => result.current.refresh());
  expect(result.current.total).toBe(1); expect(result.current.error).toContain("preservado");
  let finish; api.getJobsAtivos.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending; act(() => { pending = result.current.refresh(); });
  rerender({ enabled: false, sessionKey: "b" });
  await act(async () => { finish({ jobs: [{ jobId: "private-a" }] }); await pending; });
  expect(result.current.tarefas).toEqual([]);
});

test("resultado oferece arquivo salvo e atalho correto sem iniciar nova consulta", async () => {
  const api = { fetchSitfisDownloadBlob: jest.fn(async () => new Blob(["zip"])), getBackgroundTask: jest.fn() };
  const previous = URL.createObjectURL;
  URL.createObjectURL = jest.fn(() => "blob:teste");
  const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    render(<MemoryRouter><TaskCenter api={api} background={{ tarefas: [{ jobId: "zip-1", tipo: "sitfis", companyIds: ["c1"], status: "concluido", arquivoDisponivel: true }] }} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /Tarefas/ }));
    expect(screen.getByRole("link", { name: "Abrir empresa" })).toHaveAttribute("href", "/companies/c1/sitfis");
    fireEvent.click(screen.getByRole("button", { name: "Baixar arquivo" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(api.fetchSitfisDownloadBlob).toHaveBeenCalledWith("zip-1"); expect(api.getBackgroundTask).not.toHaveBeenCalled();
  } finally { URL.createObjectURL = previous; click.mockRestore(); }
});

test("controle compacto fica na navegação e mantém histórico sem faixa de mensagens", () => {
  const ui = localTasks => <MemoryRouter initialEntries={["/companies"]}><TaskCenterPlacement>
    <OfficeNavigation /><main><TaskCenter api={{}} background={{ tarefas: [] }} localTasks={localTasks} /></main>
  </TaskCenterPlacement></MemoryRouter>;
  const { rerender } = render(ui([{ jobId: "local-1", tipo: "envio-guias", status: "done", companyName: "Empresa A" }]));
  const trigger = screen.getByRole("button", { name: "Tarefas (0)" });
  expect(trigger.closest(".office-navigation")).not.toBeNull();
  expect(trigger).toHaveTextContent(/^Tarefas$/);
  expect(screen.queryByText("Resultados disponíveis")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Lista de tarefas" })).not.toBeInTheDocument();
  rerender(ui([]));
  fireEvent.click(trigger);
  expect(screen.getByText("Empresa A")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Fechar tarefas" }));
  expect(trigger).toHaveFocus();
});


test.each([
  { snapshot: { estado: 'transmitindo', numeroDeclaracao: 'anterior' } },
  { snapshot: { estado: 'erro_transmissao', numeroDeclaracao: 'anterior' } },
  { estado: 'DESCONHECIDA', numeroDeclaracao: 'anterior' },
  { estado: 'EM_PROCESSAMENTO', numeroDeclaracao: 'anterior' },
  { estado: 'RESULTADO_INCERTO', numeroDeclaracao: 'anterior' },
  { error: 'TRANSMISSAO_RESULTADO_INCERTO', numeroDeclaracao: 'anterior' },
])('retificação pendente não confirma pelo número anterior: %j', result => {
  const api = { getBackgroundTask: jest.fn() };
  render(<MemoryRouter><TaskCenter api={api} background={{ tarefas: [{ jobId: 'retificacao', tipo: 'apuracao-retificacao', status: 'done', result: { ok: true, result } }] }} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Tarefas/ }));
  expect(screen.getByText('Transmissão aguardando confirmação.')).toBeInTheDocument();
  expect(screen.queryByText(/Declaração confirmada:/)).not.toBeInTheDocument();
  expect(api.getBackgroundTask).not.toHaveBeenCalled();
});

test.each([
  { numeroDeclaracao: 'anterior' },
  { snapshot: { estado: 'aberta', numeroDeclaracao: 'anterior' } },
  { transmissao: { confirmada: true, declaracaoAnterior: true, numeroDeclaracao: 'anterior' } },
])('número histórico não confirma nova retificação: %j', result => {
  render(<MemoryRouter><TaskCenter api={{}} background={{ tarefas: [{ jobId: 'retificacao', tipo: 'apuracao-retificacao', status: 'done', result }] }} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Tarefas/ }));
  expect(screen.queryByText(/Declaração confirmada:/)).not.toBeInTheDocument();
});

test("resultado do extrato preserva a pendência da guia em Tarefas", () => {
  const result = { ok: false, result: { guideFetchError: { code: "GUIA_ALTERADA", message: "interno" } } };
  render(<MemoryRouter><TaskCenter background={{ tarefas: [{ jobId: "ext", tipo: "consulta-extrato", status: "partial", result }] }} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: /Tarefas/ }));
  expect(screen.getByText(/guia.*alterada/i)).toBeVisible();
  expect(screen.queryByText(/interno/)).not.toBeInTheDocument();
});

import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ApuracaoV2Tab } from "../renderApuracaoV2Tab";

const salvo = { dados: { receitaBruta: 10000, dasTotal: 600 }, files: { declaracaoFileId: "pdf-1" }, consultadoEm: "2026-09-01" };
const panel = { pendencias: [] };
const feedback = {};
const provaPdf = { ok: true, versao: 'a'.repeat(64), hash: 'b'.repeat(64) };
function cliente() {
  return {
    getFechamento: jest.fn(async () => ({ dados: { entregaPgdas: { extratoSalvo: salvo }, fluxoPgdas: {
      documentos: { extrato: { estado: 'DISPONIVEL', declaracaoFileId: 'pdf-1', disponibilidade: { declaracao: provaPdf } } },
    } } })),
    getApuracaoSnapshot: jest.fn(async () => ({ snapshot: null })),
    fetchPgdasPdfBlob: jest.fn(async () => null),
    getRelatorioFaturamento: jest.fn(async () => ({ relatorio: null })),
    syncPgdasCircular: jest.fn(async () => ({ ok: true, result: salvo })),
    recuperarDocumentosPgdas: jest.fn(async () => ({ ok: true, documentos: { extrato: { estado: 'DISPONIVEL' } } })),
  };
}
const tela = (api, competencia = "2026-08") => <ApuracaoV2Tab api={api} companyId="empresa-1" competencia={competencia} panel={panel} feedback={feedback} />;

it("abre extrato salvo sem consultar a Receita e atualiza apenas por ação explícita", async () => {
  const api = cliente();
  render(tela(api));
  expect(await screen.findByText('Extrato: disponível')).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Buscar extrato" })).toBeNull();
  expect(screen.getByRole("button", { name: "Extrato" })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Extrato' }));
  await waitFor(() => expect(api.fetchPgdasPdfBlob).toHaveBeenCalledWith('empresa-1', '2026-08', 'declaracao', provaPdf.versao));
  expect(api.syncPgdasCircular).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Atualizar na Receita' })).toBeNull();
  fireEvent.click(screen.getByText('Conferir documentos e histórico'));
  fireEvent.click(screen.getByRole('button', { name: 'Recuperar documentos' }));
  expect(api.recuperarDocumentosPgdas).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar consulta' }));
  await waitFor(() => expect(api.recuperarDocumentosPgdas).toHaveBeenCalledWith('empresa-1', '2026-08'));
  expect(api.syncPgdasCircular).not.toHaveBeenCalled();
});

it('não acessa PDF sem prova da versão, mesmo com identificador salvo', async () => {
  const api = cliente();
  api.getFechamento.mockResolvedValue({ dados: { entregaPgdas: { extratoSalvo: salvo }, fluxoPgdas: { documentos: { extrato: { estado: 'DISPONIVEL', declaracaoFileId: 'pdf-1' } } } } });
  render(tela(api));
  await screen.findByText('Extrato: disponível');
  const botao = screen.queryByRole('button', { name: 'Extrato' });
  if (botao) { expect(botao).toBeDisabled(); fireEvent.click(botao); }
  expect(api.fetchPgdasPdfBlob).not.toHaveBeenCalled();
});

it("resposta de outra competência não repõe extrato nem prende o carregamento", async () => {
  let resolver;
  const api = cliente();
  api.recuperarDocumentosPgdas.mockImplementation(() => new Promise(r => { resolver = r; }));
  const { rerender } = render(tela(api));
  await screen.findByText('Extrato: disponível');
  fireEvent.click(screen.getByText('Conferir documentos e histórico'));
  fireEvent.click(screen.getByRole('button', { name: 'Recuperar documentos' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar consulta' }));
  api.getFechamento.mockResolvedValue({ dados: {} });
  rerender(tela(api, "2026-09"));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Recuperar documentos' })).toBeEnabled());
  await act(async () => resolver({ ok: true, documentos: { extrato: { estado: 'DISPONIVEL' } } }));
  expect(screen.queryByRole('button', { name: 'Extrato' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Recuperar documentos' })).toBeEnabled();
});

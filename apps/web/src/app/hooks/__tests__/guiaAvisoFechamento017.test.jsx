import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { useManageCompaniesWorkspace } from '../useManageCompaniesWorkspace';
import { useManageAppFeedback } from '../useManageAppFeedback';
import { Feedback } from '../../../components/ui/Feedback';

const aviso = 'Competência contábil encerrada. A guia foi salva, mas a provisão contábil não foi gerada. Para contabilizá-la, será necessário reabrir a competência.';
const warning = (competencia = '2026-08') => ({ code: 'MES_FECHADO', message: aviso, companyId: 'A', competencia, guideId: `g-${competencia}` });
function montar(retorno, { falhaLeitura = false, guides = [] } = {}) {
  const api = {
    listCompanies: jest.fn(async () => [{ companyId: 'A', razao: 'Empresa Alfa' }, { companyId: 'B', razao: 'Empresa Beta' }]),
    getCompanyGuides: jest.fn(async () => guides),
    getSerproSettings: jest.fn(async () => ({})), getSerproStatus: jest.fn(async () => ({})),
    uploadCompanyGuide: jest.fn(async () => retorno), identifyGuide: jest.fn(async () => retorno),
    syncSerproInss: jest.fn(async () => retorno),
    captureSerproLp: jest.fn(async () => retorno),
  };
  let atual;
  function Tela() {
    const feedback = useManageAppFeedback();
    const workspace = useManageCompaniesWorkspace({ api, page: 'companyDetail', feedback });
    const navigate = useNavigate();
    atual = { workspace, navigate };
    return <Feedback message={feedback.message} error={feedback.error} />;
  }
  render(<MemoryRouter initialEntries={['/companies/A/guias']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Tela /></MemoryRouter>);
  return { api, atual: () => atual, preparar: async () => {
    await waitFor(() => expect(atual.workspace.companiesState.selectedCompanyId).toBe('A'));
    await waitFor(() => expect(api.getCompanyGuides).toHaveBeenCalled());
    if (falhaLeitura) api.getCompanyGuides.mockRejectedValue(new Error('Falha ao atualizar a lista.'));
  } };
}

test.each(['upload', 'identify'])('017 %s exibe aviso obrigatório com contexto, sem tratar como falha ou sucesso contábil', async operacao => {
  const retorno = { ok: true, guide: { guideId: 'g', competencia: '2026-08' }, warnings: [warning()] };
  const h = montar(retorno); await h.preparar();
  let recebido;
  await act(async () => {
    recebido = operacao === 'upload'
      ? await h.atual().workspace.handleCompanyGuideUpload(new File(['pdf'], 'guia.pdf'), { tipo: 'DARF' })
      : await h.atual().workspace.handleIdentifyGuide('g', { tipo: 'DARF', competencia: '2026-08' });
  });
  expect(recebido).toBe(retorno);
  const mensagem = screen.getByRole('status');
  expect(mensagem).toHaveTextContent(aviso);
  expect(mensagem).toHaveTextContent('Empresa Alfa');
  expect(mensagem).toHaveTextContent('2026-08');
  expect(mensagem).not.toHaveClass('success-text');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => h.atual().workspace.loadGuides('A', { background: true }));
  expect(screen.getByRole('status')).toHaveTextContent(aviso);
});

test('LP59 declaração guardada em competência fechada apresenta aviso sem anunciar DARF disponível', async () => {
  const retorno = { ok: true, result: { debitos: [{ tributo: 'PIS', debitoApurado: 10 }], provisao: { guideStatus: 'PENDING' }, warnings: [warning()] } };
  const h = montar(retorno); await h.preparar();
  let recebido;
  await act(async () => { recebido = await h.atual().workspace.handleCaptureSerproLp('A', { competencia: '2026-08' }); });
  expect(recebido.provisao.guideStatus).toBe('PENDING');
  expect(screen.getByRole('status')).toHaveTextContent(`Empresa Alfa · 2026-08: ${aviso}`);
  expect(screen.getByRole('status')).not.toHaveClass('success-text');
  expect(screen.getByRole('status')).not.toHaveTextContent(/disponível|emitido|pago/i);
});

test('LP59 lote conserva reconciliação pendente e individualiza o aviso contábil', async () => {
  const h = montar({ ok: true, result: { debitos: [], warnings: [warning()] } }); await h.preparar();
  let recebido;
  await act(async () => { recebido = await h.atual().workspace.runSerproOp('presumido', 'A', '2026-08'); });
  expect(recebido.ok).toBe(false);
  expect(recebido.message).toContain('Reconciliação não confirmada');
  expect(recebido.message).toContain(`Empresa Alfa · 2026-08: ${aviso}`);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test.each(['buscar', 'sincronizar', 'recalcular'])('017 INSS %s preserva aviso após atualização da lista', async operacao => {
  const retorno = { ok: true, result: { guide: { guideId: 'g', status: 'PROCESSED' }, inss: { status: 'EMITTED' }, warnings: [warning()] } };
  const h = montar(retorno, { guides: [{ guideId: 'g', tipo: 'INSS', competencia: '2026-08', status: 'PROCESSED' }] });
  await h.preparar();
  await act(async () => {
    if (operacao === 'buscar') await h.atual().workspace.handleBuscarGuiaSerpro('inss', 'A', '2026-08');
    else if (operacao === 'sincronizar') await h.atual().workspace.handleSyncSerproInss('A', { competencia: '2026-08' });
    else await h.atual().workspace.handleRecalcularInss('2026-08');
  });
  expect(h.api.syncSerproInss).toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent(aviso);
  expect(screen.getByRole('status')).toHaveTextContent('Empresa Alfa · 2026-08');
  expect(screen.getByRole('status')).not.toHaveClass('success-text');
});

test('017 lote mantém aviso por empresa e competência sem ocultar pendência contábil', async () => {
  const h = montar(null); await h.preparar();
  h.api.syncSerproInss.mockImplementation(async (companyId, { competencia }) => ({ ok: true, result: {
    inss: { status: 'EMITTED' }, accounting: { ok: false, skipped: [{ reason: 'mes_fechado' }] },
    warnings: [{ ...warning(competencia), companyId }],
  } }));
  let a, b;
  await act(async () => {
    a = await h.atual().workspace.runSerproOp('inss', 'A', '2026-08');
    b = await h.atual().workspace.runSerproOp('inss', 'B', '2026-09');
  });
  expect(a.ok).toBe(false); expect(b.ok).toBe(false);
  expect(a.message).toContain(`Empresa Alfa · 2026-08: ${aviso}`);
  expect(b.message).toContain(`Empresa Beta · 2026-09: ${aviso}`);
  expect(a.message).toContain('Contabilização pendente');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('017 sincronização INSS tardia não publica aviso na empresa de destino', async () => {
  let resolver;
  const h = montar(new Promise(resolve => { resolver = resolve; })); await h.preparar();
  let trabalho;
  act(() => { trabalho = h.atual().workspace.handleSyncSerproInss('A', { competencia: '2026-08' }); });
  act(() => h.atual().navigate('/companies/B/guias'));
  await waitFor(() => expect(h.atual().workspace.companiesState.selectedCompanyId).toBe('B'));
  await act(async () => {
    resolver({ ok: true, result: { inss: { status: 'EMITTED' }, warnings: [warning()] } });
    await trabalho;
  });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('017 recálculo sem emissão confirmada não apresenta aviso de guia salva', async () => {
  const h = montar({ ok: true, result: { inss: { status: 'NOT_TRANSMITTED' }, warnings: [warning()] } },
    { guides: [{ guideId: 'g', tipo: 'INSS', competencia: '2026-08', status: 'PROCESSED' }] });
  await h.preparar();
  await act(async () => h.atual().workspace.handleRecalcularInss('2026-08'));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Não houve confirmação de recálculo');
});

test.each(['buscar', 'sincronizar'])('017 INSS %s sem documento confirmado não vira sucesso por HTTP 200', async operacao => {
  const h = montar({ ok: true, result: { inss: { status: 'ERROR' }, warnings: [warning()] } }); await h.preparar();
  await act(async () => operacao === 'buscar'
    ? h.atual().workspace.handleBuscarGuiaSerpro('inss', 'A', '2026-08')
    : h.atual().workspace.handleSyncSerproInss('A', { competencia: '2026-08' }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Consulta sem resultado confirmado');
});

test('017 preserva aviso de cada competência afetada no retorno', async () => {
  const h = montar({ ok: true, warnings: [warning('2026-08'), warning('2026-09')] }); await h.preparar();
  await act(async () => h.atual().workspace.handleCompanyGuideUpload(new File(['pdf'], 'guia.pdf'), {}));
  expect(screen.getByRole('status')).toHaveTextContent('2026-08');
  expect(screen.getByRole('status')).toHaveTextContent('2026-09');
});

test('017 falha de releitura não apaga aviso de guia já salva', async () => {
  const h = montar({ ok: true, warnings: [warning()] }, { falhaLeitura: true }); await h.preparar();
  await act(async () => h.atual().workspace.handleIdentifyGuide('g', { tipo: 'DARF' }));
  expect(screen.getByRole('status')).toHaveTextContent(aviso);
  expect(screen.getByRole('alert')).toHaveTextContent('Falha ao atualizar a lista.');
});

test.each(['upload', 'identify'])('017 resposta tardia de %s não publica aviso em outra empresa', async operacao => {
  let resolver;
  const pendente = new Promise(resolve => { resolver = resolve; });
  const h = montar(pendente); await h.preparar();
  let trabalho;
  act(() => { trabalho = operacao === 'upload'
    ? h.atual().workspace.handleCompanyGuideUpload(new File(['pdf'], 'guia.pdf'), {})
    : h.atual().workspace.handleIdentifyGuide('g', { tipo: 'DARF' }); });
  act(() => h.atual().navigate('/companies/B/guias'));
  await waitFor(() => expect(h.atual().workspace.companiesState.selectedCompanyId).toBe('B'));
  await act(async () => { resolver({ ok: true, warnings: [warning()] }); await trabalho; });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('017 competência aberta preserva sucesso existente sem aviso inventado', async () => {
  const h = montar({ ok: true, guide: { guideId: 'g' }, warnings: [] }); await h.preparar();
  await act(async () => h.atual().workspace.handleIdentifyGuide('g', { tipo: 'DARF' }));
  expect(screen.getByRole('status')).toHaveTextContent('Guia identificada e processada com sucesso.');
  expect(screen.getByRole('status')).toHaveClass('success-text');
});

test.each(['upload', 'identify'])('017 recusa de %s não vira sucesso nem aviso de guia salva', async operacao => {
  const retorno = { ok: false, message: 'Documento inválido. Confira o PDF.', warnings: [warning()] };
  const h = montar(retorno); await h.preparar();
  h.api.getCompanyGuides.mockClear();
  await act(async () => operacao === 'upload'
    ? h.atual().workspace.handleCompanyGuideUpload(new File(['pdf'], 'guia.pdf'), {})
    : h.atual().workspace.handleIdentifyGuide('g', { tipo: 'DARF' }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(retorno.message);
  expect(h.api.getCompanyGuides).not.toHaveBeenCalled();
});

test('LP67 diferença de pagamento permanece pendente na captura individual e no lote', async () => {
  const message = 'Pagamento preservado. Confira a diferença.';
  const result = { debitos: [], warnings: [{ ...warning(), code: 'LP_DIFERENCA_PAGAMENTO', message }],
    reconciliacao: { alerta: false, reconciliacao: { PIS: { status: 'ok' }, COFINS: { status: 'ok' } } } };
  const h = montar({ ok: true, result });
  await h.preparar();
  await act(async () => { await h.atual().workspace.handleCaptureSerproLp('A', { competencia: '2026-08' }); });
  expect(screen.getByRole('status')).toHaveTextContent('Empresa Alfa · 2026-08: ' + message);
  expect(screen.getByRole('status')).not.toHaveClass('success-text');
  let retorno;
  await act(async () => { retorno = await h.atual().workspace.runSerproOp('presumido', 'A', '2026-08'); });
  expect(retorno.ok).toBe(false);
  expect(retorno.message).toContain(message);
});

test('LP67 fechamento mantém todas as competências vinculadas à mesma empresa', async () => {
  const h = montar({ ok: true, result: { debitos: [], warnings: [warning(), warning('2026-09')] } });
  await h.preparar();
  await act(async () => { await h.atual().workspace.handleCaptureSerproLp('A', { competencia: '2026-08' }); });
  for (const mes of ['08','09']) expect(screen.getByRole('status')).toHaveTextContent('Empresa Alfa · 2026-' + mes + ': ' + aviso);
});

test('LP67 não exibe diferença de pagamento de outra competência', async () => {
  const message = 'Dados de outro período';
  const h = montar({ ok: true, result: { debitos: [], warnings: [{ ...warning('2026-09'), code: 'LP_DIFERENCA_PAGAMENTO', message }] } });
  await h.preparar();
  let retorno;
  await act(async () => { retorno = await h.atual().workspace.runSerproOp('presumido', 'A', '2026-08'); });
  expect(retorno.ok).toBe(false);
  expect(retorno.message).not.toContain(message);
});

test.each([
  ['LP_ORDEM_DECLARACAO_INDEFINIDA', 'Não foi possível identificar a declaração vigente.'],
  ['LP_DARF_ENVIADO_SUBSTITUIDO', 'A declaração foi retificada. Atualize o DARF já enviado.'],
  ['LP_LANCAMENTO_MANUAL', 'Lançamento manual preservado.'],
  ['LP_VINCULO_NAO_COMPROVADO', 'Confira o vínculo da provisão.'],
])('LP71 aviso %s chega ao contador sem anunciar sucesso no lote', async (code, message) => {
  const result = { debitos: [], warnings: [{ ...warning(), code, message }] };
  if (code === 'LP_ORDEM_DECLARACAO_INDEFINIDA') result.skipped = 'ordem_indefinida';
  const h = montar({ ok: true, result });
  await h.preparar();
  let individual;
  await act(async () => { individual = await h.atual().workspace.handleCaptureSerproLp('A', { competencia: '2026-08' }); });
  if (result.skipped) expect(individual).toMatchObject({ ok: false, message: expect.stringContaining(message), tentativaEnviada: true });
  expect(screen.getByRole('status')).toHaveTextContent(message);
  expect(screen.getByRole('status')).not.toHaveTextContent(/não havia débito/);
  let retorno;
  await act(async () => { retorno = await h.atual().workspace.runSerproOp('presumido', 'A', '2026-08'); });
  expect(retorno.ok).toBe(false);
  expect(retorno.message).toContain(message);
  if (result.skipped) expect(retorno.message).not.toMatch(/capturado|reconciliad/i);
});

test('LP71 novo DARF recusado preserva a indicação de atualização do documento enviado', async () => {
  const mensagens = ['Atualize o DARF já enviado.', 'Documento inválido. A guia permanece indisponível.'];
  const warnings = ['LP_DARF_ENVIADO_SUBSTITUIDO', 'LP_DARF_DOCUMENTO_INVALIDO']
    .map((code, i) => ({ ...warning(), code, message: mensagens[i] }));
  const h = montar({ ok: true, result: { debitos: [], warnings } });
  await h.preparar();
  let resposta;
  await act(async () => { resposta = await h.atual().workspace.runSerproOp('presumido', 'A', '2026-08'); });
  expect(resposta.ok).toBe(false);
  for (const msg of mensagens) expect(resposta.message).toContain(msg);
});

import { formularioLocalSn, validarRevisaoLocal } from '../../lib/revisaoLocalSnFormulario';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FechamentoModal } from '../FechamentoModal.jsx';

const local = { grupo: true, papel: 'FILIAL', cnpj: '12345678000200', portalClientId: 'filial', competencia: '2026-11', revisao: 2, tokenRevisao: '2'.repeat(64) };

test.each(['2026-10', '2026-11'])('%s matriz com edição recusada por 409 não pode aproveitar uma confirmação anterior', async competencia => {
  if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: require('node:crypto').randomUUID });
  const id = { portalClientId: 'matriz', competencia };
  const mes = competencia === '2026-10' ? '2026-09' : '2026-10';
  const local = { ...id, grupo: true, papel: 'MATRIZ', cnpj: '12345678000100', revisao: 2, tokenRevisao: '2'.repeat(64), pendencias: [] };
  const atividade = { idAtividade: 1, valorInterno: 100, valorExterno: 0 };
  const contextoRevisao = 'a'.repeat(64);
  const confirmacao = { ...id, id: 'r1', companyId: 'company-matriz', revisao: 1,
    serie: [{ mes, valorCentavos: 1234 }], totalCentavos: 1234, contextoRevisao,
    autorId: 'contador-autenticado', confirmadoEm: '2026-11-16T18:00:00.000Z', origem: 'MANUAL_APURACAO' };
  const message = 'Recarregue e confira a revisão local.';
  const erro = Object.assign(new Error(message), { code: 'SN_LOCAL_409', status: 409, payload: { ok: false, error: 'SN_LOCAL_409', message } });
  const api = {
    listPendenciasPosFechamento: jest.fn(async()=>[]), getFs12Confirmacoes: jest.fn(async () => ({ ok: true, fs12: { ...id, contextoRevisao,
      politica: { empresaId: confirmacao.companyId, competenciaApuracao: id.competencia, situacao: 'EXIGIDA', janela: { competencias: [mes] } },
      qualidade: { totalCentavos: null }, autorizaEfeitoFiscal: false, integracao: { permiteNovoCalculo: false },
      confirmacao, revisaoVigente: 1, historico: [confirmacao] } })),
    getAptidaoFiscalFechamento: jest.fn(async () => ({ ok: true, aptidao: { ...id, fs12: { revisao: 1, contextoRevisao },
      capacidades: { calcular: true, transmitir: false }, impedimentos: [] } })),
    getComposicaoRbt12: jest.fn(async () => ({ ok: true, composicao: { ...id, meses: [], manifesto: 'b'.repeat(64) } })),
    listAtividadesPgdasd: jest.fn(async () => ({ atividades: [{ ...atividade, tratamentos: { vigente: true, competencia: id.competencia, mercado: 'INTERNO', tributos: [], destino: { codigoOutroMunicipio: 'PROIBIDO' } } }] })),
    getRevisaoLocalSn: jest.fn().mockResolvedValueOnce({ ok: true, local })
      .mockResolvedValue({ ok: true, local: { ...local, revisao: 4, tokenRevisao: '4'.repeat(64), formulario: { valorInterno: 99 } } }),
    confirmarRevisaoLocalSn: jest.fn().mockResolvedValueOnce({ ok: true, local: { ...local, revisao: 3, tokenRevisao: '3'.repeat(64) } })
      .mockRejectedValueOnce(erro)
      .mockResolvedValueOnce({ ok: true, local: { ...local, revisao: 5, tokenRevisao: '5'.repeat(64) } }),
    getFechamento: jest.fn(async () => ({ ok: true, dados: { cnpj:local.cnpj, cadastroCompleto: true, regimeApuracao: 'COMPETENCIA',
      faturamento: { interno: 100, externo: 0 }, atividades: [atividade], entregaPgdas: {}, disparidades: [], estado: 'aberta' } })),
    calcularFechamento: jest.fn().mockRejectedValue(Error('Simulação interrompida pelo ensaio')),
    salvarFechamento: jest.fn(), transmitirFechamento: jest.fn(),
  };
  render(<FechamentoModal embedded individual {...id} api={api} feedback={{}} onClose={jest.fn()} />);
  const faturamento = await screen.findByLabelText('Faturamento interno');
  const parcela = screen.getByLabelText('Receita interna da atividade 1');
  const enviarLocal = () => screen.getByRole('button', { name: /Calcular \(simulação\)/ });
  const confirmar = () => screen.queryByRole('button', { name: 'Confirmar cálculo' });
  await waitFor(() => expect(enviarLocal()).toBeEnabled());
  if (competencia === '2026-11') {
    // Aguarda o resumo visível do modal, após o efeito do painel FS12 oculto.
    expect(await screen.findByText('Confirmada', { selector: 'small' })).toBeVisible();
    expect(document.body.textContent).toContain('Confirmada · 1 de 1');
  }
  fireEvent.click(enviarLocal());
  await screen.findByText(/Revisão local confirmada/);
  expect(enviarLocal().title).toBe('');
  expect(confirmar()).toBeEnabled();
  fireEvent.change(faturamento, { target: { value: '120' } });
  expect(confirmar()).toBeNull();
  expect(screen.queryByText(/Revisão local confirmada/)).toBeNull();
  fireEvent.change(parcela, { target: { value: '120' } });
  fireEvent.click(enviarLocal());
  await screen.findByText(message);
  await waitFor(() => expect(enviarLocal()).toBeEnabled());
  expect(api.getRevisaoLocalSn).toHaveBeenCalledTimes(2);
  expect(api.confirmarRevisaoLocalSn.mock.calls.map(([, , d]) => [d.revisaoEsperada, d.formulario.valorInterno]))
    .toEqual([[2, 100], [3, 120]]);
  expect(faturamento).toHaveValue(120);
  expect(parcela).toHaveValue(120);
  expect(confirmar()).toBeNull();
  expect(screen.queryByText(/Revisão local confirmada/)).toBeNull();
  expect(api.calcularFechamento).not.toHaveBeenCalled();

  fireEvent.click(enviarLocal());
  await screen.findByText(/Revisão local confirmada/);
  expect(screen.queryByText(message)).toBeNull();
  const reenvio = api.confirmarRevisaoLocalSn.mock.calls[2][2];
  expect(reenvio).toMatchObject({ revisaoEsperada: 4, formulario: { valorInterno: 120, valorExterno: 0 } });
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  fireEvent.click(confirmar());
  await screen.findByText('Simulação interrompida pelo ensaio');
  expect(api.calcularFechamento).toHaveBeenCalledTimes(1);
  expect(api.calcularFechamento).toHaveBeenCalledWith(id.portalClientId, competencia, expect.objectContaining({
    ...reenvio.formulario, revisaoLocalEsperada: 5, tokenRevisaoLocalEsperado: '5'.repeat(64),
  }));
  expect(confirmar()).toBeNull();
  expect(api.salvarFechamento).not.toHaveBeenCalled();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
});

describe('modal real de revisão local', () => {
  test('empresa solo preserva a pergunta durante a edição e fecha ao trocar de empresa', async () => {
    const competencia = '2026-10';
    const atividade = { idAtividade: 1, valorInterno: 100, valorExterno: 0 };
    const api = {
      listAtividadesPgdasd: jest.fn(async () => ({ atividades: [{ ...atividade, tratamentos: { vigente: true, competencia, mercado: 'INTERNO', tributos: [], destino: { codigoOutroMunicipio: 'PROIBIDO' } } }] })),
      getRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: null })),
      confirmarRevisaoLocalSn: jest.fn(),
      getFechamento: jest.fn(async () => ({ ok: true, dados: { cadastroCompleto: true, regimeApuracao: 'COMPETENCIA', faturamento: { interno: 100, externo: 0 }, atividades: [atividade], entregaPgdas: {}, disparidades: [], estado: 'aberta' } })),
      calcularFechamento: jest.fn(),
    };
    const modal = id => <FechamentoModal embedded individual api={api} feedback={{}} portalClientId={id} competencia={competencia} onClose={() => {}} />;
    const { rerender } = render(modal('solo'));
    const faturamento = await screen.findByLabelText('Faturamento interno');
    fireEvent.click(screen.getByRole('button', { name: /Calcular \(simulação\)/ }));
    const pergunta = () => screen.getByRole('button', { name: 'Confirmar cálculo' });
    expect(pergunta()).toBeEnabled();
    fireEvent.change(faturamento, { target: { value: '120' } });
    expect(pergunta()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Receita interna da atividade 1'), { target: { value: '120' } });
    expect(pergunta()).toBeEnabled();
    rerender(modal('outra'));
    expect(await screen.findByLabelText('Faturamento interno')).toHaveValue(100);
    expect(screen.queryByRole('button', { name: 'Confirmar cálculo' })).toBeNull();
    expect(api.confirmarRevisaoLocalSn).not.toHaveBeenCalled();
    expect(api.calcularFechamento).not.toHaveBeenCalled();
  });

  test.each(['FILIAL', 'MATRIZ'])('%s confirma movimento próprio sem consulta paga quando há pendência', async papel => {
    const identidade = { ...local, papel, pendencias: [{ motivo: 'REVISAO_LOCAL_PENDENTE' }] };
    const atividade = { idAtividade: 1, valorInterno: 100, valorExterno: 0 };
    const api = {
      listAtividadesPgdasd: jest.fn(async () => ({ atividades: [{ ...atividade, tratamentos: { vigente: true, competencia: '2026-11', mercado: 'INTERNO', tributos: [], destino: { codigoOutroMunicipio: 'PROIBIDO' } } }] })),
      getRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: identidade })),
      confirmarRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: identidade })),
      getFechamento: jest.fn(async () => ({ ok: true, dados: { cadastroCompleto: true, regimeApuracao: 'COMPETENCIA', faturamento: { interno: 100, externo: 0 }, atividades: [atividade], entregaPgdas: {}, disparidades: [], estado: 'aberta' } })),
      calcularFechamento: jest.fn(),
    };
    render(<FechamentoModal embedded individual api={api} feedback={{}} portalClientId="filial" competencia="2026-11" onClose={() => {}} />);
    expect(await screen.findByLabelText('Faturamento interno')).toHaveValue(100);
    expect(screen.getByLabelText('Faturamento externo')).toHaveValue(0);
    fireEvent.click(screen.getByRole('button', { name: /Calcular \(simulação\)/ }));
    await waitFor(() => expect(api.confirmarRevisaoLocalSn).toHaveBeenCalled());
    expect(api.confirmarRevisaoLocalSn.mock.calls[0][2].formulario.valorInterno).toBe(100);
    expect(screen.queryByRole('button', { name: 'Confirmar cálculo' })).not.toBeInTheDocument();
    expect(api.calcularFechamento).not.toHaveBeenCalled();
    expect(screen.queryByText(/REVISAO_LOCAL_PENDENTE/)).not.toBeInTheDocument();
  });

  test('matriz reabre revisão com envelope consolidado recuperado', async () => {
    const formulario = { atividades: [{ idAtividade: 1, valorInterno: 300, valorExterno: 0 }], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };
    const api = {
      getRevisaoLocalSn: jest.fn(async () => ({ ok: true, local: { ...local, papel: 'MATRIZ' } })),
      getFechamento: jest.fn(async () => ({ ok: true, dados: { estado: 'calculada', entregaPgdas: {}, calculoRecuperavel: { calculoId: 'consolidado', formulario, dasValor: 18 } } })),
    };
    render(<FechamentoModal individual api={api} feedback={{}} portalClientId="filial" competencia="2026-11" etapaInicial="revisar" onClose={() => {}} />);
    expect(await screen.findByText('Cálculo salvo — confirmação pendente')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar apuração' })).toBeEnabled();
  });
});

describe('revisão individual do estabelecimento', () => {
  test.each([0, null])('render sem atividades distingue zero de ausência (%s)', async interno => {
    const api = {
      getRevisaoLocalSn: jest.fn(async () => ({ ok: true, local })),
      confirmarRevisaoLocalSn: jest.fn(async () => ({ ok: true, local })),
      getFechamento: jest.fn(async () => ({ ok: true, dados: { cadastroCompleto: true, regimeApuracao: 'COMPETENCIA', faturamento: { interno, externo: 0 }, atividades: [], entregaPgdas: {}, estado: 'aberta', semMovimentoDisponivel: true } })),
      calcularFechamento: jest.fn(),
    };
    render(<FechamentoModal embedded individual api={api} feedback={{}} portalClientId="filial" competencia="2026-11" onClose={() => {}} />);
    await screen.findByLabelText('Faturamento interno');
    expect(screen.getByRole('button', { name: /Calcular/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Declarar SEM MOVIMENTO do estabelecimento/ }));
    const calcular = screen.getByRole('button', { name: /Calcular sem movimento/ });
    expect(screen.queryByText(/Revisão salva indisponível/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Vai transmitir o PGDAS-D/)).not.toBeInTheDocument();
    if (interno === null) {
      expect(calcular).toBeDisabled();
      expect(api.confirmarRevisaoLocalSn).not.toHaveBeenCalled();
    } else {
      expect(calcular).toBeEnabled();
      fireEvent.click(calcular);
      await waitFor(() => expect(api.confirmarRevisaoLocalSn).toHaveBeenCalled());
      expect(api.confirmarRevisaoLocalSn.mock.calls[0][2].formulario).toMatchObject({ semMovimento: true, valorInterno: 0, valorExterno: 0 });
    }
    expect(api.calcularFechamento).not.toHaveBeenCalled();
  });
  test('ausência de grupo é solo, falha não é solo', () => {
    expect(validarRevisaoLocal({ ok: true, local: null }, 'filial', '2026-11')).toBeNull();
    expect(() => validarRevisaoLocal({}, 'filial', '2026-11')).toThrow();
  });
  test('recusa resposta de outra identidade ou período', () => {
    expect(() => validarRevisaoLocal({ ok: true, local }, 'matriz', '2026-11')).toThrow();
    expect(() => validarRevisaoLocal({ ok: true, local }, 'filial', '2026-12')).toThrow();
  });
  test('conserva valores reais e identifica somente o estabelecimento escolhido', () => {
    const out = formularioLocalSn(local, [{ idAtividade: 1, valorInterno: 12.34, valorExterno: 0 }], { interno: '12.34', externo: '0' }, 'COMPETENCIA', false);
    expect(out.valorInterno).toBe(12.34);
    expect(out.atividades[0].cnpjEstabelecimento).toBe(local.cnpj);
    expect(out.semMovimento).toBe(false);
  });
  test('vazio não é zero e zero exige confirmação', () => {
    expect(() => formularioLocalSn(local, [], { interno: '', externo: '0' }, 'COMPETENCIA', false)).toThrow();
    expect(() => formularioLocalSn(local, [], { interno: '0', externo: '0' }, 'COMPETENCIA', false)).toThrow();
    expect(formularioLocalSn(local, [], { interno: '0', externo: '0' }, 'COMPETENCIA', true).semMovimento).toBe(true);
  });
});

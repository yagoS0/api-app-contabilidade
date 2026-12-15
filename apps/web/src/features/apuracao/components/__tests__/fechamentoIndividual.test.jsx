import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FechamentoModal } from '../FechamentoModal';

const formulario = { atividades: [{ idAtividade: 1, descricao: 'Comércio', anexoImplicito: 'I', valorInterno: 200, valorExterno: 0 }], folhaMensal12: [], regimeApuracao: 'COMPETENCIA' };

test('exclusão sem catálogo mantém foco visível e invalida o cálculo recuperado', async () => {
  const { api } = montar('calcular');
  const remover = await screen.findByRole('button', { name: 'Remover atividade 1' });
  expect(screen.getByRole('button', { name: '+ Atividade' })).toBeDisabled();
  remover.focus();
  fireEvent.click(remover);
  expect(screen.getByRole('group', { name: 'Ações das atividades' })).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Remover atividade 1' })).toBeNull();
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  expect(api.salvarFechamento).not.toHaveBeenCalled();
});

test('bloqueio permite consultar tratamentos pelo teclado sem propagação ou mutação', async () => {
  const atividades = [{ ...formulario.atividades[0], reducoes: [{ tributo: 'ISS', percentual: 10, referencia: 'Lei histórica' }] }];
  const tela = montar('calcular', 'calculada', { calculoRecuperavel: { ...recuperavel, formulario: { ...formulario, atividades } } }, catalogo);
  const abrir = await screen.findByRole('button', { name: 'Editar classificação da atividade 1' });
  tela.rerender(<FechamentoModal {...tela.props} disabled />);
  const propagar = jest.fn();
  // React delega eventos na raiz: verificar propagação acima dessa raiz.
  document.addEventListener('keydown', propagar);
  document.addEventListener('click', propagar);
  try {
    abrir.focus();
    expect(abrir).toHaveFocus();
    fireEvent.keyDown(abrir, { key: 'Enter' });
    expect(abrir).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/referencia: Lei histórica/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Atividade 1' })).toBeDisabled();
    expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remover atividade 1' })).toBeDisabled();
    fireEvent.keyDown(abrir, { key: ' ' });
    expect(abrir).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(abrir);
    expect(abrir).toHaveAttribute('aria-expanded', 'true');
    expect(propagar).not.toHaveBeenCalled();
    expect(tela.api.calcularFechamento).not.toHaveBeenCalled();
    expect(tela.api.salvarFechamento).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('keydown', propagar);
    document.removeEventListener('click', propagar);
  }
});
const recuperavel = { calculoId: 'calculo-vigente', intencao: 'ORIGINAL', rbt12: 2000, dasValor: 8, formulario };

test('revisão individual fecha pelo X e conserva editar e confirmar sem Voltar redundante', async () => {
  montar();
  await screen.findByRole('button', { name: 'Confirmar apuração' });
  expect(screen.getByRole('button', { name: 'Editar dados' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Voltar' })).not.toBeInTheDocument();
});

test('grupo exige confirmação e falha de leitura bloqueia cálculo sem descartar receitas', async () => {
  const api = { getFechamento: jest.fn(async () => ({ dados: { cadastroCompleto: true, faturamento: { interno: 200, externo: 0 }, atividades: formulario.atividades } })),
    getGrupoEstabelecimentosFechamento: jest.fn().mockRejectedValue(new Error('Acesso aos estabelecimentos indisponível')),
    calcularFechamento: jest.fn() };
  render(<FechamentoModal api={api} individual portalClientId="p" competencia="2026-10" />);
  expect(await screen.findByRole('spinbutton', { name: 'Faturamento interno' })).toHaveValue(200);
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});

test('revisão envia composição íntegra e totais salvos após revalidar', async () => {
  const e = { portalClientId: 'p', companyId: 'c', cnpj: '12345678000200', identificacao: 'Sintética' };
  const comp = { competencia: '2026-10', matrizPortalClientId: 'p', estabelecimentos: [e], revisao: 1, manifesto: 'm' };
  const form = { ...formulario, atividades: formulario.atividades.map(a => ({ ...a, cnpjEstabelecimento: e.cnpj })), grupoEstabelecimentos: comp,
    totaisEstabelecimentos: [{ cnpj: e.cnpj, valorInterno: 200, valorExterno: 0 }], totaisConsolidados: { valorInterno: 200, valorExterno: 0 } };
  const api = { getFechamento: jest.fn(async () => ({ dados: { estado: 'calculada', calculoRecuperavel: { ...recuperavel, formulario: form } } })),
    getGrupoEstabelecimentosFechamento: jest.fn(async () => ({ ok: true, grupo: { opcoes: [e], composicao: comp, revisao: 1, manifesto: 'm', exigeConfirmacao: true } })),
    salvarFechamento: jest.fn(async () => ({ ok: true })) };
  render(<FechamentoModal api={api} individual etapaInicial="revisar" portalClientId="p" competencia="2026-10" />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar apuração' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar apuração' }));
  await waitFor(() => expect(api.salvarFechamento).toHaveBeenCalledWith('p', '2026-10', expect.objectContaining({ grupoEstabelecimentos: comp, totaisEstabelecimentos: form.totaisEstabelecimentos, totaisConsolidados: form.totaisConsolidados })));
  expect(api.getGrupoEstabelecimentosFechamento.mock.calls.length).toBeGreaterThan(1);
});
function montar(etapaInicial = 'revisar', estado = 'calculada', extras = {}, catalogo = []) {
  const api = {
    getFechamento: jest.fn(async () => ({ dados: { estado, cadastroCompleto: true, calculoRecuperavel: recuperavel, faturamento: { interno: 200, externo: 0 }, ...extras } })),
    listAtividadesPgdasd: jest.fn(async () => ({ atividades: catalogo })),
    salvarFechamento: jest.fn(async () => ({ ok: true })), transmitirFechamento: jest.fn(), calcularFechamento: jest.fn(),
  };
  const props = { api, individual: true, etapaInicial, portalClientId: 'p', competencia: '2026-10', razao: 'Empresa sintética', onClose: jest.fn(), onChanged: jest.fn() };
  return { api, props, ...render(<FechamentoModal {...props} />) };
}

test('falha do grupo oculta revisão e impede transmissão mesmo com cálculo fechado', async () => {
  const api = {
    getFechamento: jest.fn(async () => ({ dados: { estado: 'fechada', calculoRecuperavel: recuperavel } })),
    getGrupoEstabelecimentosFechamento: jest.fn().mockRejectedValue(new Error('Grupo indisponível')),
    transmitirFechamento: jest.fn(),
  };
  render(<FechamentoModal api={api} individual etapaInicial="transmitir" portalClientId="p" competencia="2026-10" />);
  await screen.findByText('Apuração confirmada');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(screen.queryByText('Receita total')).not.toBeInTheDocument();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
});

test('alterar membros do grupo bloqueia cálculo até restaurar seleção confirmada', async () => {
  const membros = [{ portalClientId: 'p', companyId: 'c', cnpj: '12345678000200', identificacao: 'Matriz sintética' }, { portalClientId: 'f', companyId: 'cf', cnpj: '12345678000100', identificacao: 'Filial sintética' }];
  const comp = { competencia: '2026-10', matrizPortalClientId: 'p', estabelecimentos: membros, revisao: 1, manifesto: 'm' };
  const atividade = { idAtividade: 1, descricao: 'Revenda', mercado: 'INTERNO', valorInterno: 200, valorExterno: 0, cnpjEstabelecimento: membros[0].cnpj };
  const form = { ...formulario, atividades: [atividade], grupoEstabelecimentos: comp, totaisEstabelecimentos: membros.map((e, i) => ({ cnpj: e.cnpj, valorInterno: i ? 0 : 200, valorExterno: 0 })) };
  const api = { getFechamento: jest.fn(async () => ({ dados: { cadastroCompleto: true, calculoRecuperavel: { ...recuperavel, formulario: form } } })),
    listAtividadesPgdasd: jest.fn(async () => ({ atividades: [{ ...atividade, tratamentos: { vigente: true, competencia: '2026-10', mercado: 'INTERNO', tributos: [], destino: { codigoOutroMunicipio: 'PROIBIDO' } } }] })),
    getGrupoEstabelecimentosFechamento: jest.fn(async () => ({ ok: true, grupo: { opcoes: membros, composicao: comp, revisao: 1, manifesto: 'm', exigeConfirmacao: true } })), calcularFechamento: jest.fn() };
  render(<FechamentoModal api={api} individual portalClientId="p" competencia="2026-10" />);
  const calcular = await screen.findByRole('button', { name: /Calcular \(simulação\)/ });
  const semMovimentoFilial = await screen.findByRole('checkbox', { name: `Sem movimento de ${membros[1].cnpj}` });
  expect(semMovimentoFilial).not.toBeChecked();
  expect(calcular).toBeDisabled();
  fireEvent.click(semMovimentoFilial);
  expect(semMovimentoFilial).toBeChecked();
  await waitFor(() => expect(calcular).toBeEnabled());
  fireEvent.click(screen.getByLabelText(/Filial sintética/));
  expect(screen.getByLabelText(/Filial sintética/)).not.toBeChecked();
  expect(calcular).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Restaurar composição confirmada' }));
  expect(screen.getByLabelText(/Filial sintética/)).toBeChecked();
  expect(semMovimentoFilial).toBeChecked();
  await waitFor(() => expect(calcular).toBeEnabled());
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});
test('revisão confirma o calculoId recuperado sem transmitir', async () => {
  const { api } = montar();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar apuração' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar apuração' }));
  await waitFor(() => expect(api.salvarFechamento).toHaveBeenCalledWith('p', '2026-10', expect.objectContaining({ calculoId: 'calculo-vigente', atividades: formulario.atividades })));
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});
test('transmissão requer fechamento e confirmação explícita da competência', async () => {
  const { api } = montar('transmitir', 'calculada');
  await screen.findByText('Cálculo salvo — confirmação pendente');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
});

test.each(['ORIGINAL', 'RETIFICACAO'])('texto e comando usam intenção salva %s, mesmo com prop divergente', async intencao => {
  const tela = montar('transmitir', 'fechada', { calculoRecuperavel: { ...recuperavel, intencao } });
  tela.api.retificarFechamento = jest.fn().mockRejectedValue(new Error('Transporte sintético bloqueado'));
  tela.api.transmitirFechamento.mockRejectedValue(new Error('Transporte sintético bloqueado'));
  tela.rerender(<FechamentoModal {...tela.props} retificar={intencao === 'ORIGINAL'} />);
  await screen.findByText('Apuração confirmada');
  const retificadora = intencao === 'RETIFICACAO';
  const botao = screen.getByRole('button', { name: retificadora ? 'Transmitir retificadora' : 'Transmitir apuração' });
  expect(screen.getByText(retificadora ? /A retificadora substitui/ : /Esta ação transmite a declaração/)).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(botao);
  const comando = retificadora ? tela.api.retificarFechamento : tela.api.transmitirFechamento;
  await waitFor(() => expect(comando).toHaveBeenCalledWith('p', '2026-10', '2026-10', 'calculo-vigente'));
  expect(retificadora ? tela.api.transmitirFechamento : tela.api.retificarFechamento).not.toHaveBeenCalled();
});

test.each(['revisao', 'intencao', 'incerto'])('mudança de %s após abrir a confirmação impede ambos os comandos', async mudanca => {
  const tela = montar('transmitir', 'fechada');
  tela.api.retificarFechamento = jest.fn();
  await screen.findByText('Apuração confirmada');
  tela.api.getFechamento.mockResolvedValue({ dados: { estado: mudanca === 'incerto' ? 'erro_transmissao' : 'fechada',
    calculoRecuperavel: { ...recuperavel, ...(mudanca === 'revisao' ? { calculoId: 'outra' } : mudanca === 'intencao' ? { intencao: 'RETIFICACAO' } : {}) } } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Transmitir apuração' }));
  await screen.findByText(mudanca === 'incerto'
    ? 'Transmissão aguardando confirmação.'
    : /A revisão ou intenção da apuração mudou/);
  expect(tela.api.transmitirFechamento).not.toHaveBeenCalled();
  expect(tela.api.retificarFechamento).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
});

test('cancelar e reabrir retificadora recupera intenção sem transmitir; prop nova limpa confirmação', async () => {
  const tela = montar('transmitir', 'fechada', { calculoRecuperavel: { ...recuperavel, intencao: 'RETIFICACAO' } });
  await screen.findByText('Apuração confirmada');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  tela.rerender(<FechamentoModal {...tela.props} retificar />);
  expect(screen.getByRole('textbox', { name: 'Competência para confirmar' })).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
  expect(tela.props.onClose).toHaveBeenCalled();
  tela.unmount();
  render(<FechamentoModal {...tela.props} />);
  await screen.findByText('Apuração confirmada');
  expect(screen.getByRole('button', { name: 'Transmitir retificadora' })).toBeDisabled();
  expect(tela.api.transmitirFechamento).not.toHaveBeenCalled();
});
test('resultado desconhecido bloqueia repetição no mesmo modal', async () => {
  const { api } = montar('transmitir', 'fechada');
  api.transmitirFechamento.mockRejectedValue(new Error('Resultado desconhecido'));
  await screen.findByText('Apuração confirmada');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Transmitir apuração' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(api.transmitirFechamento).toHaveBeenCalledTimes(1);
});
test('editar retorna aos dados recuperados; consulta não confirma nem calcula', async () => {
  const { api } = montar();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Editar dados' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Editar dados' }));
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toHaveValue(200);
  expect(screen.queryByRole('button', { name: /Salvar \(fechar\)/ })).toBeNull();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});

test('consulta local exige substituição e preserva distribuição e rascunho até confirmar', async () => {
  const { api } = montar('calcular');
  const interno = await screen.findByRole('spinbutton', { name: 'Faturamento interno' });
  expect(interno).toHaveValue(200);
  fireEvent.change(interno, { target: { value: '210.15' } });
  api.getFechamento.mockResolvedValue({ dados: { faturamento: { interno: 250.25, externo: 10.05 } } });
  fireEvent.click(screen.getByRole('button', { name: 'Consultar faturamento' }));
  await screen.findByRole('group', { name: 'Substituir faturamento' });
  expect(interno).toHaveValue(210.15);
  fireEvent.click(screen.getByRole('button', { name: 'Substituir faturamento' }));
  expect(interno).toHaveValue(250.25);
  expect(screen.getByRole('spinbutton', { name: 'Faturamento externo' })).toHaveValue(10.05);
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toHaveValue(200);
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  expect(api.salvarFechamento).not.toHaveBeenCalled();
});

test('divergência por mercado e frações de centavo impedem calcular', async () => {
  montar('calcular');
  const interno = await screen.findByRole('spinbutton', { name: 'Faturamento interno' });
  fireEvent.change(interno, { target: { value: '199.99' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Faturamento externo' }), { target: { value: '0.01' } });
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  fireEvent.change(interno, { target: { value: '200.001' } });
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
});

const catalogo = [
  { idAtividade: 1, descricao: 'Comércio interno', mercado: 'INTERNO', anexoImplicito: 'I' },
  { idAtividade: 3, descricao: 'Comércio exterior', mercado: 'EXTERNO', anexoImplicito: 'I' },
];

async function montarCalculoRbt12Focal() {
  const membro = { portalClientId: 'p', companyId: 'c', cnpj: '12345678000100' };
  const grupo = { opcoes: [membro], composicao: null, exigeConfirmacao: false, revisao: 0, manifesto: 'grupo-unico' };
  let composicao = { portalClientId: 'p', competencia: '2026-10', revisaoManual: 1, manifesto: 'rbt-salvo',
    meses: [{ pa: '2026-09', origem: 'MANUAL_APURACAO', manual: { valorInternoCentavos: 10000, valorExternoCentavos: 0 } }] };
  const api = {
    getFechamento: jest.fn(async () => ({ dados: { cadastroCompleto: true, cnpj: membro.cnpj,
      regimeApuracao: 'COMPETENCIA', faturamento: { interno: 200, externo: 0 }, atividades: formulario.atividades } })),
    listAtividadesPgdasd: jest.fn(async () => ({ atividades: catalogo.map(a => a.idAtividade === 1 ? { ...a, tratamentos: { vigente: true, competencia: '2026-10', mercado: 'INTERNO', tributos: [], destino: { codigoOutroMunicipio: 'PROIBIDO' } } } : a) })),
    getGrupoEstabelecimentosFechamento: jest.fn(async () => ({ ok: true, grupo })),
    getComposicaoRbt12: jest.fn(async () => ({ ok: true, composicao })),
    salvarComposicaoRbt12: jest.fn(async (_p, _c, payload) => {
      composicao = { ...composicao, revisaoManual: 2, manifesto: 'rbt-editado',
        meses: payload.serie.map(m => ({ pa: m.pa, origem: 'MANUAL_APURACAO', manual: m })) };
      return { ok: true, manual: { portalClientId: 'p', competencia: '2026-10', revisao: 2 } };
    }),
    calcularFechamento: jest.fn(async () => ({ ok: true, result: { calculoId: 'novo', dasValor: 8 } })),
  };
  const props = { api, individual: true, portalClientId: 'p', competencia: '2026-10' };
  const tela = render(<FechamentoModal {...props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir preenchimento RBT12' }));
  const campo = await screen.findByLabelText('RBT12 2026-09 interno');
  await waitFor(() => expect(campo).toBeEnabled());
  return { ...tela, api, props, grupo, campo };
}

test.each([false, true])('cálculo único após grupo assíncrono preserva RBT12, editado=%s', async editado => {
  const { api, grupo, campo } = await montarCalculoRbt12Focal();
  Object.defineProperty(global.crypto, 'randomUUID', { configurable: true, value: jest.fn(() => 'rbt-chave-focal') });
  if (editado) fireEvent.change(campo, { target: { value: '123,45' } });
  let resolverGrupo;
  api.getGrupoEstabelecimentosFechamento.mockImplementationOnce(() => new Promise(resolve => { resolverGrupo = resolve; }));
  const calcular = screen.getByRole('button', { name: /Calcular \(simulação\)/ });
  await waitFor(() => expect(calcular).toBeEnabled());
  fireEvent.click(calcular);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo' }));
  await waitFor(() => expect(resolverGrupo).toBeDefined());
  expect(campo).toBeDisabled();
  expect(calcular).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Consultar RBT12' })).toBeDisabled();
  fireEvent.click(calcular);
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  await act(async () => resolverGrupo({ ok: true, grupo }));
  await waitFor(() => expect(api.calcularFechamento).toHaveBeenCalledTimes(1));
  expect(api.calcularFechamento).toHaveBeenCalledWith('p', '2026-10', expect.objectContaining({
    rbt12ManifestoEsperado: editado ? 'rbt-editado' : 'rbt-salvo',
  }));
  expect(api.salvarComposicaoRbt12).toHaveBeenCalledTimes(editado ? 1 : 0);
  if (editado) expect(api.salvarComposicaoRbt12).toHaveBeenCalledWith('p', '2026-10', expect.objectContaining({
    revisaoEsperada: 1, manifestoEsperado: 'rbt-salvo',
    serie: [{ pa: '2026-09', valorInternoCentavos: 12345, valorExternoCentavos: 0 }],
  }));
});

test('erro assíncrono do grupo impede salvar RBT12 e calcular', async () => {
  const { api, campo } = await montarCalculoRbt12Focal();
  fireEvent.change(campo, { target: { value: '123,45' } });
  let rejeitarGrupo;
  api.getGrupoEstabelecimentosFechamento.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejeitarGrupo = reject; }));
  fireEvent.click(screen.getByRole('button', { name: /Calcular \(simulação\)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cálculo' }));
  await waitFor(() => expect(campo).toBeDisabled());
  await act(async () => rejeitarGrupo(new Error('Grupo focal indisponível')));
  expect(campo).toHaveValue('123,45');
  expect(api.salvarComposicaoRbt12).not.toHaveBeenCalled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
});

test('bloqueio externo mantém cálculo e edição RBT12 desabilitados', async () => {
  const { api, props, rerender, campo } = await montarCalculoRbt12Focal();
  rerender(<FechamentoModal {...props} disabled />);
  expect(campo).toBeDisabled();
  const calcular = screen.getByRole('button', { name: /Calcular \(simulação\)/ });
  expect(calcular).toBeDisabled();
  fireEvent.click(calcular);
  expect(api.salvarComposicaoRbt12).not.toHaveBeenCalled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
});

test('sugestão distribui centavos por mercado apenas após confirmação e sem chamada fiscal', async () => {
  const { api } = montar('calcular', 'calculada', {}, catalogo);
  await screen.findByRole('spinbutton', { name: 'Faturamento interno' });
  fireEvent.click(screen.getByRole('button', { name: '+ Atividade' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Atividade' }));
  fireEvent.click(screen.getByRole('button', { name: 'Editar classificação da atividade 3' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Atividade 3' }), { target: { value: '3' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Faturamento interno' }), { target: { value: '200.01' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Faturamento externo' }), { target: { value: '0.03' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sugerir distribuição' }));
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toHaveValue(200);
  fireEvent.click(screen.getByRole('button', { name: 'Aplicar distribuição' }));
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toHaveValue(100.01);
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 2' })).toHaveValue(100);
  expect(screen.getByRole('spinbutton', { name: 'Receita interna da atividade 3' })).toHaveValue(0);
  expect(screen.getByRole('spinbutton', { name: 'Receita externa da atividade 3' })).toHaveValue(0.03);
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  expect(api.salvarFechamento).not.toHaveBeenCalled();
});

test('troca de valores descarta sugestão; remover última atividade é imediato e conserva vazio', async () => {
  montar('calcular', 'calculada', {}, catalogo);
  await screen.findByRole('spinbutton', { name: 'Faturamento interno' });
  fireEvent.click(screen.getByRole('button', { name: 'Sugerir distribuição' }));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Faturamento interno' }), { target: { value: '201' } });
  expect(screen.queryByRole('button', { name: 'Aplicar distribuição' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remover atividade 1' }));
  expect(screen.queryByRole('spinbutton', { name: 'Receita interna da atividade 1' })).toBeNull();
  expect(screen.getByRole('button', { name: '+ Atividade' })).toHaveFocus();
  expect(screen.queryByRole('group', { name: 'Confirmar remoção da classificação' })).toBeNull();
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Faturamento interno' }), { target: { value: '202' } });
  expect(screen.queryByRole('button', { name: 'Remover atividade 1' })).toBeNull();
});

test('tratamentos preservados impedem troca silenciosa e filial não recebe sugestão incompatível', async () => {
  const atividades = [{ ...formulario.atividades[0], cnpjEstabelecimento: '22222222000122',
    reducoes: [{ tributo: 'ISS', percentual: 10, referencia: 'Lei municipal sintética' }] }];
  montar('calcular', 'calculada', { cnpj: '11111111000111', calculoRecuperavel: { ...recuperavel, formulario: { ...formulario, atividades } } }, catalogo);
  fireEvent.click(await screen.findByRole('button', { name: 'Editar classificação da atividade 1' }));
  const seletor = screen.getByRole('combobox', { name: 'Atividade 1' });
  fireEvent.change(seletor, { target: { value: '3' } });
  expect(seletor).toHaveValue('1');
  expect(screen.getByText(/referencia: Lei municipal sintética/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sugerir distribuição' }));
  expect(screen.queryByRole('button', { name: 'Aplicar distribuição' })).toBeNull();
  expect(screen.getByText(/distribuição entre filiais não está disponível/)).toHaveAttribute('role', 'alert');
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
});

const contextoFs12 = 'a'.repeat(64);
function leituraFs12(competencia = '2026-11', confirmacao = null) {
  return { ok: true, fs12: { portalClientId: 'p', competencia,
    politica: { empresaId: 'company-p', competenciaApuracao: competencia, situacao: 'EXIGIDA', janela: { competencias: ['2026-10'] } },
    qualidade: { totalCentavos: null }, autorizaEfeitoFiscal: false, integracao: { permiteNovoCalculo: false },
    contextoRevisao: contextoFs12, confirmacao, revisaoVigente: confirmacao?.revisao || 0, historico: confirmacao ? [confirmacao] : [] } };
}
async function montarFs12() {
  const tela = montar('calcular');
  tela.api.getFs12Confirmacoes = jest.fn(async (_p, c) => leituraFs12(c));
  tela.api.confirmarFs12Fechamento = jest.fn(async (p, c, payload) => ({ ok: true, autorizaEfeitoFiscal: false,
    confirmacao: { id: 'fs12-sintetica', portalClientId: p, companyId: 'company-p', competencia: c,
      revisao: payload.revisaoEsperada + 1, contextoRevisao: payload.contextoRevisao,
      serie: payload.serie, totalCentavos: payload.serie.reduce((s, m) => s + m.valorCentavos, 0),
      autorId: 'contador-sintetico', confirmadoEm: '2026-12-12T12:00:00Z', origem: 'MANUAL_APURACAO' } }));
  tela.api.getAptidaoFiscalFechamento = jest.fn(async (p, c) => ({ ok: true,
    aptidao: { portalClientId: p, competencia: c, capacidades: { calcular: true } } }));
  tela.props = { ...tela.props, competencia: '2026-11' };
  tela.rerender(<FechamentoModal {...tela.props} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir preenchimento FS12' }));
  await screen.findByLabelText('Folha 10/2026');
  return tela;
}

test('FS12 individual preserva rascunho entre bases e exige confirmação para consultar novamente', async () => {
  const { api } = await montarFs12();
  const campo = screen.getByLabelText('Folha 10/2026');
  expect(campo).toHaveValue('');
  fireEvent.change(campo, { target: { value: '123,45' } });
  fireEvent.click(within(screen.getByRole('dialog', { name: 'FS12' })).getByRole('button', { name: 'Fechar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Abrir preenchimento RBT12' }));
  fireEvent.click(screen.getByRole('button', { name: 'Abrir preenchimento FS12' }));
  expect(campo).toHaveValue('123,45');
  const chamadas = api.getFs12Confirmacoes.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Consultar FS12' }));
  expect(screen.getByRole('group', { name: 'Substituir rascunho FS12' })).toBeInTheDocument();
  expect(api.getFs12Confirmacoes).toHaveBeenCalledTimes(chamadas);
  fireEvent.click(screen.getByRole('button', { name: 'Manter rascunho FS12' }));
  expect(campo).toHaveValue('123,45');
  fireEvent.click(within(screen.getByRole('dialog', { name: 'FS12' })).getByRole('button', { name: 'Fechar' }));
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir preenchimento FS12' }));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar FS12' }));
  fireEvent.click(screen.getByRole('button', { name: 'Substituir rascunho FS12' }));
  await waitFor(() => expect(campo).toHaveValue(''));
  expect(api.getFs12Confirmacoes).toHaveBeenLastCalledWith('p', '2026-11');
  expect(api.confirmarFs12Fechamento).not.toHaveBeenCalled();
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
});

test('FS12 individual preserva valores em falha e protege também a nova tentativa', async () => {
  const { api } = await montarFs12();
  const campo = screen.getByLabelText('Folha 10/2026');
  fireEvent.change(campo, { target: { value: '42,50' } });
  api.getFs12Confirmacoes.mockRejectedValueOnce(new Error('Falha sintética'));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar FS12' }));
  fireEvent.click(screen.getByRole('button', { name: 'Substituir rascunho FS12' }));
  await screen.findByText(/Não foi possível conferir o contexto/);
  expect(campo).toHaveValue('42,50');
  const tentar = within(screen.getByRole('region', { name: 'FS12 declaratória' })).getByRole('button', { name: 'Tentar novamente' });
  await waitFor(() => expect(tentar).toBeEnabled());
  fireEvent.click(tentar);
  expect(screen.getByRole('group', { name: 'Substituir rascunho FS12' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Substituir rascunho FS12' }));
  await waitFor(() => expect(campo).toHaveValue(''));
  expect(campo).toBeEnabled();
});

test('FS12 individual ignora consulta tardia de outra competência', async () => {
  const tela = await montarFs12();
  let resolver;
  tela.api.getFs12Confirmacoes.mockImplementationOnce(() => new Promise(resolve => { resolver = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Consultar FS12' }));
  await waitFor(() => expect(resolver).toBeDefined());
  tela.rerender(<FechamentoModal {...tela.props} competencia="2026-12" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir preenchimento FS12' }));
  const campo = await screen.findByLabelText('Folha 10/2026');
  fireEvent.change(campo, { target: { value: '89,00' } });
  await act(async () => resolver(leituraFs12('2026-11')));
  expect(campo).toHaveValue('89,00');
  expect(tela.api.getFs12Confirmacoes).toHaveBeenLastCalledWith('p', '2026-12');
});

test('FS12 individual confirma série explícita na revisão corrente sem calcular ou transmitir', async () => {
  const { api } = await montarFs12();
  Object.defineProperty(global.crypto, 'randomUUID', { configurable: true, value: jest.fn(() => 'fs12-chave-sintetica') });
  fireEvent.change(screen.getByLabelText('Folha 10/2026'), { target: { value: '0' } });
  fireEvent.click(within(screen.getByRole('dialog', { name: 'FS12' })).getByRole('button', { name: 'Fechar' }));
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir preenchimento FS12' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar valores da folha' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Conferi os meses e valores desta apuração.' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar declaração manual' }));
  await waitFor(() => expect(api.confirmarFs12Fechamento).toHaveBeenCalled());
  expect(within(screen.getByRole('table', { name: 'Valores FS12' })).getByText('Total FS12')).toBeInTheDocument();
  expect(api.confirmarFs12Fechamento).toHaveBeenCalledWith('p', '2026-11', expect.objectContaining({
    serie: [{ mes: '2026-10', valorCentavos: 0 }], revisaoEsperada: 0, contextoRevisao: contextoFs12,
  }));
  expect(api.calcularFechamento).not.toHaveBeenCalled();
  expect(api.transmitirFechamento).not.toHaveBeenCalled();
});

test('recarregar histórico após conflito FS12 também exige preservar ou substituir rascunho', async () => {
  const { api } = await montarFs12();
  Object.defineProperty(global.crypto, 'randomUUID', { configurable: true, value: jest.fn(() => 'fs12-conflito-sintetico') });
  api.confirmarFs12Fechamento.mockRejectedValueOnce(new Error('Conflito sintético'));
  const campo = screen.getByLabelText('Folha 10/2026');
  fireEvent.change(campo, { target: { value: '12,34' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar valores da folha' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Conferi os meses e valores desta apuração.' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar declaração manual' }));
  const recarregar = await screen.findByRole('button', { name: 'Recarregar histórico FS12' });
  await waitFor(() => expect(recarregar).toBeEnabled());
  const chamadas = api.getFs12Confirmacoes.mock.calls.length;
  fireEvent.click(recarregar);
  fireEvent.click(screen.getByRole('button', { name: 'Manter rascunho FS12' }));
  expect(campo).toHaveValue('12,34');
  expect(api.getFs12Confirmacoes).toHaveBeenCalledTimes(chamadas);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'FS12' })).getByRole('button', { name: 'Fechar' }));
  expect(screen.getByRole('button', { name: /Calcular \(simulação\)/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir preenchimento FS12' }));
});


test.each(['out', 'code', 'payload'])('pendência %s relê o servidor e bloqueia retificação após reabrir', async origem => {
  const anterior = { confirmada: true, declaracaoAnterior: true, numeroDeclaracao: 'anterior' };
  const salvo = { ...recuperavel, intencao: 'RETIFICACAO' };
  const tela = montar('transmitir', 'fechada', { calculoRecuperavel: salvo, fluxoPgdas: { transmissao: anterior } });
  const persistido = { estado: 'erro_transmissao', snapshot: { estado: 'erro_transmissao', numeroDeclaracao: 'anterior' },
    calculoRecuperavel: salvo, fluxoPgdas: { transmissao: { ...anterior, estado: 'DESCONHECIDA' } } };
  tela.api.retificarFechamento = jest.fn(async () => {
    tela.api.getFechamento.mockResolvedValue({ dados: persistido });
    if (origem === 'out') return { ok: false, error: 'TRANSMISSAO_RESULTADO_INCERTO' };
    throw Object.assign(new Error('Resposta fiscal pendente'), origem === 'code'
      ? { code: 'TRANSMISSAO_PENDENTE_CONFERENCIA' } : { payload: { error: 'TRANSMISSAO_RESULTADO_INCERTO' } });
  });
  await screen.findByText('Apuração confirmada');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Transmitir retificadora' }));
  await waitFor(() => expect(tela.api.getFechamento).toHaveBeenCalledTimes(3));
  await screen.findByRole('alert');
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Transmissão aguardando confirmação.'));
  expect(screen.queryByRole('textbox', { name: 'Competência para confirmar' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(screen.getAllByText('Transmissão aguardando confirmação.').length).toBeGreaterThan(0);
  expect(tela.api.retificarFechamento).toHaveBeenCalledTimes(1);
  tela.unmount();
  render(<FechamentoModal {...tela.props} />);
  await screen.findAllByText('Transmissão aguardando confirmação.');
  expect(screen.getByRole('textbox', { name: 'Competência para confirmar' })).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Transmitir retificadora' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  const transmitir = screen.getByRole('button', { name: 'Transmitir retificadora' });
  expect(transmitir).toBeDisabled();
  fireEvent.click(transmitir);
  expect(tela.api.retificarFechamento).toHaveBeenCalledTimes(1);
  expect(tela.api.transmitirFechamento).not.toHaveBeenCalled();
});

test('releitura falha após resposta incerta mantém bloqueio imediato e confirmação invalidada', async () => {
  const salvo = { ...recuperavel, intencao: 'RETIFICACAO' };
  const tela = montar('transmitir', 'fechada', { calculoRecuperavel: salvo });
  let falharLeitura;
  tela.api.retificarFechamento = jest.fn(async () => {
    tela.api.getFechamento.mockImplementation(() => new Promise((_resolve, reject) => { falharLeitura = reject; }));
    return { ok: false, error: 'TRANSMISSAO_RESULTADO_INCERTO' };
  });
  await screen.findByText('Apuração confirmada');
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Transmitir retificadora' }));
  await waitFor(() => expect(tela.api.getFechamento).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole('textbox', { name: 'Competência para confirmar' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  await act(async () => { falharLeitura(new Error('Leitura indisponível')); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Transmissão aguardando confirmação.');
  expect(screen.queryByRole('textbox', { name: 'Competência para confirmar' })).not.toBeInTheDocument();
  const botao = screen.getByRole('button', { name: 'Transmitir apuração' });
  expect(botao).toBeDisabled();
  fireEvent.click(botao);
  expect(tela.api.retificarFechamento).toHaveBeenCalledTimes(1);
  expect(tela.api.transmitirFechamento).not.toHaveBeenCalled();
});

test('pendência detectada antes do comando apresenta espera, sem erro de revisão ou novo envio', async () => {
  const tela = montar('transmitir', 'fechada');
  await screen.findByText('Apuração confirmada');
  tela.api.getFechamento.mockResolvedValue({ dados: { estado: 'erro_transmissao', calculoRecuperavel: recuperavel } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Competência para confirmar' }), { target: { value: '2026-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Transmitir apuração' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Transmissão aguardando confirmação.'));
  expect(screen.queryByText(/A revisão ou intenção da apuração mudou/)).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Competência para confirmar' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Transmitir apuração' })).toBeDisabled();
  expect(tela.api.getFechamento).toHaveBeenCalledTimes(3);
  expect(tela.api.transmitirFechamento).not.toHaveBeenCalled();
});

test('editor individual ocupa todas as colunas e mantém expansão acessível separada da exclusão', async () => {
  montar('calcular', 'calculada', {}, catalogo);
  const abrir = await screen.findByRole('button', { name: 'Editar classificação da atividade 1' });
  abrir.focus();
  fireEvent.click(abrir);
  expect(abrir).toHaveFocus();
  expect(abrir).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('combobox', { name: 'Atividade 1' }).closest('td')).toHaveAttribute('colspan', '6');
  expect(screen.queryByRole('button', { name: 'Classificar notas' })).toBeNull();
  expect(screen.queryByLabelText('Totais classificados do rascunho')).toBeNull();
  fireEvent.click(abrir);
  expect(abrir).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('combobox', { name: 'Atividade 1' })).toBeNull();
});

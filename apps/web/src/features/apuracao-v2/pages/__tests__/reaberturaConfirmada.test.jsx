import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ApuracaoV2Tab } from '../renderApuracaoV2Tab';

jest.mock('../../../apuracao/components/FechamentoModal', () => ({ FechamentoModal: () => <div>Editor de retificação</div> }));
const panel = { pendencias: [] };
const feedback = { notifySuccess: jest.fn(), notifyError: jest.fn() };
function cliente(reabrir) {
  return {
    getFechamento: jest.fn(async () => ({ dados: { estado: 'transmitida' } })),
    getApuracaoSnapshot: jest.fn(async () => ({ snapshot: null })),
    getRelatorioFaturamento: jest.fn(async () => ({ relatorio: null })),
    reabrirFechamento: reabrir,
  };
}
const tela = (api, competencia = '2026-09') => <ApuracaoV2Tab api={api} panel={panel} feedback={feedback} companyId="empresa" competencia={competencia} razao="Empresa teste" />;
beforeEach(() => jest.clearAllMocks());
async function confirmar() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Calcular' })).toBeDisabled());
  fireEvent.click(await screen.findByRole('button', { name: 'Retificar' }));
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Conferir receita posterior' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reabrir apuração' }));
}
it.each([undefined, jest.fn(async () => undefined), jest.fn(async () => ({ ok: true }))])('não inventa reabertura com contrato incompleto', async reabrir => {
  render(tela(cliente(reabrir)));
  await confirmar();
  await waitFor(() => expect(feedback.notifyError).toHaveBeenCalled());
  expect(feedback.notifySuccess).not.toHaveBeenCalled();
  expect(screen.queryByText('Editor de retificação')).not.toBeInTheDocument();
});
it('confirma persistência, impede repetição e relê o estado antes de editar', async () => {
  let resolver;
  const api = cliente(jest.fn(() => new Promise(resolve => { resolver = resolve; })));
  render(tela(api));
  await confirmar();
  fireEvent.click(screen.getByRole('button', { name: 'Reabrindo…' }));
  expect(api.reabrirFechamento).toHaveBeenCalledTimes(1);
  api.getFechamento.mockResolvedValue({ dados: { estado: 'aberta' } });
  await act(async () => resolver({ ok: true, result: { snapshot: { estado: 'aberta' } } }));
  expect(await screen.findByText('Editor de retificação')).toBeVisible();
  expect(api.getFechamento).toHaveBeenCalledTimes(2);
  expect(feedback.notifySuccess).toHaveBeenCalledTimes(1);
});
it('resposta antiga não abre editor nem publica erro na nova competência', async () => {
  let rejeitar;
  const api = cliente(jest.fn(() => new Promise((_, reject) => { rejeitar = reject; })));
  const view = render(tela(api));
  await confirmar();
  view.rerender(tela(api, '2026-10'));
  await act(async () => rejeitar(Error('erro da competência anterior')));
  expect(feedback.notifyError).not.toHaveBeenCalled();
  expect(screen.queryByText('Editor de retificação')).not.toBeInTheDocument();
});
it('recusa de leitura não aparece como competência aberta', async () => {
  const api = cliente();
  api.getFechamento.mockResolvedValue({ ok: false, message: 'Competência indisponível' });
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  render(tela(api));
  expect(await screen.findByRole('alert')).toHaveTextContent('Competência indisponível');
  expect(feedback.notifyError).toHaveBeenCalledWith('Competência indisponível');
  log.mockRestore();
});

it.each(['falha', 'contradicao'])('POST confirmado com GET %s permite somente repetir leitura', async modo => {
  const api = cliente(jest.fn(async () => ({ ok: true, result: { snapshot: { estado: 'aberta' } } })));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  render(tela(api));
  await screen.findByRole('button', { name: 'Retificar' });
  if (modo === 'falha') api.getFechamento.mockRejectedValueOnce(Error('Leitura indisponível'));
  else api.getFechamento.mockResolvedValueOnce({ dados: { estado: 'transmitida' } });
  await confirmar();
  await waitFor(() => expect(api.getFechamento).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Editor de retificação')).not.toBeInTheDocument();
  expect(feedback.notifySuccess).not.toHaveBeenCalled();
  expect(await screen.findByText(/Reabertura confirmada; falta conferir/)).toBeVisible();
  api.getFechamento.mockResolvedValue({ dados: { estado: 'aberta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
  expect(await screen.findByText('Editor de retificação')).toBeVisible();
  expect(api.reabrirFechamento).toHaveBeenCalledTimes(1);
  expect(api.getFechamento).toHaveBeenCalledTimes(3);
  log.mockRestore();
});

it.each(['retorno', 'desmontagem'])('reabertura tardia ignora geração anterior: %s', async modo => {
  let resolver;
  const api = cliente(jest.fn(() => new Promise(resolve => { resolver = resolve; })));
  const view = render(tela(api));
  await confirmar();
  if (modo === 'desmontagem') view.unmount();
  else {
    view.rerender(tela(api, '2026-10'));
    await screen.findByRole('button', { name: 'Retificar' });
    view.rerender(tela(api));
    await screen.findByRole('button', { name: 'Retificar' });
  }
  const leituras = api.getFechamento.mock.calls.length;
  await act(async () => resolver({ ok: true, result: { snapshot: { estado: 'aberta' } } }));
  expect(api.getFechamento).toHaveBeenCalledTimes(leituras);
  expect(feedback.notifySuccess).not.toHaveBeenCalled();
  expect(feedback.notifyError).not.toHaveBeenCalled();
  expect(screen.queryByText('Editor de retificação')).not.toBeInTheDocument();
});

it('conferência antiga não libera operação da competência atual', async () => {
  let resolverAntigo, resolverAtual;
  const api = cliente();
  api.getFechamento.mockResolvedValue({ dados: { estado: 'erro_transmissao' } });
  api.conferirTransmissaoFechamento = jest.fn()
    .mockImplementationOnce(() => new Promise(resolve => { resolverAntigo = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { resolverAtual = resolve; }));
  const view = render(tela(api));
  fireEvent.click(await screen.findByRole('button', { name: 'Conferir envio na Receita' }));
  view.rerender(tela(api, '2026-10'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Conferir envio na Receita' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Conferir envio na Receita' }));
  await act(async () => resolverAntigo({ ok: true, result: { confirmada: true, mensagem: 'antiga' } }));
  expect(screen.getByRole('button', { name: 'Conferir envio na Receita' })).toBeDisabled();
  expect(feedback.notifySuccess).not.toHaveBeenCalled();
  await act(async () => resolverAtual({ ok: true, result: { confirmada: true, mensagem: 'atual' } }));
  expect(feedback.notifySuccess).toHaveBeenCalledWith('atual');
});


it.each(['aberta', 'calculada', 'fechada'])('cancelamento em %s exige confirmar validade anterior e usa revisão exata sem transmitir', async estado => {
  const api = cliente();
  api.getFechamento.mockResolvedValue({dados:{estado, fluxoPgdas:{documentos:{guia:{estado:'DISPONIVEL',envio:{estado:'RETIFICACAO_PENDENTE'}}}}}});
  api.getApuracaoSnapshot.mockResolvedValue({snapshot:{estado,idempotencyKey:'reaberta:r1'}});
  api.cancelarRetificacao = jest.fn(async () => ({ok:true,snapshot:{estado:'transmitida'}}));
  render(tela(api));
  fireEvent.click(await screen.findByRole('button',{name:'Cancelar retificação'}));
  expect(api.cancelarRetificacao).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toHaveTextContent('declaração anterior continua válida');
  fireEvent.click(screen.getByRole('button',{name:'Confirmar validade anterior e cancelar'}));
  await waitFor(() => expect(api.cancelarRetificacao).toHaveBeenCalledWith('empresa','2026-09',{revisaoEsperada:'reaberta:r1',confirmCompetencia:'2026-09',confirmarValidadeAnterior:true}));
  expect(api.getFechamento).toHaveBeenCalledTimes(2);
});

it('indicação externa reutiliza reabertura sem inventar cálculo ou transmissão', async () => {
 const marker={revisao:'externa:r1',numeroDeclaracaoAnterior:'123',estado:'PENDENTE'};
 const api=cliente(jest.fn(async()=>({ok:true,result:{retificacaoExterna:marker}})));
 api.getFechamento.mockResolvedValue({dados:{estado:'calculada',fluxoPgdas:{numeroDeclaracao:'123',transmissao:{confirmada:true}}}});
 render(tela(api));
 fireEvent.click(await screen.findByRole('button',{name:'Retificar'}));
 fireEvent.change(screen.getByLabelText('Motivo'),{target:{value:'Retificação identificada pelo contador'}});
 fireEvent.click(screen.getByRole('button',{name:'Reabrir apuração'}));
 await waitFor(()=>expect(api.reabrirFechamento).toHaveBeenCalledWith('empresa','2026-09','Retificação identificada pelo contador',{externa:true,numeroDeclaracaoEsperado:'123'}));
 await waitFor(()=>expect(api.getFechamento).toHaveBeenCalledTimes(2));
 expect(screen.queryByText('Editor de retificação')).not.toBeInTheDocument();
 expect(feedback.notifyError).not.toHaveBeenCalled();
});
it('cancela indicação externa com revisão própria sem snapshot local', async () => {
 const marker={revisao:'externa:r1',numeroDeclaracaoAnterior:'123',estado:'PENDENTE'};
 const api=cliente();
 api.getFechamento.mockResolvedValue({dados:{estado:'calculada',fluxoPgdas:{numeroDeclaracao:'123',transmissao:{confirmada:true,retificacaoExterna:marker},documentos:{guia:{envio:{estado:'RETIFICACAO_PENDENTE'}}}}}});
 api.cancelarRetificacao=jest.fn(async()=>({ok:true,retificacaoExterna:{...marker,estado:'CANCELADA'}}));
 render(tela(api));fireEvent.click(await screen.findByRole('button',{name:'Cancelar retificação'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirmar validade anterior e cancelar'}));
 await waitFor(()=>expect(api.cancelarRetificacao).toHaveBeenCalledWith('empresa','2026-09',{revisaoEsperada:'externa:r1',confirmCompetencia:'2026-09',confirmarValidadeAnterior:true}));
 expect(feedback.notifyError).not.toHaveBeenCalled();
});

const envioPendente = (cancelavel = true) => Object.assign(Error('Envio bloqueia reabertura'), { payload: {
  error: cancelavel ? 'SN_DAS_ENVIO_PENDENTE' : 'SN_DAS_ENVIO_EM_ANDAMENTO',
  details: { cancelavel, envios: [{ guideId: 'guia-A', revisaoDocumento: 'rev-A', cancelavel, estado: cancelavel ? 'PENDENTE' : 'INCERTO' }] },
} });
it('envio agendado: aviso aprovado, cancelamento individual confirmado e nova confirmação explícita', async () => {
  let resolver;
  const api = cliente(jest.fn().mockRejectedValueOnce(envioPendente()).mockResolvedValue({ok:true,result:{snapshot:{estado:'aberta'}}}));
  api.cancelarEnvioDas = jest.fn(() => new Promise(resolve => { resolver = resolve; }));
  render(tela(api)); await confirmar();
  expect(await screen.findByText('Esta guia possui um envio pendente. Cancele o envio ou aguarde sua conclusão para retificar.')).toBeVisible();
  expect(screen.queryByRole('button',{name:'Reabrir apuração'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Cancelar envio'}));
  fireEvent.click(screen.getByRole('button',{name:'Cancelando…'}));
  expect(api.cancelarEnvioDas).toHaveBeenCalledTimes(1);
  expect(api.cancelarEnvioDas).toHaveBeenCalledWith('empresa','2026-09',{guideId:'guia-A',revisaoDocumento:'rev-A',confirmCompetencia:'2026-09',requestId:expect.stringMatching(/^[0-9a-f-]{36}$/i)});
  expect(screen.getByRole('button',{name:'Voltar'})).toBeDisabled();
  await act(async()=>resolver({ok:true,cancelamentoConfirmado:true,guideId:'guia-A'}));
  expect(await screen.findByRole('button',{name:'Reabrir apuração'})).toBeEnabled();
  expect(api.reabrirFechamento).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Motivo')).toHaveValue('Conferir receita posterior');
  api.getFechamento.mockResolvedValue({dados:{estado:'aberta'}});
  fireEvent.click(screen.getByRole('button',{name:'Reabrir apuração'}));
  expect(await screen.findByText('Editor de retificação')).toBeVisible();
});
it.each([undefined,{ok:true},{ok:true,cancelamentoConfirmado:true,guideId:'outra-guia'}])('cancelamento incompleto ou de outra guia não libera retificação (%j)', async resposta => {
  const api = cliente(jest.fn().mockRejectedValue(envioPendente()));
  api.cancelarEnvioDas = jest.fn(async()=>resposta);
  render(tela(api)); await confirmar();
  fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Cancelamento não confirmado');
  expect(screen.queryByRole('button',{name:'Reabrir apuração'})).not.toBeInTheDocument();
  expect(api.reabrirFechamento).toHaveBeenCalledTimes(1);
  expect(api.getFechamento).toHaveBeenCalledTimes(1);
});
it('envio irreversível ou incerto oferece somente retorno sem cancelar', async () => {
  const api = cliente(jest.fn().mockRejectedValue(envioPendente(false)));
  api.cancelarEnvioDas = jest.fn();
  render(tela(api)); await confirmar();
  expect(await screen.findByText('Envio em andamento. Aguarde a conclusão para retificar.')).toBeVisible();
  expect(screen.queryByRole('button',{name:'Cancelar envio'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Voltar'}));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(api.cancelarEnvioDas).not.toHaveBeenCalled();
});
it('cancelamento tardio não altera a competência atual', async () => {
  let resolver;
  const api = cliente(jest.fn().mockRejectedValue(envioPendente()));
  api.cancelarEnvioDas = jest.fn(()=>new Promise(resolve=>{resolver=resolve;}));
  const view=render(tela(api)); await confirmar();
  fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
  view.rerender(tela(api,'2026-10'));
  await screen.findByRole('button',{name:'Retificar'});
  const leituras=api.getFechamento.mock.calls.length;
  await act(async()=>resolver({ok:true,cancelamentoConfirmado:true,guideId:'guia-A'}));
  expect(api.getFechamento).toHaveBeenCalledTimes(leituras);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(feedback.notifySuccess).not.toHaveBeenCalled();
});
it('cancelamento que passa a irreversível conserva bloqueio sem afirmar sucesso', async () => {
  const api=cliente(jest.fn().mockRejectedValue(envioPendente()));
  api.cancelarEnvioDas=jest.fn().mockRejectedValue(envioPendente(false));
  render(tela(api)); await confirmar();
  fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
  expect(await screen.findByText('Envio em andamento. Aguarde a conclusão para retificar.')).toBeVisible();
  expect(screen.queryByRole('button',{name:'Cancelar envio'})).not.toBeInTheDocument();
  expect(api.getFechamento).toHaveBeenCalledTimes(1);
});

it('dois canais da mesma guia geram um único cancelamento, sem atingir outro documento do lote', async () => {
 const erro=envioPendente();
 erro.payload.details.envios.push({...erro.payload.details.envios[0],canal:'EMAIL'});
 const api=cliente(jest.fn().mockRejectedValue(erro));
 api.cancelarEnvioDas=jest.fn(async()=>({ok:true,cancelamentoConfirmado:true,guideId:'guia-A'}));
 render(tela(api)); await confirmar();
 fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
 await screen.findByRole('button',{name:'Reabrir apuração'});
 expect(api.cancelarEnvioDas).toHaveBeenCalledTimes(1);
 expect(api.cancelarEnvioDas).toHaveBeenCalledWith('empresa','2026-09',{guideId:'guia-A',revisaoDocumento:'rev-A',confirmCompetencia:'2026-09',requestId:expect.stringMatching(/^[0-9a-f-]{36}$/i)});
 expect(api.reabrirFechamento).toHaveBeenCalledTimes(1);
});
it('cancelamento parcial de guias distintas conserva aviso até nova conferência', async () => {
 const erro=envioPendente();
 erro.payload.details.envios.push({guideId:'guia-B',revisaoDocumento:'rev-B',cancelavel:true});
 const api=cliente(jest.fn().mockRejectedValue(erro));
 api.cancelarEnvioDas=jest.fn().mockResolvedValueOnce({ok:true,cancelamentoConfirmado:true,guideId:'guia-A'}).mockRejectedValueOnce(Error('Resultado inconclusivo'));
 render(tela(api)); await confirmar();
 fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Resultado inconclusivo');
 expect(api.cancelarEnvioDas).toHaveBeenNthCalledWith(2,'empresa','2026-09',{guideId:'guia-B',revisaoDocumento:'rev-B',confirmCompetencia:'2026-09',requestId:expect.stringMatching(/^[0-9a-f-]{36}$/i)});
 expect(screen.queryByRole('button',{name:'Reabrir apuração'})).not.toBeInTheDocument();
 expect(api.getFechamento).toHaveBeenCalledTimes(1);
});

it('retry conserva identidade do cancelamento; nova confirmação recebe outra identidade',async()=>{
 const api=cliente(jest.fn().mockRejectedValue(envioPendente()));
 api.cancelarEnvioDas=jest.fn().mockRejectedValue(envioPendente());
 const view=render(tela(api));await confirmar();
 fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Cancelar envio'})).toBeEnabled());
 const first=api.cancelarEnvioDas.mock.calls[0][2].requestId;
 fireEvent.click(screen.getByRole('button',{name:'Cancelar envio'}));
 await waitFor(()=>expect(api.cancelarEnvioDas).toHaveBeenCalledTimes(2));
 expect(api.cancelarEnvioDas.mock.calls[1][2].requestId).toBe(first);
 view.unmount();
 render(tela(api));await confirmar();
 fireEvent.click(await screen.findByRole('button',{name:'Cancelar envio'}));
 await waitFor(()=>expect(api.cancelarEnvioDas).toHaveBeenCalledTimes(3));
 expect(api.cancelarEnvioDas.mock.calls[2][2].requestId).not.toBe(first);
});

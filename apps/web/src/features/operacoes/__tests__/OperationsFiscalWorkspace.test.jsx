import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OperationsFiscalWorkspace } from '../OperationsFiscalWorkspace';
// These boundary doubles test workspace lifecycle only, not the fiscal form or transport.
jest.mock('../../apuracao/components/FechamentoModal', () => ({ FechamentoModal: props => <section aria-label="Formulário compartilhado" data-calculation-only={props.calculationOnly || undefined}><span>{props.portalClientId}</span><button onClick={props.onChanged}>Cálculo persistido</button></section> }));
jest.mock('../../apuracao/components/FluxoPgdasPanel', () => ({ FluxoPgdasPanel: props => <button disabled={props.ocupado || !props.api?.registrarEntregaPgdasExterna}>Registrar fora da Altan</button> }));
const pa='2026-11', item={companyId:'a',name:'Empresa A'};
const aptitude = (id='a',patch={}) => ({ok:true,aptidao:{portalClientId:id,competencia:pa,fs12:{revisao:1},fiscal:{estado:'NAO_TRANSMITIDA'},capacidades:{calcular:true,transmitir:false,retificar:false,reconciliar:false},impedimentos:[],pendencias:[],...patch}});
function setup(patch={},props={}) {
 const api={registrarEntregaPgdasExterna:jest.fn(),getAptidaoFiscalFechamento:jest.fn(async()=>aptitude()),getFechamento:jest.fn(async()=>({ok:true,dados:{}})),conferirTransmissaoFechamento:jest.fn(async()=>({ok:true})),...patch};
 const options={api,item,competencia:pa,canWrite:()=>true,...props};
 return {...render(<OperationsFiscalWorkspace {...options}/>),api,options};
}
test('monta formulário reutilizado na central e relê após persistência, sem transmitir',async()=>{
 const {api}=setup();
 const prepare=await screen.findByRole('button',{name:'Preparar cálculo individual'});
 await waitFor(()=>expect(prepare).toBeEnabled()); fireEvent.click(prepare);
 expect(screen.getByRole('region',{name:'Formulário compartilhado'})).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Cálculo persistido'}));
 await waitFor(()=>expect(api.getAptidaoFiscalFechamento).toHaveBeenCalledTimes(2));
 expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
});
test('declaração localizada não resolve tentativa Altan desconhecida nem habilita registro externo',async()=>{
 setup({getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'DESCONHECIDA'},declaracao:{confirmada:true,origem:'DESCONHECIDA',numeroDeclaracao:'123'},capacidades:{reconciliar:true}}))});
 expect(await screen.findByText(/tentativa Altan continua sem correlação/)).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Registrar fora da Altan'})).toBeDisabled();
 expect(screen.getByRole('button',{name:'Conferir transmissão'})).toBeEnabled();
});
test('reconciliação exige confirmação e relê sem nova transmissão',async()=>{
 const {api}=setup({getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'DESCONHECIDA'},capacidades:{reconciliar:true}}))});
 await waitFor(()=>expect(screen.getByRole('button',{name:'Conferir transmissão'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'Conferir transmissão'}));
 expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Confirmar conferência'}));
 await waitFor(()=>expect(api.conferirTransmissaoFechamento).toHaveBeenCalledWith('a',pa));
 expect(api.getAptidaoFiscalFechamento).toHaveBeenCalledTimes(2);
});
test('resposta tardia de outra empresa não substitui identidade atual',async()=>{
 let release; const slow=new Promise(resolve=>{release=resolve;});
 const {api,rerender,options}=setup({getAptidaoFiscalFechamento:jest.fn(id=>id==='a'?slow:Promise.resolve(aptitude('b',{fiscal:{estado:'REJEITADA',motivo:'Situação B'}})))});
 rerender(<OperationsFiscalWorkspace {...options} api={api} item={{companyId:'b',name:'Empresa B'}}/>);
 expect(await screen.findByText(/Situação B/)).toBeInTheDocument();
 await act(async()=>release(aptitude('a',{fiscal:{estado:'CONFIRMADA',motivo:'Resposta A antiga'}})));
 expect(screen.queryByText(/Resposta A antiga/)).not.toBeInTheDocument();
 expect(screen.getByRole('heading',{name:'Empresa B · 2026-11'})).toBeInTheDocument();
});
test('erro mantém retorno e recarga, sem liberar comando por dado anterior',async()=>{
 const {api}=setup({getAptidaoFiscalFechamento:jest.fn().mockRejectedValueOnce(Error('Fonte indisponível')).mockResolvedValue(aptitude())});
 expect(await screen.findByRole('alert')).toHaveTextContent('Fonte indisponível');
 expect(screen.getByRole('button',{name:'Preparar cálculo individual'})).toBeDisabled();
 fireEvent.click(screen.getByRole('button',{name:'Recarregar estado fiscal'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Preparar cálculo individual'})).toBeEnabled());
 expect(api.getAptidaoFiscalFechamento).toHaveBeenCalledTimes(2);
});

test('Operações monta situação fiscal diretamente sem navegar nem executar comando',async()=>{
 const {OperationsApproval}=await import('../OperationsApproval');
 const api={getOperationEvidence:jest.fn(async()=>({competencia:pa,total:1,items:[{companyId:'a',competencia:pa,regime:'SIMPLES',revision:'r1',status:'PENDING',pending:[],calculation:null}]})),
 getAptidaoFiscalFechamento:jest.fn(async()=>aptitude()),getFechamento:jest.fn(async()=>({ok:true,dados:{}})),getCompanyOperation:jest.fn(async()=>({companyId:'a',competencia:pa,regime:'SIMPLES',revision:'r1',status:'PENDING',pending:[],calculation:null})),executeCompanyOperation:jest.fn()};
 render(<OperationsApproval embedded modalStage tableContext={{page:0,setPage:jest.fn()}} api={api} rows={[{company:{companyId:'a',razao:'Empresa A',myRole:'ACCOUNTANT'}}]} competencia={pa} stage="calculado"/>);
 const detail=await screen.findByRole('button',{name:'Detalhes'});
 await waitFor(()=>expect(detail).toBeEnabled()); fireEvent.click(detail);
 const open=await screen.findByRole('button',{name:'Apurar na central'});
 await waitFor(()=>expect(open).toBeEnabled()); fireEvent.click(open);
 expect(await screen.findByRole('heading',{name:'Empresa A · 2026-11'})).toBeInTheDocument();
 expect(screen.getByRole('region', { name: 'Formulário compartilhado' })).toHaveAttribute('data-calculation-only', 'true');
 expect(api.getAptidaoFiscalFechamento).not.toHaveBeenCalled();
 expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});

test('troca API durante ação não prende ocupado nem aceita resposta antiga',async()=>{
 let release;const pending=new Promise(resolve=>{release=resolve;});
 const {rerender,options}=setup({getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'DESCONHECIDA'},capacidades:{reconciliar:true}})),conferirTransmissaoFechamento:jest.fn(()=>pending)});
 await waitFor(()=>expect(screen.getByRole('button',{name:'Conferir transmissão'})).toBeEnabled());fireEvent.click(screen.getByRole('button',{name:'Conferir transmissão'}));fireEvent.click(screen.getByRole('button',{name:'Confirmar conferência'}));
 const nextApi={...options.api,getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'REJEITADA',motivo:'Nova leitura'}}))};
 rerender(<OperationsFiscalWorkspace {...options} api={nextApi}/>);
 expect(await screen.findByText(/Nova leitura/)).toBeInTheDocument();
 await act(async()=>release({ok:true,result:{mensagem:'Resposta antiga descartada'}}));
 expect(screen.getByRole('button',{name:'Recarregar estado fiscal'})).toBeEnabled();
 expect(screen.queryByText('Resposta antiga descartada')).not.toBeInTheDocument();
});

test('encerramento de preparação exige ação nominal e envia três confirmações; cancelar não consulta',async()=>{
 const {api}=setup({getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'DESCONHECIDA'},capacidades:{reconciliar:true}})),conferirTransmissaoFechamento:jest.fn(async()=>({ok:true,result:{encerradaSemDespacho:true,mensagem:'Encerramento auditado'}}))});
 const open=await screen.findByRole('button',{name:'Encerrar tentativa não enviada'});await waitFor(()=>expect(open).toBeEnabled());
 fireEvent.click(open);expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Cancelar ação'}));expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
 fireEvent.click(open);fireEvent.click(screen.getByRole('button',{name:'Confirmar encerramento sem despacho'}));
 await waitFor(()=>expect(api.conferirTransmissaoFechamento).toHaveBeenCalledWith('a',pa,{encerrarSemDespacho:true,confirmEncerramentoSemDespacho:true,confirmCompetencia:pa}));
 expect(await screen.findByText('Encerramento auditado')).toBeInTheDocument();
});
test('encerramento recusado mantém desconhecido e não anuncia sucesso',async()=>{
 setup({getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'DESCONHECIDA'},capacidades:{reconciliar:true}})),conferirTransmissaoFechamento:jest.fn(async()=>({ok:true,result:{estado:'DESCONHECIDA'}}))});
 await waitFor(()=>expect(screen.getByRole('button',{name:'Encerrar tentativa não enviada'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'Encerrar tentativa não enviada'}));fireEvent.click(screen.getByRole('button',{name:'Confirmar encerramento sem despacho'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Resultado não confirmado');
 expect(screen.getByText(/Resultado desconhecido/)).toBeInTheDocument();
});
test('confirmação causal não vira entrega externa quando consulta documental é inconclusiva',async()=>{
 const {api}=setup({getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'CONFIRMADA',motivo:'Resposta causal preservada.'},capacidades:{calcular:false,transmitir:false,retificar:true},pendencias:['Documentos pendentes']})),getFechamento:jest.fn(async()=>({ok:true,dados:{fluxoPgdas:{transmissao:{estado:'INCONCLUSIVA'}}}}))});
 expect(await screen.findByText(/A transmissão está confirmada pela resposta fiscal preservada/)).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Registrar fora da Altan'})).toBeDisabled();
 expect(screen.getByRole('button',{name:'Reabrir para retificar'})).toBeEnabled();
 expect(api.registrarEntregaPgdasExterna).not.toHaveBeenCalled();
});
const savedAdn = (status, resultado = {}) => ({ok:true,dados:{snapshot:{conferenciaStatus:status,conferenciaResultado:resultado,conferidaEm:status==='ok'?'2026-11-25T12:00:00Z':null}}});
async function openAdn() {
 await waitFor(()=>expect(screen.getByRole('button',{name:'Conferir notas ADN'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'Conferir notas ADN'}));
}
test('ADN só consulta após confirmação, trava duplo clique e relê as duas fontes',async()=>{
 let release; const pending=new Promise(resolve=>{release=resolve;});
 const {api}=setup({conferirNotasAdnFechamento:jest.fn(()=>pending),getFechamento:jest.fn().mockResolvedValueOnce(savedAdn(null)).mockResolvedValue(savedAdn('ok',{faltantes:[],marcadasCanceladas:1}))});
 await openAdn();
 expect(screen.getByText('Estado salvo: Não realizada.')).toBeInTheDocument();
 expect(api.conferirNotasAdnFechamento).not.toHaveBeenCalled();
 expect(screen.getByRole('region',{name:'Confirmar conferência ADN'})).toHaveTextContent('Cancelamentos comprovados');
 const confirm=screen.getByRole('button',{name:'Confirmar consulta ADN'});
 fireEvent.click(confirm);fireEvent.click(confirm);
 expect(api.conferirNotasAdnFechamento).toHaveBeenCalledTimes(1);
 expect(api.conferirNotasAdnFechamento).toHaveBeenCalledWith('a',pa);
 await act(async()=>release({ok:true,conferencia:{status:'ok',persistido:true}}));
 expect(await screen.findByText('Estado salvo: OK.')).toBeInTheDocument();
 expect(screen.getByText(/Revise a base e a aptidão/)).toBeInTheDocument();
 expect(api.getAptidaoFiscalFechamento).toHaveBeenCalledTimes(2);
 expect(api.getFechamento).toHaveBeenCalledTimes(2);
 expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
});
test.each(['ok','divergente','nao_conferivel'])('ADN restaura estado salvo %s sem consulta',async status=>{
 const {api}=setup({conferirNotasAdnFechamento:jest.fn(),getFechamento:jest.fn(async()=>savedAdn(status,{faltantes:['chave-sintetica'],motivo:'NO_COMPANY_CERT'}))});
 expect(await screen.findByText(`Estado salvo: ${{ok:'OK',divergente:'Divergente',nao_conferivel:'Não conferível'}[status]}.`)).toBeInTheDocument();
 if(status !== 'nao_conferivel') expect(screen.getByText('1 notas faltantes na base local')).toBeInTheDocument();
 else expect(screen.queryByText('1 notas faltantes na base local')).not.toBeInTheDocument();
 expect(screen.getByText(/NO_COMPANY_CERT/)).toBeInTheDocument();
 expect(api.conferirNotasAdnFechamento).not.toHaveBeenCalled();
});
test('ADN sem permissão não consulta; cancelar confirmação também não',async()=>{
 const {api,rerender,options}=setup({conferirNotasAdnFechamento:jest.fn()},{canWrite:()=>false});
 await screen.findByText('Estado salvo: Não realizada.');
 expect(screen.getByRole('button',{name:'Conferir notas ADN'})).toBeDisabled();
 rerender(<OperationsFiscalWorkspace {...options} canWrite={()=>true}/>);
 await openAdn();fireEvent.click(screen.getByRole('button',{name:'Cancelar conferência ADN'}));
 expect(api.conferirNotasAdnFechamento).not.toHaveBeenCalled();
});
test.each([false, 'fechado', 'vazio'])('ADN falha/persistência %s relê sem inventar sucesso nem desfazer confirmação fiscal',async failure=>{
 const {api}=setup({conferirNotasAdnFechamento:jest.fn(async()=>{
  if(failure==='fechado') throw Error('Mês contábil fechado. Use Corrigir mês fechado.');
  return failure==='vazio'?undefined:{ok:true,conferencia:{status:'ok',persistido:false}};
 }),getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'CONFIRMADA'},pendencias:['Documentos pendentes']}))});
 await openAdn();fireEvent.click(screen.getByRole('button',{name:'Confirmar consulta ADN'}));
 expect(await screen.findByRole('alert')).toHaveTextContent(failure===false?'não salvo':failure==='fechado'?'Mês contábil fechado':'não confirmado');
 expect(screen.queryByText(/Resultado ADN registrado/)).not.toBeInTheDocument();
 expect(screen.getByText('Estado salvo: Não realizada.')).toBeInTheDocument();
 expect(screen.getByText('Pendência: Documentos pendentes')).toBeInTheDocument();
 expect(screen.getByText(/A transmissão está confirmada pela resposta fiscal preservada/)).toBeInTheDocument();
 expect(api.getFechamento).toHaveBeenCalledTimes(2);
 expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
});
test.each(['empresa','competencia'])('ADN descarta retorno após troca de %s',async kind=>{
 let release;const pending=new Promise(resolve=>{release=resolve;});
 const {api,options,rerender}=setup({conferirNotasAdnFechamento:jest.fn(()=>pending),getAptidaoFiscalFechamento:jest.fn(async(id,competencia)=>({...aptitude(id),aptidao:{...aptitude(id).aptidao,competencia}}))});
 await openAdn();fireEvent.click(screen.getByRole('button',{name:'Confirmar consulta ADN'}));
 rerender(<OperationsFiscalWorkspace {...options} item={kind==='empresa'?{companyId:'b',name:'Empresa B'}:item} competencia={kind==='competencia'?'2026-12':pa}/>);
 await waitFor(()=>expect(api.getFechamento).toHaveBeenCalledTimes(2));
 // A chamada ter começado não comprova que a nova empresa terminou de carregar.
 expect(await screen.findByText('Estado salvo: Não realizada.')).toBeInTheDocument();
 expect(api.getFechamento).toHaveBeenLastCalledWith(kind==='empresa'?'b':'a',kind==='competencia'?'2026-12':pa);
 await act(async()=>release({ok:true,conferencia:{status:'ok',persistido:true}}));
 expect(screen.queryByText(/Resultado ADN registrado/)).not.toBeInTheDocument();
 expect(api.getFechamento).toHaveBeenCalledTimes(2);
 expect(screen.getByText('Estado salvo: Não realizada.')).toBeInTheDocument();
});

test('cancelamento ADN relê aptidão obsoleta sem despachar e conserva pendência',async()=>{
 const {api}=setup({conferirNotasAdnFechamento:jest.fn(async()=>({ok:true,conferencia:{status:'ok',persistido:true}})),getAptidaoFiscalFechamento:jest.fn().mockResolvedValueOnce(aptitude()).mockResolvedValue(aptitude('a',{capacidades:{calcular:false,transmitir:false,retificar:false},impedimentos:['Base alterada: revise o cálculo'],pendencias:['Nota cancelada após apuração']})),getFechamento:jest.fn(async()=>savedAdn('ok',{faltantes:[],marcadasCanceladas:1})),transmitirFechamento:jest.fn(),calcularFechamento:jest.fn(),salvarFechamento:jest.fn(),conferirApuracao:jest.fn()});
 await openAdn();fireEvent.click(screen.getByRole('button',{name:'Confirmar consulta ADN'}));
 expect(await screen.findByText('Base alterada: revise o cálculo')).toBeInTheDocument();
 expect(screen.getByText('Pendência: Nota cancelada após apuração')).toBeInTheDocument();
 for(const command of ['transmitirFechamento','calcularFechamento','salvarFechamento','conferirApuracao']) expect(api[command]).not.toHaveBeenCalled();
});

test('orienta recuperação por coleta sem confundir conferência ou ativar rotina',async()=>{
 const {api}=setup();
 expect(await screen.findByText(/não importa notas faltantes/)).toHaveTextContent('Buscar em Notas da empresa');
 expect(api.conferirTransmissaoFechamento).not.toHaveBeenCalled();
});

test.each([true,false])('retificação em Operações respeita envio pendente e cancelamento disponível=%s',async cancelavel=>{
 const payload={error:cancelavel?'SN_DAS_ENVIO_PENDENTE':'SN_DAS_ENVIO_EM_ANDAMENTO',details:{cancelavel,envios:[{guideId:'g-A',revisaoDocumento:'r-A',cancelavel}]}};
 const {api}=setup({
  getAptidaoFiscalFechamento:jest.fn(async()=>aptitude('a',{fiscal:{estado:'CONFIRMADA'},capacidades:{retificar:true}})),
  reabrirFechamento:jest.fn().mockRejectedValue(Object.assign(Error('bloqueio'),{payload})),
  cancelarEnvioDas:jest.fn(async()=>({ok:true,cancelamentoConfirmado:true,guideId:'g-A'})),
 });
 await waitFor(()=>expect(screen.getByRole('button',{name:'Reabrir para retificar'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'Reabrir para retificar'}));
 fireEvent.change(screen.getByLabelText('Motivo da reabertura'),{target:{value:'Revisar receita'}});
 fireEvent.click(screen.getByRole('button',{name:'Confirmar reabertura'}));
 expect(await screen.findByRole('dialog')).toHaveTextContent(cancelavel?'Esta guia possui um envio pendente. Cancele o envio ou aguarde sua conclusão para retificar.':'Envio em andamento. Aguarde a conclusão para retificar.');
 if(cancelavel){
  fireEvent.click(screen.getByRole('button',{name:'Cancelar envio'}));
  await waitFor(()=>expect(api.cancelarEnvioDas).toHaveBeenCalledWith('a',pa,{guideId:'g-A',revisaoDocumento:'r-A',confirmCompetencia:pa,requestId:expect.stringMatching(/^[0-9a-f-]{36}$/i)}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(api.getFechamento).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText('Motivo da reabertura')).toHaveValue('Revisar receita');
 }else{
  expect(screen.queryByRole('button',{name:'Cancelar envio'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Voltar'}));
  expect(api.cancelarEnvioDas).not.toHaveBeenCalled();
 }
 expect(api.reabrirFechamento).toHaveBeenCalledTimes(1);
 expect(screen.queryByRole('region',{name:'Formulário compartilhado'})).not.toBeInTheDocument();
});

import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CompanyDetailPage } from '../pages/renderCompanyDetailPage';
import { WorkspaceNavigation } from '../../../../app/navigation/WorkspaceNavigation.shared';

const mockRegime = jest.fn();
const mockHistorico = jest.fn();
const mockPdf = jest.fn();
const mockSync = jest.fn();
const mockConferencia = jest.fn();
jest.mock('../../../../api/client', () => ({createApiClient:()=>({
 getOperationsRegime:(...args)=>mockRegime(...args),
 getPgdasHistorico:(...args)=>mockHistorico(...args),
 fetchPgdasPdfBlob:(...args)=>mockPdf(...args),
 syncPgdasCircular:(...args)=>mockSync(...args),
 getRegimeCompetenciaEvidence:(...args)=>mockConferencia(...args),
})}));
jest.mock('../../../apuracao-v2/hooks/useApuracaoV2',()=>({useApuracaoV2:()=>({})}));
jest.mock('../../../apuracao-v2/pages/renderApuracaoV2Tab',()=>({ApuracaoV2Tab:({competencia})=><p>Simples: {competencia}</p>}));
jest.mock('../../../apuracao-v2/pages/renderPerfilFiscalTab',()=>({PerfilFiscalTab:({competencia,onCompetenciaChange})=><><p>Opção documental: {competencia || 'inválida'}</p><label>Competência da opção<input value={competencia||''} onChange={e=>onCompetenciaChange(e.target.value)}/></label></>}));
jest.mock('../../../apuracao-lp/components/ApuracaoLpTab',()=>({ApuracaoLpTab:({competencia})=><p>Presumido: {competencia}</p>}));
jest.mock('../components/renderCompanyDetailHeader',()=>({CompanySectionHeader:({competencia,onCompetenciaChange})=>competencia && onCompetenciaChange ? <label>Competência de teste<input value={competencia} onChange={e=>onCompetenciaChange(e.target.value)}/></label> : null}));

function Tela({id='a',search='?competencia=2026-10&origem=operacoes',globalPeriod='2026-11', tab='cadastroFiscal'}) {
 const [url,setUrl]=useState(search),[period,setPeriod]=useState(globalPeriod);
 return <WorkspaceNavigation.Provider value={{location:{pathname:`/companies/${id}/${tab === 'perfilFiscal' ? 'perfil-fiscal' : 'cadastro-fiscal'}`,search:url,hash:'#apuracao'},navigate:(path)=>{const next=new URL(path,'http://localhost');setUrl(next.search);}}}>
 <output aria-label="URL atual">{url}</output>
 <CompanyDetailPage company={{selectedCompany:{companyId:id,razao:'Sintética',legacyCompany:{regimeTributario:'LUCRO_PRESUMIDO'}},companyDetailTab:tab,setCompanyDetailTab:jest.fn()}} circularPanel={{competencia:period,onCompetenciaChange:setPeriod}} feedback={{}}/>
 </WorkspaceNavigation.Provider>;
}
test('opção documental usa competência da URL, preserva origem e altera somente a consulta mensal', async () => {
 render(<Tela tab="perfilFiscal" />);
 await screen.findByText('Opção documental: 2026-10');
 expect(screen.queryByLabelText('Competência de teste')).toBeNull();
 fireEvent.change(screen.getByLabelText('Competência da opção'), {target:{value:'2026-12'}});
 await screen.findByText('Opção documental: 2026-12');
 expect(screen.getByLabelText('URL atual').textContent).toContain('competencia=2026-12');
 expect(screen.getByLabelText('URL atual').textContent).toContain('origem=operacoes');
 expect(mockSync).not.toHaveBeenCalled();
});
beforeEach(()=>{
 mockConferencia.mockReset();
 mockRegime.mockReset();mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime:'SIMPLES'}));
 mockHistorico.mockReset();mockPdf.mockReset();mockSync.mockReset();
 mockHistorico.mockResolvedValue({ok:true,versoes:[
  {id:'atual',numeroDeclaracao:'RETIFICADORA',atual:true,temDeclaracao:true,temRecibo:true},
  {id:'antiga',numeroDeclaracao:'ORIGINAL',atual:false,temDeclaracao:true,temRecibo:true},
 ]});
});

test('Apuração bloqueada abre conferência das vigências na empresa e competência da URL', async () => {
 mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime:null}));
 mockConferencia.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,somenteLeitura:true,regime:null,vigencias:[],documentos:[],lacunas:['Sem cobertura cadastrada.']}));
 render(<Tela search="?competencia=2026-11"/>);
 await screen.findByText('Regime a conferir na competência.');
 fireEvent.click(screen.getByRole('button',{name:'Conferir vigências'}));
 expect(mockConferencia).not.toHaveBeenCalled();
 fireEvent.click(screen.getByLabelText('Sintética'));
 fireEvent.click(screen.getByRole('button',{name:'Consultar evidências (1)'}));
 expect(await screen.findByText('Sem cobertura cadastrada.')).toBeVisible();
 expect(mockConferencia).toHaveBeenCalledWith('a','2026-11');
 expect(mockSync).not.toHaveBeenCalled();
});

test('competência selecionada atualiza URL, preserva parâmetros e sobrevive à remontagem',async()=>{
 const view=render(<Tela/>);
 expect(await screen.findByText('Simples: 2026-10')).toBeVisible();
 fireEvent.change(screen.getByLabelText('Competência de teste'),{target:{value:'2026-09'}});
 expect(await screen.findByText('Simples: 2026-09')).toBeVisible();
 const saved=screen.getByLabelText('URL atual').textContent;
 expect(new URLSearchParams(saved).get('competencia')).toBe('2026-09');expect(new URLSearchParams(saved).get('origem')).toBe('operacoes');
 view.unmount();render(<Tela search={saved}/>);
 expect(await screen.findByText('Simples: 2026-09')).toBeVisible();
 expect(screen.queryByText(/Presumido:/)).not.toBeInTheDocument();
});

test.each([null,'PRESUMIDO','REAL'])('regime do período %s prevalece sobre cadastro',async regime=>{
 mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime}));
 render(<Tela/>);
 await screen.findByText(regime==='PRESUMIDO'?'Presumido: 2026-10':regime==='REAL'?'Apuração do Lucro Real não disponível':'Regime a conferir na competência.');
 expect(screen.queryByText(/Simples:/)).not.toBeInTheDocument();
 if (regime !== 'PRESUMIDO') expect(screen.queryByText(/Presumido:/)).not.toBeInTheDocument();
});

test('resposta tardia da competência anterior não substitui a atual',async()=>{
 let finish;
 mockRegime.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 render(<Tela/>);await waitFor(()=>expect(mockRegime).toHaveBeenCalledTimes(1));
 fireEvent.change(screen.getByLabelText('Competência de teste'),{target:{value:'2026-09'}});
 await screen.findByText('Simples: 2026-09');
 await act(async()=>finish({ok:true,companyId:'a',competencia:'2026-10',regime:'PRESUMIDO'}));
 expect(screen.getByText('Simples: 2026-09')).toBeVisible();expect(screen.queryByText(/Presumido:/)).not.toBeInTheDocument();
});

test.each(['failure','identity'])('falha %s mantém cálculo desmontado e oferece recuperação',async kind=>{
 if(kind==='failure') mockRegime.mockRejectedValueOnce(Error('Leitura indisponível'));
 else mockRegime.mockResolvedValueOnce({ok:true,companyId:'outra',competencia:'2026-10',regime:'PRESUMIDO'});
 render(<Tela/>);await screen.findByRole('alert');
 expect(screen.queryByText(/Presumido:|Simples:/)).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Conferir regime novamente'}));
 expect(await screen.findByText('Simples: 2026-10')).toBeVisible();
});

test('URL inválida não consulta competência substituta',async()=>{
 render(<Tela search="?competencia=2026-13"/>);
 expect(screen.getByRole('alert')).toHaveTextContent('Competência inválida');
 expect(mockRegime).not.toHaveBeenCalled();
 expect(screen.queryByRole('button',{name:'Documentos PGDAS-D salvos'})).not.toBeInTheDocument();
 fireEvent.change(screen.getByLabelText('Competência de teste'),{target:{value:'2026-10'}});
 expect(await screen.findByText('Simples: 2026-10')).toBeVisible();
});

test.each([null, 'MEI', 'erro'])('regime %s preserva leitura explícita por versão e bloqueia sincronização', async regime => {
 if (regime === 'erro') mockRegime.mockRejectedValue(Error('Leitura indisponível'));
 else mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime}));
 render(<Tela/>);
 await screen.findByText(regime === 'erro' ? 'Leitura indisponível' : regime === 'MEI' ? 'Apuração do MEI não disponível neste módulo.' : 'Regime a conferir na competência.');
 expect(mockHistorico).not.toHaveBeenCalled();
 expect(screen.queryByText(/Presumido:|Simples:/)).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Documentos PGDAS-D salvos'}));
 expect(await screen.findByText('Declaração RETIFICADORA · Registro atual')).toBeVisible();
 expect(mockHistorico).toHaveBeenCalledWith('a','2026-10');
 const sync=screen.getByRole('button',{name:'Conferir na Receita'});
 expect(sync).toBeDisabled();fireEvent.click(sync);
 expect(mockSync).not.toHaveBeenCalled();
 expect(screen.queryByRole('button',{name:'Confirmar consulta paga'})).not.toBeInTheDocument();
 // The real history component requests the chosen saved version through the
 // existing authenticated API; a server ACL refusal stays visible.
 mockPdf.mockRejectedValue({code:'forbidden'});
 fireEvent.click(screen.getByRole('button',{name:'Declaração PDF ORIGINAL, versão 2'}));
 await screen.findByText('Você não tem acesso a esta empresa.');
 expect(mockPdf).toHaveBeenCalledWith('a','2026-10','declaracao','antiga');
 expect(screen.getByRole('button',{name:'Declaração PDF RETIFICADORA, versão 1'})).toBeEnabled();
});

test.each(['empresa', 'competencia'])('trocar %s fecha histórico e descarta leitura tardia da origem', async contexto => {
 mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime:null}));
 let finish;
 mockHistorico.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const view=render(<Tela/>);
 await screen.findByText('Regime a conferir na competência.');
 fireEvent.click(screen.getByRole('button',{name:'Documentos PGDAS-D salvos'}));
 await waitFor(()=>expect(mockHistorico).toHaveBeenCalledWith('a','2026-10'));
 if (contexto === 'empresa') view.rerender(<Tela id="b"/>);
 else fireEvent.change(screen.getByLabelText('Competência de teste'),{target:{value:'2026-11'}});
 await screen.findByText('Regime a conferir na competência.');
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 await act(async()=>finish({ok:true,versoes:[{id:'velha',numeroDeclaracao:'ORIGEM'}]}));
 fireEvent.click(screen.getByRole('button',{name:'Documentos PGDAS-D salvos'}));
 await screen.findByText('Declaração RETIFICADORA · Registro atual');
 expect(mockHistorico).toHaveBeenLastCalledWith(contexto === 'empresa' ? 'b' : 'a',contexto === 'empresa' ? '2026-10' : '2026-11');
 expect(screen.queryByText('Declaração ORIGEM')).not.toBeInTheDocument();
 expect(mockSync).not.toHaveBeenCalled();
});

test('PDF salvo abre a versão solicitada mesmo sem comprovação de regime', async () => {
 mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime:null}));
 const blob=new Blob(['PDF sintético'],{type:'application/pdf'});
 mockPdf.mockResolvedValue(blob);
 const originalCreate=URL.createObjectURL, originalRevoke=URL.revokeObjectURL;
 URL.createObjectURL=jest.fn(()=> 'blob:sintetico');
 URL.revokeObjectURL=jest.fn();
 const open=jest.spyOn(window,'open').mockImplementation(()=>null);
 try {
  render(<Tela/>);
  await screen.findByText('Regime a conferir na competência.');
  fireEvent.click(screen.getByRole('button',{name:'Documentos PGDAS-D salvos'}));
  const pdf=await screen.findByRole('button',{name:'Recibo PDF RETIFICADORA, versão 1'});
  jest.useFakeTimers();
  fireEvent.click(pdf);
  await act(async()=>{});
  expect(mockPdf).toHaveBeenCalledWith('a','2026-10','recibo','atual');
  expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
  expect(open).toHaveBeenCalledWith('blob:sintetico','_blank','noopener');
  expect(mockSync).not.toHaveBeenCalled();
  act(()=>jest.advanceTimersByTime(60000));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:sintetico');
 } finally {
  jest.useRealTimers();open.mockRestore();
  if (originalCreate) URL.createObjectURL=originalCreate; else delete URL.createObjectURL;
  if (originalRevoke) URL.revokeObjectURL=originalRevoke; else delete URL.revokeObjectURL;
 }
});

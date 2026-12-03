import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CompanyDetailPage } from '../pages/renderCompanyDetailPage';
import { WorkspaceNavigation } from '../../../../app/navigation/WorkspaceNavigation.shared';

const mockRegime = jest.fn();
jest.mock('../../../../api/client', () => ({createApiClient:()=>({getOperationsRegime:(...args)=>mockRegime(...args)})}));
jest.mock('../../../apuracao-v2/hooks/useApuracaoV2',()=>({useApuracaoV2:()=>({})}));
jest.mock('../../../apuracao-v2/pages/renderApuracaoV2Tab',()=>({ApuracaoV2Tab:({competencia})=><p>Simples: {competencia}</p>}));
jest.mock('../../../apuracao-lp/components/ApuracaoLpTab',()=>({ApuracaoLpTab:({competencia})=><p>Presumido: {competencia}</p>}));
jest.mock('../components/renderCompanyDetailHeader',()=>({CompanySectionHeader:({competencia,onCompetenciaChange})=><label>Competência de teste<input value={competencia||''} onChange={e=>onCompetenciaChange(e.target.value)}/></label>}));

function Tela({id='a',search='?competencia=2026-10&origem=operacoes',globalPeriod='2026-11'}) {
 const [url,setUrl]=useState(search),[period,setPeriod]=useState(globalPeriod);
 return <WorkspaceNavigation.Provider value={{location:{pathname:`/companies/${id}/cadastro-fiscal`,search:url,hash:'#apuracao'},navigate:(path)=>{const next=new URL(path,'http://localhost');setUrl(next.search);}}}>
 <output aria-label="URL atual">{url}</output>
 <CompanyDetailPage company={{selectedCompany:{companyId:id,razao:'Sintética',legacyCompany:{regimeTributario:'LUCRO_PRESUMIDO'}},companyDetailTab:'cadastroFiscal',setCompanyDetailTab:jest.fn()}} circularPanel={{competencia:period,onCompetenciaChange:setPeriod}} feedback={{}}/>
 </WorkspaceNavigation.Provider>;
}
beforeEach(()=>{mockRegime.mockReset();mockRegime.mockImplementation(async(companyId,competencia)=>({ok:true,companyId,competencia,regime:'SIMPLES'}));});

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
 fireEvent.change(screen.getByLabelText('Competência de teste'),{target:{value:'2026-10'}});
 expect(await screen.findByText('Simples: 2026-10')).toBeVisible();
});

import { criarCompanyAutomationMock } from '../../../api/mock/companyAutomationMock';

test.each(['SIMPLES', 'LUCRO_PRESUMIDO', 'LUCRO_REAL'])('contrato de seleção documental independente em %s', async regimeTributario => {
  const api = criarCompanyAutomationMock([{ companyId: `doc-${regimeTributario}`, razao: 'Fixture', regimeTributario, myRole: 'ACCOUNTANT' }]);
  const id = `doc-${regimeTributario}`, before = await api.getCompanyAutomation(id);
  expect(before.coletaDocumentalAdn.enabled).toBe(false);
  const after = await api.saveCompanyAutomation(id, { expectedRevision: before.revision, requestId: `request-${regimeTributario}`, coletaDocumentalAdn: { enabled: true } });
  expect(after.coletaDocumentalAdn.enabled).toBe(true);
  expect(after.cicloSimples).toEqual(before.cicloSimples);
  expect(after.rotinas).toEqual(before.rotinas);
  expect(after.coletaDocumentalAdn.agenda).toEqual(before.coletaDocumentalAdn.agenda);
});

import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { CompanyAutomation, OrigemCursorAdn } from '../CompanyAutomation';
jest.mock('../OperationsManualInss',()=>({CompanyManualInss:()=>null}));
jest.mock('../CompanyGuideDelivery',()=>({CompanyGuideDelivery:()=>null}));
const data={companyId:'a',revision:'r1',agendaEventos:{schemaVersion:1,revision:'agenda-r1',version:0,executionMode:'LEGADO',relativeConsumerReady:false,overrides:{},effective:{},origins:{}},rotinas:[],coletaDocumentalAdn:{enabled:false,agenda:null},automationPolicy:{paused:false},globalAutomationPolicy:{paused:false}};
beforeEach(()=>Object.defineProperty(crypto,'randomUUID',{configurable:true,value:()=> 'coleta-request'}));
test('componente permite selecionar/desmarcar e salvar somente adesão documental',async()=>{
 const api={getCompanyAutomation:jest.fn(async()=>data),saveCompanyAutomation:jest.fn(async(_,input)=>({...data,revision:'r2',coletaDocumentalAdn:{...data.coletaDocumentalAdn,...input.coletaDocumentalAdn}}))};
 render(<CompanyAutomation api={api} companyId="a" canEdit/>);
 const checkbox=await screen.findByLabelText('Selecionar empresa para coleta documental ADN');fireEvent.click(checkbox);expect(checkbox).toBeChecked();fireEvent.click(checkbox);expect(checkbox).not.toBeChecked();expect(screen.getByRole('button',{name:'Conferir alterações'})).toBeDisabled();fireEvent.click(checkbox);
 fireEvent.click(screen.getByRole('button',{name:'Conferir alterações'}));expect(api.saveCompanyAutomation).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Salvar configuração'}));await screen.findByText(/Configuração salva/);
 expect(api.saveCompanyAutomation).toHaveBeenCalledWith('a',{expectedRevision:'r1',requestId:'coleta-request',coletaDocumentalAdn:{enabled:true}});
});
test('acesso de consulta bloqueia seleção',async()=>{render(<CompanyAutomation api={{getCompanyAutomation:async()=>data}} companyId="a" canEdit={false}/>);expect(await screen.findByLabelText('Selecionar empresa para coleta documental ADN')).toBeDisabled();});
const cursor={status:'ORIGEM_LEGADA_PENDENTE',revision:'cursor-r1',nsu:'25',cnpj:'53742042000164'};
test('adoção exige declaração explícita e referência, envia somente origem e revisão',async()=>{
 const onSaved=jest.fn(),api={saveCompanyAutomation:jest.fn(async()=>({companyId:'a',origemCursorAdn:{...cursor,status:'CONFIRMADO'}}))};
 render(<OrigemCursorAdn api={api} companyId="a" cursor={cursor} onSaved={onSaved}/>);
 const button=screen.getByRole('button',{name:'Registrar origem do cursor'});expect(button).toBeDisabled();
 fireEvent.change(screen.getByLabelText('Referência da comprovação da origem'),{target:{value:'Documento de origem conferido'}});
 expect(button).toBeDisabled();const confirm=screen.getByLabelText(/Confirmo que este NSU/);confirm.focus();expect(confirm).toHaveFocus();fireEvent.click(confirm);button.focus();expect(button).toHaveFocus();fireEvent.click(button);
 await waitFor(()=>expect(onSaved).toHaveBeenCalled());expect(api.saveCompanyAutomation).toHaveBeenCalledWith('a',{adocaoCursorAdn:{expectedRevision:'cursor-r1',requestId:'coleta-request',evidenceReference:'Documento de origem conferido',confirmedOrigin:true}});
});
test('conflito na origem não informa sucesso nem repete escrita',async()=>{
 const onSaved=jest.fn(),api={saveCompanyAutomation:jest.fn(async()=>{throw Error('Cursor alterado; recarregue');})};
 render(<OrigemCursorAdn api={api} companyId="a" cursor={cursor} onSaved={onSaved}/>);
 fireEvent.change(screen.getByLabelText('Referência da comprovação da origem'),{target:{value:'Documento de origem conferido'}});fireEvent.click(screen.getByLabelText(/Confirmo que este NSU/));fireEvent.click(screen.getByRole('button',{name:'Registrar origem do cursor'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Cursor alterado');expect(onSaved).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'Registrar origem do cursor'})).toBeDisabled();
});

test('recarregar após conflito descarta referência e confirmação e libera configuração',async()=>{
 const api={getCompanyAutomation:jest.fn()
   .mockResolvedValueOnce({...data,origemCursorAdn:cursor})
   .mockResolvedValueOnce({...data,origemCursorAdn:{...cursor,revision:'cursor-r2',nsu:'26'}}),
   saveCompanyAutomation:jest.fn(async()=>{throw Error('Cursor alterado; recarregue');})};
 render(<CompanyAutomation api={api} companyId="a" canEdit/>);
 fireEvent.change(await screen.findByLabelText('Referência da comprovação da origem'),{target:{value:'Documento de origem conferido'}});
 fireEvent.click(screen.getByLabelText(/Confirmo que este NSU/));
 fireEvent.click(screen.getByRole('button',{name:'Registrar origem do cursor'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Cursor alterado');
 const reload=screen.getByRole('button',{name:'Recarregar origem do cursor'});
 expect(reload).toBeEnabled();fireEvent.click(reload);
 await screen.findByText(/NSU 26/);
 expect(api.getCompanyAutomation).toHaveBeenCalledTimes(2);
 expect(screen.getByLabelText('Referência da comprovação da origem')).toHaveValue('');
 expect(screen.getByLabelText(/Confirmo que este NSU/)).not.toBeChecked();
 expect(screen.getByRole('button',{name:'Registrar origem do cursor'})).toBeDisabled();
 expect(screen.getByLabelText('Selecionar empresa para coleta documental ADN')).toBeEnabled();
 expect(api.saveCompanyAutomation).toHaveBeenCalledTimes(1);
});

const successNotice='Origem do cursor confirmada. Nenhuma coleta ou agenda foi iniciada.';
function adoptionFixture() {
 let resolve;
 const response=new Promise(done=>{resolve=done;});
 const before={...data,coletaDocumentalAdn:{enabled:false,agenda:{enabled:false,hour:7}},origemCursorAdn:cursor};
 const result={...before,revision:'r2',origemCursorAdn:{...cursor,revision:'cursor-r2',status:'CONFIRMADO'}};
 const api={getCompanyAutomation:jest.fn(async id=>({...before,companyId:id})),saveCompanyAutomation:jest.fn(()=>response)};
 return {api,before,result,resolve};
}
async function submitOriginByKeyboardFocus() {
 fireEvent.change(await screen.findByLabelText('Referência da comprovação da origem'),{target:{value:'Documento de origem conferido'}});
 const confirmation=screen.getByLabelText(/Confirmo que este NSU/);confirmation.focus();fireEvent.click(confirmation);
 const submit=screen.getByRole('button',{name:'Registrar origem do cursor'});submit.focus();expect(submit).toHaveFocus();
 // Native keyboard activation dispatches click; retain the real focused trigger.
 fireEvent.click(submit);return submit;
}
test('adoção integrada anuncia sucesso e foca confirmação após montar nova revisão',async()=>{
 const f=adoptionFixture();render(<CompanyAutomation api={f.api} companyId="a" canEdit/>);
 const trigger=await submitOriginByKeyboardFocus();await act(async()=>f.resolve(f.result));
 const notice=await screen.findByText(successNotice);expect(notice).toHaveAttribute('role','status');expect(notice).toHaveAttribute('tabindex','-1');
 await waitFor(()=>expect(notice).toHaveFocus());expect(trigger).not.toBeInTheDocument();
 expect(screen.queryByLabelText('Referência da comprovação da origem')).not.toBeInTheDocument();
 expect(screen.getByLabelText('Selecionar empresa para coleta documental ADN')).not.toBeChecked();expect(screen.getByText(/Agenda documental desligada/)).toBeVisible();
 expect(f.api.saveCompanyAutomation).toHaveBeenCalledTimes(1);expect(f.api.saveCompanyAutomation.mock.calls[0][1]).toEqual({adocaoCursorAdn:{expectedRevision:'cursor-r1',requestId:'coleta-request',evidenceReference:'Documento de origem conferido',confirmedOrigin:true}});
 expect(f.result.coletaDocumentalAdn).toEqual(f.before.coletaDocumentalAdn);
});
test.each(['snapshot','revisao'])('adoção integrada não anuncia sucesso com %s inválido',async kind=>{
 const f=adoptionFixture();render(<CompanyAutomation api={f.api} companyId="a" canEdit/>);await submitOriginByKeyboardFocus();
 const invalid=kind==='snapshot'?{...f.result,rotinas:null}:{...f.result,origemCursorAdn:{...f.result.origemCursorAdn,revision:cursor.revision}};
 await act(async()=>f.resolve(invalid));expect(await screen.findByRole('alert')).toBeVisible();expect(screen.queryByText(successNotice)).not.toBeInTheDocument();expect(f.api.saveCompanyAutomation).toHaveBeenCalledTimes(1);
});
test('sucesso não rouba foco movido durante a gravação',async()=>{
 const f=adoptionFixture();render(<><button>Outro controle</button><CompanyAutomation api={f.api} companyId="a" canEdit/></>);await submitOriginByKeyboardFocus();
 const other=screen.getByRole('button',{name:'Outro controle'});other.focus();await act(async()=>f.resolve(f.result));
 expect(await screen.findByText(successNotice)).toHaveAttribute('role','status');expect(other).toHaveFocus();
});
test('resposta da empresa anterior não anuncia sucesso nem desloca foco na nova empresa',async()=>{
 const f=adoptionFixture();const view=render(<><button>Outro controle</button><CompanyAutomation api={f.api} companyId="a" canEdit/></>);await submitOriginByKeyboardFocus();
 view.rerender(<><button>Outro controle</button><CompanyAutomation api={f.api} companyId="b" canEdit/></>);
 await waitFor(()=>expect(f.api.getCompanyAutomation).toHaveBeenLastCalledWith('b'));await screen.findByLabelText('Referência da comprovação da origem');
 const other=screen.getByRole('button',{name:'Outro controle'});other.focus();await act(async()=>f.resolve(f.result));
 expect(screen.queryByText(successNotice)).not.toBeInTheDocument();expect(other).toHaveFocus();expect(screen.getByLabelText('Referência da comprovação da origem')).toHaveValue('');expect(f.api.saveCompanyAutomation).toHaveBeenCalledTimes(1);
});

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

import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

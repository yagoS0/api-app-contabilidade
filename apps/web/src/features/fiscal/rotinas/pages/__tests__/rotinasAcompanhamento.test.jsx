import {render,screen,fireEvent,waitFor,within,act} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {RotinasPage} from '../renderRotinasPage';
const failure={routine:'das',enabled:true,alive:true,lastRun:{status:'FAILED',scheduledAt:'2026-10-14T10:00:00Z',finishedAt:'2026-10-14T10:01:00Z',error:'Autorização recusada',result:{failed:1}}};
function api(){return{getPausaCicloFiscal:jest.fn(async()=>({ok:true,policy:{paused:false,version:1,reason:'Conferido',actor:{id:'usuario-teste'},changedAt:'2026-09-01T10:00:00Z',resumedAt:null}})),getRotinas:jest.fn(async()=>({rotinas:[{key:'das',label:'DAS'}],agenda:{das:{enabled:true,day:15,hour:7}},empresas:[],executions:[failure]})),saveRotinas:jest.fn(async()=>({}))};}
const page=(client,props={})=><MemoryRouter><RotinasPage api={client} {...props}/></MemoryRouter>;
it('troca aba preserva edição não salva e limpar é só memória da tela',async()=>{
 const client=api(),view=render(page(client));await screen.findByText('Consultar falha');fireEvent.click(screen.getByRole('tab',{name:'Configuração'}));fireEvent.change(screen.getByLabelText('Dia de DAS'),{target:{value:'22'}});fireEvent.click(screen.getByRole('tab',{name:'Acompanhamento'}));fireEvent.click(screen.getByRole('button',{name:'Limpar avisos'}));expect(screen.getByText('Falha já vista')).toBeVisible();fireEvent.click(screen.getByRole('button',{name:'Ver resultado de DAS'}));expect(screen.getByRole('dialog')).toHaveTextContent('Autorização recusada');fireEvent.keyDown(document,{key:'Escape'});fireEvent.click(screen.getByRole('tab',{name:'Configuração'}));expect(screen.getByLabelText('Dia de DAS')).toHaveValue('22');expect(client.saveRotinas).not.toHaveBeenCalled();view.unmount();render(page(client));expect(await screen.findByText('Consultar falha')).toBeVisible();
});
it('nova execução reaparece e execução corrente/incerta não é limpável',async()=>{
 const client=api(),view=render(page(client,{workerStatus:{routines:[failure]}}));await screen.findByText('Consultar falha');fireEvent.click(screen.getByRole('button',{name:'Limpar avisos'}));expect(screen.getByText('Falha já vista')).toBeVisible();view.rerender(page(client,{workerStatus:{routines:[{...failure,lastRun:{...failure.lastRun,finishedAt:'2026-10-15T10:01:00Z'}}]}}));expect(screen.getByText('Consultar falha')).toBeVisible();for(const patch of[{status:'RUNNING',finishedAt:null},{error:'SCHEDULE_LEASE_LOST'}]){view.rerender(page(client,{workerStatus:{routines:[{...failure,lastRun:{...failure.lastRun,...patch}}]}}));expect(screen.getByRole('button',{name:'Limpar avisos'})).toBeDisabled();}
});
it('confirma custo antes de chamada única e mantém modal bloqueado durante execução',async()=>{
 const client=api();let resolve;const run=jest.fn(()=>new Promise(r=>{resolve=r;}));render(page(client,{onRunPaymentConfirmation:run}));await waitFor(()=>expect(screen.getByRole('button',{name:'Executar agora'})).toBeEnabled());fireEvent.click(screen.getByRole('button',{name:'Executar agora'}));let dialog=screen.getByRole('dialog',{name:'Executar agora'});expect(dialog).toHaveTextContent('podem gerar custos');expect(run).not.toHaveBeenCalled();fireEvent.click(within(dialog).getByRole('button',{name:'Consultar pagamentos'}));fireEvent.keyDown(document,{key:'Escape'});expect(dialog).toBeInTheDocument();expect(within(dialog).getByRole('button',{name:'Cancelar'})).toBeDisabled();expect(run).toHaveBeenCalledTimes(1);await act(async()=>resolve({ok:true,result:{skipped:true,reason:'lock_active'}}));expect(screen.getByRole('dialog',{name:'Resultado — Consulta de pagamentos'})).toHaveTextContent('Nenhuma nova execução foi iniciada');expect(screen.queryByText('Concluída')).not.toBeInTheDocument();
});
it('recusa mantém confirmação aberta e não anuncia sucesso',async()=>{
 const run=jest.fn(async()=>{throw Error('forbidden');});render(page(api(),{onRunPaymentConfirmation:run}));await waitFor(()=>expect(screen.getByRole('button',{name:'Executar agora'})).toBeEnabled());fireEvent.click(screen.getByRole('button',{name:'Executar agora'}));fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Consultar pagamentos'}));expect(await screen.findByRole('alert')).toHaveTextContent('Seu acesso');expect(screen.getByRole('dialog',{name:'Executar agora'})).toBeVisible();expect(run).toHaveBeenCalledTimes(1);
});
it('retorno de captura preserva falhas parciais e execução ignorada sem sucesso global',async()=>{
 const run=jest.fn(async()=>({ok:true,pgdasd:{failed:1,results:[{razao:'Empresa teste',error:'Certificado recusado'}]},dctfweb:{skipped:true,reason:'lock_active'}}));render(page(api(),{onRunCron:run}));await waitFor(()=>expect(screen.getByRole('button',{name:'Executar agora'})).toBeEnabled());fireEvent.click(screen.getByRole('button',{name:'Executar agora'}));fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Capturar guias e extratos'}));const dialog=await screen.findByRole('dialog',{name:'Resultado — Captura de guias e extratos'});expect(within(dialog).getByRole('heading',{name:'DAS e extratos'})).toBeVisible();expect(within(dialog).getByRole('heading',{name:'INSS'})).toBeVisible();expect(dialog).toHaveTextContent('Certificado recusado');expect(dialog).toHaveTextContent('Nenhuma nova execução foi iniciada');expect(within(dialog).queryByText('Concluída')).not.toBeInTheDocument();expect(run).toHaveBeenCalledTimes(1);
});

import { ResultadoRotinaModal } from "../ResultadoRotinaModal";

test("Rotinas apresenta lote de pagamentos parcial e motivo seguro quando a execução técnica terminou", () => {
  const result = { total: 2, paid: 0, errors: 0, divergentes: 2, partial: true, truncado: true,
    results: [{ status: "DIVERGENTE", motivo: "PRINCIPAL_DIVERGENTE", competencia: "2026-08" },
      { status: "DIVERGENTE", motivo: "COMPOSICAO_DIVERGENTE", competencia: "2026-09" }] };
  render(<ResultadoRotinaModal row={{ routine: "pagamento", lastRun: { status: "SUCCEEDED", result } }} titulo="Pagamentos" />);
  expect(screen.queryByText("Concluída")).not.toBeInTheDocument();
  expect(screen.getByText(/Resultado parcial/i)).toBeVisible();
  expect(screen.getByText(/limite de consultas/i)).toBeVisible();
  expect(screen.getByText(/Confira a composição do pagamento/i)).toBeVisible();
  expect(screen.queryByText(/empresa\(s\) com divergência fiscal/i)).not.toBeInTheDocument();
});

test("Rotinas distingue a consulta anterior de uma execução bem-sucedida", () => {
  const result={total:1, paid:0, errors:0, partial:true, pendentes:1, results:[{ok:false, skipped:"intervalo_minimo", consultadoEm:"2026-09-24T01:30:00Z", resultadoAnterior:"DIVERGENTE", motivo:"PRINCIPAL_DIVERGENTE", proximaConsultaEm:"2026-09-25T01:30:00Z",status:"intervalo_minimo"}]};
  render(<ResultadoRotinaModal row={{routine:"pagamento",lastRun:{status:"SUCCEEDED",result}}} titulo="Pagamentos" />);
  expect(screen.getByText(/23\/09\/2026.*divergente/i)).toBeVisible();
  expect(screen.getByText(/23\/09\/2026.*divergente/i)).toHaveTextContent(/Confira o valor principal/);
  expect(screen.queryByText("Concluída")).not.toBeInTheDocument();
});

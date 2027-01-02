import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SerproFuncoesPage } from '../renderSerproFuncoesPage';
import { NotasCapturaContent } from '../../../../notas/captura/pages/renderNotasCapturaPage';

test('seleção precede execução e montar Consultas não dispara operação fiscal', () => {
  const onRunOp = jest.fn();
  render(<MemoryRouter><SerproFuncoesPage settingsStatus="ready" settings={{enabled:true,certificate:{hasCertificate:true}}} companies={[{companyId:'c',razao:'Empresa'}]} onRunOp={onRunOp}/></MemoryRouter>);
  const executar = screen.getByRole('button',{name:'Rodar'});
  expect(executar).toBeDisabled();
  const empresa = screen.getByRole('checkbox',{name:'Selecionar Empresa'});
  expect(empresa.compareDocumentPosition(executar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(empresa); fireEvent.click(screen.getByRole('checkbox',{name:'Testar procuração'}));
  expect(executar).toBeEnabled();
  expect(onRunOp).not.toHaveBeenCalled();
});

test('falha do histórico tem recuperação que somente relê registros, sem nova captura', async () => {
  const api={listNotasCapturas:jest.fn().mockRejectedValueOnce(Error('Acesso indisponível.')).mockResolvedValue({jobs:[]}),createNotasCaptura:jest.fn()};
  render(<NotasCapturaContent api={api} companies={[]}/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Acesso indisponível.');
  fireEvent.click(screen.getByRole('button',{name:'Reler histórico'}));
  await waitFor(()=>expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(api.listNotasCapturas).toHaveBeenCalledTimes(2);
  expect(api.createNotasCaptura).not.toHaveBeenCalled();
});

test('filtro limita seleção e marcador muda após regularização', async () => {
 const checkedAt=new Date().toISOString();
 const companies=[{companyId:'a',razao:'Regularizar',serproStatus:{procurationStatus:'AUSENTE',checkedAt,vinculoConfirmado:true}},{companyId:'b',razao:'Autorizada',serproStatus:{procurationStatus:'ATIVA',checkedAt,validUntil:'2099-12-31',vinculoConfirmado:true}}];
 const onRunOp=jest.fn(async()=>({ok:true,procuracao:{status:'ATIVA',checkedAt,validUntil:'2099-12-31'}}));
 render(<MemoryRouter><SerproFuncoesPage settingsStatus="ready" settings={{enabled:true,certificate:{hasCertificate:true}}} companies={companies} onRunOp={onRunOp}/></MemoryRouter>);
 fireEvent.change(screen.getByLabelText('Filtrar por procuração'),{target:{value:'regularizar'}});
 expect(screen.queryByRole('checkbox',{name:'Selecionar Autorizada'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('checkbox',{name:'Selecionar todas'}));fireEvent.click(screen.getByRole('checkbox',{name:'Testar procuração'}));fireEvent.click(screen.getByRole('button',{name:'Rodar'}));
 await waitFor(()=>expect(onRunOp).toHaveBeenCalledWith('procuracao','a',null));
 await waitFor(()=>expect(screen.queryByRole('checkbox',{name:'Selecionar Regularizar'})).not.toBeInTheDocument());
 fireEvent.change(screen.getByLabelText('Filtrar por procuração'),{target:{value:'ativa'}});
 expect(screen.getAllByText('Procuração ativa até 31/12/2099')).toHaveLength(2);expect(screen.getByRole('button',{name:'Rodar'})).toBeDisabled();
});

test('De/Até conserva cada competência de pagamento mesmo após divergência e erro', async () => {
  const onRunOp = jest.fn().mockResolvedValueOnce({ok:false,message:'Valor divergente'})
    .mockResolvedValueOnce({ok:false,message:'Falha na consulta'}).mockResolvedValueOnce({ok:true,message:'Pagamento confirmado'});
  render(<MemoryRouter><SerproFuncoesPage settingsStatus="ready" settings={{enabled:true,certificate:{hasCertificate:true}}} companies={[{companyId:'c',razao:'Empresa'}]} onRunOp={onRunOp}/></MemoryRouter>);
  fireEvent.click(screen.getByRole('checkbox',{name:'Selecionar Empresa'}));
  fireEvent.click(screen.getByRole('checkbox',{name:'Confirmar pagamento'}));
  fireEvent.change(screen.getByLabelText('De'),{target:{value:'2026-01'}});
  fireEvent.change(screen.getByLabelText('Até'),{target:{value:'2026-03'}});
  fireEvent.click(screen.getByRole('button',{name:'Rodar'}));
  await waitFor(()=>expect(onRunOp).toHaveBeenCalledTimes(3));
  expect(document.body).toHaveTextContent(/2026-01.*Valor divergente.*2026-02.*Falha na consulta.*2026-03.*Pagamento confirmado/);
});

import { resultadoExtrato as extratoComPendencia, resultadoPagamento as resumoRestricao } from "../../lib/consultaResultado";
test.each([["DIVERGENTE","divergente"],["INCONCLUSIVO","inconclusiva"],["NAO_LOCALIZADO","não localizado"]])("lote preserva data e resultado %s", (resultadoAnterior, texto)=>{
  const r=resumoRestricao({ok:true,result:{total:1,paid:0,errors:0,pendentes:1,partial:true,results:[{ok:false, skipped:"intervalo_minimo", consultadoEm:"2026-09-24T01:30:00Z", numeroParcela:7, resultadoAnterior, motivo:"PRINCIPAL_DIVERGENTE", proximaConsultaEm:"2026-09-25T01:30:00Z",status:"intervalo_minimo"}]}});
  expect(r.ok).toBe(false);
  expect(r.message.toLowerCase()).toContain(texto);
  expect(r.message).toContain("23/09/2026");
  expect(r.message).toContain("Parcela 7");
  expect(r.message).not.toContain("PRINCIPAL_DIVERGENTE");
});

test("extrato e contabilização válidos não ocultam pagamento de DAS inconclusivo",()=>{
  const r=extratoComPendencia({ok:true,result:{circular:{serproSyncStatus:"SUCCESS"}, accounting:{ok:true,generatedEntries:[{action:"created"}]},guideFetchError:{code:"DAS_PAGAMENTO_INDISPONIVEL",message:"interno"}}});
  expect(r.ok).toBe(false);
  expect(r.message).toMatch(/Extrato obtido.*criados.*pagamento do DAS/i);
  expect(r.message).not.toContain("interno");
});

test("lote preserva recusas do extrato por competência após outro erro", async () => {
  const onRunOp = jest.fn().mockResolvedValueOnce({ok:false,message:"Sem autorização"})
    .mockResolvedValueOnce({ok:false,message:"Guia alterada"});
  render(<MemoryRouter><SerproFuncoesPage settingsStatus="ready" settings={{enabled:true,certificate:{hasCertificate:true}}} companies={[{companyId:"c",razao:"Empresa"}]} onRunOp={onRunOp}/></MemoryRouter>);
  fireEvent.click(screen.getByRole("checkbox",{name:"Selecionar Empresa"}));
  fireEvent.click(screen.getByRole("checkbox",{name:/Extrato do Simples/}));
  fireEvent.change(screen.getByLabelText("De"),{target:{value:"2026-01"}});
  fireEvent.change(screen.getByLabelText("Até"),{target:{value:"2026-02"}});
  fireEvent.click(screen.getByRole("button",{name:"Rodar"}));
  await screen.findByText(/1 com pendências/);
  expect(document.body).toHaveTextContent(/2026-01.*Sem autorização.*2026-02.*Guia alterada/);
});

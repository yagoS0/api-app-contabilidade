import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Modal } from '../../../components/ui/Modal';
import { CalculationEvidence, OperationsCalculationDetails, OperationsTransmissionValues, OperationsTransmissionTable } from '../OperationsCalculationDetails';
const apiFor = () => ({getApuracaoSnapshot:jest.fn(async(id,competencia)=>({ok:true,snapshot:{portalClientId:id,competencia,estado:'transmitida',idempotencyKey:'calculo-1',dasRetornadoSerpro:74,transmitidoEm:'2026-10-20T12:00:00Z',numeroDeclaracao:'123',receitaInterna:1200,receitaExterna:0,dasSimuladoSerpro:72,atividadesEscolhidas:[{idAtividade:'a',anexoImplicito:'III',valorInterno:1200,valorExterno:0}]}})),getAuditoriaNotas:jest.fn(async()=>({auditoria:{competencia:'2026-10',totalAchados:1,foraDaConferencia:{total:2},perguntas:[{id:'x',titulo:'Divergência de nota',situacao:'NAO_CONFERIVEL',achados:[{}],naoAvaliadas:[],motivo:'Dados insuficientes'}]}})),getPgdasHistorico:jest.fn(async()=>({ok:true,competencia:'2026-10',versoes:[{numeroDeclaracao:'123',atual:true,dasTotal:73,origem:'CONSULTA_PGDAS'}]})),saveCompanyOperation:jest.fn(),executeCompanyOperation:jest.fn()});

const transmissionRows = ['a', 'b'].map(id => ({ company: { companyId: id, razao: `Empresa ${id}` } }));
const transmissionResponse = (companyId, competencia) => ({ ok: true, companyId, competencia, items: [{ companyId, competencia, releaseId: 'r', versionId: 'a'.repeat(64), calculoId: 'calc-historico', proofHash: 'b'.repeat(64), numeroDeclaracao: '123', receitaBruta: 1200, dasTotal: 72, documentos: { extrato: true, recibo: true } }], limitado: false });
test('linked transmission table uses dedicated historical DTO and navigation does not rectify', async () => {
 const api = { ...apiFor(), getOperationsTransmissionDocuments: jest.fn(async (id, period) => transmissionResponse(id, period)), downloadOperationsTransmissionDocuments: jest.fn() };
 render(<OperationsTransmissionTable api={api} rows={transmissionRows} visibleRows={transmissionRows} competencia="2026-10" />);
 await waitFor(() => expect(screen.getByRole('checkbox',{name:'Selecionar extrato de Empresa a'})).toBeEnabled());
 expect(screen.getAllByText(/1.200,00/)).toHaveLength(2);
 for (const link of screen.getAllByRole('link', { name: 'Retificar' })) expect(link.getAttribute('href')).toContain('competencia=2026-10');
 for (const id of ['a','b']) {
   fireEvent.click(screen.getByRole('button',{name:`Detalhes da transmissão de Empresa ${id}`}));
   expect(within(screen.getByRole('region',{name:'Detalhes da transmissão'})).getByText('123')).toBeInTheDocument();
   expect(screen.getByText('calc-historico')).toBeInTheDocument();
   fireEvent.click(screen.getByRole('button',{name:'Voltar'}));
 }
 expect(api.getApuracaoSnapshot).not.toHaveBeenCalled(); expect(api.executeCompanyOperation).not.toHaveBeenCalled();
 expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();
});
test('ZIP freezes exact selection including hidden company and requires explicit preview confirmation', async () => {
 const api = { getOperationsTransmissionDocuments: jest.fn(async (id, period) => transmissionResponse(id, period)), downloadOperationsTransmissionDocuments: jest.fn(async () => { throw Error('Arquivo indisponível'); }) };
 const view = render(<OperationsTransmissionTable api={api} rows={transmissionRows} visibleRows={transmissionRows} competencia="2026-10" />);
 await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Selecionar extrato de Empresa a' })).toBeEnabled());
 fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar extrato de Empresa a' }));
 view.rerender(<OperationsTransmissionTable api={api} rows={transmissionRows} visibleRows={[transmissionRows[1]]} competencia="2026-10" />);
 expect(screen.getByText(/1 selecionadas · 1 fora/)).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button', { name: 'Baixar extratos selecionados (1)' }));
 expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button', { name: 'Confirmar download' }));
 await screen.findByText(/Download não confirmado/);
 expect(api.downloadOperationsTransmissionDocuments).toHaveBeenCalledWith([{ companyId: 'a', competencia: '2026-10', releaseId: 'r', versionId: 'a'.repeat(64), tipo: 'extrato' }], true);
});
test('linked table rejects mismatched response and discards old period', async () => {
 let finish;
 const api = { getOperationsTransmissionDocuments: jest.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ ...transmissionResponse('a', '2026-10'), competencia: '2026-09' }) };
 const view = render(<OperationsTransmissionTable api={api} rows={[transmissionRows[0]]} visibleRows={[transmissionRows[0]]} competencia="2026-10" />);
 view.rerender(<OperationsTransmissionTable api={api} rows={[transmissionRows[1]]} visibleRows={[transmissionRows[1]]} competencia="2026-09" />);
 await screen.findByText('Identidade ou revisão documental incompatível.');
 await act(async () => finish(transmissionResponse('a', '2026-10')));
 expect(screen.queryByText(/1.200,00/)).not.toBeInTheDocument(); expect(screen.getByRole('checkbox', { name: 'Selecionar extrato de Empresa b' })).toBeDisabled();
});
test('mostra faturamento/anexo congelados, auditoria e extratos independentes da revisão sem mutação',async()=>{
 const api=apiFor();render(<OperationsCalculationDetails api={api} companyId="a" competencia="2026-10"/>);await screen.findByText('III');expect(screen.getAllByText(/1.200,00/).length).toBeGreaterThan(0);expect(screen.getByText(/72,00/)).toBeInTheDocument();expect(screen.getByText(/73,00/)).toBeInTheDocument();expect(screen.getByText('Dados insuficientes')).toBeInTheDocument();expect(api.saveCompanyOperation).not.toHaveBeenCalled();expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});
test('outra declaração permanece no histórico sem correspondência e auditoria ausente não aprova',async()=>{
 const api=apiFor();api.getPgdasHistorico.mockResolvedValue({competencia:'2026-10',versoes:[{numeroDeclaracao:'999',dasTotal:73,atual:true}]});api.getAuditoriaNotas.mockResolvedValue({auditoria:null});render(<OperationsCalculationDetails api={api} companyId="a" competencia="2026-10"/>);await screen.findByText(/ausência não significa aprovação/);expect(screen.getByText(/Extrato sem vínculo/)).toBeInTheDocument();expect(screen.getByText(/73,00/)).toBeInTheDocument();expect(screen.getByText('Correspondência do extrato com esta revisão').nextElementSibling).toHaveTextContent('A verificar');expect(screen.getByText(/ausência não significa aprovação/)).toBeInTheDocument();
});

test.each([
 ['reaberta mantendo número', { estado: 'aberta', idempotencyKey: 'reaberta:nova' }, {}],
 ['recalculada mantendo número', { estado: 'calculada', idempotencyKey: 'novo-calculo' }, {}],
 ['transmissão incerta', { estado: 'erro_transmissao' }, {}],
 ['divergência informada', {}, { declaracaoDiferenteDaInterna: true }],
 ['duas versões atuais', {}, { versoes: [{ id: '1', numeroDeclaracao: '123', atual: true, dasTotal: 73 }, { id: '2', numeroDeclaracao: '123', atual: true, dasTotal: 75 }] }],
 ['única versão histórica', {}, { versoes: [{ numeroDeclaracao: '123', atual: false, dasTotal: 73 }] }],
 ['legado sem vínculo', {}, { versoes: [{ numeroDeclaracao: '123', atual: true, legado: true, dasTotal: 73 }] }],
 ['transmitida com datas e identidade, sem revisão no DTO', { transmitidoEm: '2026-10-20T12:00:00Z' }, { atualId: '1', estadoInterno: 'transmitida', numeroDeclaracaoInterna: '123', versoes: [{ id: '1', numeroDeclaracao: '123', atual: true, legado: false, consultadaEm: '2026-10-20T12:01:00Z', dasTotal: 73, origem: 'CONSULTA_PGDAS' }] }],
])('%s não transforma extrato salvo em evidência da revisão', async (_, snapshotOverride, historyOverride) => {
 const api = apiFor();
 const original = await api.getApuracaoSnapshot('a', '2026-10');
 api.getApuracaoSnapshot.mockResolvedValue({ snapshot: { ...original.snapshot, ...snapshotOverride } });
 const originalHistory = await api.getPgdasHistorico();
 api.getPgdasHistorico.mockResolvedValue({ ...originalHistory, ...historyOverride });
 render(<OperationsCalculationDetails api={api} companyId="a" competencia="2026-10" />);
 await screen.findByText('Correspondência do extrato com esta revisão');
 expect(screen.getByText('Correspondência do extrato com esta revisão').nextElementSibling).toHaveTextContent('A verificar');
 expect(screen.getByText('Cálculo simulado salvo').nextElementSibling).toHaveTextContent('72,00');
 expect(screen.getByText('Retorno salvo da transmissão SERPRO').nextElementSibling).toHaveTextContent('74,00');
 expect(screen.getByRole('region', { name: 'Extratos salvos, sem conciliação de revisão' })).toHaveTextContent('73,00');
 expect(screen.queryByText('Imposto recebido do extrato correspondente')).not.toBeInTheDocument();
 expect(api.saveCompanyOperation).not.toHaveBeenCalled(); expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});
test('troca de competência descarta leitura antiga',async()=>{
 const api=apiFor();let finish;api.getApuracaoSnapshot.mockImplementationOnce(()=>new Promise(r=>{finish=r;})).mockResolvedValue({snapshot:null});const view=render(<OperationsCalculationDetails api={api} companyId="a" competencia="2026-10"/>);view.rerender(<OperationsCalculationDetails api={api} companyId="b" competencia="2026-09"/>);await screen.findByText(/Atividades\/anexo não disponíveis/);await act(async()=>finish({snapshot:{competencia:'2026-10',portalClientId:'a',receitaInterna:987654}}));expect(screen.queryByText(/987.654/)).not.toBeInTheDocument();
});

const summaryApi = () => {
 const api = apiFor();
 api.getPgdasHistorico.mockResolvedValue({ competencia:'2026-10', atualId:'v2', numeroDeclaracaoInterna:'123', versoes:[
  {id:'v2',numeroDeclaracao:'123',atual:true,dasTotal:73},
  {id:'v1',numeroDeclaracao:'122',atual:false,dasTotal:71},
 ] });
 return api;
};
const summary = (api, companyId='a', competencia='2026-10') => <table><tbody><tr><OperationsTransmissionValues api={api} companyId={companyId} competencia={competencia}/></tr></tbody></table>;
test('resumo da transmissão conserva simulação e todas as versões identificadas, sem copiar retorno',async()=>{
 const api=summaryApi();render(summary(api));await screen.findByText(/72,00/);
 expect(screen.getByText(/73,00/)).toBeInTheDocument();expect(screen.getByText(/71,00/)).toBeInTheDocument();expect(screen.queryByText(/74,00/)).not.toBeInTheDocument();
 expect(screen.getByText(/Simulação · calculo-1/)).toBeInTheDocument();expect(screen.getByText(/Declaração 123 · versão v2/)).toHaveTextContent('Atual na circular');expect(screen.getByText(/Declaração 122 · versão v1/)).toHaveTextContent('Histórico');
 expect(screen.queryByRole('region')).not.toBeInTheDocument();expect(api.saveCompanyOperation).not.toHaveBeenCalled();expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});
test.each([
 ['múltiplos atuais',h=>({...h,versoes:h.versoes.map(v=>({...v,atual:true}))})],
 ['atualId inconsistente',h=>({...h,atualId:'inexistente'})],
 ['identidade interna divergente',h=>({...h,numeroDeclaracaoInterna:'999'})],
 ['identidade atual divergente',h=>({...h,versoes:[{...h.versoes[0],numeroDeclaracao:'999'}]})],
 ['competência divergente',h=>({...h,competencia:'2026-09'})],
 ['empresa divergente',h=>({...h,companyId:'outra'})],
 ['versão de outra empresa',h=>({...h,versoes:[{...h.versoes[0],companyId:'outra'}]})],
 ['versão de outra competência',h=>({...h,versoes:[{...h.versoes[0],competencia:'2026-09'}]})],
 ...['declaracaoDiferenteDaInterna','entregaSemTransmissaoInterna','mudancaDetectada'].map(flag=>[flag,h=>({...h,[flag]:true})]),
])('resumo fica a verificar: %s',async(_,change)=>{
 const api=summaryApi();api.getPgdasHistorico.mockResolvedValue(change(await api.getPgdasHistorico()));render(summary(api));
 expect(await screen.findAllByText('A verificar')).toHaveLength(2);expect(screen.queryByText(/7[1234],00/)).not.toBeInTheDocument();
});
test.each(['getApuracaoSnapshot','getAuditoriaNotas','getPgdasHistorico'])('falha de %s não apresenta valores como conferidos',async method=>{
 const api=summaryApi();api[method].mockRejectedValue(Error('offline'));render(summary(api));expect(await screen.findAllByText('A verificar')).toHaveLength(2);
});
test('extrato sem identidade ou valor não recebe número inventado',async()=>{
 const api=summaryApi();api.getPgdasHistorico.mockResolvedValue({competencia:'2026-10',versoes:[{atual:false,dasTotal:null}]});render(summary(api));
 await screen.findByText(/72,00/);expect(screen.getByText('A verificar')).toBeInTheDocument();expect(screen.getByText(/Declaração a verificar/)).toHaveTextContent('versão a verificar');expect(screen.queryByText(/74,00/)).not.toBeInTheDocument();
});
test('valor zero salvo é válido e permanece distinto do retorno',async()=>{
 const api=summaryApi();api.getPgdasHistorico.mockResolvedValue({competencia:'2026-10',versoes:[{id:'v0',numeroDeclaracao:'120',atual:false,dasTotal:0}]});render(summary(api));expect(await screen.findByText(/^R\$\s*0,00$/)).toBeInTheDocument();expect(screen.queryByText(/74,00/)).not.toBeInTheDocument();
});
test('resumo descarta resposta antiga e não reutiliza valor na troca de empresa',async()=>{
 const api=summaryApi();let finish;api.getPgdasHistorico.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));const view=render(summary(api));view.rerender(summary(api,'b','2026-09'));
 await screen.findAllByText('A verificar');await act(async()=>finish({competencia:'2026-10',versoes:[{id:'old',numeroDeclaracao:'123',dasTotal:987654}]}));expect(screen.queryByText(/987.654/)).not.toBeInTheDocument();expect(screen.queryByText(/72,00/)).not.toBeInTheDocument();
});

test.each([undefined,null,{}])('resumo sem conexão disponível (%s) não derruba a página nem inventa valores',async api=>{
 render(summary(api));expect(screen.getByText('Lendo cálculo salvo…')).toBeInTheDocument();expect(screen.getByText('Lendo extrato salvo…')).toBeInTheDocument();expect(await screen.findAllByText('A verificar')).toHaveLength(2);expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
});

test('detalhe de transmissão mantém revisão, seleção, destino e foco sem ato fiscal',async()=>{
 const api={getOperationsTransmissionDocuments:jest.fn(async(id,period)=>transmissionResponse(id,period)),downloadOperationsTransmissionDocuments:jest.fn()};const changed=jest.fn();render(<OperationsTransmissionTable api={api} rows={transmissionRows} visibleRows={transmissionRows} competencia="2026-10" onDetailChange={changed}/>);
 await waitFor(()=>expect(screen.getByRole('checkbox',{name:'Selecionar extrato de Empresa a'})).toBeEnabled());fireEvent.click(screen.getByRole('checkbox',{name:'Selecionar extrato de Empresa a'}));const trigger=screen.getByRole('button',{name:'Detalhes da transmissão de Empresa a'});fireEvent.click(trigger);expect(screen.getByRole('heading',{name:'Empresa a · 2026-10'})).toHaveFocus();expect(screen.getByText('a'.repeat(64))).toBeInTheDocument();expect(screen.getByRole('link',{name:'Retificar'})).toHaveAttribute('href','/companies/a/cadastro-fiscal?competencia=2026-10');expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Voltar'}));await waitFor(()=>expect(trigger).toHaveFocus());expect(screen.getByRole('checkbox',{name:'Selecionar extrato de Empresa a'})).toBeChecked();fireEvent.click(screen.getByRole('button',{name:'Limites do download'}));expect(screen.getByText(/30 PDFs, 8 MiB por arquivo e 32 MiB por ZIP/)).toBeVisible();expect(changed).toHaveBeenLastCalledWith(false);
});

test('fontes ausentes, não consultadas e com erro permanecem distintas de evidência disponível', () => {
 render(<CalculationEvidence details={{ snapshot: { value: null }, auditoria: { error: 'Leitura indisponível nesta conexão' } }} />);
 const sources = document.querySelector('.operacoes-evidencias-fontes');
 expect(within(sources).getByText('Cálculo salvo').nextElementSibling).toHaveTextContent('Sem evidência salva disponível');
 expect(within(sources).getByText('Auditoria de notas').nextElementSibling).toHaveTextContent('Indisponível · erro de leitura');
 expect(within(sources).getByText('Histórico PGDAS').nextElementSibling).toHaveTextContent('Não consultado nesta conferência');
 expect(screen.getByRole('alert')).toHaveTextContent('Leitura indisponível nesta conexão');
 expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
 expect(screen.queryByText('Não aplicável')).not.toBeInTheDocument();
});

test('zero salvo não vira ausência e receita ausente não vira zero', async () => {
 const api = apiFor();
 const original = await api.getApuracaoSnapshot('a', '2026-10');
 api.getApuracaoSnapshot.mockResolvedValue({ snapshot: { ...original.snapshot, receitaInterna: null, receitaExterna: 0, dasSimuladoSerpro: 0 } });
 render(<OperationsCalculationDetails api={api} companyId="a" competencia="2026-10" />);
 await screen.findByText('Faturamento interno salvo');
 expect(screen.getByText('Faturamento interno salvo').nextElementSibling).toHaveTextContent('Não disponível');
 expect(screen.getByText('Faturamento externo salvo').nextElementSibling).toHaveTextContent(/R\$\s*0,00/);
 expect(screen.getByText('Cálculo simulado salvo').nextElementSibling).toHaveTextContent(/R\$\s*0,00/);
 expect(screen.getByText(/Valor zero salvo não significa dispensa/)).toBeInTheDocument();
 expect(screen.getAllByText('Disponível para conferência')).toHaveLength(3);
 expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});

test.each([
 ['SEM_NOTAS', 'Sem notas no conjunto desta verificação; não comprova ausência de movimento.'],
 ['EMPRESA_SEM_CODIGOS_CADASTRADOS', 'Empresa sem códigos de serviço cadastrados para esta verificação.'],
 ['NENHUMA_NOTA_AVALIAVEL', 'Nenhuma nota possui os dados necessários para esta verificação.'],
 ['MOTIVO_FUTURO', 'MOTIVO_FUTURO'],
])('auditoria não conferível preserva motivo %s e não transforma zero achados em aprovação', (motivo, label) => {
 render(<CalculationEvidence details={{ auditoria: { value: { totalAchados: 0, perguntas: [{ id: 'a', titulo: 'Atividade', situacao: 'NAO_CONFERIVEL', achados: [], naoAvaliadas: [], motivo }] } } }} />);
 const region = screen.getByRole('region', { name: 'Auditoria da competência' });
 expect(within(region).getByText('Sem evidência suficiente para conferir')).toBeInTheDocument();
 expect(within(region).getByText('Ausência de achados não comprova aprovação.')).toBeInTheDocument();
 expect(within(region).getByText(label)).toBeInTheDocument();
 expect(within(region).queryByText('Verificação realizada')).not.toBeInTheDocument();
});

test('verificação realizada com zero achados conserva o resultado sem aprovação humana inventada', () => {
 render(<CalculationEvidence details={{ auditoria: { value: { totalAchados: 0, perguntas: [{ id: 'a', titulo: 'Atividade', situacao: 'CONFERIDA', achados: [], naoAvaliadas: [] }] } } }} />);
 const region = screen.getByRole('region', { name: 'Auditoria da competência' });
 expect(within(region).getByText('Verificação realizada')).toBeInTheDocument();
 expect(within(region).getByText('0 achados / 0 notas não avaliadas')).toBeInTheDocument();
 expect(within(region).queryByText('Sem evidência suficiente para conferir')).not.toBeInTheDocument();
});

test('histórico limitado é parcial no resumo e tabelas vazias não recebem foco', () => {
 render(<CalculationEvidence details={{ snapshot: { value: null }, history: { value: { versoes: [], limitado: true } } }} />);
 expect(screen.getByText('Disponível parcialmente · histórico limitado')).toBeInTheDocument();
 expect(screen.getByText('Nenhum extrato salvo disponível.')).toBeInTheDocument();
 expect(screen.queryByRole('region', { name: 'Extratos salvos, sem conciliação de revisão' })).not.toBeInTheDocument();
 expect(screen.queryByRole('region', { name: 'Atividades do cálculo salvo' })).not.toBeInTheDocument();
 expect(screen.getByRole('heading', { name: 'Fontes da conferência' })).toHaveAttribute('data-modal-autofocus');
});

test('modal de conferência inicia no resumo das fontes, antes de tabelas e erros parciais', () => {
 render(<Modal titulo="Conferir empresa" aoFechar={() => {}}><CalculationEvidence details={{ snapshot: { value: null }, auditoria: { error: 'Fonte temporariamente indisponível' }, history: { value: { versoes: [], limitado: true } } }} /></Modal>);
 expect(screen.getByRole('heading', { name: 'Fontes da conferência' })).toHaveFocus();
 expect(screen.getByRole('alert')).toHaveTextContent('Fonte temporariamente indisponível');
});

test.each([
 ['conteúdo', { snapshot: { value: { receitaInterna: 1200 } }, history: { value: { versoes: [] } } }],
 ['erro', { snapshot: { error: 'Fonte temporariamente indisponível' } }],
])('carregamento preserva o mesmo título e foco ao receber %s', (_, details) => {
 const modal = value => <Modal titulo="Conferir empresa" aoFechar={() => {}}><CalculationEvidence details={value} /></Modal>;
 const view = render(modal(null));
 const loading = screen.getByRole('status');
 expect(loading.tagName).toBe('H3');
 expect(loading).toHaveFocus();
 view.rerender(modal(details));
 const heading = screen.getByRole('heading', { name: 'Fontes da conferência' });
 expect(heading).toBe(loading);
 expect(heading).toHaveFocus();
 expect(heading).toHaveAttribute('tabindex', '0');
 expect(screen.queryByRole('status')).not.toBeInTheDocument();
 expect(screen.queryByRole('table')).not.toBeInTheDocument();
 if (details.snapshot.error) expect(screen.getByRole('alert')).toHaveTextContent(details.snapshot.error);
 else expect(screen.getByText('Faturamento interno salvo').nextElementSibling).toHaveTextContent('1.200,00');
 fireEvent.keyDown(heading, { key: 'Tab' });
 expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus();
 fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey: true });
 expect(heading).toHaveFocus();
});

test.each([
 ['fontes ausentes', { snapshot: { value: null }, history: { value: { versoes: [] } } }, 'heading'],
 ['carregamento', null, 'status'],
])('modal mantém navegação por Tab no conteúdo de %s sem tabelas vazias', (_, details, role) => {
 render(<Modal titulo="Conferir empresa" aoFechar={() => {}}><CalculationEvidence details={details} /></Modal>);
 const content = screen.getByRole(role, role === 'heading' ? { name: 'Fontes da conferência' } : undefined);
 const close = screen.getByRole('button', { name: 'Fechar' });
 expect(content).toHaveFocus();
 expect(content).toHaveAttribute('tabindex', '0');
 expect(screen.queryByRole('table')).not.toBeInTheDocument();
 fireEvent.keyDown(content, { key: 'End' });
 expect(content).toHaveFocus();
 fireEvent.keyDown(content, { key: 'Tab' });
 expect(close).toHaveFocus();
 fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
 expect(content).toHaveFocus();
 expect(screen.getByRole('dialog')).toContainElement(document.activeElement);
});

test('tags da transmissão preservam nome, disponibilidade acessível e erro sem legenda Disponível',async()=>{
 const api={getOperationsTransmissionDocuments:jest.fn(async(id,period)=>({...transmissionResponse(id,period),items:transmissionResponse(id,period).items.map(item=>({...item,documentos:{extrato:true,recibo:false}}))})),getCompanyGuides:jest.fn(async id=>[{companyId:id,guideId:'das',competencia:'2026-10',tipo:'DAS',status:'PROCESSED'},{companyId:id,guideId:'inss',competencia:'2026-10',tipo:'INSS',status:'ERROR'}]),fetchGuidePdfBlob:jest.fn(),downloadOperationsTransmissionDocuments:jest.fn()};
 render(<OperationsTransmissionTable api={api} rows={transmissionRows.slice(0,1)} visibleRows={transmissionRows.slice(0,1)} competencia="2026-10"/>);
 const das=await screen.findByRole('button',{name:'DAS · Disponível'});
 expect(das).toHaveTextContent(/^DAS$/);expect(das).toHaveClass('operacoes-guide-tag-valid');expect(das).toHaveAttribute('title','DAS · Disponível');
 const inss=screen.getByRole('button',{name:'INSS · Erro de processamento'});expect(inss).toHaveTextContent('Erro de processamento');expect(inss).toHaveClass('operacoes-guide-tag-error');expect(inss).toBeDisabled();
 const receipt=screen.getByRole('button',{name:'Baixar recibo · Indisponível'});expect(receipt).toHaveTextContent(/^Recibo$/);expect(receipt).toBeDisabled();
 const extract=screen.getByRole('button',{name:'Baixar extrato · Disponível'});expect(extract).toHaveTextContent(/^Extrato$/);expect(extract).toBeEnabled();
 expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();expect(api.fetchGuidePdfBlob).not.toHaveBeenCalled();
});
test('transmissão distingue leitura pendente de guias e resposta vazia sem disponibilidade visível nas tags', async () => {
 let finishGuides;
 const api = {
  getOperationsTransmissionDocuments: jest.fn(async (id, period) => transmissionResponse(id, period)),
  getCompanyGuides: jest.fn(() => new Promise(resolve => { finishGuides = resolve; })),
  fetchGuidePdfBlob: jest.fn(),
  downloadOperationsTransmissionDocuments: jest.fn(),
 };
 const { container } = render(<OperationsTransmissionTable api={api} rows={transmissionRows.slice(0, 1)} visibleRows={transmissionRows.slice(0, 1)} competencia="2026-10" />);
 const expectNoVisibleAvailability = () => {
  for (const tag of container.querySelectorAll('.operacoes-guide-tag')) expect(tag.textContent).not.toMatch(/dispon[ií]ve/i);
 };
 expect(screen.getByRole('status')).toHaveTextContent('Lendo documentos salvos…');
 expect(screen.queryByText('Nenhuma guia identificada.')).not.toBeInTheDocument();
 expectNoVisibleAvailability();
 await waitFor(() => expect(api.getCompanyGuides).toHaveBeenCalledWith('a'));
 expect(screen.getByRole('status')).toHaveTextContent('Lendo documentos salvos…');
 expect(screen.queryByText('Nenhuma guia identificada.')).not.toBeInTheDocument();
 expectNoVisibleAvailability();
 await act(async () => finishGuides([]));
 const empty = await screen.findByText('Nenhuma guia identificada.');
 expect(empty.tagName).toBe('P');
 expect(empty.closest('.operacoes-guide-tag')).toBeNull();
 expect(screen.queryByRole('status')).not.toBeInTheDocument();
 expect(screen.queryByText(/Guias indisponíveis/)).not.toBeInTheDocument();
 expectNoVisibleAvailability();
 expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();
 expect(api.fetchGuidePdfBlob).not.toHaveBeenCalled();
});
test('transmissão sem leitor de guias informa indisponibilidade fora das tags sem afirmar ausência nem executar ações', async () => {
 const api = {
  getOperationsTransmissionDocuments: jest.fn(async (id, period) => transmissionResponse(id, period)),
  fetchGuidePdfBlob: jest.fn(),
  downloadOperationsTransmissionDocuments: jest.fn(),
  saveCompanyOperation: jest.fn(),
  executeCompanyOperation: jest.fn(),
 };
 const { container } = render(<OperationsTransmissionTable api={api} rows={transmissionRows.slice(0, 1)} visibleRows={transmissionRows.slice(0, 1)} competencia="2026-10" />);
 expect(screen.getByRole('status')).toHaveTextContent('Lendo documentos salvos…');
 expect(screen.queryByText('Leitura de guias indisponível.')).not.toBeInTheDocument();
 expect(screen.queryByText('Nenhuma guia identificada.')).not.toBeInTheDocument();
 const unavailable = await screen.findByText('Leitura de guias indisponível.');
 expect(unavailable.tagName).toBe('P');
 expect(unavailable.closest('.operacoes-guide-tag')).toBeNull();
 expect(screen.queryByRole('status')).not.toBeInTheDocument();
 expect(screen.queryByText('Nenhuma guia identificada.')).not.toBeInTheDocument();
 for (const tag of container.querySelectorAll('.operacoes-guide-tag')) expect(tag.textContent).not.toMatch(/dispon[ií]ve/i);
 expect(api.getOperationsTransmissionDocuments).toHaveBeenCalledWith('a', '2026-10');
 expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();
 expect(api.fetchGuidePdfBlob).not.toHaveBeenCalled();
 expect(api.saveCompanyOperation).not.toHaveBeenCalled();
 expect(api.executeCompanyOperation).not.toHaveBeenCalled();
});

test('historical documents without execution remain downloadable with explicit origin and no invented calculation',async()=>{
 const item={companyId:'a',competencia:'2026-10',origem:'HISTORICO',versionId:'a'.repeat(64),numeroDeclaracao:'123',receitaBruta:0,dasTotal:0,legado:true,documentos:{extrato:true,recibo:true}};
 const api={getOperationsTransmissionDocuments:jest.fn(async()=>({ok:true,companyId:'a',competencia:'2026-10',items:[],historicalItems:[item],confirmation:null})),downloadOperationsTransmissionDocuments:jest.fn(async()=>{throw Error('download sintético');})};
 render(<OperationsTransmissionTable api={api} rows={[transmissionRows[0]]} visibleRows={[transmissionRows[0]]} competencia="2026-10"/>);
 await waitFor(()=>expect(screen.getByRole('checkbox',{name:'Selecionar extrato de Empresa a'})).toBeEnabled());
 expect(screen.getByText('Histórico · sem vínculo com execução')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Baixar extrato · Disponível'}));
 await waitFor(()=>expect(api.downloadOperationsTransmissionDocuments).toHaveBeenCalledWith([{companyId:'a',competencia:'2026-10',origem:'HISTORICO',versionId:item.versionId,tipo:'extrato'}],false));
 await screen.findByText(/Download não confirmado: download sintético/);
 fireEvent.click(screen.getByRole('button',{name:'Detalhes da transmissão de Empresa a'}));
 expect(screen.getByText(/Documento histórico consultável/)).toBeVisible();
 expect(screen.queryByText('calc-historico')).not.toBeInTheDocument();
});

test('historical DTO cannot smuggle execution proof or another tenant',async()=>{
 const api={getOperationsTransmissionDocuments:jest.fn(async()=>({ok:true,companyId:'a',competencia:'2026-10',items:[],historicalItems:[{companyId:'other',competencia:'2026-10',origem:'HISTORICO',versionId:'a'.repeat(64),calculoId:'forged',documentos:{extrato:true}}]}))};
 render(<OperationsTransmissionTable api={api} rows={[transmissionRows[0]]} visibleRows={[transmissionRows[0]]} competencia="2026-10"/>);
 await screen.findByText('Identidade do histórico incompatível.');
 expect(screen.getByRole('checkbox',{name:'Selecionar extrato de Empresa a'})).toBeDisabled();
});

test('current historical rectification supplies values and batch download instead of the earlier linked declaration', async () => {
 const response = transmissionResponse('a', '2026-10');
 response.items[0].atual = false;
 const versionId = 'c'.repeat(64);
 response.historicalItems = [{ companyId: 'a', competencia: '2026-10', origem: 'HISTORICO', atual: true, versionId, numeroDeclaracao: '124', receitaBruta: 300, dasTotal: 30, documentos: { extrato: true, recibo: true } }];
 const api = { getOperationsTransmissionDocuments: jest.fn(async () => response), downloadOperationsTransmissionDocuments: jest.fn(async () => { throw Error('download sintético'); }) };
 render(<OperationsTransmissionTable api={api} rows={[transmissionRows[0]]} visibleRows={[transmissionRows[0]]} competencia="2026-10" />);
 await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Selecionar extrato de Empresa a' })).toBeEnabled());
 expect(screen.getByText(/300,00/)).toBeVisible();
 expect(screen.queryByText(/1.200,00/)).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar extrato de Empresa a' }));
 fireEvent.click(screen.getByRole('button', { name: 'Baixar extratos selecionados (1)' }));
 fireEvent.click(screen.getByRole('button', { name: 'Confirmar download' }));
 await waitFor(() => expect(api.downloadOperationsTransmissionDocuments).toHaveBeenCalledWith([{ companyId: 'a', competencia: '2026-10', origem: 'HISTORICO', versionId, tipo: 'extrato' }], true));
 await screen.findByText(/Download não confirmado: download sintético/);
 fireEvent.click(screen.getByRole('button', { name: 'Detalhes da transmissão de Empresa a' }));
 const selector = screen.getByRole('combobox', { name: 'Versão de Empresa a' });
 expect(selector).toHaveValue(`HISTORICO::${versionId}`);
 expect(screen.getByRole('option', { name: /123 · Versão anterior/ })).toBeInTheDocument();
 expect(screen.getByRole('option', { name: /124 · Atual na circular · Histórico sem vínculo/ })).toBeInTheDocument();
 expect(screen.getByText('DAS').nextElementSibling).toHaveTextContent('30,00');
 expect(screen.getByText('Cálculo').nextElementSibling).toHaveTextContent('A verificar');
 fireEvent.change(selector, { target: { value: `EXECUCAO:r:${response.items[0].versionId}` } });
 expect(screen.getByText('Cálculo').nextElementSibling).toHaveTextContent('calc-historico');
 fireEvent.click(screen.getByRole('button', { name: 'Baixar extrato' }));
 await waitFor(() => expect(api.downloadOperationsTransmissionDocuments).toHaveBeenLastCalledWith([{ companyId: 'a', competencia: '2026-10', releaseId: 'r', versionId: response.items[0].versionId, tipo: 'extrato' }], false));
});


test('documento não verificado conserva abertura sob demanda sem afirmar disponibilidade',async()=>{
 const response=transmissionResponse('a','2026-10');
 response.items[0].documentos={extrato:null,recibo:false};
 response.items[0].podeAbrirDocumentos={extrato:true,recibo:false};
 const api={getOperationsTransmissionDocuments:jest.fn(async()=>response),downloadOperationsTransmissionDocuments:jest.fn(async()=>{throw Error('arquivo ausente');})};
 render(<OperationsTransmissionTable api={api} rows={[transmissionRows[0]]} visibleRows={[transmissionRows[0]]} competencia="2026-10"/>);
 const extract=await screen.findByRole('button',{name:'Baixar extrato · Disponibilidade não verificada'});
 expect(extract).toBeEnabled();expect(extract).not.toHaveClass('operacoes-guide-tag-valid');
 expect(screen.getByRole('button',{name:'Baixar recibo · Indisponível'})).toBeDisabled();
 fireEvent.click(screen.getByRole('button',{name:'Detalhes da transmissão de Empresa a'}));
 expect(screen.getByText('Disponibilidade não verificada')).toBeVisible();
 fireEvent.click(extract);
 await screen.findByText(/Download não confirmado: arquivo ausente/);
 expect(api.downloadOperationsTransmissionDocuments).toHaveBeenCalledTimes(1);
 expect(extract).toHaveAttribute('title','Disponibilidade não verificada');
});

test('sem item documental não oferece abertura nem confunde ausência de vínculo com verificação pendente',async()=>{
 const api={getOperationsTransmissionDocuments:jest.fn(async()=>({ok:true,companyId:'a',competencia:'2026-10',items:[],historicalItems:[]})),downloadOperationsTransmissionDocuments:jest.fn()};
 render(<OperationsTransmissionTable api={api} rows={[transmissionRows[0]]} visibleRows={[transmissionRows[0]]} competencia="2026-10"/>);
 await waitFor(()=>expect(screen.queryByRole('status')).not.toBeInTheDocument());
 for(const tipo of ['recibo','extrato']) expect(screen.getByRole('button',{name:`Baixar ${tipo} · Indisponível`})).toBeDisabled();
 expect(screen.queryByRole('button',{name:/Disponibilidade não verificada/})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Detalhes da transmissão de Empresa a'}));
 const details=within(screen.getByRole('region',{name:'Detalhes da transmissão'}));
 expect(details.getAllByText('Indisponível',{exact:true})).toHaveLength(2);
 expect(details.queryByText('Disponibilidade não verificada')).not.toBeInTheDocument();
 expect(api.downloadOperationsTransmissionDocuments).not.toHaveBeenCalled();
});

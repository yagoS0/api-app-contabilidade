import { render, screen, within, fireEvent } from '@testing-library/react';
import { ResultadoRotinaModal } from '../ResultadoRotinaModal';
const row = { routine:'coleta_documental_adn', lastRun:{ status:'FAILED', finishedAt:'2026-12-05T10:00:00Z', result:{failed:1,results:[
 {portalClientId:'a',companyId:'a',companyName:'Empresa A',status:'CONCLUIDA',reason:null},
 {portalClientId:'b',companyId:'b',companyName:'Empresa B',status:'PENDENTE',reason:'ADN_CURSOR_CONTEXTO_NAO_CONFIRMADO'},
]}}};
test('sucesso e pendência documental identificam empresas distintas e motivo legível',()=>{
 const onClose=jest.fn();render(<ResultadoRotinaModal row={row} titulo="Coleta documental ADN" onClose={onClose}/>);
 const a=screen.getByRole('heading',{name:'Empresa A'}).closest('section'),b=screen.getByRole('heading',{name:'Empresa B'}).closest('section');
 expect(within(a).getByText('Coleta documental concluída.')).toBeVisible();expect(within(b).getByText(/Origem do cursor legado não confirmada/)).toBeVisible();expect(within(b).queryByText('Coleta documental concluída.')).not.toBeInTheDocument();
 expect(screen.queryByRole('heading',{name:/Consulta [12]/})).not.toBeInTheDocument();
 expect(screen.getByText(/Coleta documental pelo ADN gratuito/)).toHaveTextContent('agenda');expect(screen.queryByText(/pode ter gerado custo/)).not.toBeInTheDocument();
 const closeButtons=screen.getAllByRole('button',{name:'Fechar',exact:true});
 expect(closeButtons).toHaveLength(2);
 fireEvent.click(closeButtons[1]);expect(onClose).toHaveBeenCalledTimes(1);
});
test('falha antes da leitura conserva identificador e apresenta pausa',()=>{
 render(<ResultadoRotinaModal row={{...row,lastRun:{...row.lastRun,result:{results:[{portalClientId:'b',companyId:'b',companyName:null,status:'PENDENTE',reason:'AUTOMACAO_EMPRESA_PAUSADA'}]}}}} titulo="Coleta documental ADN" onClose={()=>{}}/>);
 expect(screen.getByRole('heading',{name:'b'})).toBeVisible();expect(screen.getByText(/Automações desta empresa pausadas/)).toBeVisible();
});
test('outros consumidores preservam o rodapé e apresentação originais mesmo com payload igual',()=>{
 render(<ResultadoRotinaModal row={{...row,routine:'das'}} titulo="DAS" onClose={()=>{}}/>);
 expect(screen.getByText('Sem nova tentativa automática. Resultado incerto exige conferência antes de repetir e pode ter gerado custo.')).toBeVisible();expect(screen.queryByText(/Coleta documental pelo ADN gratuito/)).not.toBeInTheDocument();expect(screen.getByText('CONCLUIDA')).toBeVisible();
});
test('resultado documental sem detalhes mantém rodapé específico',()=>{
 render(<ResultadoRotinaModal row={{...row,lastRun:{...row.lastRun,result:{}}}} titulo="Coleta documental ADN" onClose={()=>{}}/>);
 expect(screen.getByText(/não disponibilizou detalhes/)).toBeVisible();expect(screen.getByText(/Coleta documental pelo ADN gratuito/)).toBeVisible();
});

test.each(['ADN_COLETA_INCOMPLETA','ADN_RESPOSTA_INCONCLUSIVA','ADN_REJEICAO','CERT_RESOLUTION_FAILED','CICLO_FISCAL_PAUSADO','CODIGO_DESCONHECIDO'])('motivo %s e erro da execução ficam legíveis, preservando códigos somente em detalhes',reason=>{
 render(<ResultadoRotinaModal row={{...row,lastRun:{...row.lastRun,error:'ERRO_EXECUCAO_DESCONHECIDO',result:{results:[{companyId:'a',companyName:'Empresa A',status:'PENDENTE',reason}]}}}} titulo="Coleta documental ADN" onClose={()=>{}}/>);
 const item=screen.getByRole('heading',{name:'Empresa A'}).closest('section');
 expect(item).not.toHaveTextContent(reason);expect(item.querySelector('p').textContent.length).toBeGreaterThan(30);
 const dialog=screen.getByRole('dialog');const technical=dialog.querySelector('details');
 expect(technical).toHaveTextContent(reason);expect(technical).toHaveTextContent('ERRO_EXECUCAO_DESCONHECIDO');
 for(const paragraph of dialog.querySelectorAll('p')) {expect(paragraph).not.toHaveTextContent(reason);expect(paragraph).not.toHaveTextContent('ERRO_EXECUCAO_DESCONHECIDO');}
 expect(screen.getAllByText('Não foi possível confirmar a coleta documental. Confira os detalhes técnicos antes de tentar novamente.').length).toBeGreaterThan(0);
});

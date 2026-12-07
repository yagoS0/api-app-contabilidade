import { comporMesesFolhaFiscal } from '../composicaoMensalFolhaFiscal.js';
const mes='2026-10', empresaId='p';
const tipos=['REMUNERACOES','PRO_LABORE','CPP_DAS','CPP_FORA_DAS','FGTS'];
const componentes=tipos.map((tipo,i)=>({empresaId,mes,tipo,valorCentavos:(i+1)*100,evidenciaId:`e${i}`,versao:'v1',situacao:'PAGO_COMPROVADO',dataPagamento:'2026-10-15',declaracaoFolhaId:'folha-declarada'}));
const cobertura=componentes.map(c=>({...c,completa:true,totalCentavos:c.valorCentavos}));
const run=extra=>comporMesesFolhaFiscal({empresaId,meses:[mes],componentes,cobertura,...extra})[0];
test('remuneração, pró-labore, CPP dentro/fora DAS e FGTS pagos e cobertura compõem sem confirmação',()=>{
 expect(run()).toMatchObject({situacao:'DISPONIVEL',valorCentavos:1500,confirmada:false});
 expect(run({componentes:[...componentes,componentes[0]]}).valorCentavos).toBe(1500);
});
test('FS12 documental agregada não recebe encargos novamente',()=>{
 expect(run({documental:[{mes,situacao:'DISPONIVEL',valorCentavos:1500,fontes:[{numeroDeclaracao:'1'}]}]})).toMatchObject({valorCentavos:1500,origem:'FS12_DOCUMENTAL_AGREGADA',encargosNaoSomados:['e2','e3','e4'],confirmada:false});
});
test('zero comprovado difere de ausência e de valor apenas apurado',()=>{
 expect(run({componentes:[],cobertura:[]})).toMatchObject({situacao:'PENDENTE',valorCentavos:null});
 expect(run({componentes:[],cobertura:cobertura.map(c=>({...c,totalCentavos:0}))})).toMatchObject({situacao:'DISPONIVEL',valorCentavos:0});
 expect(run({componentes:componentes.map(c=>({...c,situacao:'APURADO'}))}).valorCentavos).toBeNull();
});
test('pagamento parcial, revisão divergente, competência e empresa incompatíveis não completam',()=>{
 expect(run({componentes:[{...componentes[0],valorCentavos:50},...componentes.slice(1)]}).impedimentos).toContain('REMUNERACOES:TOTAL_DIVERGENTE');
 expect(run({componentes:[...componentes,{...componentes[0],versao:'v2'}]}).impedimentos).toContain('REMUNERACOES:EVIDENCIA_INCONCLUSIVA');
 expect(run({componentes:componentes.map(c=>({...c,empresaId:'outro'}))}).valorCentavos).toBeNull();
 expect(run({componentes:componentes.map(c=>({...c,dataPagamento:'2026-09-15'}))}).valorCentavos).toBeNull();
});
test('13º usa incidência comprovada e remuneração exige declaração, não simples lançamento',()=>{
 expect(run({componentes:componentes.map(c=>['REMUNERACOES','PRO_LABORE'].includes(c.tipo)?({...c,decimoTerceiro:true,competenciaIncidencia:mes,dataPagamento:'2026-11-01'}):c)}).valorCentavos).toBe(1500);
 expect(run({componentes:componentes.map(c=>({...c,declaracaoFolhaId:null}))}).valorCentavos).toBeNull();
});
test('data impossível ou declaração de pagamento ausente não comprova recolhimento',()=>{
 expect(run({componentes:componentes.map(c=>({...c,dataPagamento:'2026-10-99'}))}).valorCentavos).toBeNull();
 expect(run({componentes:componentes.map(c=>({...c,dataPagamento:123}))}).valorCentavos).toBeNull();
});
test('conflito documental não é eliminado por composição alternativa',()=>{
 expect(run({documental:[{mes,situacao:'CONFLITO',valorCentavos:null}]})).toMatchObject({situacao:'PENDENTE',valorCentavos:null,impedimentos:['FS12_DOCUMENTAL_CONFLITANTE']});
});
test('agregado preserva valor original, mas não oculta versões divergentes ou componentes superiores',()=>{
 const documental=[{mes,situacao:'DISPONIVEL',valorCentavos:1500,fontes:[]}];
 expect(run({documental,componentes:[...componentes,{...componentes[0],versao:'v2'}]})).toMatchObject({situacao:'CONFLITO',valorCentavos:null,valorDeclaradoCentavos:1500,impedimentos:['REMUNERACOES:EVIDENCIA_INCONCLUSIVA']});
 expect(run({documental:[{...documental[0],valorCentavos:0}]}).impedimentos).toContain('COMPONENTES_SUPERAM_FS12_DOCUMENTAL');
});

jest.mock('../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../documentosPgdas.js', () => ({...jest.requireActual('../documentosPgdas.js'), conferirDisponibilidadePgdas:jest.fn(async()=>({declaracao:{ok:true},recibo:{ok:true}}))}));
import { cancelarRetificacaoFechamento, registrarIndicacaoRetificacaoExterna } from '../../application/notas/apuracao/v2/FechamentoService.js';
import { conferirDisponibilidadePgdas } from '../documentosPgdas.js';
function fixture(estado='aberta') {
 const anterior={id:'s',portalClientId:'p',competencia:'2026-11',estado:'transmitida',idempotencyKey:'original',numeroDeclaracao:'A',receitaInterna:'100',rbt12:'1200',receitaPorTipo:{SERVICO:100},simulacaoSerpro:{_portalCalculo:{calculoId:'original'}}};
 const atual={...anterior,estado,idempotencyKey:estado==='aberta'?'reaberta:r':'recalculada',receitaInterna:'200',simulacaoSerpro:{_portalCalculo:{reaberturaReferencia:'reaberta:r'}}};
 const db={$queryRaw:jest.fn(async()=>[{}]),apuracaoSnapshot:{findUnique:jest.fn(async()=>atual),updateMany:jest.fn(async()=>({count:1}))},
 appSetting:{findMany:jest.fn(async()=>[{value:{portalClientId:'p',competencia:'2026-11',snapshotId:'s',novaRevisao:'reaberta:r',ocorridoEm:'2026-12-17T10:00:00Z',snapshotAnterior:anterior}}]),create:jest.fn()},
 fs12Comando:{findFirst:jest.fn(async()=>null)},companyMonthlyCircular:{findUnique:jest.fn(async()=>({portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'A'}))},portalClient:{findUnique:jest.fn(async()=>({id:'p',cnpj:'11222333000181'}))}};
 db.$transaction=jest.fn(async(fn)=>fn(db));
 return {db,atual,anterior,input:{portalClientId:'p',competencia:'2026-11',userId:'contador',revisaoEsperada:atual.idempotencyKey,confirmarValidadeAnterior:true}};
}
beforeEach(()=>conferirDisponibilidadePgdas.mockResolvedValue({declaracao:{ok:true},recibo:{ok:true}}));
test.each(['aberta','calculada','fechada'])('GMR04 cancelamento %s restaura revisão anterior e conserva cálculo cancelado em auditoria',async estado=>{
 const {db,input,anterior}=fixture(estado); await expect(cancelarRetificacaoFechamento(input,db)).resolves.toMatchObject({ok:true,snapshot:anterior});
 expect(db.apuracaoSnapshot.updateMany.mock.calls[0][0]).toMatchObject({where:{id:'s',estado,idempotencyKey:input.revisaoEsperada},data:{estado:'transmitida',receitaInterna:'100',idempotencyKey:'original'}});
 expect(db.appSetting.create.mock.calls[0][0].data.value).toMatchObject({evento:'RETIFICACAO_CANCELADA',snapshotAntes:{receitaInterna:'200'}});
});
test.each(['transmitindo','erro_transmissao','transmitida'])('GMR07 %s não pode ser cancelada por restauração local',async estado=>{
 const {db,input}=fixture(estado); await expect(cancelarRetificacaoFechamento(input,db)).rejects.toHaveProperty('code','RETIFICACAO_CANCELAMENTO_PENDENTE'); expect(db.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();
});
test.each(['comando','documento','revisao','declaracao','escopo','CAS'])('cancelamento recusa %s sem sucesso falso',async mode=>{
 const {db,input}=fixture('calculada');
 if(mode==='comando')db.fs12Comando.findFirst.mockResolvedValue({id:'tentativa'});
 if(mode==='documento')conferirDisponibilidadePgdas.mockResolvedValue({declaracao:{ok:false},recibo:{ok:true}});
 if(mode==='revisao')input.revisaoEsperada='antiga';
 if(mode==='declaracao')db.companyMonthlyCircular.findUnique.mockResolvedValue({pgdasNumeroDeclaracao:'B'});
 if(mode==='escopo')input.portalClientId='outra';
 if(mode==='CAS')db.apuracaoSnapshot.updateMany.mockResolvedValue({count:0});
 await expect(cancelarRetificacaoFechamento(input,db)).rejects.toHaveProperty('code','RETIFICACAO_CANCELAMENTO_PENDENTE'); expect(db.appSetting.create).not.toHaveBeenCalled();
});

test('indicação externa escreve apenas circular e auditoria, mantendo snapshot; repetição não duplica',async()=>{
 const {db}=fixture();const circular={id:'c',portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'A',updatedAt:new Date(),metadata:{preservado:true}};
 db.companyMonthlyCircular.findUnique.mockImplementation(async()=>circular);
 db.companyMonthlyCircular.updateMany=jest.fn(async({data})=>{Object.assign(circular,data);return {count:1};});
 const input={portalClientId:'p',competencia:'2026-11',userId:'contador',numeroDeclaracaoEsperado:'A',motivo:'Retificação externa informada'};
 const first=await registrarIndicacaoRetificacaoExterna(input,db); const replay=await registrarIndicacaoRetificacaoExterna(input,db);
 expect(replay).toEqual(first);expect(first.retificacaoExterna.estado).toBe('PENDENTE');expect(circular.metadata.preservado).toBe(true);expect(db.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();expect(db.appSetting.create).toHaveBeenCalledTimes(1);
});
test('cancelamento externo confirma validade e preserva indicação no histórico',async()=>{
 const {db}=fixture();db.apuracaoSnapshot.findUnique.mockResolvedValue(null);
 const circular={id:'c',portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'A',updatedAt:new Date(),metadata:{dasRetificacao:{estado:'PENDENTE',revisao:'externa:r',numeroDeclaracaoAnterior:'A',iniciadaEm:'2026-12-17T10:00:00Z'}}};
 db.companyMonthlyCircular.findUnique.mockResolvedValue(circular);db.companyMonthlyCircular.updateMany=jest.fn(async()=>({count:1}));
 const input={portalClientId:'p',competencia:'2026-11',userId:'contador',revisaoEsperada:'externa:r',confirmarValidadeAnterior:true};
 await expect(cancelarRetificacaoFechamento(input,db)).resolves.toMatchObject({ok:true,retificacaoExterna:{estado:'CANCELADA'}});expect(db.apuracaoSnapshot.updateMany).not.toHaveBeenCalled();
});

test('indicação externa recusa circular obsoleta frente à referência transmitida, sem gravar pendência',async()=>{
 const {db,input}=fixture();
 db.apuracaoSnapshot.findUnique.mockResolvedValue({portalClientId:'p',competencia:'2026-11',estado:'transmitida',numeroDeclaracao:'B',transmitidoEm:new Date(),simulacaoSerpro:{_portalCalculo:{reaberturaReferencia:'reaberta:r'}}});
 await expect(registrarIndicacaoRetificacaoExterna({...input,numeroDeclaracaoEsperado:'A'},db)).rejects.toBeDefined();
 expect(db.appSetting.create).not.toHaveBeenCalled();
});

test('GMR08 indicação não aceita circular A quando índice persistido já confirma B',async()=>{
 const {db,input}=fixture();db.apuracaoSnapshot.findUnique.mockResolvedValue(null);
 db.appSetting.findMany.mockResolvedValue([{value:{versao:1,portalClientId:'p',competencia:'2026-11',cnpj:'11222333000181',servico:'CONSDECLARACAO13',numeroDeclaracao:'B',atorId:'contador',consultadoEm:'2026-12-17T10:00:00Z'}}]);
 await expect(registrarIndicacaoRetificacaoExterna({...input,numeroDeclaracaoEsperado:'A'},db)).rejects.toBeDefined();
 expect(db.appSetting.create).not.toHaveBeenCalled();
});

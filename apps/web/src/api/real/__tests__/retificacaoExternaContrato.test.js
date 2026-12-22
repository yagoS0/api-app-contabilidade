import {createRealApi} from '../realApi';
let anterior;
beforeEach(()=>{anterior=global.fetch;global.fetch=jest.fn(async()=>({ok:true,status:200,json:async()=>({ok:true})}));});
afterEach(()=>{global.fetch=anterior;});
test.each([false,true])('reabertura mantém contrato e só envia opção externa autorizada: %s',async externa=>{
 await createRealApi().reabrirFechamento('p','2026-10','Conferir versão',{externa,numeroDeclaracaoEsperado:'123',autorId:'forjado'});
 expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/firm\/companies\/p\/fechamento\/2026-10\/reabrir$/),expect.objectContaining({method:'POST',body:JSON.stringify({motivo:'Conferir versão',...(externa?{externa:true,numeroDeclaracaoEsperado:'123'}:{})})}));
});

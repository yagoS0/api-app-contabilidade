import { completarDocumentosOperacao } from '../OperationsDocuments.js';
test.each(['INCOMPLETE','error'])('P1 no alternative capture after %s sync', async mode => {
 const capture=jest.fn(); const sync=jest.fn(async()=>{if(mode==='error')throw Error('synthetic failure');return {circular:{serproSyncStatus:mode}};});
 const db={companyMonthlyCircular:{findUnique:async()=>null},guide:{findFirst:async()=>null},portalClient:{findUnique:async()=>({id:'synthetic',cnpj:'12345678000199'})},apuracaoSnapshot:{findUnique:async()=>null}};
 await completarDocumentosOperacao(db,{portalClientId:'synthetic',competencia:'2026-10'},{sync,capture,disponibilidade:async()=>({extrato:false,das:false})});
 expect(sync).toHaveBeenCalledTimes(1);expect(capture).not.toHaveBeenCalled();
});

test('already validated documents reuse without provider or capture',async()=>{
 const sync=jest.fn(),capture=jest.fn();
 const db={companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:'123'})},guide:{findFirst:async()=>({id:'g'})},portalClient:{findUnique:async()=>({id:'synthetic'})}};
 const result=await completarDocumentosOperacao(db,{portalClientId:'synthetic',competencia:'2026-10'},{sync,capture,disponibilidade:async()=>({extrato:true,das:true})});
 expect(result).toEqual({extrato:{ok:true,reutilizado:true},guia:{ok:true,reutilizado:true}});expect(sync).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled();
});

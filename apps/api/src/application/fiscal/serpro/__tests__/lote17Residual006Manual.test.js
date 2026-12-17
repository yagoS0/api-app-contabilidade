
import { completarDocumentosOperacao } from '../../../operacoes/OperationsDocuments.js';
test.each(['historical-first','invalid-manual-first'])('006 valid manual candidate cannot be hidden: %s',async mode=>{
 const guides=[{id:'wrong',source:mode==='historical-first'?'SERPRO':'LOCAL'},{id:'valid',source:'UPLOAD',hash:'valid-hash'}];
 const db={serproChamada:{findFirst:async()=>null},companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:'B'})},guide:{findFirst:async()=>guides[0],findMany:async()=>guides},portalClient:{findUnique:async()=>({id:'c',cnpj:'11222333000181'})}};
 const sync=jest.fn(async()=>({})),capture=jest.fn();
 const result=await completarDocumentosOperacao(db,{portalClientId:'c',competencia:'2026-09'},{sync,capture,disponibilidade:async(c,g)=>({extrato:true,das:g?.id==='valid'})});
 expect(result.guia).toMatchObject({ok:true,reutilizado:true});expect(sync).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled();
});

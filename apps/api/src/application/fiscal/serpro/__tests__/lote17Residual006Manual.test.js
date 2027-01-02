
import { completarDocumentosOperacao } from '../../../operacoes/OperationsDocuments.js';
test.each(['historical-first','invalid-manual-first'])('006 valid manual candidate cannot be hidden: %s',async mode=>{
 const guides=[{id:'wrong',source:mode==='historical-first'?'SERPRO':'LOCAL'},{id:'valid',source:'UPLOAD',hash:'valid-hash'}];
 const db={apuracaoSnapshot:{findUnique:async()=>null},appSetting:{findMany:async()=>[]},serproChamada:{findFirst:async()=>null},companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:'B'})},guide:{findFirst:async()=>guides[0],findMany:async()=>guides},portalClient:{findUnique:async()=>({id:'c',cnpj:'11222333000181'})}};
 const sync=jest.fn(async()=>({})),capture=jest.fn();
 const result=await completarDocumentosOperacao(db,{portalClientId:'c',competencia:'2026-09'},{sync,capture,disponibilidade:async(c,g)=>({extrato:true,das:g?.id==='valid'})});
 expect(result.guia).toMatchObject({ok:true,reutilizado:true});expect(sync).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled();
});

test.each(['same','changed-hash','previously-valid-changed-hash','new-guide','invalid','pending'])('006 reuse inventory requires final valid exact document: %s',async mode=>{
 let synchronized=false;const old={id:'manual',hash:'old-hash',source:'UPLOAD'};
 const db={apuracaoSnapshot:{findUnique:async()=>null},appSetting:{findMany:async()=>[]},serproChamada:{findFirst:async()=>mode==='pending'?{id:'pending'}:null},
 companyMonthlyCircular:{findUnique:async()=>synchronized?{pgdasNumeroDeclaracao:'B'}:null},
 guide:{findMany:async()=>[!synchronized?old:mode.includes('changed-hash')?{...old,hash:'new-hash'}:mode==='new-guide'?{...old,id:'new'}:old]},
 portalClient:{findUnique:async()=>({id:'c',cnpj:'11222333000181'})}};
 const sync=jest.fn(async()=>{synchronized=true;return {};});
 const result=await completarDocumentosOperacao(db,{portalClientId:'c',competencia:'2026-09'},
 {sync,disponibilidade:async(c,g)=>({extrato:Boolean(c),das:Boolean(g&&(c||mode==='previously-valid-changed-hash'))&&mode!=='invalid'})});
 expect(sync).toHaveBeenCalledTimes(1);
 if(['invalid','pending'].includes(mode))expect(result.guia).toMatchObject({ok:false,skipped:true});
 else expect(result.guia).toEqual({ok:true,reutilizado:mode==='same'});
});

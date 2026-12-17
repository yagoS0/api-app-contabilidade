import {revisaoConferenciaDas} from '../../../modules/fiscal/publicPgdas.js';
import {adaptarGuias} from './../../fiscal/serpro/__tests__/fixtureCandidatosDas.js';
import { completarDocumentosOperacao } from '../OperationsDocuments.js';
test.each(['INCOMPLETE','error'])('P1 no alternative capture after %s sync', async mode => {
 const capture=jest.fn(); const sync=jest.fn(async()=>{if(mode==='error')throw Error('synthetic failure');return {circular:{serproSyncStatus:mode}};});
 const db={appSetting:{findMany:async()=>[]},apuracaoSnapshot:{findUnique:async()=>null},serproChamada:{findFirst:async()=>null},companyMonthlyCircular:{findUnique:async()=>null},guide:{findFirst:async()=>null},portalClient:{findUnique:async()=>({id:'synthetic',cnpj:'12345678000199'})}};
 await completarDocumentosOperacao(adaptarGuias(db),{portalClientId:'synthetic',competencia:'2026-10'},{sync,capture,disponibilidade:async()=>({extrato:false,das:false})});
 expect(sync).toHaveBeenCalledTimes(1);expect(capture).not.toHaveBeenCalled();
});

test('already validated documents reuse without provider or capture',async()=>{
 const sync=jest.fn(),capture=jest.fn();
 const db={appSetting:{findMany:async()=>[]},apuracaoSnapshot:{findUnique:async()=>null},serproChamada:{findFirst:async()=>null},companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:'123'})},guide:{findFirst:async()=>({id:'g'})},portalClient:{findUnique:async()=>({id:'synthetic'})}};
 const result=await completarDocumentosOperacao(adaptarGuias(db),{portalClientId:'synthetic',competencia:'2026-10'},{sync,capture,disponibilidade:async()=>({extrato:true,das:true})});
 expect(result).toEqual({extrato:{ok:true,reutilizado:true},guia:{ok:true,reutilizado:true}});expect(sync).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled();
});


import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { consultarDisponibilidadePgdas } from '../../../composition/documentosPgdas.js';
test.each(['valid','hash','declaration'])('manual PDF requires real identity and hash: %s',async mode=>{
 const bytes=await new Promise(resolve=>{const doc=new PDFDocument({compress:false}),parts=[];doc.on('data',p=>parts.push(p));doc.on('end',()=>resolve(Buffer.concat(parts)));doc.text('CNPJ: 12345678000199\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123');doc.end();});
 const company={id:'synthetic',cnpj:'12345678000199'},competencia='2026-10';
 const circular={portalClientId:company.id,competencia,pgdasNumeroDeclaracao:mode==='declaration'?'124':'123',dasTotal:100};
 const guide={id:'manual',portalClientId:company.id,competencia,source:'LOCAL',tipo:'SIMPLES',status:'PROCESSED',pdfBytes:bytes,hash:mode==='hash'?'0'.repeat(64):createHash('sha256').update(bytes).digest('hex')};
 guide.extracted={conferenciaManualDas:{autorId:'contador-sintetico',conferidaEm:'2026-10-01T00:00:00Z',numeroDeclaracao:'123',revisao:revisaoConferenciaDas(guide)}};
 expect((await consultarDisponibilidadePgdas(circular,guide,company,competencia)).das).toBe(mode==='valid');
});
test('custodied document with uncertain reservation must resume synchronization, never early complete',async()=>{
 const sync=jest.fn(async()=>{throw Object.assign(Error('uncertain'),{code:'SERPRO_CHAMADA_EM_ANDAMENTO'});}),capture=jest.fn();
 const db={appSetting:{findMany:async()=>[]},apuracaoSnapshot:{findUnique:async()=>null},serproChamada:{findFirst:async()=>({id:'pending'})},companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:'123'})},guide:{findFirst:async()=>({id:'g',hash:'h'})},portalClient:{findUnique:async()=>({id:'synthetic',cnpj:'12345678000199'})}};
 const result=await completarDocumentosOperacao(adaptarGuias(db),{portalClientId:'synthetic',competencia:'2026-10'},{sync,capture,disponibilidade:async()=>({extrato:true,das:true})});
 expect(sync).toHaveBeenCalledTimes(1);expect(capture).not.toHaveBeenCalled();expect(result.guia).toMatchObject({ok:false,skipped:true,code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
});

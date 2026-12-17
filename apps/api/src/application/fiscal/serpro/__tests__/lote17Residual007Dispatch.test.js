import { revisaoConferenciaDas } from '../../../../modules/fiscal/publicPgdas.js';
function conferirManualFixture(guia, numeroDeclaracao = '123') {
 guia.extracted = {...(guia.extracted || {}), conferenciaManualDas:{autorId:'contador-sintetico',
 conferidaEm:'2026-12-16T00:00:00.001Z',numeroDeclaracao,revisao:revisaoConferenciaDas(guia)}};
 return guia;
}

import PDFDocument from 'pdfkit';import {createHash} from 'node:crypto';
jest.mock('../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js',()=>({persistenciaSnAtiva:()=>false,transacaoSn:jest.fn()}));
import {exigirCustodiaDasVigente} from '../../../../composition/custodiaSn.js';
test.each(['current','replacement','hash','guide-ms','circular-ms','missing-revision'])('007 manual dispatch must prove current identity: %s',async mode=>{
 const pdfBytes=await new Promise(resolve=>{const d=new PDFDocument({compress:false}),parts=[];d.on('data',p=>parts.push(p));d.on('end',()=>resolve(Buffer.concat(parts)));d.text('CNPJ: 11222333000181\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123');d.end();});
 const guide={updatedAt:new Date('2026-12-16T00:00:00.001Z'),id:'g',portalClientId:'p',competencia:'2026-10',source:'UPLOAD',tipo:'SIMPLES',status:'PROCESSED',pdfBytes,hash:mode==='hash'?'wrong':createHash('sha256').update(pdfBytes).digest('hex')};
 conferirManualFixture(guide);
 let guideReads=0,circularReads=0;
 const db={appSetting:{findMany:async()=>[]},apuracaoSnapshot:{findUnique:async()=>null},guide:{findUnique:async()=>({...guide,updatedAt:mode==='missing-revision'?null:mode==='guide-ms'&&++guideReads>1?new Date(guide.updatedAt.getTime()+1):guide.updatedAt})},portalClient:{findUnique:async()=>({id:'p',cnpj:'11222333000181'})},companyMonthlyCircular:{findUnique:async()=>({updatedAt:new Date('2026-12-16T00:00:00.'+(mode==='circular-ms'&&++circularReads>1?'002':'001')+'Z'),portalClientId:'p',competencia:'2026-10',pgdasNumeroDeclaracao:mode==='replacement'?'456':'123'})}};
 if(mode==='current')await expect(exigirCustodiaDasVigente(guide,db)).resolves.toBeUndefined();else await expect(exigirCustodiaDasVigente(guide,db)).rejects.toMatchObject({code:mode==='replacement'?'SN_DAS_DESATUALIZADO':mode==='hash'?'SN_DAS_CONFERENCIA_PENDENTE':'SN_DAS_CUSTODIA_PENDENTE'});
});

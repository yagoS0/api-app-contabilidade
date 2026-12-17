import {revisaoConferenciaDas} from '../../../../modules/fiscal/publicPgdas.js';

import PDFDocument from 'pdfkit';
import {createHash} from 'node:crypto';
jest.mock('../../../../composition/custodiaSn.js',()=>({autorizarHistoricoSn:async()=>null,lerDocumentoCustodiadoSn:async()=>({buffer:Buffer.from('synthetic validated declaration'),erro:null})}));
import {consultarDisponibilidadePgdas} from '../../../../composition/documentosPgdas.js';
import {selecionarDasDisponivel} from '../pgdasDocumentos.js';
import {completarDocumentosOperacao} from '../../../operacoes/OperationsDocuments.js';
const company={id:'c',cnpj:'11222333000181'},competencia='2026-09';
const circular={id:'circ',portalClientId:'c',competencia,pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'decl',pgdasReciboFileId:'receipt',receitaBruta:0,dasTotal:0,dasNumeroDocumento:null};
const invalid={id:'invalid',portalClientId:'c',competencia,tipo:'SIMPLES',status:'PROCESSED',source:'UPLOAD',pdfBytes:Buffer.from('invalid'),hash:'wrong'};
const dbFor=guides=>({apuracaoSnapshot:{findUnique:async()=>null},appSetting:{findMany:async()=>[]},guide:{findMany:async()=>guides},portalClient:{findUnique:async()=>company},companyMonthlyCircular:{findUnique:async()=>circular},serproChamada:{findFirst:async()=>null}});
test('zero satisfies the documentary obligation without asserting a valid file',async()=>{
 expect(await consultarDisponibilidadePgdas(circular,invalid,company,competencia)).toMatchObject({das:true,extrato:true});
 expect(await consultarDisponibilidadePgdas(circular,invalid,company,competencia,{exigirGuia:true})).toMatchObject({das:false,extrato:true});
});
test.each(['invalid-manual','historical'])('zero cannot select a %s document',async mode=>{
 const guide=mode==='historical'?{...invalid,source:'SERPRO',extracted:{custodiaDas:{numeroDeclaracao:'122'}}}:invalid;
 const selected=await selecionarDasDisponivel({db:dbFor([guide]),circular,company,competencia,disponibilidade:consultarDisponibilidadePgdas});
 expect(selected.guide).toBeNull();expect(selected.disponibilidade.das).toBe(true);
});
test('zero without valid guide completes automatic Operations without sync or emission',async()=>{
 const sync=jest.fn(),capture=jest.fn();
 const result=await completarDocumentosOperacao(dbFor([invalid]),{portalClientId:'c',competencia},{sync,capture});
 expect(result.guia.ok).toBe(true);expect(sync).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled();
 const selected=await selecionarDasDisponivel({db:dbFor([]),circular,company,competencia,disponibilidade:consultarDisponibilidadePgdas});expect(selected.guide).toBeNull();expect(selected.disponibilidade.das).toBe(true);
});
test('real valid manual PDF remains selectable for a zero declaration',async()=>{
 const pdfBytes=await new Promise(resolve=>{const doc=new PDFDocument({compress:false}),parts=[];doc.on('data',p=>parts.push(p));doc.on('end',()=>resolve(Buffer.concat(parts)));doc.text('CNPJ: 11222333000181\nPeriodo de Apuracao: 09/2026\nNumero Declaracao: 123');doc.end();});
 const valid={...invalid,id:'valid',pdfBytes,hash:createHash('sha256').update(pdfBytes).digest('hex')};
 valid.extracted={conferenciaManualDas:{autorId:'contador-sintetico',conferidaEm:'2026-09-01T00:00:00Z',numeroDeclaracao:'123',revisao:revisaoConferenciaDas(valid)}};
 const selected=await selecionarDasDisponivel({db:dbFor([invalid,valid]),circular,company,competencia,disponibilidade:consultarDisponibilidadePgdas});expect(selected.guide.id).toBe('valid');
});

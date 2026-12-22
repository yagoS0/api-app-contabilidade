
import {createHash} from 'node:crypto';
import {projetarEstadoDocumentalPgdas} from '../../../../modules/fiscal/domain/evidenciaDocumentalPgdas.js';
import {recuperarDocumentosPgdas} from '../../../../modules/fiscal/application/recuperarDocumentosPgdas.js';
const company={id:'p',cnpj:'11222333000181'},competencia='2026-10';
test.each(['historical','hash','context'])('007 individual projection refuses bytes/suffix without proof: %s',async mode=>{
 const pdfBytes=Buffer.from('%PDF-A'),hash=createHash('sha256').update(pdfBytes).digest('hex');
 const circular={portalClientId:'p',competencia,pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',pgdasReciboFileId:'receipt-B',dasTotal:100,dasNumeroDocumento:'D1',dasPago:true,metadata:{dasFinanceiroPreservado:{numeroDeclaracao:'A'}}};
 const guide={id:'g',portalClientId:mode==='context'?undefined:'p',competencia:mode==='context'?undefined:competencia,tipo:'SIMPLES',source:'SERPRO',status:'PROCESSED',pdfBytes,hash:mode==='hash'?'wrong':hash,sourceFileId:'DAS:D1',paymentStatus:'PAID',extracted:{custodiaDas:{numeroDeclaracao:mode==='historical'?'A':'B',portalClientId:'p',competencia,hash}}};
 const out=projetarEstadoDocumentalPgdas({company,circular,guide,disponibilidade:{declaracao:{ok:true},recibo:{ok:true}}});
 expect(out.documentos.guia.ok).toBe(false);expect(out.pagamento.estado).toBe('NAO_CONFIRMADO');
});
test('007 reconciliation refreshes extract without requesting guide reemission',async()=>{
 const estado={company,circular:{portalClientId:'p',competencia,pgdasNumeroDeclaracao:'123',receitaBruta:1001,dasTotal:100},snapshot:{portalClientId:'p',competencia,numeroDeclaracao:'123',estado:'transmitida',receitaInterna:1000,receitaExterna:0,dasRetornadoSerpro:100}};
 const recuperarGuia=jest.fn(),recuperarExtrato=jest.fn(async()=>{estado.circular.receitaBruta=1000;});
 await recuperarDocumentosPgdas({portalClientId:'p',competencia,confirmCompetencia:competencia,reconciliarVersao:true},{autorizar:async()=>{},ler:async()=>estado,registrarConsulta:async()=>{},consultarIndice:async()=>({dados:JSON.stringify([{numeroDeclaracao:'123'}])}),recuperarExtrato,recuperarGuia});
 expect(recuperarExtrato).toHaveBeenCalledWith(expect.objectContaining({atualizar:true}));expect(recuperarGuia).toHaveBeenCalledWith(expect.objectContaining({atualizar:false}));
});

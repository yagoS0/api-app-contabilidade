import PDFDocument from 'pdfkit';
import {createHash} from 'node:crypto';
import {validarDocumentoIdentificacao} from '../validarDocumentoIdentificacao.js';
let pdf;
beforeAll(async()=>{pdf=await new Promise(resolve=>{const d=new PDFDocument({compress:false}),chunks=[];d.on('data',c=>chunks.push(c));d.on('end',()=>resolve(Buffer.concat(chunks)));d.text('Documento sintetico: CNPJ ausente; conferencia manual');d.end();});});
test('UGI09 documento pendente real com digest íntegro pode ser conferido',async()=>{
 const hash=createHash('sha256').update(pdf).digest('hex');
 await expect(validarDocumentoIdentificacao({status:'ERROR',extracted:{uploadHash:hash}},pdf)).resolves.toBe(hash);
});
test.each([null,Buffer.from('nao pdf'),Buffer.from('%PDF-corrompido')])('UGI07/09 conteúdo ausente ou corrompido recusado',async bytes=>{
 await expect(validarDocumentoIdentificacao({status:'ERROR'},bytes)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
});
test.each([{status:'VAZIO'},{status:'PENDING',extracted:{preparacaoCustodiaDas:true}},{status:'ERROR',hash:'divergente'}])('UGI07/08 estado ou digest inválido %j',async guide=>{
 await expect(validarDocumentoIdentificacao(guide,pdf)).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
});

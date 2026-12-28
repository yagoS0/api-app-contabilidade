import PDFDocument from 'pdfkit';
import {conferirDeclaracaoLp,evidenciaDeclaracaoLp} from '../provaDeclaracaoLp.js';
import {consultarDeclaracaoCompletaLp,emitirDarfDctfweb} from '../../serpro/SerproDctfwebService.js';
import {SerproHttpClient} from '../../serpro/SerproHttpClient.js';
jest.mock('../../serpro/SerproHttpClient.js',()=>({SerproHttpClient:jest.fn()}));
jest.mock('../../serpro/SerproRuntimeSettings.js',()=>({getResolvedSerproCredentials:async()=>({certificate:{document:'12345678000199'}})}));
const pdf=texto=>new Promise(resolve=>{const d=new PDFDocument({compress:false}),parts=[];d.on('data',b=>parts.push(b));d.on('end',()=>resolve(Buffer.concat(parts)));d.text(texto);d.end();});
const escopo={cnpj:'12345678000199',competencia:'2026-08'};
const texto='Relatório da Declaração Completa - DCTFWeb\nCNPJ\n12.345.678/0001-99\nPeríodo apuração\n08/2026\nNúmero do Recibo\nSYNTHETIC123\nTransmissão\n01/09/2026\nCódigo da Receita\n8109\nDescrição\nPIS\nDébito Apurado\n100,00\nSaldo a Pagar\n100,00';
test('LP59-01 resposta guarda prova e usa identidade extraída do PDF',async()=>{
 const bytes=await pdf(texto);SerproHttpClient.mockImplementation(()=>({post:async()=>({pdf:bytes.toString('base64')})}));
 const r=await consultarDeclaracaoCompletaLp({contribuinteCnpj:escopo.cnpj,competencia:escopo.competencia});
 expect(r.cabecalho.cnpj).toBe(escopo.cnpj);expect(r.evidencia).toEqual(evidenciaDeclaracaoLp(bytes));expect(r.debitos[0].debitoApurado).toBe(100);
});
test.each(['CNPJ','PA','recibo','transmissao','incompleta'])('LP59-02 %s inválido não comprova declaração',async caso=>{
 let t=texto;if(caso==='CNPJ')t=t.replace('12.345.678/0001-99','98.765.432/0001-10');if(caso==='PA')t=t.replace('08/2026','07/2026');if(caso==='recibo')t=t.replace('Número do Recibo\nSYNTHETIC123\n','');if(caso==='transmissao')t=t.replace('Transmissão\n01/09/2026\n','');if(caso==='incompleta')t+='\nCódigo da Receita\n2172\nDescrição\nCOFINS';
 await expect(conferirDeclaracaoLp(evidenciaDeclaracaoLp(await pdf(t)),escopo)).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
});
test('LP59-02 marcador e bytes inválidos não substituem prova',async()=>{
 await expect(conferirDeclaracaoLp({integrationSource:'SERPRO_DCTFWEB_LP',numeroRecibo:'sim'},escopo)).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
 await expect(conferirDeclaracaoLp(evidenciaDeclaracaoLp(Buffer.from('%PDF-invalid')),escopo)).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
});
test('LP59-03 DARF lê identidade/PA do documento, não copia pedido',async()=>{
 const bytes=await pdf('DARF\n12.345.678/0001-99\nPeríodo de Apuração\n08/2026\nValor Total 100,00');
 SerproHttpClient.mockImplementation(()=>({post:async()=>({pdf:bytes.toString('base64')})}));
 const d=await emitirDarfDctfweb({contribuinteCnpj:'98765432000110',competencia:'2026-07'});
 expect(d.cnpj).toBe(escopo.cnpj);expect(d.competencia).toBe(escopo.competencia);expect(d.pdfBuffer).toEqual(bytes);
});

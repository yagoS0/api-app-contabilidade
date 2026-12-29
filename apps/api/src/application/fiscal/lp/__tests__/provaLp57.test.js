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

const testarPDF = async (...paginas) => {
  const bytes = await new Promise(resolve => {
    const doc = new PDFDocument({compress:false,autoFirstPage:false}), partes = [];
    doc.on('data',chunk=>partes.push(chunk));
    doc.on('end',()=>resolve(Buffer.concat(partes)));
    paginas.forEach(pagina => doc.addPage().text(pagina));
    doc.end();
  });
  return conferirDeclaracaoLp(evidenciaDeclaracaoLp(bytes),escopo);
};
const cabecalho = texto.slice(0,texto.indexOf('Código da Receita'));
const outroDebito = texto.slice(cabecalho.length).replaceAll('100,00','40,00');
const novaPagina = cabecalho + outroDebito;
const erro = {code:'LP_DECLARACAO_NAO_COMPROVADA'};

describe('LP65 — identidade integral da declaração antes da agregação',()=>{
  test.each([
    ['CNPJ','12.345.678/0001-99','98.765.432/0001-10'],
    ['PA','08/2026','09/2026'],
    ['recibo','SYNTHETIC123','SYNTHETIC321'],
    ['transmissão','01/09/2026','02/09/2026'],
    ['falta recibo','Número do Recibo\nSYNTHETIC123\n',''],
    ['falta CNPJ','CNPJ\n12.345.678/0001-99\n',''],
    ['recibo anterior divergente','Transmissão','Número do Recibo da Declaração Retificada\nSYNTHETIC099\nTransmissão'],
  ])('rejeita segunda página com %s inconsistente',async(_,de,para)=>{
    await expect(testarPDF(texto,novaPagina.replace(de,para))).rejects.toMatchObject(erro);
  });
  test.each([
    ['dois documentos na mesma página',texto+'\n'+novaPagina.replace('08/2026','07/2026')],
    ['identidade avulsa',texto+'\nCNPJ\n98765432000110\n'+outroDebito],
    ['recibo avulso',texto+'\nNúmero do Recibo\nRECIBO44\n'+outroDebito],
    ['competência ambígua',texto+'\nPeríodo de Apuração: 09/2026'],
    ['autorreferência',texto.replace('Transmissão','Número do Recibo da Declaração Retificada\nSYNTHETIC123\nTransmissão')],
    ['data impossível',texto.replace('01/09/2026','31/02/2026')],
    ['hora impossível',texto.replace('01/09/2026','01/09/2026 32:45:55')],
    ['CNPJ malformado',texto.replace('12.345','X12.345')],
    ['débito truncado',texto+'\nCódigo da Receita\n8109\nDescrição\nPIS'],
    ['saldo truncado',texto.replace('Saldo a Pagar\n100,00','Saldo a Pagar\n100,009')],
    ['valor inválido',texto.replace('100,00','1.0.0,00')],
    ['declaração contraditória',texto.replace('Código da Receita','Ausência de Fatos Geradores\nSIM\nCódigo da Receita')],
    ['bloco incompleto sem código',texto+'\nDescrição\nPIS\nDébito Apurado\n40,00\nSaldo a Pagar\n40,00'],
  ])('recusa integralmente %s',async(_,conteudo)=>{
    await expect(testarPDF(conteudo)).rejects.toMatchObject(erro);
  });
  test('não ignora página sem conteúdo legível',async()=>{
    await expect(testarPDF(texto,'')).rejects.toMatchObject(erro);
  });
  test('aceita cabeçalhos coincidentes e continuação legítima sem novo cabeçalho',async()=>{
    for (const pagina of [novaPagina,novaPagina.slice(novaPagina.indexOf('CNPJ')),outroDebito]) {
      const resultado = await testarPDF(texto,pagina);
      expect(resultado.debitos).toHaveLength(2);
      expect(resultado.totais.porTributo.PIS).toBe(140);
    }
  });
  test('identifica retificada e admite ausência comprovada de fatos geradores',async()=>{
    const resultado = await testarPDF(cabecalho+'Número do Recibo da Declaração Retificada\nSYNTHETIC099\nAusência de Fatos Geradores\nSIM');
    expect(resultado.cabecalho.reciboRetificada).toBe('SYNTHETIC099');
    expect(resultado.debitos).toEqual([]);
  });
});

describe('LP65 — resposta da consulta completa',()=>{
  const consultar = resposta => {
    SerproHttpClient.mockImplementation(()=>({post:async()=>resposta}));
    return consultarDeclaracaoCompletaLp({contribuinteCnpj:escopo.cnpj,competencia:escopo.competencia});
  };
  let primeiro, segundo;
  beforeAll(async()=>{
    primeiro = (await pdf(texto)).toString('base64');
    segundo = (await pdf(novaPagina.replace('SYNTHETIC123','SYNTHETIC456'))).toString('base64');
  });
  test('só a ausência explicitamente comprovada tem tratamento de não transmitida',async()=>{
    await expect(consultar({data:{mensagens:[{texto:'Declaração não transmitida.'}]}})).rejects.toMatchObject({code:'SERPRO_DCTFWEB_LP_NAO_TRANSMITIDA'});
  });
  test.each([
    ['PDF de resposta truncado',()=>({pdf:Buffer.from(primeiro,'base64').subarray(0,-10).toString('base64')})],
    ['anexo adicional',()=>({pdf:primeiro,anexos:[segundo]})],
    ['PDFs concatenados',()=>({pdf:Buffer.concat([Buffer.from(primeiro,'base64'),Buffer.from(segundo,'base64')]).toString('base64')})],
    ['sem PDF',()=>({})],
    ['inválida',()=>({status:500,data:{pdf:primeiro}})],
    ['PDFs divergentes',()=>({dados:JSON.stringify([{pdf:primeiro},{pdf:segundo}])})],
    ['lista ambígua',()=>({pdf:primeiro,arquivos:[segundo]})],
    ['base64 corrompido',()=>({pdf:primeiro+'%'})],
    ['contraditória',()=>({pdf:primeiro,mensagens:[{texto:'Declaração não transmitida.'}]})],
    ['incompleta',()=>({pdf:primeiro,dados:'{"pdf":'})],
  ])('resposta %s não autoriza provisão',async(_,resposta)=>{
    await expect(consultar(resposta())).rejects.toMatchObject(erro);
  });
  test('mesmos bytes em estrutura aninhada continuam sendo uma única prova',async()=>{
    const r = await consultar({status:200,data:{pdf:primeiro,dados:JSON.stringify({arquivo:primeiro})}});
    expect(r.debitos).toHaveLength(1);
    expect(r.evidencia.pdfBase64).toBe(primeiro);
  });
});

describe('LP65 revisão — identificação complementar e documentos incompletos',()=>{
  const comCampo = (pagina,rotulo,valor) => pagina.replace('Transmissão',rotulo+'\n'+valor+'\nTransmissão');
  test.each([
    ['Forma de tributação','LUCRO PRESUMIDO','LUCRO REAL'],
    ['Regime PIS/COFINS','CUMULATIVO','NÃO CUMULATIVO'],
  ])('compara %s onde informado e não exige sua presença em toda página',async(rotulo,valor,divergente)=>{
    const primeira = comCampo(texto,rotulo,valor);
    await expect(testarPDF(primeira,comCampo(novaPagina,rotulo,divergente))).rejects.toMatchObject(erro);
    await expect(testarPDF(primeira,novaPagina,comCampo(novaPagina,rotulo,divergente))).rejects.toMatchObject(erro);
    await expect(testarPDF(primeira,novaPagina)).resolves.toMatchObject({totais:{porTributo:{PIS:140}}});
    await expect(testarPDF(texto,comCampo(novaPagina,rotulo,valor))).resolves.toMatchObject({totais:{porTributo:{PIS:140}}});
    await expect(testarPDF(primeira,comCampo(novaPagina,rotulo,valor.toLowerCase()))).resolves.toMatchObject({totais:{porTributo:{PIS:140}}});
    await expect(testarPDF(comCampo(texto,rotulo,''))).rejects.toMatchObject(erro);
  });
  const consultar = async segundo => {
    const primeiro = {pdf:(await pdf(texto)).toString('base64')};
    SerproHttpClient.mockImplementation(()=>({post:async()=>({dados:[primeiro,segundo]})}));
    return consultarDeclaracaoCompletaLp({contribuinteCnpj:escopo.cnpj,competencia:escopo.competencia});
  };
  test.each([{pdf:null},{pdf:''},{pdf:12},{pdf:{}},{pdf:{tipo:'pdf'}},{arquivos:[null]},{pdf:[]},{arquivoPdf:null},{documento:'inválido'}])('bloqueia componente documental incompleto %j',async segundo=>{
    await expect(consultar(segundo)).rejects.toMatchObject(erro);
  });
  test('metadados não documentais não são anexos',async()=>{
    await expect(consultar({dataDocumento:null,nomeArquivo:null,tamanhoPdf:0,tipoDocumento:'DCTFWeb'})).resolves.toMatchObject({totais:{porTributo:{PIS:100}}});
  });
});

test('LP65 confere somente os bytes da declaração vigente em um Buffer compartilhado',async()=>{
  const anterior = await pdf(texto.replace('SYNTHETIC123','RET003').replaceAll('100,00','27,50'));
  const atual = await pdf(texto.replace('SYNTHETIC123','RET004').replaceAll('100,00','28,00'));
  const evidencia = evidenciaDeclaracaoLp(atual);
  const pool = Buffer.alloc(anterior.length + atual.length);
  anterior.copy(pool);
  atual.copy(pool,anterior.length);
  const trecho = pool.subarray(anterior.length);
  const original = Buffer.from;
  const decodificar = jest.spyOn(Buffer,'from').mockImplementation((...args)=>
    args[0] === evidencia.pdfBase64 && args[1] === 'base64' ? trecho : original(...args));
  try {
    const declaracao = await conferirDeclaracaoLp(evidencia,escopo);
    expect(declaracao.cabecalho.numeroRecibo).toBe('RET004');
    expect(declaracao.debitos[0].debitoApurado).toBe(28);
  } finally {
    decodificar.mockRestore();
  }
});

test.each(['LUCRO REAL', 'SIMPLES NACIONAL', 'LUCRO PRESUMIDO / LUCRO REAL', 'INDEFINIDA'])(
  'LP71 forma explícita incompatível ou ambígua em página única exige conferência (%s)', async forma => {
    const pagina = texto.replace('Transmissão', 'Forma de tributação\n' + forma + '\nTransmissão');
    await expect(testarPDF(pagina)).rejects.toMatchObject({ code: 'LP_DECLARACAO_NAO_COMPROVADA' });
  },
);
test('LP71 forma comprovada no primeiro cabeçalho admite continuação sem regime', async () => {
  const pagina = texto.replace('Transmissão', 'Forma de tributação\nLUCRO PRESUMIDO\nTransmissão');
  await expect(testarPDF(pagina, cabecalho + outroDebito)).resolves.toHaveProperty('debitos');
});

test.each([["8109", "COFINS"], ["2172", "PIS/COFINS"], ["9999", "PIS"]])(
  "LP72 classificação inconsistente no último débito %s / %s impede a prova integral",
  async (codigo, nome) => {
    const segunda = novaPagina.replace("8109", codigo).replace("PIS", nome);
    await expect(testarPDF(texto, segunda)).rejects.toMatchObject({
      code: "LP_DECLARACAO_NAO_COMPROVADA", status: 409, message: expect.stringMatching(/tributo/i),
    });
  },
);

test("LP72 página declaratória completa duplicada sem distinção não duplica o principal", async () => {
  await expect(testarPDF(texto, texto)).rejects.toMatchObject(erro);
  const caixa = texto.replace("CNPJ", "cnpj");
  await expect(testarPDF(caixa, caixa)).rejects.toMatchObject(erro);
  await expect(testarPDF(texto, novaPagina, texto)).rejects.toMatchObject(erro);
});

test("LP72 continuação legítima com código e valor iguais não é deduplicada", async () => {
  const primeira = texto.replace("CNPJ", "Página 1 de 2\nCNPJ");
  const segunda = texto.replace("CNPJ", "Página 2 de 2\nCNPJ");
  const resultado = await testarPDF(primeira, segunda);
  expect(resultado.debitos).toHaveLength(2);
  expect(resultado.totais.porTributo).toEqual({ PIS: 200 });
  const mesmaPagina = await testarPDF(texto + "\n" + texto.slice(cabecalho.length));
  expect(mesmaPagina.totais.porTributo).toEqual({ PIS: 200 });
});

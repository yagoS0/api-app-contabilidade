import PDFDocument from 'pdfkit';
import {randomUUID,createHash} from 'node:crypto';
import {prisma as db} from '../../../../infrastructure/db/prisma.js';
import {comContextoSerpro} from '../../serpro/serproCallContext.js';
import {provisionarLpDaDeclaracao,reemitirDarfLp} from '../LucroPresumidoProvisaoService.js';
import {evidenciaDeclaracaoLp} from '../provaDeclaracaoLp.js';
import {emitirDarfDctfweb} from '../../serpro/SerproDctfwebService.js';
import {getGuidePdfBuffer} from '../../../../modules/guides/infrastructure/documentos/leituraPdfGuia.js';
import {autorizarEscritaLp} from '../autorizarEscritaLp.js';
jest.mock('../exigirRegimeLp.js',()=>({exigirRegimeLp:async(db,id)=>db.portalClient.findUnique({where:{id}})}));
jest.mock('../../serpro/SerproDctfwebService.js',()=>({...jest.requireActual('../../serpro/SerproDctfwebService.js'),emitirDarfDctfweb:jest.fn()}));
const pdf=texto=>new Promise(resolve=>{const d=new PDFDocument({compress:false}),parts=[];d.on('data',b=>parts.push(b));d.on('end',()=>resolve(Buffer.concat(parts)));d.text(texto);d.end();});
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
suite('LP57 declaração comprovada e documento independente',()=>{
 let p,u,e;const competencia='2026-08';
 beforeAll(()=>{const url=new URL(process.env.DATABASE_URL);if(url.hostname!=='127.0.0.1'||url.port!=='55490'||url.pathname!=='/altan_piloto_governance_test')throw Error('isolated PG required');});
 afterAll(()=>db.$disconnect());
 beforeEach(async()=>{
  u=await db.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',status:'active',accountType:'FIRM',role:'contador'}});
  p=await db.portalClient.create({data:{razao:'LP57 SYNTHETIC',cnpj:(BigInt('0x'+randomUUID().replace(/-/g,''))%100000000000000n).toString().padStart(14,'0')}});
  await db.companyFirmAccess.create({data:{companyId:p.id,userId:u.id,status:'ACTIVE',role:'ACCOUNTANT'}});
  e=evidenciaDeclaracaoLp(await pdf(`Relatório da Declaração Completa - DCTFWeb\nCNPJ\n${p.cnpj}\nPeríodo apuração\n08/2026\nNúmero do Recibo\nSYNTHETIC123\nTransmissão\n01/09/2026\n`+['8109|PIS','2172|COFINS','2089|IRPJ','2372|CSLL'].map(x=>{const[c,t]=x.split('|');return `Código da Receita\n${c}\nDescrição\n${t}\nDébito Apurado\n100,00\nSaldo a Pagar\n100,00\n`;}).join('')));
  emitirDarfDctfweb.mockReset();
 });
 const executar=fn=>comContextoSerpro({userId:u.id,origem:'LP57_SYNTHETIC'},fn);
 const criar=()=>executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia,evidencia:e}));
 test('LP59-01/03 principal individual antes DARF e preparação sem download',async()=>{
  const r=await criar(),g=await db.guide.findUnique({where:{id:r.guideId}});
  expect(g).toMatchObject({status:'PENDING',emailStatus:null,pdfBytes:null,paymentStatus:'OPEN'});
  expect(await db.accountingEntry.count({where:{sourceGuideId:g.id}})).toBe(4);
  await expect(getGuidePdfBuffer({...g,pdfBytes:Buffer.from(e.pdfBase64,'base64')})).rejects.toMatchObject({code:'GUIA_DOCUMENTO_INVALIDO'});
 });
 test('LP59-02 ausência de prova, digest ou identidade divergente não grava',async()=>{
  for(const evidencia of [{},{...e,sha256:'bad'}]) await expect(executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia,evidencia}))).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  await expect(executar(()=>provisionarLpDaDeclaracao({portalClientId:p.id,cnpj:p.cnpj,competencia:'2026-07',evidencia:e}))).rejects.toMatchObject({code:'LP_DECLARACAO_NAO_COMPROVADA'});
  expect(await db.guide.count({where:{portalClientId:p.id}})).toBe(0);
 });
 test('LP59-04/05/08 recuperar DARF conserva principal, ids e pagamento',async()=>{
  const r=await criar(),before=await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}});
  emitirDarfDctfweb.mockResolvedValue({cnpj:p.cnpj,competencia,pdfBuffer:await pdf('DARF SYNTHETIC'),valor:440,numeroDocumento:'SYNTHETIC',composicao:{itens:[{codigo:'8109',principal:100,juros:10,multa:0}]}});
  await executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId:r.guideId}));
  expect(await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}})).toEqual(before);
  const g=await db.guide.findUnique({where:{id:r.guideId}});expect(g.status).toBe('PROCESSED');expect(Number(g.valorOriginal)).toBe(400);expect(Number(g.valor)).toBe(440);expect(g.paymentStatus).toBe('OPEN');expect(g.hash).toHaveLength(64);
 });
 test('LP59-06 fechado salva prova e avisa sem lançamentos',async()=>{
  await db.companyMonthlyCircular.create({data:{portalClientId:p.id,competencia,fechadoContabilEm:new Date()}});
  const r=await criar();expect(r.warnings).toEqual([expect.objectContaining({code:'MES_FECHADO',companyId:p.id,competencia})]);expect(await db.accountingEntry.count({where:{portalClientId:p.id}})).toBe(0);
 });
 test('LP59-07 revogação depois rede conserva preparação e provisões',async()=>{
  const r=await criar(),before=await db.guide.findUnique({where:{id:r.guideId}});
  emitirDarfDctfweb.mockImplementation(async()=>{await db.companyFirmAccess.updateMany({where:{companyId:p.id},data:{status:'REMOVED'}});return {cnpj:p.cnpj,competencia,pdfBuffer:await pdf('SYNTHETIC DARF')};});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId:r.guideId}))).rejects.toMatchObject({code:'forbidden'});
  expect(await db.guide.findUnique({where:{id:r.guideId}})).toEqual(before);
 });
 test('LP59-07 CLIENT legítimo e revogado, contato sem usuário e revogado',async()=>{
  const r=await criar();
  const g=await db.guide.update({where:{id:r.guideId},data:{status:'PROCESSED',liberadaCliente:true}});
  const cliente=await db.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',accountType:'CLIENT',role:'cliente',status:'active'}});
  const link=await db.companyClientUser.create({data:{companyId:p.id,userId:cliente.id,status:'ACTIVE',role:'FINANCEIRO'}});
  await comContextoSerpro({userId:cliente.id},()=>db.$transaction(tx=>autorizarEscritaLp(tx,p.id,{guia:g})));
  await db.companyClientUser.update({where:{id:link.id},data:{status:'REMOVED'}});
  await expect(comContextoSerpro({userId:cliente.id},()=>autorizarEscritaLp(db,p.id,{guia:g}))).rejects.toMatchObject({code:'forbidden'});
  const contato=await db.contatoWhatsapp.create({data:{portalClientId:p.id,nome:'SYNTHETIC',telefoneE164:'+5511999999999',ativo:true,optInEm:new Date()}});
  await comContextoSerpro({userId:null},()=>db.$transaction(tx=>autorizarEscritaLp(tx,p.id,{guia:g,contatoId:contato.id})));
  await db.contatoWhatsapp.update({where:{id:contato.id},data:{ativo:false}});
  await expect(comContextoSerpro({userId:null},()=>autorizarEscritaLp(db,p.id,{guia:g,contatoId:contato.id}))).rejects.toMatchObject({code:'forbidden'});
 });
 test('LP59-07 alteração concorrente durante consulta impede aplicar DARF desatualizado',async()=>{
  const r=await criar();let winner;
  emitirDarfDctfweb.mockImplementation(async()=>{winner=await db.guide.update({where:{id:r.guideId},data:{reviewedAt:new Date()}});return {cnpj:p.cnpj,competencia,pdfBuffer:await pdf('DARF SYNTHETIC')};});
  await expect(executar(()=>reemitirDarfLp({portalClientId:p.id,competencia,guideId:r.guideId}))).rejects.toMatchObject({code:'GUIA_ALTERADA'});
  expect(await db.guide.findUnique({where:{id:r.guideId}})).toEqual(winner);
 });
 test('LP59-01 mistos preservam sete débitos mas só quatro provisões, inclusive replay',async()=>{
  const texto=(await (await import('pdf-parse')).default(Buffer.from(e.pdfBase64,'base64'))).text;
  const extras=['1099|CP SEGURADOS','3208|IRRF','9999|DESCONHECIDO'].map(x=>{const[c,t]=x.split('|');return `\nCódigo da Receita\n${c}\nDescrição\n${t}\nDébito Apurado\n30,00\nSaldo a Pagar\n30,00`;}).join('');
  e=evidenciaDeclaracaoLp(await pdf(texto+extras));const r=await criar();
  const before=await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}});
  expect(before.map(x=>x.eventType).sort()).toEqual(['DARF_COFINS','DARF_CSLL','DARF_IRPJ','DARF_PIS']);
  expect(before.every(x=>x.lines.every(l=>Number(l.valor)===100))).toBe(true);
  expect((await db.guide.findUnique({where:{id:r.guideId}})).extracted.composicao).toHaveLength(7);
  await criar();expect(await db.accountingEntry.findMany({where:{sourceGuideId:r.guideId},include:{lines:true},orderBy:{id:'asc'}})).toEqual(before);
 });
 test('LP59-03 histórico LP cancelado segue autorizado e íntegro',async()=>{
  const r=await criar(),bytes=await pdf('DARF SYNTHETIC HISTORICO');const hash=createHash('sha256').update(bytes).digest('hex');
  const g=await db.guide.update({where:{id:r.guideId},data:{status:'CANCELLED',pdfBytes:bytes,hash,extracted:{cancelamentoGuia:{autorId:u.id,canceladaEm:new Date().toISOString(),statusOriginal:'PROCESSED',hashOriginal:hash,sourceFileIdOriginal:`serpro:dctfweb:lp:${p.cnpj}:${competencia}`}}}});
  await expect(getGuidePdfBuffer(g)).rejects.toBeDefined();
  expect(await getGuidePdfBuffer(g,{autorId:u.id,historico:true})).toEqual(bytes);
 });
 test('LP59-01 declaração sem os quatro tributos não usa fallback DARF_OUTROS',async()=>{
  const texto=(await (await import('pdf-parse')).default(Buffer.from(e.pdfBase64,'base64'))).text;
  const cabecalho=texto.slice(0,texto.indexOf('Código da Receita'));
  e=evidenciaDeclaracaoLp(await pdf(cabecalho+'Código da Receita\n3208\nDescrição\nIRRF\nDébito Apurado\n100,00\nSaldo a Pagar\n100,00'));
  const r=await criar();expect(r.guideId).toBeTruthy();expect(await db.accountingEntry.count({where:{sourceGuideId:r.guideId}})).toBe(0);
  expect((await db.guide.findUnique({where:{id:r.guideId}})).extracted.composicao[0].tributo).toBe('IRRF');
 });
});

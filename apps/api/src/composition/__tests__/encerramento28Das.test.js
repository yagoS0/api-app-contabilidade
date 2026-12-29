import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
jest.mock('../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
import { disponibilidadeEnvioDas, revisaoConferenciaDas } from '../../modules/fiscal/publicPgdas.js';
import { exigirCustodiaDasVigente } from '../custodiaSn.js';
import { conferirDasManual } from '../conferenciaManualDas.js';
const date = new Date('2026-12-17T10:00:00.001Z');
function fixture() {
  const pdfBytes = Buffer.from('%PDF-synthetic-local');
  const guia = { id:'g', portalClientId:'p', competencia:'2026-11', tipo:'SIMPLES', source:'UPLOAD',
    status:'PROCESSED', valor:100, vencimento:new Date('2026-12-20'), updatedAt:date, pdfBytes,
    hash:createHash('sha256').update(pdfBytes).digest('hex') };
  guia.extracted = { conferenciaManualDas:{autorId:'contador',conferidaEm:date.toISOString(),revisao:revisaoConferenciaDas(guia),numeroDeclaracao:''} };
  const db = { user:{findUnique:jest.fn(async()=>({role:'contador',accountType:'FIRM',status:'active'}))}, companyFirmAccess:{findUnique:jest.fn(async()=>({role:'ACCOUNTANT',status:'ACTIVE'}))}, guide:{findUnique:jest.fn(async()=>structuredClone(guia)),updateMany:jest.fn(async()=>({count:1}))},
    companyMonthlyCircular:{findUnique:jest.fn(async()=>null)}, apuracaoSnapshot:{findUnique:jest.fn(async()=>null)},
    portalClient:{findUnique:jest.fn(async()=>({id:'p',cnpj:'11222333000181'}))},appSetting:{findMany:jest.fn(async()=>[]),create:jest.fn(async()=>({}))} };
  db.$transaction=jest.fn(async(fn,options)=>{expect(options).toEqual({isolationLevel:'Serializable'});return fn(db);});
  return {guia,db};
}
test('GMR01 manual conferida sem declaração externa ou usuário FIRM de job libera',async()=>{
  const {guia,db}=fixture(); expect(disponibilidadeEnvioDas(guia).estado).toBe('ENVIAR');
  await expect(exigirCustodiaDasVigente(guia,db)).resolves.toBeUndefined();
});
test.each(['hash','valor','vencimento','portalClientId','competencia'])('GMR02 alteração %s invalida conferência',campo=>{
  const {guia}=fixture(); guia[campo]=campo==='valor'?101:campo==='vencimento'?new Date('2026-12-21'):'alterado';
  expect(disponibilidadeEnvioDas(guia).estado).toBe('ATUALIZAR_DAS');
});
test('GMR03 reabertura só suspende DAS mensal do escopo afetado',()=>{
  const {guia}=fixture(); const snapshot={portalClientId:'p',competencia:'2026-11',estado:'aberta',idempotencyKey:'reaberta:r',numeroDeclaracao:'A'};
  expect(disponibilidadeEnvioDas(guia,{snapshot}).estado).toBe('RETIFICACAO_PENDENTE');
  expect(disponibilidadeEnvioDas({...guia,tipo:'INSS'},{snapshot}).estado).toBe('ENVIAR');
  expect(disponibilidadeEnvioDas({...guia,parcelaId:'parcela'},{snapshot}).estado).toBe('ENVIAR');
  expect(disponibilidadeEnvioDas(guia,{snapshot:{...snapshot,portalClientId:'outra'}}).estado).toBe('ATUALIZAR_DAS');
});
test('GMR05 confirmação retificadora invalida anterior mesmo antes sync circular e libera nova conferida',()=>{
  const {guia}=fixture(); guia.extracted.conferenciaManualDas.numeroDeclaracao='A';
  const circular={portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'A',serproLastSyncAt:new Date('2026-12-16')};
  const snapshot={portalClientId:'p',competencia:'2026-11',estado:'transmitida',numeroDeclaracao:'B',transmitidoEm:date,simulacaoSerpro:{_portalCalculo:{reaberturaReferencia:'reaberta:r'}}};
  expect(disponibilidadeEnvioDas(guia,{circular,snapshot}).estado).toBe('ATUALIZAR_DAS');
  guia.extracted.conferenciaManualDas.numeroDeclaracao='B'; expect(disponibilidadeEnvioDas(guia,{circular,snapshot}).estado).toBe('ENVIAR');
});
test.each(['transmitindo','erro_transmissao','calculada','fechada'])('GMR07 estado %s com anterior permanece pendente',estado=>{
 const {guia}=fixture(); expect(disponibilidadeEnvioDas(guia,{snapshot:{portalClientId:'p',competencia:'2026-11',numeroDeclaracao:'A',estado}}).estado).toBe('RETIFICACAO_PENDENTE');
});
test('GMR08 divergência externa invalida guia anterior',()=>{
 const {guia}=fixture(); expect(disponibilidadeEnvioDas(guia,{circular:{portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'B'}}).estado).toBe('ATUALIZAR_DAS');
});
test.each(['reabertura','hash','milissegundo','revisaoAusente'])('GMR09 revalidação recusa %s concorrente',async mode=>{
 const {guia,db}=fixture(); let count=0;
 if(mode==='reabertura')db.apuracaoSnapshot.findUnique.mockImplementation(async()=>++count===1?null:{portalClientId:'p',competencia:'2026-11',estado:'aberta',idempotencyKey:'reaberta:r',updatedAt:date});
 else db.guide.findUnique.mockImplementation(async()=>{const g=structuredClone(guia); if(++count>1){if(mode==='hash')g.hash='outro';else g.updatedAt=mode==='revisaoAusente'?null:new Date(date.getTime()+1);} return g;});
 await expect(exigirCustodiaDasVigente(guia,db)).rejects.toHaveProperty('code');
});
test('SELECT de envio sem PDF/source reidrata mas não aceita hash esperado obsoleto',async()=>{
 const {guia,db}=fixture(); const {pdfBytes,source,...select}=guia;
 await expect(exigirCustodiaDasVigente(select,db)).resolves.toBeUndefined();
 await expect(exigirCustodiaDasVigente({...select,hash:'velho'},db)).rejects.toHaveProperty('code','SN_DAS_CUSTODIA_PENDENTE');
});
test('PDF ausente conserva recusa nomeada',async()=>{
 const {guia,db}=fixture(); db.guide.findUnique.mockResolvedValue({...guia,pdfBytes:null});
 await expect(exigirCustodiaDasVigente(guia,db)).rejects.toHaveProperty('code','GUIA_SEM_PDF');
});
test('conferência usa PDF sem número declaração e grava prova auditada somente após confirmação',async()=>{
 const {guia,db}=fixture();
 guia.pdfBytes=await new Promise(resolve=>{const doc=new PDFDocument(),chunks=[];doc.on('data',c=>chunks.push(c));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.text('DAS manual conferido pelo contador');doc.end();});
 guia.hash=createHash('sha256').update(guia.pdfBytes).digest('hex'); delete guia.extracted.conferenciaManualDas;
 const input={guideId:'g',portalClientId:'p',autorId:'contador',user:{id:'contador',role:'contador',accountType:'FIRM'},revisao:date.toISOString(),hash:guia.hash,confirmado:true};
 await expect(conferirDasManual({...input,confirmado:false},db)).rejects.toHaveProperty('code'); expect(db.guide.updateMany).not.toHaveBeenCalled();
 await expect(conferirDasManual(input,db)).resolves.toMatchObject({ok:true,envio:{estado:'ENVIAR'}});
 db.companyFirmAccess.findUnique.mockResolvedValue(null);
 db.user.findUnique.mockResolvedValue({role:'contador',accountType:'FIRM',status:'inactive'});
 await expect(conferirDasManual(input,db)).rejects.toMatchObject({status:403,code:'forbidden'});
 expect(db.guide.updateMany).toHaveBeenCalledTimes(1);
 expect(db.appSetting.create).toHaveBeenCalledTimes(1); expect(db.guide.updateMany.mock.calls[0][0].data.extracted.conferenciaManualDas).toMatchObject({autorId:'contador',numeroDeclaracao:''});
});

test('GMR08 guarda usa índice efetivamente persistido, não apenas circular antiga',async()=>{
 const {guia,db}=fixture();db.appSetting.findMany.mockResolvedValue([{value:{versao:1,portalClientId:'p',competencia:'2026-11',cnpj:'11222333000181',servico:'CONSDECLARACAO13',numeroDeclaracao:'B',atorId:'contador',consultadoEm:'2026-12-17T12:00:00Z'}}]);
 await expect(exigirCustodiaDasVigente(guia,db)).rejects.toHaveProperty('code','SN_DAS_DESATUALIZADO');
 guia.extracted.conferenciaManualDas.numeroDeclaracao='B';await expect(exigirCustodiaDasVigente(guia,db)).resolves.toBeUndefined();
});
test('GMR08 indicação externa suspende até revisão nova e preserva anterior',()=>{
 const {guia}=fixture();guia.extracted.conferenciaManualDas.numeroDeclaracao='A';
 const circular={portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'A',metadata:{dasRetificacao:{estado:'PENDENTE',numeroDeclaracaoAnterior:'A'}}};
 expect(disponibilidadeEnvioDas(guia,{circular}).estado).toBe('RETIFICACAO_PENDENTE');
 circular.pgdasNumeroDeclaracao='B'; expect(disponibilidadeEnvioDas(guia,{circular}).estado).toBe('ATUALIZAR_DAS');
 guia.extracted.conferenciaManualDas.numeroDeclaracao='B';expect(disponibilidadeEnvioDas(guia,{circular}).estado).toBe('ENVIAR');
});

test('seleção documental manual usa a mesma referência de índice que a guarda',async()=>{
 const { validarDasManualPgdas }=await import('../documentosPgdas.js');
 const { documentosPgdas }=await import('../../modules/fiscal/domain/disponibilidadeDocumentosPgdas.js');
 const {guia}=fixture();guia.extracted.conferenciaManualDas.numeroDeclaracao='B';
 const circular={portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'A'};
 const consulta={portalClientId:'p',competencia:'2026-11',numeroDeclaracao:'B'};
 const prova=await validarDasManualPgdas(circular,guia,{id:'p'},'2026-11',{consulta});
 expect(prova).toMatchObject({guiaId:'g',numeroDeclaracao:'B'});
 expect(documentosPgdas(circular,guia,{dasManual:prova},{numeroDeclaracaoDas:'B'}).das).toBe(true);
 expect(disponibilidadeEnvioDas(guia,{circular,consulta}).estado).toBe('ENVIAR');
});

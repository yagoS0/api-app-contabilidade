// Execute the actual private coordinator body. Only unavailable external boundaries
// (sync and persistence) are injected; no string assertions or rewritten decisions.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {exigirCustodiaDas} from '../../../../../modules/fiscal/publicPgdas.js';
import {exigirCustodiaDasVigente} from '../../../../../composition/custodiaSn.js';
const source=readFileSync(resolve(__dirname,'../FechamentoService.js'),'utf8');
function load(db,sync){
 const body=source.slice(source.indexOf('async function sincronizarExtratoEGuia('),source.indexOf('export async function transmitirFechamento('))
  .replace('const { syncPgdasByCompetencia } = await import("../../../fiscal/serpro/SerproPgdasDeclaracaoService.js");','');
 return new Function('prisma','contextoSerproAtual','syncPgdasByCompetencia','consultarDisponibilidadePgdas','exigirCustodiaDas','exigirCustodiaDasVigente',body+';return sincronizarExtratoEGuia;')(db,()=>({}),sync,async()=>({extrato:true}),exigirCustodiaDas,exigirCustodiaDasVigente);
}
function guide(version){const pdfBytes=Buffer.from('%PDF-synthetic-'+version),hash=createHash('sha256').update(pdfBytes).digest('hex');return {id:'g',portalClientId:'p',competencia:'2026-10',tipo:'SIMPLES',source:'SERPRO',status:'PROCESSED',pdfBytes,hash,updatedAt:new Date(version==='A'?'2026-11-01':'2026-11-02'),emailStatus:'SENT',emailSentAt:new Date('2026-11-03'),emailAttempts:3,emailLastError:'history',extracted:{custodiaDas:{numeroDeclaracao:version,hash,portalClientId:'p',competencia:'2026-10'}}};}
test('P1 sync versionA cannot reopen email on replacementB of same Guide ID',async()=>{
 const synced=guide('A'),replacement=guide('B'),original=structuredClone(replacement);
 const db={$queryRaw:jest.fn(async()=>[{id:'circ'}]),guide:{findFirst:jest.fn(async()=>replacement),updateMany:jest.fn(async({data})=>{Object.assign(replacement,data);return {count:1};})}};
 db.$transaction=jest.fn(async(fn,options)=>{expect(options).toEqual({isolationLevel:'Serializable'});return fn(db);});
 const sync=jest.fn(async()=>({guide:synced,circular:{pgdasNumeroDeclaracao:'A'},company:{id:'p'}}));
 const result=await load(db,sync)({portalClientId:'p',competencia:'2026-10',liberarReenvio:true});
 expect(sync).toHaveBeenCalledTimes(1);expect(db.guide.findFirst).toHaveBeenCalledTimes(1);
 expect({writes:db.guide.updateMany.mock.calls.length,emailStatus:replacement.emailStatus,emailAttempts:replacement.emailAttempts,emailSentAt:replacement.emailSentAt}).toEqual({writes:0,emailStatus:original.emailStatus,emailAttempts:3,emailSentAt:original.emailSentAt});
 expect(result.guia.liberadaReenvio).not.toBe(true);
});
import {PrismaClient} from '@prisma/client';
import {randomUUID} from 'node:crypto';
const pgSuite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
pgSuite('real PostgreSQL closure version custody and concurrent connections',()=>{
 let db,other;
 beforeAll(()=>{const u=new URL(process.env.DATABASE_URL);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test')throw Error('isolated pilot required');db=new PrismaClient();other=new PrismaClient();});
 afterAll(async()=>{await db.$disconnect();await other.$disconnect();});
 test.each(['same','replaced-before','replaced-during','declaration-changed','declaration-lock'])('real private coordinator exact version: %s',async mode=>{
  const id=randomUUID();await db.portalClient.create({data:{id,razao:'SYNTHETIC RESIDUAL004',cnpj:BigInt('0x'+id.replace(/-/g,'').slice(0,10)).toString().padStart(14,'0')}});
  const seed=guide('A');delete seed.id;seed.portalClientId=id;seed.hash=createHash('sha256').update(id).digest('hex');seed.pdfBytes=Buffer.from('%PDF-'+id);seed.hash=createHash('sha256').update(seed.pdfBytes).digest('hex');seed.extracted.custodiaDas={...seed.extracted.custodiaDas,portalClientId:id,hash:seed.hash};
  const saved=await db.guide.create({data:seed});
  const circular=await db.companyMonthlyCircular.create({data:{portalClientId:id,competencia:'2026-10',pgdasNumeroDeclaracao:'A'}});
  let replacement,lockFailure;
  const replace=async()=>{const bytes=Buffer.from('%PDF-B-'+id),hash=createHash('sha256').update(bytes).digest('hex');replacement=await other.guide.update({where:{id:saved.id},data:{pdfBytes:bytes,hash,extracted:{custodiaDas:{...seed.extracted.custodiaDas,hash,numeroDeclaracao:'B'}}}});};
  if(mode==='replaced-before')await replace();
  if(mode==='declaration-changed')await other.companyMonthlyCircular.update({where:{id:circular.id},data:{pgdasNumeroDeclaracao:'B'}});
  const wrapped={$transaction:(fn,options)=>db.$transaction(async tx=>{
   let once=false;
   const proxy=new Proxy(tx,{get(target,key){if(key==='guide')return new Proxy(target.guide,{get(model,method){if(method==='findFirst')return async args=>{
    const value=await model.findFirst(args);
    if(!once){once=true;if(mode==='replaced-during')await replace();
     if(mode==='declaration-lock')try{await other.$transaction(async t=>{await t.$executeRawUnsafe("SET LOCAL lock_timeout = '100ms'");await t.companyMonthlyCircular.update({where:{id:circular.id},data:{pgdasNumeroDeclaracao:'B'}});});}catch(error){lockFailure=error;}
    }return value;
   };const value=model[method];return typeof value==='function'?value.bind(model):value;}});const value=target[key];return typeof value==='function'?value.bind(target):value;}});
   return fn(proxy);
  },options)};
  const result=await load(wrapped,async()=>({guide:saved,circular:{pgdasNumeroDeclaracao:'A'},company:{id}}))({portalClientId:id,competencia:'2026-10',liberarReenvio:true});
  const after=await db.guide.findUnique({where:{id:saved.id}});
  if(['same','declaration-lock'].includes(mode)){expect(result.guia.liberadaReenvio).toBe(true);expect(after).toMatchObject({hash:saved.hash,emailStatus:'PENDING',emailAttempts:0,emailSentAt:null});}
  else{expect(result.guia.skipped).toBe(true);expect(after).toEqual(replacement||saved);}
  if(mode==='declaration-lock'){expect(lockFailure).toBeDefined();expect(String(lockFailure.message)).toMatch(/lock timeout|55P03/);expect((await db.companyMonthlyCircular.findUnique({where:{id:circular.id}})).pgdasNumeroDeclaracao).toBe('A');}
 });
});
test('recusa após transmissão não copia dados financeiros no retorno nem tenta outra captura', async () => {
  const sync=jest.fn(async()=>({guideFetchError:{code:'forbidden',message:'privado'},circular:{receitaBruta:500,dasTotal:65}}));
  const out=await load({},sync)({portalClientId:'p',competencia:'2026-10'});
  expect(out.guia).toMatchObject({code:'forbidden',skipped:true});
  expect(out.extrato).toMatchObject({skipped:true});
  expect(JSON.stringify(out)).not.toMatch(/privado|receitaBruta|dasTotal/);
  expect(sync).toHaveBeenCalledTimes(1);
});

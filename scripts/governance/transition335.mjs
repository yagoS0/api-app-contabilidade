// Temporary PR 335 entry point. Only the official adapter may issue a new receipt.
import {readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash, createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import assert from 'node:assert/strict';
import {reviewCommittedRemote,createCodexAdapter,schemas} from './orchestrate.mjs';
import {reviewJobs} from './check.mjs';

const here=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const dir='C:/Users/yagoa/Documents/Codex/altan-fase6/adendo/confirmacao-409/transicao335', source=dir+'/../governanca-final', ledger=dir+'/journal';
const pub=createPublicKey({key:Buffer.from('MCowBQYDK2VwAyEAveWj3Ph3KTm9vI/ulr1Vmhd/Dzjb2v4PQIZG9Zwjs78=','base64'),format:'der',type:'spki'});
const sha=x=>createHash('sha256').update(x).digest('hex');
const hash=x=>sha(JSON.stringify(x));
const read=p=>readFileSync(p,'utf8').replace(/^\uFEFF/,'');
const file=p=>sha(readFileSync(p));
const json=p=>JSON.parse(read(p));
const git=(...a)=>execFileSync('git',a,{cwd:here,encoding:'utf8'}).trim();
const domains='accounting api commercial communication data documentation fiscal governance guides operations portal web'.split(' ');
export const plan335=[...domains.map(d=>({role:'altan_domain_reviewer',domains:[d]})),
  ...['backend','data','ui','ux','system'].map(k=>({role:'altan_'+k+'_reviewer',domains}))];
const fields=['domain','contract','source','consumer','tests','assessment','verdict'];
const segment={type:'object',additionalProperties:false,required:fields,
 properties:Object.fromEntries(fields.map(k=>[k,k==='verdict'?schemas.reviewer.properties.verdict:{type:'string'}]))};
const schema={...schemas.reviewer,required:[...schemas.reviewer.required,'segments'],
 properties:{...schemas.reviewer.properties,segments:{type:'array',items:segment}}};

export function consolidate(job,result){
  assert.deepEqual(Object.keys(result).sort(),[...schema.required].sort());
  assert.equal(result.verdict,'approved','non-approval blocks consolidation');
  assert.ok(typeof result.summary==='string' && result.summary.trim());
  assert.ok(Array.isArray(result.findings)&&result.findings.every(f=>typeof f==='string'));
  assert.deepEqual([...result.reviewedDomains].sort(),[...job.domains].sort());
  assert.ok(Array.isArray(result.segments)&&Array.isArray(result.reviewedDomains));
  assert.deepEqual(result.segments.map(s=>s.domain).sort(),[...job.domains].sort());
  for(const s of result.segments){
    assert.deepEqual(Object.keys(s).sort(),[...fields].sort());
    assert.equal(s.verdict,'approved');
    for(const k of fields)assert.ok(typeof s[k]==='string' && s[k].trim(),'missing '+k);
    assert.match(s.source,/\d/,'source needs line reference');
    assert.match(s.tests,/\d/,'test needs batch, line or log reference');
  }
  return result;
}
export function contextId(identity,job,prior){
  return hash({identity,job,dependencies:prior.map(hash)});
}
export function reusable(history,id,job){
  assert.ok(!history.some(e=>e.type==='blocked'),'material rejection');
  const last=history.filter(e=>e.index===id.index).at(-1);
  if(last?.type!=='approved'||last.context!==id.context)return null;
  return consolidate(job,last.result);
}
export function validateChain(entries,key,anchor){
  let prev='initial',calls=0;
  for(const {data,signature} of entries){
    assert.ok(verify(null,Buffer.from(JSON.stringify(data)),key,Buffer.from(signature,'base64')),'invalid signature');
    assert.equal(data.prev,prev);
    if(data.type==='dispatch')assert.ok(++calls<=17,'budget exhausted');
    else {
      const start=entries[data.position-1]?.data;
      assert.ok(start?.type==='dispatch'&&start.index===data.index&&start.context===data.context&&start.prefix===data.prefix);
    }
    prev=hash({data,signature});
  }
  assert.equal(prev,anchor,'external custody anchor mismatch');
  return calls;
}
function loadKey(){
  const cmd="Add-Type -AssemblyName System.Security;[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes('"+dir+"/assinatura.dpapi'),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))";
  const key=createPrivateKey({format:'der',type:'pkcs8',key:Buffer.from(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{encoding:'utf8'}).trim(),'base64')});
  assert.ok(createPublicKey(key).equals(pub));
  return key;
}
function journal(anchor){
  mkdirSync(ledger,{recursive:true});
  const entries=readdirSync(ledger).sort().map((f,i)=>{
    assert.equal(f,String(i).padStart(3,'0')+'.json');
    const entry=json(resolve(ledger,f)); assert.equal(entry.data.position,i); return entry;
  });
  let calls=validateChain(entries,pub,anchor);
  const key=loadKey(), history=entries.map(e=>e.data);
  for(const [i,e] of history.entries()){
    if(e.type==='approved')assert.deepEqual(proof(e.prefix,e.result),e.proof);
    if(e.type==='dispatch' && history[i+1]?.type!=='dispatch' && history[i+1])continue;
    if(e.type==='dispatch' && existsSync(e.prefix+'.result.json')){
      const r=json(e.prefix+'.result.json');
      assert.ok(r.verdict!=='rejected'&&!r.segments?.some(s=>s.verdict==='rejected'),'unfinished rejection');
    }
  }
  return {history,append(event){
    if(event.type==='dispatch')assert.ok(++calls<=17,'44/44');
    const data={...event,position:history.length,prev:anchor,at:new Date().toISOString()};
    const entry={data,signature:sign(null,Buffer.from(JSON.stringify(data)),key).toString('base64')};
    writeFileSync(resolve(ledger,String(data.position).padStart(3,'0')+'.json'),JSON.stringify(entry),{flag:'wx',flush:true});
    anchor=hash(entry); history.push(data);
    console.log(JSON.stringify({anchor,index:data.index,event:data.type,consumed:27+calls,at:data.at}));
  }};
}
function proof(prefix,result){
  const events=read(prefix+'.stdout.log').trim().split(/\r?\n/).map(x=>JSON.parse(x));
  assert.equal(events.at(-1).type,'turn.completed');
  const msg=events.filter(x=>x.type==='item.completed'&&x.item.type==='agent_message').at(-1);
  assert.deepEqual(JSON.parse(msg.item.text),result);
  assert.deepEqual(json(prefix+'.result.json'),result);
  return ['.direct.txt','.schema.json','.stdout.log','.stderr.log','.result.json'].map(s=>file(prefix+s));
}
function preflight(){
  const path=source+'/custodia.json';
  assert.equal(file(path),'6a3df82e0e4525b788cb61a88751e01f6601685427f96eceabd81e6394d361d4');
  const c=json(path);
  for(const a of c.arquivos)assert.equal(file(a.arquivo),a.sha256.toLowerCase());
  for(const a of json(dir+'/../custodia.json').files)assert.equal(file(a.file),a.sha256.toLowerCase());
  assert.equal(new Set(c.local.map(g=>g.id)).size,7);
  assert.ok(c.local.every(g=>g.sha===c.sha&&g.code===0&&!g.timedOut&&g.status==='passou'));
  const packets=[...domains.map(d=>'recortes/'+d+'.md'),'recortes/indice.tsv','autorizacao.md'];
  const inputs=packets.map(p=>file(dir+'/'+p));
  assert.equal(hash(inputs),'7d2409ecee5627820617f656d5ac6c5dd71b855bbfd4cb8076a223f96032caf6');
  return {c,inputs};
}
async function main(){
  const [approved,anchor]=process.argv.slice(2);
  assert.match(approved||'',/^[a-f0-9]{40}$/);
  const check=()=>{assert.equal(git('rev-parse','HEAD'),approved);assert.equal(git('status','--porcelain'),'');};
  check();
  const {c,inputs}=preflight();
  if(anchor==='--preflight'){
    loadKey();
    console.log(JSON.stringify({sha:c.sha,local:c.local.length,inputs:inputs.length,publicKeyVerified:true}));
    return;
  }
  const root=process.cwd(), original=createCodexAdapter(), prior=[];
  const request=read(source+'/pedido.md')+'\n'+read(dir+'/autorizacao.md');
  let book;
  async function adapter(args){
    const state=json(resolve(args.runDir,'state.json')), index=prior.length, job=plan335[index];
    assert.deepEqual(state.remote,c.remote);
    assert.deepEqual(reviewJobs(state.impact),plan335);
    assert.equal(args.kind,'reviewer');
    assert.deepEqual({role:args.role,domains:args.domains},job);
    assert.equal(state.operationalReference.sha256,'8dbbfcbfbcf94ec8477b4e2227270dc0092be8b810c7fc8f1a1db66aa7b3d740');
    check(); assert.deepEqual(preflight().inputs,inputs);
    book??=journal(anchor);
    const context=contextId({approved,inputs,remote:c.remote,request,fp:state.rounds[0].fingerprint,policy:state.operationalReference},job,prior);
    const prefix=resolve(args.runDir,args.callId);
    const id={index,context,prefix};
    assert.ok(!book.history.some(e=>e.type==='blocked'),'material rejection');
    const old=reusable(book.history,id,job);
    if(old){
      const origin=book.history.filter(e=>e.index===index).at(-1);
      writeFileSync(prefix+'.restored.json',JSON.stringify({context,origin:origin.prefix,position:origin.position}),{flag:'wx'});
      prior.push(old); return old;
    }
    const prompt=args.prompt+'\nTRANSIÇÃO #335. Leia primeiro os recortes em '+dir+'/recortes/ para '+job.domains.map(d=>d+'.md').join(', ')+'. Use indice.tsv na mesma pasta. Examine por pequenas faixas de linhas, filtre os testes por nome e lote. Evite saídas integrais e truncamento. Inspecione os contratos no código e os consumidores reais. Dentro desta única execução entregue uma análise segments para cada domínio atribuído, com contract, source (arquivo e linha numérica), consumer, tests (lote, linha ou referência numérica do log), assessment e verdict. Registre exceções e não impacto com provas. Falha material exige rejected. Lacuna exige inconclusive. Não afirme cobertura ausente. Cada aprovação exige todos os segmentos completos e favoráveis. A revisão sistêmica deve confrontar as 16 anteriores.';
    writeFileSync(prefix+'.direct.txt',prompt,{flag:'wx'});
    book.append({...id,type:'dispatch'});
    const result=await original({...args,prompt,schema});
    const evidence=proof(prefix,result);
    if(result.verdict==='rejected'||result.segments?.some(s=>s.verdict==='rejected')){
      book.append({...id,type:'blocked',result,proof:evidence}); throw Error('material rejection');
    }
    if(result.verdict!=='approved'){
      book.append({...id,type:'inconclusive',result,proof:evidence}); throw Error('inconclusive: stop before next dispatch');
    }
    consolidate(job,result); check(); assert.deepEqual(preflight().inputs,inputs);
    book.append({...id,type:'approved',result,proof:evidence});
    prior.push(result);
    return result;
  }
  const {base,repository,runId:remoteRun,trustedGovernance}=c.remote;
  const state=await reviewCommittedRemote({root,request,base,repository,remoteRun,trustedGovernance,adapter});
  console.log(JSON.stringify({status:state.status,error:state.error,runDir:state.runDir,approved:prior.length}));
  if(state.status!=='ready_for_human')process.exitCode=1;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1});

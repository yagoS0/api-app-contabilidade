import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createCodexAdapter,schemas} from './orchestrate.mjs';
import {verifyGitHubEvidence,recheckGitHubEvidence,clean} from './remote-evidence.mjs';
import {digest,validateCatalog,unitContext,consolidateUnits,openUnitJournal,withUnitLock} from './review-units.mjs';
const fileHash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
async function executeUnits({root,catalog,adoption,publicKey,signEvent,journalDirectory,anchor,runDir,remote,authors,
 adapter=createCodexAdapter(),maxNewCalls=24,timeoutMs=600000}) {
 validateCatalog(catalog);clean(root);
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 assert.equal(catalog.candidate,head,'catalog candidate differs from actual HEAD');
 assert.ok(verify(null,Buffer.from(JSON.stringify(adoption.data)),publicKey,Buffer.from(adoption.signature,'base64')),'adoption signature');
 assert.equal(adoption.data.catalog,digest(catalog));assert.equal(adoption.data.state,'adopted');
 for(const evidence of [adoption.data.independentReview,adoption.data.complexDomainProof]){
  assert.ok(evidence && evidence.path && evidence.hash);assert.equal(fileHash(evidence.path),evidence.hash,'adoption evidence changed');
  const receipt=JSON.parse(readFileSync(evidence.path,'utf8'));
  assert.ok(verify(null,Buffer.from(JSON.stringify(receipt.data)),publicKey,Buffer.from(receipt.signature,'base64')),'adoption evidence signature');
  assert.equal(receipt.data.result,'approved');assert.equal(receipt.data.governance,remote.trustedGovernance);assert.ok(!authors.includes(receipt.data.reviewer));
 }
 assert.ok(Number.isInteger(maxNewCalls)&&maxNewCalls>0&&maxNewCalls<=24);
 const verified=await verifyGitHubEvidence({root,...remote,base:catalog.base});
 assert.equal(verified.provenance.head,catalog.candidate);assert.equal(verified.provenance.base,catalog.base);
 const book=await openUnitJournal(journalDirectory,publicKey,anchor);
 const unfinished=book.entries.filter(e=>e.data.type==='dispatch'&&!book.entries.some(x=>x.data.type==='result'&&x.data.receipt.data.executionPrefix===e.data.prefix));
 if(unfinished.length)return {state:'environment_blocked',reason:'unreconciled_dispatch',anchor,pending:unfinished.map(e=>e.data.prefix)};
 const fingerprints=()=>Object.fromEntries([...new Set(catalog.contracts.flatMap(c=>[...c.files,...c.consumers,...c.evidence]))].map(p=>[p,fileHash(resolve(root,p))]));
 const inputs=fingerprints();mkdirSync(runDir,{recursive:true});
 const active=new Map();
 for(const entry of book.entries) if(entry.data.type==='result')active.set(entry.data.receipt.data.unitId,entry.data.receipt);
 const proof=r=>{
  const p=r.data.executionPrefix;
  const events=readFileSync(p+'.stdout.log','utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(events.at(-1).type,'turn.completed');
  const message=events.filter(e=>e.type==='item.completed'&&e.item.type==='agent_message').at(-1);
  const result=JSON.parse(readFileSync(p+'.result.json','utf8'));
  assert.deepEqual(JSON.parse(message.item.text),result);
  assert.equal(r.data.result,result.verdict);assert.equal(r.data.summary,result.summary);assert.deepEqual(r.data.risks,result.findings);
  const thread=events.find(e=>e.type==='thread.started');assert.equal(r.data.reviewer,thread?.thread_id,'reviewer identity mismatch');
  assert.deepEqual(result.segments.map(s=>s.contract).sort(),[...r.data.contracts].sort());
  for(const s of result.segments){assert.ok(s.source.trim()&&s.consumer.trim()&&s.evidence.trim()&&s.assessment.trim());if(r.data.result==='approved')assert.equal(s.verdict,'approved');}
  return digest(['.schema.json','.stdout.log','.stderr.log','.result.json'].map(s=>fileHash(p+s)))===r.data.proof;
 };
 const consolidate=()=>consolidateUnits(catalog,[...active.values()],{publicKey,authors,inputs,verifyProof:proof});
 let state=consolidate();
 const previousDispatches=book.entries.filter(e=>e.data.type==='dispatch').length;
 for(const unit of catalog.units) {
  if(state.approved.includes(unit.id))continue;
  if(!unit.dependsOn.every(id=>state.approved.includes(id)))continue;
  const count=book.entries.filter(e=>e.data.type==='dispatch').length;
  assert.ok(count<24&&count-previousDispatches<maxNewCalls,'review budget exhausted');
  const hashes=Object.fromEntries([...active].filter(([id])=>state.approved.includes(id)).map(([id,r])=>[id,digest(r)]));
  const context=unitContext(catalog,unit,inputs,hashes);
  const callId=String(count+1).padStart(3,'0')+'-'+unit.id;
  const prefix=resolve(runDir,callId);
  anchor=await book.append({type:'dispatch',unit:unit.id,context,base:catalog.base,candidate:catalog.candidate,prefix},signEvent);
  const contracts=catalog.contracts.filter(c=>unit.contracts.includes(c.id));
  const prompt=`Independent read-only reviewer. Do not delegate, edit, launch controller, run regressions or invoke providers. Review cumulative ${catalog.base}..${catalog.candidate}. Specialty ${unit.specialty}. Cover every listed contract, dependencies and concrete consumers, inspecting code and tests. Missing evidence is inconclusive, material defect is rejected. No approval by test counts. Explain file/line evidence for EACH contract in summary. Contract scope: ${JSON.stringify(contracts)}. Prior dependent receipts: ${JSON.stringify(unit.dependsOn.map(id=>active.get(id)))}. Authenticated gates: ${JSON.stringify(verified.provenance)}.`;
  writeFileSync(prefix+'.prompt.txt',prompt,{flag:'wx'});
  const fields={contract:{type:'string'},source:{type:'string'},consumer:{type:'string'},evidence:{type:'string'},assessment:{type:'string'},verdict:{type:'string',enum:['approved','inconclusive','rejected']}};
  const schema={...schemas.reviewer,required:[...schemas.reviewer.required,'segments'],properties:{...schemas.reviewer.properties,segments:{type:'array',items:{type:'object',additionalProperties:false,required:Object.keys(fields),properties:fields}}}};
  let result;
  try {result=await adapter({kind:'reviewer',role:'altan_'+(unit.specialty==='domain'?'domain':unit.specialty)+'_reviewer',domains:[...new Set(contracts.map(c=>c.domain))],root,runDir,callId,prompt,schema,timeoutMs});}
  catch(error){anchor=await book.append({type:'environment_blocked',unit:unit.id,message:error.message},signEvent);return {state:'environment_blocked',anchor};}
  clean(root);assert.deepEqual(fingerprints(),inputs,'inputs changed during review');
  const data={unitId:unit.id,reviewer:JSON.parse(readFileSync(prefix+'.stdout.log','utf8').split(/\r?\n/).find(line=>line.includes('thread.started'))).thread_id,competence:unit.specialty,executedAt:new Date().toISOString(),context,base:catalog.base,candidate:catalog.candidate,policy:catalog.policy,scope:unit.scope,proof:digest(['.schema.json','.stdout.log','.stderr.log','.result.json'].map(s=>fileHash(prefix+s))),executionPrefix:prefix,contracts:unit.contracts,result:result.verdict,risks:result.findings,reservations:[],summary:result.summary};
  const receipt={data,signature:await signEvent(data)};assert.ok(proof(receipt));
  anchor=await book.append({type:'result',receipt},signEvent);active.set(unit.id,receipt);state=consolidate();
  if(result.verdict!=='approved')return {...state,anchor};
 }
 await recheckGitHubEvidence(root,verified);
 return {...state,anchor};
}

export async function runUnits(options){mkdirSync(options.journalDirectory,{recursive:true});return withUnitLock(resolve(options.journalDirectory,'execution.lock'),()=>executeUnits(options));}

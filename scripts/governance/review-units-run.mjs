import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createCodexAdapter,schemas} from './orchestrate.mjs';
import {verifyGitHubEvidence,recheckGitHubEvidence,clean,githubClient} from './remote-evidence.mjs';
import {digest,validateCatalog,unitContext,consolidateUnits,openUnitJournal,withUnitLock,validateUnitBindings} from './review-units.mjs';
import {validateHumanReview} from './review-units-human.mjs';
const fileHash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
async function executeUnits({root,catalog,adoption,publicKey,signEvent,journalDirectory,anchor,runDir,remote,authors,
 onAnchor=()=>{},humanReviews={},verifyRemote=verifyGitHubEvidence,recheckRemote=recheckGitHubEvidence,adapter=createCodexAdapter(),maxNewCalls=24,timeoutMs=600000}) {
 validateCatalog(catalog);clean(root);
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 assert.equal(catalog.candidate,head,'catalog candidate differs from actual HEAD');
 assert.ok(verify(null,Buffer.from(JSON.stringify(adoption.data)),publicKey,Buffer.from(adoption.signature,'base64')),'adoption signature');
 assert.equal(adoption.data.catalog,digest(catalog));assert.ok(['pilot-only','adopted'].includes(adoption.data.state));
 assert.equal(remote.trustedGovernance,adoption.data.ciGovernance);
 const pilot=adoption.data.state==='pilot-only';let complexProof;
 const pilotScope=pilot?catalog.pilots?.find(p=>p.id===adoption.data.pilotScope):null;
 if(pilot){assert.ok(pilotScope);assert.deepEqual(adoption.data.pilotUnits,pilotScope.units);assert.ok(pilotScope.contracts.length>=2);}
 const selected=pilot?catalog.units.filter(u=>pilotScope.units.includes(u.id)):catalog.units;
 if(pilot){assert.ok(selected.length>=2&&selected.length===pilotScope.units.length);assert.ok(selected.every(u=>u.specialty==='domain'));}

 for(const evidence of [adoption.data.independentReview,...(pilot?[]:[adoption.data.complexDomainProof])]){
  assert.ok(evidence && evidence.path && evidence.hash);assert.equal(fileHash(evidence.path),evidence.hash,'adoption evidence changed');
  const receipt=JSON.parse(readFileSync(evidence.path,'utf8'));
  assert.ok(verify(null,Buffer.from(JSON.stringify(receipt.data)),publicKey,Buffer.from(receipt.signature,'base64')),'adoption evidence signature');
  assert.equal(receipt.data.result,'approved');assert.equal(receipt.data.governance,adoption.data.governance);assert.ok(!authors.includes(receipt.data.reviewer));
  if(evidence===adoption.data.independentReview){const proof=receipt.data.executionProof;assert.ok(proof?.path&&proof?.hash);assert.equal(fileHash(proof.path),proof.hash);const actual=JSON.parse(readFileSync(proof.path,'utf8'));assert.equal(actual.source,'collaboration');assert.equal(actual.reviewer,receipt.data.reviewer);assert.equal(actual.reviewedCommit,adoption.data.governance);assert.equal(actual.result,'approved');assert.ok(actual.summary?.trim()&&actual.scope?.length&&actual.executedAt);}
  if(evidence===adoption.data.complexDomainProof){assert.equal(receipt.data.kind,'complex-domain');assert.match(receipt.data.anchor,/^[a-f0-9]{64}$/);assert.ok(receipt.data.units.length>=2);complexProof=receipt.data;}
 }
 assert.ok(Number.isInteger(maxNewCalls)&&maxNewCalls>0&&maxNewCalls<=24);
 const verified=await verifyRemote({root,...remote,base:catalog.base});
 assert.equal(verified.provenance.head,catalog.candidate);assert.equal(verified.provenance.base,catalog.base);
 const book=await openUnitJournal(journalDirectory,publicKey,anchor);
 const unfinished=validateUnitBindings(book.entries);
 if(unfinished.length)return {state:'environment_blocked',reason:'unreconciled_dispatch',anchor,pending:unfinished.map(e=>e.prefix)};
 const fingerprints=()=>Object.fromEntries([...new Set(catalog.contracts.flatMap(c=>[...c.files,...c.consumers,...c.evidence]))].map(p=>[p,fileHash(resolve(root,p))]));
 const inputs=fingerprints();mkdirSync(runDir,{recursive:true});
 const active=new Map();
 for(const entry of book.entries) if(entry.data.type==='result')active.set(entry.data.receipt.data.unitId,entry.data.receipt);
 const humanProofs=new Map();
 const loadHuman=async(reference,unit)=>{
  assert.equal(reference.repository,remote.repository);assert.equal(Number(reference.pr),Number(verified.provenance.prNumber));
  assert.ok(Number.isInteger(reference.reviewId)&&reference.reviewId>0);
  const review=await githubClient(root)(`repos/${reference.repository}/pulls/${reference.pr}/reviews/${reference.reviewId}`);
  const reviewer=adoption.data.humanReviewers?.find(r=>r.login===review.user?.login);assert.ok(reviewer,'human reviewer not qualified in adoption');
  const result=validateHumanReview(review,{candidate:catalog.candidate,reviewer,competence:unit.specialty,authors,unit});
  humanProofs.set(digest(reference),{review,result});return {review,result};
 };
 for(const r of active.values())if(r.data.humanReview)await loadHuman(r.data.humanReview,catalog.units.find(u=>u.id===r.data.unitId));
 const proof=r=>{
  if(r.data.humanReview){const {review,result}=humanProofs.get(digest(r.data.humanReview));assert.equal(r.data.reviewer,review.user.login);assert.equal(r.data.result,result.verdict);assert.equal(r.data.summary,result.summary);assert.deepEqual(r.data.risks,result.findings);return digest(review)===r.data.proof;}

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
 if(!pilot){const boundary=book.entries.findIndex(e=>digest(e)===complexProof.anchor);assert.ok(boundary>=0,'pilot anchor absent from journal');const prefixResults=book.entries.slice(0,boundary+1).filter(e=>e.data.type==='result').map(e=>digest(e.data.receipt));assert.ok(complexProof.receipts.every(hash=>prefixResults.includes(hash)),'pilot receipt outside authenticated prefix');const scope=catalog.pilots.find(p=>p.id===complexProof.scope);assert.ok(scope);assert.deepEqual(complexProof.units,scope.units);assert.ok(complexProof.units.every(id=>state.approved.includes(id)),'complex-domain proof requires actual authenticated completed units');assert.deepEqual(complexProof.receipts,complexProof.units.map(id=>digest(active.get(id))));}
 if(pilot)assert.ok(pilotScope.contracts.every(id=>selected.some(u=>u.contracts.includes(id))),'pilot omits mandatory contracts');
 const previousDispatches=book.entries.filter(e=>e.data.type==='dispatch').length;
 for(const unit of selected) {
  if(state.approved.includes(unit.id))continue;
  if(!unit.dependsOn.every(id=>state.approved.includes(id)))continue;
  const count=book.entries.filter(e=>e.data.type==='dispatch').length;
  assert.ok(count<24&&count-previousDispatches<maxNewCalls,'review budget exhausted');
  const hashes=Object.fromEntries([...active].filter(([id])=>state.approved.includes(id)).map(([id,r])=>[id,digest(r)]));
  const context=unitContext(catalog,unit,inputs,hashes);
  const callId=String(count+1).padStart(3,'0')+'-'+unit.id;
  const prefix=resolve(runDir,callId);
  anchor=await book.append({type:'dispatch',unit:unit.id,context,base:catalog.base,candidate:catalog.candidate,prefix},signEvent);await onAnchor(anchor);
  const contracts=catalog.contracts.filter(c=>unit.contracts.includes(c.id));
  const packet=contracts.map(c=>({id:c.id,scope:c.scope,subcontracts:c.subcontracts,acceptance:c.acceptance,interfaces:c.interfaces?.filter(i=>!unit.focusSources||unit.focusSources.includes(i.file)),evidence:c.evidence}));
  const prompt=`Independent read-only reviewer. Do not delegate, edit, launch controller, run regressions or invoke providers. Review cumulative ${catalog.base}..${catalog.candidate}. Specialty ${unit.specialty}. Cover every listed contract, dependencies and concrete consumers, inspecting code and tests. Missing evidence is inconclusive, material defect is rejected. No approval by test counts. Explain file/line evidence for EACH contract in summary. Contract scope: ${JSON.stringify(packet)}. Review mode ${unit.reviewMode}; acceptance ${unit.acceptance}. Prior authenticated dependent reviews: ${JSON.stringify(unit.dependsOn.map(id=>({unit:id,digest:digest(active.get(id)),summary:active.get(id).data.summary,proof:active.get(id).data.proof,prefix:active.get(id).data.executionPrefix})))}. Authenticated gates: ${JSON.stringify(verified.provenance)}.`;
  writeFileSync(prefix+'.prompt.txt',prompt,{flag:'wx'});
  const fields={contract:{type:'string'},source:{type:'string'},consumer:{type:'string'},evidence:{type:'string'},assessment:{type:'string'},verdict:{type:'string',enum:['approved','inconclusive','rejected']}};
  const schema={...schemas.reviewer,required:[...schemas.reviewer.required,'segments'],properties:{...schemas.reviewer.properties,segments:{type:'array',items:{type:'object',additionalProperties:false,required:Object.keys(fields),properties:fields}}}};
  let result,human;
  try {if(humanReviews[unit.id]){human=await loadHuman(humanReviews[unit.id],unit);result=human.result;}else result=await adapter({kind:'reviewer',role:'altan_'+(unit.specialty==='domain'?'domain':unit.specialty)+'_reviewer',domains:[...new Set(contracts.map(c=>c.domain))],root,runDir,callId,prompt,schema,timeoutMs});}
  catch(error){anchor=await book.append({type:'environment_blocked',unit:unit.id,message:error.message},signEvent);await onAnchor(anchor);return {state:'environment_blocked',anchor};}
  clean(root);assert.deepEqual(fingerprints(),inputs,'inputs changed during review');
  const data={unitId:unit.id,reviewer:human?human.review.user.login:JSON.parse(readFileSync(prefix+'.stdout.log','utf8').split(/\r?\n/).find(line=>line.includes('thread.started'))).thread_id,competence:unit.specialty,executedAt:new Date().toISOString(),context,base:catalog.base,candidate:catalog.candidate,policy:catalog.policy,scope:unit.scope,proof:human?digest(human.review):digest(['.schema.json','.stdout.log','.stderr.log','.result.json'].map(s=>fileHash(prefix+s))),executionPrefix:prefix,...(human?{humanReview:humanReviews[unit.id]}:{}),contracts:unit.contracts,result:result.verdict,risks:result.findings,reservations:[],summary:result.summary};
  const receipt={data,signature:await signEvent(data)};assert.ok(proof(receipt));
  anchor=await book.append({type:'result',receipt},signEvent);await onAnchor(anchor);active.set(unit.id,receipt);state=consolidate();
  if(result.verdict!=='approved')return {...state,anchor};
 }
 await recheckRemote(root,verified);
 return pilot?{...state,status:selected.every(u=>state.approved.includes(u.id))?'awaiting_adoption':'partially_reviewed',complete:false,pilotComplete:selected.every(u=>state.approved.includes(u.id)),anchor}:{...state,anchor};
}

export async function runUnits(options){mkdirSync(options.journalDirectory,{recursive:true});return withUnitLock(resolve(options.journalDirectory,'execution.lock'),()=>executeUnits(options));}

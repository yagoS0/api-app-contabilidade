import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createCodexAdapter,schemas} from './orchestrate.mjs';
import {verifyGitHubEvidence,recheckGitHubEvidence,clean,githubClient} from './remote-evidence.mjs';
import {digest,validateCatalog,unitContext,consolidateUnits,openUnitJournal,withUnitLock,validateUnitBindings,attestEquivalentUnit,semanticReceiptHash} from './review-units.mjs';
import {validateHumanReview} from './review-units-human.mjs';
const fileHash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
async function executeUnits({root,catalog,adoption,publicKey,signEvent,journalDirectory,anchor,runDir,remote,authors,
 onAnchor=()=>{},reconciliations=[],humanReviews={},verifyRemote=verifyGitHubEvidence,recheckRemote=recheckGitHubEvidence,adapter=createCodexAdapter(),maxNewCalls=24,timeoutMs=600000}) {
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
 for(const resolution of reconciliations){
  assert.ok(verify(null,Buffer.from(JSON.stringify(resolution.data)),publicKey,Buffer.from(resolution.signature,'base64')),'reconciliation signature');
  const r=resolution.data;assert.equal(r.decision,'terminated_without_result');assert.equal(r.source,'coordinator-observation');
  const dispatch=book.entries.find(e=>e.data.type==='dispatch'&&e.data.prefix===r.prefix)?.data;assert.ok(dispatch);assert.equal(r.context,dispatch.context);
  assert.ok(r.observedAt&&r.reason?.trim());assert.equal(fileHash(r.evidence.path),r.evidence.hash);
  const observation=JSON.parse(readFileSync(r.evidence.path,'utf8'));assert.equal(observation.executionPrefix,r.prefix);assert.equal(observation.processTerminated,true);assert.ok(observation.observer?.trim());
  if(Number.isInteger(observation.pid)){let alive=true;try{process.kill(observation.pid,0);}catch(error){if(error.code==='ESRCH')alive=false;else throw error;}assert.equal(alive,false,'review process is still alive');}
  assert.ok(!book.entries.some(e=>e.data.type==='result'&&e.data.receipt.data.executionPrefix===r.prefix),'completed result requires reconciliation of actual receipt');
  if(!book.entries.some(e=>e.data.type==='interruption-resolved'&&e.data.resolution.data.prefix===r.prefix)){anchor=await book.append({type:'interruption-resolved',resolution},signEvent);await onAnchor(anchor);}
 }
 const unfinished=validateUnitBindings(book.entries);
 if(unfinished.length)return {state:'environment_blocked',reason:'unreconciled_dispatch',anchor,pending:unfinished.map(e=>e.prefix)};
 const fingerprints=()=>Object.fromEntries([...new Set(catalog.contracts.flatMap(c=>[...c.files,...c.consumers,...c.evidence]))].map(p=>[p,fileHash(resolve(root,p))]));
 const inputs=fingerprints();mkdirSync(runDir,{recursive:true});
 const active=new Map();
 for(const entry of book.entries) if(['result','equivalence'].includes(entry.data.type))active.set(entry.data.receipt.data.unitId,entry.data.receipt);
 const humanProofs=new Map();
 const loadHuman=async(reference,unit,originalCatalog=catalog)=>{
  assert.equal(reference.repository,remote.repository);assert.equal(Number(reference.pr),Number(verified.provenance.prNumber));
  assert.ok(Number.isInteger(reference.reviewId)&&reference.reviewId>0);
  const review=await githubClient(root)(`repos/${reference.repository}/pulls/${reference.pr}/reviews/${reference.reviewId}`);
  const reviewer=adoption.data.humanReviewers?.find(r=>r.login===review.user?.login);assert.ok(reviewer,'human reviewer not qualified in adoption');
  const result=validateHumanReview(review,{candidate:originalCatalog.candidate,reviewer,competence:unit.specialty,authors,unit,domains:[...new Set(originalCatalog.contracts.filter(c=>unit.contracts.includes(c.id)).flatMap(c=>c.domains||[c.domain]))]});
  humanProofs.set(digest(reference),{review,result});return {review,result};
 };
 for(const r of active.values())if(r.data.humanReview){assert.equal(fileHash(r.data.scopeManifest.path),r.data.scopeManifest.hash);const scope=JSON.parse(readFileSync(r.data.scopeManifest.path,'utf8'));await loadHuman(r.data.humanReview,scope.unit,{candidate:scope.candidate,contracts:scope.contracts});}
 const proof=r=>{
  assert.equal(fileHash(r.data.scopeManifest.path),r.data.scopeManifest.hash,'scope manifest changed');
  if(r.data.humanReview){const {review,result}=humanProofs.get(digest(r.data.humanReview));assert.equal(r.data.reviewer,review.user.login);assert.equal(r.data.result,result.verdict);assert.equal(r.data.summary,result.summary);assert.deepEqual(r.data.risks,result.findings);return digest(review)===r.data.proof;}

  const p=r.data.executionPrefix;
  const events=readFileSync(p+'.stdout.log','utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(events.at(-1).type,'turn.completed');
  const message=events.filter(e=>e.type==='item.completed'&&e.item.type==='agent_message').at(-1);
  const result=JSON.parse(readFileSync(p+'.result.json','utf8'));
  assert.deepEqual(JSON.parse(message.item.text),result);
  const originalScope=JSON.parse(readFileSync(r.data.scopeManifest.path,'utf8'));const expectedDomains=[...new Set(originalScope.contracts.filter(c=>r.data.contracts.includes(c.id)).flatMap(c=>c.domains||[c.domain]))].sort();assert.deepEqual([...result.reviewedDomains].sort(),expectedDomains,'missing affected domain');
  assert.equal(r.data.result,result.verdict);assert.equal(r.data.summary,result.summary);assert.deepEqual(r.data.risks,result.findings);
  const thread=events.find(e=>e.type==='thread.started');assert.equal(r.data.reviewer,thread?.thread_id,'reviewer identity mismatch');
  assert.deepEqual(result.segments.map(s=>s.contract).sort(),[...r.data.contracts].sort());
  for(const s of result.segments){assert.ok(s.source.trim()&&s.consumer.trim()&&s.evidence.trim()&&s.assessment.trim());if(r.data.result==='approved')assert.equal(s.verdict,'approved');}
  return digest(['.schema.json','.stdout.log','.stderr.log','.result.json'].map(s=>fileHash(p+s)))===r.data.proof;
 };
 // Revalidate unchanged units against signed historical manifests without a new dispatch.
 const historical=book.entries.filter(e=>e.data.type==='catalog-context').map(e=>e.data);
 const dependencyHashes=()=>Object.fromEntries([...active].map(([id,r])=>[id,semanticReceiptHash(r)]));
 for(const [id,r]of active){
  if(r.data.candidate===catalog.candidate&&r.data.base===catalog.base)continue;
  const old=historical.findLast(e=>e.catalog.candidate===r.data.candidate&&e.catalog.base===r.data.base&&e.catalog.policy===r.data.policy);
  if(!old)continue;
  try{
   const updated=await attestEquivalentUnit({receipt:r,oldCatalog:old.catalog,newCatalog:catalog,oldInputs:old.inputs,newInputs:inputs,oldDependencies:dependencyHashes(),newDependencies:dependencyHashes(),publicKey,authors,verifyProof:proof,signEvent});
   anchor=await book.append({type:'equivalence',receipt:updated},signEvent);await onAnchor(anchor);active.set(id,updated);
  }catch(error){if(!(error instanceof assert.AssertionError))throw error;}
 }
 if(!historical.some(e=>digest(e.catalog)===digest(catalog)&&digest(e.inputs)===digest(inputs))){anchor=await book.append({type:'catalog-context',catalog,inputs},signEvent);await onAnchor(anchor);}
 const consolidate=()=>consolidateUnits(catalog,[...active.values()],{publicKey,authors,inputs,verifyProof:proof});
 let state=consolidate();
 if(!pilot){const boundary=book.entries.findIndex(e=>digest(e)===complexProof.anchor);assert.ok(boundary>=0,'pilot anchor absent from journal');const prefixResults=book.entries.slice(0,boundary+1).filter(e=>e.data.type==='result').map(e=>digest(e.data.receipt));assert.ok(complexProof.receipts.every(hash=>prefixResults.includes(hash)),'pilot receipt outside authenticated prefix');const scope=catalog.pilots.find(p=>p.id===complexProof.scope);assert.ok(scope);assert.deepEqual(complexProof.units,scope.units);assert.ok(complexProof.units.every(id=>state.approved.includes(id)),'complex-domain proof requires actual authenticated completed units');assert.deepEqual(complexProof.receipts,complexProof.units.map(id=>semanticReceiptHash(active.get(id))));}
 if(pilot)assert.ok(pilotScope.contracts.every(id=>selected.some(u=>u.contracts.includes(id))),'pilot omits mandatory contracts');
 const previousDispatches=book.entries.filter(e=>e.data.type==='dispatch').length;
 const ordered=[],remaining=[...selected];
 while(remaining.length){const index=remaining.findIndex(u=>u.dependsOn.every(id=>ordered.some(v=>v.id===id)||state.approved.includes(id)));assert.ok(index>=0,'unresolved unit dependency');ordered.push(remaining.splice(index,1)[0]);}
 for(const unit of ordered) {
  if(state.approved.includes(unit.id))continue;
  if(!unit.dependsOn.every(id=>state.approved.includes(id)))continue;
  const count=book.entries.filter(e=>e.data.type==='dispatch').length;
  assert.ok(count<24&&count-previousDispatches<maxNewCalls,'review budget exhausted');
  const hashes=Object.fromEntries([...active].filter(([id])=>state.approved.includes(id)).map(([id,r])=>[id,semanticReceiptHash(r)]));
  const context=unitContext(catalog,unit,inputs,hashes);
  const callId=String(count+1).padStart(3,'0')+'-'+unit.id;
  const prefix=resolve(runDir,callId);
  anchor=await book.append({type:'dispatch',unit:unit.id,context,base:catalog.base,candidate:catalog.candidate,prefix},signEvent);await onAnchor(anchor);
  const contracts=catalog.contracts.filter(c=>unit.contracts.includes(c.id));
  const scopeManifest={path:prefix+'.scope.json'};writeFileSync(scopeManifest.path,JSON.stringify({unit,catalogDigest:digest(catalog),base:catalog.base,candidate:catalog.candidate,contracts,dependencies:catalog.contracts.filter(c=>contracts.some(own=>own.dependencies.includes(c.id)))},null,2),{flag:'wx'});scopeManifest.hash=fileHash(scopeManifest.path);
  const packet=contracts.map(c=>({id:c.id,scope:c.scope,subcontracts:c.subcontracts,acceptance:c.acceptance,interfaces:c.interfaces?.filter(i=>!unit.focusSources||unit.focusSources.includes(i.file)),evidence:c.evidence}));
  const prompt=`Independent read-only reviewer. Do not delegate, edit, launch controller, run regressions or invoke providers. Review cumulative ${catalog.base}..${catalog.candidate}. Specialty ${unit.specialty}; affected domains ${JSON.stringify([...new Set(contracts.flatMap(c=>c.domains||[c.domain]))])}. Return reviewedDomains covering precisely all affected domains, with impacts or grounded non-impact in contract assessments. Cover every listed contract, dependencies and concrete consumers, inspecting code and tests. Missing evidence is inconclusive, material defect is rejected. No approval by test counts. Explain file/line evidence for EACH contract in summary. Read mandatory scope/consumer/dependency manifest ${scopeManifest.path} (SHA256 ${scopeManifest.hash}) before reviewing. Contract scope: ${JSON.stringify(packet)}. Review mode ${unit.reviewMode}; acceptance ${unit.acceptance}. Prior authenticated dependent reviews: ${JSON.stringify(unit.dependsOn.map(id=>({unit:id,digest:digest(active.get(id)),summary:active.get(id).data.summary,proof:active.get(id).data.proof,prefix:active.get(id).data.executionPrefix})))}. Authenticated gates: ${JSON.stringify(verified.provenance)}.`;
  writeFileSync(prefix+'.prompt.txt',prompt,{flag:'wx'});
  const fields={contract:{type:'string'},source:{type:'string'},consumer:{type:'string'},evidence:{type:'string'},assessment:{type:'string'},verdict:{type:'string',enum:['approved','inconclusive','rejected']}};
  const schema={...schemas.reviewer,required:[...schemas.reviewer.required,'segments'],properties:{...schemas.reviewer.properties,segments:{type:'array',items:{type:'object',additionalProperties:false,required:Object.keys(fields),properties:fields}}}};
  let result,human;
  try {if(humanReviews[unit.id]){human=await loadHuman(humanReviews[unit.id],unit);result=human.result;}else result=await adapter({kind:'reviewer',role:'altan_'+(unit.specialty==='domain'?'domain':unit.specialty)+'_reviewer',domains:[...new Set(contracts.flatMap(c=>c.domains||[c.domain]))],root,runDir,callId,prompt,schema,timeoutMs});}
  catch(error){anchor=await book.append({type:'environment_blocked',unit:unit.id,message:error.message},signEvent);await onAnchor(anchor);return {state:'environment_blocked',anchor};}
  clean(root);assert.deepEqual(fingerprints(),inputs,'inputs changed during review');
  const data={unitId:unit.id,reviewer:human?human.review.user.login:JSON.parse(readFileSync(prefix+'.stdout.log','utf8').split(/\r?\n/).find(line=>line.includes('thread.started'))).thread_id,competence:unit.specialty,executedAt:new Date().toISOString(),context,base:catalog.base,candidate:catalog.candidate,policy:catalog.policy,scope:unit.scope,proof:human?digest(human.review):digest(['.schema.json','.stdout.log','.stderr.log','.result.json'].map(s=>fileHash(prefix+s))),executionPrefix:prefix,scopeManifest,...(human?{humanReview:humanReviews[unit.id]}:{}),contracts:unit.contracts,result:result.verdict,risks:result.findings,reservations:[],summary:result.summary};
  const receipt={data,signature:await signEvent(data)};assert.ok(proof(receipt));
  anchor=await book.append({type:'result',receipt},signEvent);await onAnchor(anchor);active.set(unit.id,receipt);state=consolidate();
  if(result.verdict!=='approved')return {...state,anchor};
 }
 await recheckRemote(root,verified);
 return pilot?{...state,status:selected.every(u=>state.approved.includes(u.id))?'awaiting_adoption':'partially_reviewed',complete:false,pilotComplete:selected.every(u=>state.approved.includes(u.id)),anchor}:{...state,anchor};
}

export async function runUnits(options){mkdirSync(options.journalDirectory,{recursive:true});return withUnitLock(resolve(options.journalDirectory,'execution.lock'),()=>executeUnits(options));}

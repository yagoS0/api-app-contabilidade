import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createCodexAdapter,schemas} from './orchestrate.mjs';
import {verifyGitHubEvidence,recheckGitHubEvidence,clean,githubClient} from './remote-evidence.mjs';
import {digest,validateCatalog,unitContext,consolidateUnits,openUnitJournal,withUnitLock,validateUnitBindings,attestEquivalentUnit,semanticReceiptHash,validateSegments} from './review-units.mjs';
import {validateHumanReview} from './review-units-human.mjs';
const fileHash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
async function executeUnits({root,catalog,adoption,publicKey,signEvent,journalDirectory,anchor,runDir,remote,authors,
 onAnchor=()=>{},reconciliations=[],humanReviews={},verifyRemote=verifyGitHubEvidence,recheckRemote=recheckGitHubEvidence,adapter=createCodexAdapter(),maxNewCalls=34,timeoutMs=600000}) {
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
 const budget=adoption.data.budget;
 if(budget){assert.equal(budget.previousConsumed,28);assert.equal(budget.phaseMaximum,34);assert.equal(budget.accumulatedMaximum,62);}
 assert.ok(Number.isInteger(maxNewCalls)&&maxNewCalls>0&&maxNewCalls<=34);
 const verified=await verifyRemote({root,...remote,base:catalog.base});
 assert.equal(verified.provenance.head,catalog.candidate);assert.equal(verified.provenance.base,catalog.base);
 const book=await openUnitJournal(journalDirectory,publicKey,anchor);
 for(const resolution of reconciliations){
  assert.ok(verify(null,Buffer.from(JSON.stringify(resolution.data)),publicKey,Buffer.from(resolution.signature,'base64')),'reconciliation signature');
  const r=resolution.data;assert.ok(!existsSync(r.prefix+'.result.json')||readFileSync(r.prefix+'.result.json').length===0,'completed result cannot be treated as interruption');assert.equal(r.decision,'terminated_without_result');assert.equal(r.source,'coordinator-observation');
  const dispatch=book.entries.find(e=>e.data.type==='dispatch'&&e.data.prefix===r.prefix)?.data;assert.ok(dispatch);assert.equal(r.context,dispatch.context);
  assert.ok(r.observedAt&&r.reason?.trim());assert.equal(fileHash(r.evidence.path),r.evidence.hash);
  const observation=JSON.parse(readFileSync(r.evidence.path,'utf8'));assert.equal(observation.executionPrefix,r.prefix);assert.equal(observation.processTerminated,true);assert.ok(observation.observer?.trim());
  if(Number.isInteger(observation.pid)){let alive=true;try{process.kill(observation.pid,0);}catch(error){if(error.code==='ESRCH')alive=false;else throw error;}assert.equal(alive,false,'review process is still alive');}
  if(existsSync(r.prefix+'.result.json')) {
   assert.equal(readFileSync(r.prefix+'.result.json').length,0,'nonempty result cannot be treated as interruption');
   assert.equal(observation.emptyResultPlaceholder,true);assert.ok(Number.isInteger(observation.pid)&&observation.pid>0,'empty placeholder requires terminated process identity');
   const artifacts=Object.fromEntries(['.schema.json','.stdout.log','.stderr.log','.result.json','.scope.json','.prompt.txt'].map(suffix=>[suffix,fileHash(r.prefix+suffix)]));
   assert.deepEqual(observation.artifacts,artifacts,'interrupted artifacts changed');
   const events=readFileSync(r.prefix+'.stdout.log','utf8').split(/\r?\n/).filter(line=>line.trim()).map(line=>JSON.parse(line));
   assert.ok(events.some(event=>event.type==='thread.started'),'missing execution identity');
   assert.ok(!events.some(event=>event.type==='turn.completed'||(event.item?.type==='agent_message'&&event.item.phase!=='commentary')),'completed stdout cannot be treated as interruption');
  }
  assert.ok(!book.entries.some(e=>e.data.type==='result'&&e.data.receipt.data.executionPrefix===r.prefix),'completed result requires reconciliation of actual receipt');
  if(!book.entries.some(e=>e.data.type==='interruption-resolved'&&e.data.resolution.data.prefix===r.prefix)){anchor=await book.append({type:'interruption-resolved',resolution},signEvent);await onAnchor(anchor);}
 }
 const unfinished=validateUnitBindings(book.entries);
 for(const e of book.entries.filter(e=>e.data.type==='completed-incompatible')) verifyCompletedIncompatible(e.data,book.entries,publicKey,authors);
 const correctionHistory=[];
 for(const {data:event} of book.entries.filter(e=>e.data.type==='completed-incompatible')) {
  const sameCandidate=event.candidate===catalog.candidate;
  let corrected=false;
  if(event.rawVerdict==='rejected'&&!sameCandidate){
   const {actual}=verifyCompletedIncompatible(event,book.entries,publicKey,authors);
   const previous=book.entries.find(e=>e.data.type==='catalog-context'&&digest(e.data.catalog)===actual.scope.catalogDigest).data;
   const relevantIds=new Set(actual.scope.unit.contracts);let priorSize;
   do{priorSize=relevantIds.size;for(const c of previous.catalog.contracts)if(relevantIds.has(c.id))c.dependencies.forEach(id=>relevantIds.add(id));}while(priorSize!==relevantIds.size);
   // Reviewers can discover a source absent from the original consumer index.
   // Only a source cited by the preserved result AND included in the newly
   // authenticated contract may extend that index for correction verification.
   const currentSources=catalog.contracts.flatMap(c=>[...c.files,...c.consumers]);
   const originalSources=execFileSync('git',['ls-tree','-r','--name-only',event.candidate],{cwd:root,encoding:'utf8'}).trim().split(/\r?\n/);
   const knownSources=[...new Set([...originalSources,...currentSources])];
   const citationText=[event.rawResult.summary,...event.rawResult.findings,...(event.rawResult.segments||[]).flatMap(s=>[s.source,s.consumer,s.evidence,s.assessment])].filter(s=>typeof s==='string').join('\n').replace(/\\/g,'/');
   const escape=s=>s.replace(/[.*+?^{}()|[\]\\$]/g,'\\$&');
   const cited=p=>{
    const exact=token=>new RegExp('(^|[^A-Za-z0-9_./-])'+escape(token)+'(?=$|[^A-Za-z0-9_./-])').test(citationText);
    if(p.includes('/')&&exact(p))return true;
    const name=p.split('/').at(-1);
    return knownSources.filter(source=>source.split('/').at(-1)===name).length===1&&exact(name);
   };
   const citedSources=catalog.contracts.filter(c=>actual.scope.unit.contracts.includes(c.id)).flatMap(c=>c.files).filter(cited);
   const relevant=[...new Set([...previous.catalog.contracts.filter(c=>relevantIds.has(c.id)).flatMap(c=>[...c.files,...c.consumers]),...citedSources])].filter(p=>!/(^|\/)(docs|__tests__|tests|fixtures|test-support|\.codex)(\/|$)|scripts\/governance|\.(test|spec)\.|\.(md|json|ya?ml)$/.test(p));
   const changedPaths=new Set(execFileSync('git',['diff','--name-only','--no-renames',event.candidate,catalog.candidate],{cwd:root,encoding:'utf8'}).trim().split(/\r?\n/));
   const changed=relevant.filter(p=>changedPaths.has(p));
   const correction=adoption.data.materialCorrections?.find(c=>c.prefix===event.resolution.data.prefix&&c.previousCandidate===event.candidate&&c.candidate===catalog.candidate&&c.unit===actual.scope.unit.id);
   corrected=changed.length>0&&correction?.findings?.length===event.rawResult.findings.length&&event.rawResult.findings.length>0&&correction.findings.every((f,i)=>f.finding===event.rawResult.findings[i]&&f.explanation?.trim()&&f.sources?.length&&f.sources.every(p=>changed.includes(p)));
   if(corrected)correctionHistory.push({unit:actual.scope.unit.id,rejected:event.rawResult,correction});
  }
  if(sameCandidate||(event.rawVerdict==='rejected'&&!corrected))return {status:event.rawVerdict==='rejected'?'correction_required':'insufficient_evidence',complete:false,anchor,reason:event.rawVerdict==='rejected'?'material_correction_required':'completed_incompatible_result',prefix:event.resolution.data.prefix};
 }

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
  const originalScope=JSON.parse(readFileSync(r.data.scopeManifest.path,'utf8'));const expectedDomains=[...new Set(originalScope.contracts.filter(c=>r.data.contracts.includes(c.id)).flatMap(c=>c.domains||[c.domain]))];
  assert.equal(r.data.result,result.verdict);assert.equal(r.data.summary,result.summary);assert.deepEqual(r.data.risks,result.findings);
  const thread=events.find(e=>e.type==='thread.started');assert.equal(r.data.reviewer,thread?.thread_id,'reviewer identity mismatch');
  validateSegments(result,r.data.contracts,expectedDomains);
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
  assert.ok(count<(adoption.data.budget?.phaseMaximum??34)&&count-previousDispatches<maxNewCalls,'review budget exhausted');
  const hashes=Object.fromEntries([...active].filter(([id])=>state.approved.includes(id)).map(([id,r])=>[id,semanticReceiptHash(r)]));
  const context=unitContext(catalog,unit,inputs,hashes);
  const callId=String(count+1).padStart(3,'0')+'-'+unit.id;
  const prefix=resolve(runDir,callId);
  anchor=await book.append({type:'dispatch',unit:unit.id,context,base:catalog.base,candidate:catalog.candidate,prefix},signEvent);await onAnchor(anchor);
  const contracts=catalog.contracts.filter(c=>unit.contracts.includes(c.id));
  const scopeManifest={path:prefix+'.scope.json'};writeFileSync(scopeManifest.path,JSON.stringify({unit,catalogDigest:digest(catalog),base:catalog.base,candidate:catalog.candidate,contracts,dependencies:catalog.contracts.filter(c=>contracts.some(own=>own.dependencies.includes(c.id)))},null,2),{flag:'wx'});scopeManifest.hash=fileHash(scopeManifest.path);
  const packet=contracts.map(c=>({id:c.id,scope:c.scope,subcontracts:c.subcontracts,acceptance:c.acceptance,interfaces:c.interfaces?.filter(i=>!unit.focusSources||unit.focusSources.includes(i.file)),evidence:c.evidence}));
  const prompt=`Independent read-only reviewer. Do not delegate, edit, launch controller, run regressions or invoke providers. Review cumulative ${catalog.base}..${catalog.candidate}. Specialty ${unit.specialty}; affected domains ${JSON.stringify([...new Set(contracts.flatMap(c=>c.domains||[c.domain]))])}. Return exactly one segments item for each exact contract ID ${JSON.stringify(unit.contracts)}; no prefixes, suffixes, titles, duplicate IDs or additional items. Discuss all subcontracts inside assessment/evidence of that contract. Separate independent units can review the same contract. Return reviewedDomains covering precisely all affected domains, with impacts or grounded non-impact in contract assessments. Cover every listed contract, dependencies and concrete consumers, inspecting code and tests. Missing evidence is inconclusive, material defect is rejected. No approval by test counts. Explain file/line evidence for EACH contract in summary. Read mandatory scope/consumer/dependency manifest ${scopeManifest.path} (SHA256 ${scopeManifest.hash}) before reviewing. Contract scope: ${JSON.stringify(packet)}. Review mode ${unit.reviewMode}; acceptance ${unit.acceptance}. Prior authenticated dependent reviews: ${JSON.stringify(unit.dependsOn.map(id=>({unit:id,digest:digest(active.get(id)),summary:active.get(id).data.summary,proof:active.get(id).data.proof,prefix:active.get(id).data.executionPrefix})))}. Prior rejected findings and claimed corrections requiring independent verification (not approvals): ${JSON.stringify(correctionHistory.filter(c=>c.unit===unit.id))}. Authenticated gates: ${JSON.stringify(verified.provenance)}.`;
  writeFileSync(prefix+'.prompt.txt',prompt,{flag:'wx'});
  const fields={contract:{type:'string',enum:unit.contracts},source:{type:'string'},consumer:{type:'string'},evidence:{type:'string'},assessment:{type:'string'},verdict:{type:'string',enum:['approved','inconclusive','rejected']}};
  const schema={...schemas.reviewer,required:[...schemas.reviewer.required,'segments'],properties:{...schemas.reviewer.properties,segments:{type:'array',minItems:unit.contracts.length,maxItems:unit.contracts.length,items:{type:'object',additionalProperties:false,required:Object.keys(fields),properties:fields}}}};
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

const completedSuffixes=['.schema.json','.stdout.log','.stderr.log','.result.json','.scope.json','.prompt.txt'];
function completedArtifacts(prefix) {
 const artifacts=Object.fromEntries(completedSuffixes.map(s=>[s,fileHash(prefix+s)]));
 const events=readFileSync(prefix+'.stdout.log','utf8').trim().split(/\r?\n/).map(JSON.parse);
 assert.equal(events.at(-1)?.type,'turn.completed','execution not completed');
 const threads=events.filter(e=>e.type==='thread.started');assert.equal(threads.length,1);
 const reviewer=threads[0].thread_id;assert.ok(reviewer?.trim());
 const result=JSON.parse(readFileSync(prefix+'.result.json','utf8'));
 const message=events.filter(e=>e.type==='item.completed'&&e.item.type==='agent_message').at(-1);
 assert.deepEqual(JSON.parse(message.item.text),result,'stdout/result mismatch');
 return {artifacts,reviewer,result,scope:JSON.parse(readFileSync(prefix+'.scope.json','utf8'))};
}
function verifyCompletedIncompatible(event,entries,publicKey,authors) {
 const resolution=event.resolution,r=resolution.data;
 assert.ok(verify(null,Buffer.from(JSON.stringify(r)),publicKey,Buffer.from(resolution.signature,'base64')),'reconciliation signature');
 assert.equal(r.decision,'completed_incompatible_result');assert.equal(r.source,'coordinator-observation');
 assert.ok(r.observedAt&&r.reason?.trim()&&r.observer?.trim());
 const dispatch=entries.find(e=>e.data.type==='dispatch'&&e.data.prefix===r.prefix)?.data;assert.ok(dispatch);
 assert.equal(r.context,dispatch.context);
 const actual=completedArtifacts(r.prefix);assert.deepEqual(actual.artifacts,r.artifacts,'completed artifacts changed');
 assert.ok(!authors.includes(actual.reviewer),'reviewer is an author');
 assert.equal(actual.scope.unit.id,dispatch.unit);assert.equal(actual.scope.base,dispatch.base);assert.equal(actual.scope.candidate,dispatch.candidate);
 const position=entries.findIndex(e=>e.data.type==='dispatch'&&e.data.prefix===r.prefix);
 const prior=entries.slice(0,position);
 const historical=prior.find(e=>e.data.type==='catalog-context'&&digest(e.data.catalog)===actual.scope.catalogDigest)?.data;assert.ok(historical,'original catalog absent');
 const unit=historical.catalog.units.find(u=>u.id===dispatch.unit);assert.deepEqual(actual.scope.unit,unit);
 assert.deepEqual(actual.scope.contracts,historical.catalog.contracts.filter(c=>unit.contracts.includes(c.id)));
 const dependencies={};for(const e of prior)if(['result','equivalence'].includes(e.data.type))dependencies[e.data.receipt.data.unitId]=semanticReceiptHash(e.data.receipt);
 assert.equal(dispatch.context,unitContext(historical.catalog,unit,historical.inputs,dependencies),'original dispatch context mismatch');
 assert.deepEqual(actual.scope.dependencies,historical.catalog.contracts.filter(c=>actual.scope.contracts.some(own=>own.dependencies.includes(c.id))));
 const domains=[...new Set(actual.scope.contracts.flatMap(c=>c.domains||[c.domain]))];
 assert.ok(['approved','inconclusive','rejected'].includes(actual.result.verdict));
 assert.ok(actual.result.summary?.trim()&&Array.isArray(actual.result.findings));
 assert.throws(()=>validateSegments(actual.result,unit.contracts,domains),assert.AssertionError,'compatible result must use normal authenticated ingestion');
 if(event.rawResult){assert.deepEqual(event.rawResult,actual.result);assert.equal(event.rawVerdict,actual.result.verdict);assert.equal(event.candidate,dispatch.candidate);assert.equal(event.reviewer,actual.reviewer);}
 return {actual,dispatch};
}
// No remote call, no adoption, no receipt approval. This seals an observed completed
// but incompatible result and retains the original reservation and unmodified bytes.
export async function reconcileCompletedResults({journalDirectory,anchor,publicKey,signEvent,adoption,governance,authors,reconciliations,onAnchor=()=>{}}) {
 assert.ok(verify(null,Buffer.from(JSON.stringify(adoption.data)),publicKey,Buffer.from(adoption.signature,'base64')),'adoption signature');
 assert.equal(adoption.data.state,'suspended','reconciliation requires suspended adoption');
 assert.equal(resolve(adoption.data.journalDirectory),resolve(journalDirectory));assert.deepEqual(adoption.data.authors,authors);
 assert.match(governance,/^[a-f0-9]{40}$/);assert.ok(reconciliations.length);
 return withUnitLock(resolve(journalDirectory,'execution.lock'),async()=>{
  const book=await openUnitJournal(journalDirectory,publicKey,anchor);validateUnitBindings(book.entries);
  for(const resolution of reconciliations){
   assert.equal(resolution.data.governance,governance);assert.equal(resolution.data.suspendedAdoption,digest(adoption));
   const {actual,dispatch}=verifyCompletedIncompatible({resolution},book.entries,publicKey,authors);
   const existing=book.entries.find(e=>e.data.type==='completed-incompatible'&&e.data.resolution.data.prefix===dispatch.prefix);
   if(existing){assert.deepEqual(existing.data.resolution,resolution);continue;}
   assert.ok(validateUnitBindings(book.entries).some(e=>e.prefix===dispatch.prefix),'reservation already completed');
   anchor=await book.append({type:'completed-incompatible',resolution,candidate:dispatch.candidate,reviewer:actual.reviewer,rawVerdict:actual.result.verdict,rawResult:actual.result},signEvent);await onAnchor(anchor);
  }
  return {status:'suspended',complete:false,anchor,consumed:book.entries.filter(e=>e.data.type==='dispatch').length};
 });
}

import assert from 'node:assert/strict';
import {createHash, verify} from 'node:crypto';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const semanticReceiptHash=receipt=>receipt.data.equivalence?.root||digest(receipt);
const text = value => assert.ok(typeof value === 'string' && value.trim());
const unique = values => assert.equal(new Set(values).size, values.length, 'duplicate obligation');

// The trusted catalog is approved outside the product checkout. It is not inferred
// from reviewers' self-declared coverage. Dependencies are contract IDs.
export function validateCatalog(catalog) {
  assert.equal(catalog.version, 2);
  assert.match(catalog.base, /^[a-f0-9]{40}$/);
  assert.match(catalog.candidate, /^[a-f0-9]{40}$/);
  text(catalog.policy);
  assert.ok(['R1','R2','R3','R4'].includes(catalog.risk));
  assert.ok(catalog.contracts.length && catalog.units.length);
  unique(catalog.contracts.map(c => c.id));
  unique(catalog.units.map(u => u.id));
  const contracts = new Map(catalog.contracts.map(c => [c.id,c]));
  for (const c of contracts.values()) {
    for (const key of ['id','domain','scope','acceptance']) text(c[key]);
    assert.ok(c.files.length && c.consumers.length && c.evidence.length);
    for (const path of [...c.files,...c.consumers,...c.evidence]) text(path);
    unique(c.dependencies);
    for (const id of c.dependencies) assert.ok(contracts.has(id), 'unknown dependency');
  }
  const covered = new Set();
  for (const u of catalog.units) {
    for (const key of ['id','specialty','scope']) text(u[key]);
    assert.ok(u.contracts.length); unique(u.contracts);
    for (const id of u.contracts) {
      assert.ok(contracts.has(id), 'unknown contract');
      covered.add(id);
    }
    unique(u.dependsOn);
    for (const id of u.dependsOn) assert.ok(catalog.units.some(v => v.id === id) && id !== u.id);
  }
  assert.equal(covered.size, contracts.size, 'mandatory contract missing');
  // Cycles cannot be reviewed in topological order and must not silently pass.
  const done = new Set();
  while (done.size < catalog.units.length) {
    const ready = catalog.units.filter(u => !done.has(u.id) && u.dependsOn.every(id => done.has(id)));
    assert.ok(ready.length, 'cyclic review dependency');
    ready.forEach(u => done.add(u.id));
  }
  for (const obligation of catalog.requiredCoverage) {
    assert.ok(catalog.units.some(u => u.specialty === obligation.specialty && u.contracts.some(id => (contracts.get(id).domains || [contracts.get(id).domain]).includes(obligation.domain))), 'missing domain/specialty');
  }
  return catalog;
}

export function unitContext(catalog, unit, inputs, dependencyReceipts) {
  validateCatalog(catalog);
  const ids = new Set(unit.contracts);
  let size;
  do {
    size = ids.size;
    for (const c of catalog.contracts) if (ids.has(c.id)) c.dependencies.forEach(id => ids.add(id));
  } while (size !== ids.size);
  const contracts = catalog.contracts.filter(c => ids.has(c.id));
  const paths = [...new Set(contracts.flatMap(c => [...c.files,...c.consumers,...c.evidence]))].sort();
  const fingerprints = paths.map(path => {
    assert.match(inputs[path] || '', /^[a-f0-9]{64}$/, 'missing input fingerprint');
    return [path, inputs[path]];
  });
  for (const id of unit.dependsOn) assert.match(dependencyReceipts[id] || '', /^[a-f0-9]{64}$/);
  // SHAs are retained in each receipt; compatible migration requires explicit
  // revalidation against the new catalog, never silently relabeling old results.
  return digest({policy:catalog.policy,risk:catalog.risk,unit,contracts,fingerprints,
    dependencies:unit.dependsOn.map(id => [id,dependencyReceipts[id]])});
}

export function authenticateReceipt(receipt, publicKey) {
  assert.ok(verify(null, Buffer.from(JSON.stringify(receipt.data)), publicKey, Buffer.from(receipt.signature,'base64')), 'unauthenticated result');
  const r = receipt.data;
  for (const key of ['unitId','reviewer','competence','executedAt','context','base','candidate','policy','scope','proof']) text(r[key]);
  assert.ok(Number.isFinite(Date.parse(r.executedAt)));
  assert.match(r.base,/^[a-f0-9]{40}$/); assert.match(r.candidate,/^[a-f0-9]{40}$/);
  assert.match(r.context,/^[a-f0-9]{64}$/); assert.match(r.proof,/^[a-f0-9]{64}$/);
  assert.ok(['approved','inconclusive','rejected','environment_blocked'].includes(r.result));
  assert.ok(Array.isArray(r.risks) && Array.isArray(r.reservations));
  assert.ok(Array.isArray(r.contracts)); unique(r.contracts);
  return r;
}

export function consolidateUnits(catalog, receipts, {publicKey, authors, inputs, verifyProof}) {
  validateCatalog(catalog);
  assert.equal(typeof verifyProof,'function');
  const results = new Map(), hashes = {}, pending = [], invalid = [];
  for (const receipt of receipts) {
    const r = authenticateReceipt(receipt, publicKey);
    assert.ok(!authors.includes(r.reviewer), 'reviewer is an author');
    assert.ok(catalog.units.some(u => u.id === r.unitId), 'unknown review unit');
    assert.ok(!results.has(r.unitId), 'duplicate active receipt');
    assert.equal(verifyProof(receipt), true, 'execution proof mismatch');
    results.set(r.unitId, {r,receipt});
  }
  const visited = new Set();
  let blocked = false, insufficient = false, environment = false;
  while (visited.size < catalog.units.length) {
    const ready = catalog.units.filter(u => !visited.has(u.id) && u.dependsOn.every(id => visited.has(id)));
    for (const u of ready) {
      visited.add(u.id);
      const item = results.get(u.id);
      if (!item || !u.dependsOn.every(id => hashes[id])) { pending.push(u.id); continue; }
      const {r,receipt} = item;
      const compatible = r.policy === catalog.policy && r.competence === u.specialty && r.scope === u.scope &&
        digest([...r.contracts].sort()) === digest([...u.contracts].sort()) &&
        r.context === unitContext(catalog,u,inputs,hashes);
      if (!compatible) { invalid.push(u.id); continue; }
      // New candidate/base identities require fresh authenticated attestation.
      if (r.candidate !== catalog.candidate || r.base !== catalog.base) { invalid.push(u.id); continue; }
      if (r.result === 'rejected') blocked = true;
      else if (r.result === 'inconclusive') insufficient = true;
      else if (r.result === 'environment_blocked') environment = true;
      else hashes[u.id] = semanticReceiptHash(receipt);
    }
  }
  const approved = Object.keys(hashes);
  return {status:blocked?'correction_required':environment?'environment_blocked':insufficient?'insufficient_evidence':
    approved.length === catalog.units.length?'awaiting_homologation':approved.length?'partially_reviewed':'review',
    approved,pending,invalid,complete:approved.length === catalog.units.length};
}

// Append-only storage. The caller keeps the returned anchor outside this directory.
// Signing belongs to the trusted coordinator adapter, never to the reviewer.
export async function openUnitJournal(directory, publicKey, anchor) {
  const {mkdir,readFile,readdir,writeFile}=await import('node:fs/promises');
  const {join}=await import('node:path');
  await mkdir(directory,{recursive:true});
  const names=(await readdir(directory)).filter(n=>n.endsWith('.json')).sort();
  let previous='initial'; const entries=[];
  for(const [index,name] of names.entries()) {
    assert.equal(name,String(index).padStart(6,'0')+'.json');
    const entry=JSON.parse(await readFile(join(directory,name),'utf8'));
    assert.ok(verify(null,Buffer.from(JSON.stringify(entry.data)),publicKey,Buffer.from(entry.signature,'base64')),'invalid journal signature');
    assert.equal(entry.data.position,index);assert.equal(entry.data.previous,previous);
    previous=digest(entry);entries.push(entry);
  }
  assert.equal(previous,anchor,'external anchor mismatch');
  return {entries,async append(event,signEvent) {
    const data={...event,position:entries.length,previous,at:new Date().toISOString()};
    const signature=await signEvent(data);
    assert.ok(verify(null,Buffer.from(JSON.stringify(data)),publicKey,Buffer.from(signature,'base64')));
    const entry={data,signature};
    await writeFile(join(directory,String(entries.length).padStart(6,'0')+'.json'),JSON.stringify(entry),{flag:'wx',flush:true});
    previous=digest(entry);entries.push(entry);return previous;
  }};
}
import {openSync,closeSync,unlinkSync} from 'node:fs';
export async function withUnitLock(path,action) {
 const fd=openSync(path,'wx');
 try{return await action();}finally{closeSync(fd);unlinkSync(path);}
}

// A coordinator may attest equivalence, but cannot turn a non-approval into one.
// Keep original signed receipt in custody; the new attestation explicitly names it.
export async function attestEquivalentUnit({receipt,oldCatalog,newCatalog,oldInputs,newInputs,
 oldDependencies,newDependencies,publicKey,authors,verifyProof,signEvent}) {
 const original=authenticateReceipt(receipt,publicKey);
 assert.equal(original.result,'approved');assert.ok(!authors.includes(original.reviewer));
 assert.equal(verifyProof(receipt),true);
 const oldUnit=oldCatalog.units.find(u=>u.id===original.unitId);
 const newUnit=newCatalog.units.find(u=>u.id===original.unitId);
 assert.ok(oldUnit&&newUnit);
 assert.equal(original.base,oldCatalog.base);assert.equal(original.candidate,oldCatalog.candidate);
 assert.equal(original.context,unitContext(oldCatalog,oldUnit,oldInputs,oldDependencies));
 assert.equal(original.context,unitContext(newCatalog,newUnit,newInputs,newDependencies),'relevant inputs changed');
 const data={...original,base:newCatalog.base,candidate:newCatalog.candidate,
  equivalence:{original:digest(receipt),root:semanticReceiptHash(receipt),base:original.base,candidate:original.candidate,attestedAt:new Date().toISOString()}};
 const result={data,signature:await signEvent(data)};
 authenticateReceipt(result,publicKey);return result;
}

export function validateUnitBindings(entries) {
 const starts=new Map(),receipts=new Map();
 for(const {data} of entries) {
  if(data.type==='dispatch') {
   assert.ok(!starts.has(data.prefix),'duplicate dispatch prefix');
   starts.set(data.prefix,{data,completed:false});
  }
  if(data.type==='result') {
   const r=data.receipt.data,start=starts.get(r.executionPrefix);
   assert.ok(start&&!start.completed,'result without unique dispatch');
   for(const [left,right] of [['unit','unitId'],['context','context'],['base','base'],['candidate','candidate']])assert.equal(start.data[left],r[right],'result/dispatch mismatch');
   start.completed=true;receipts.set(digest(data.receipt),data.receipt);
  }
  if(data.type==='completed-incompatible'){const r=data.resolution.data,start=starts.get(r.prefix);assert.ok(start&&!start.completed,'completed result without unique dispatch');assert.equal(r.context,start.data.context);assert.equal(data.rawVerdict,data.rawResult.verdict);assert.ok(['rejected','inconclusive','approved'].includes(data.rawVerdict));start.completed=true;}
  if(data.type==='interruption-resolved'){const r=data.resolution.data,start=starts.get(r.prefix);assert.ok(start&&!start.completed);assert.equal(r.context,start.data.context);start.completed=true;}
  if(data.type==='equivalence'){const r=data.receipt.data,original=receipts.get(r.equivalence?.original);assert.ok(original,'equivalence without original receipt');for(const key of ['unitId','reviewer','competence','scope','proof','executionPrefix','result'])assert.equal(r[key],original.data[key]);assert.equal(r.result,'approved');assert.equal(r.equivalence.root,semanticReceiptHash(original));receipts.set(digest(data.receipt),data.receipt);}
  if(data.type==='consolidated-equivalence'){
   const r=data.receipt.data,original=receipts.get(r.equivalence?.original);assert.ok(original?.data.consolidated===1,'group equivalence without original');
   const comparable=value=>{const copy=structuredClone(value);delete copy.base;delete copy.candidate;delete copy.equivalence;return copy;};
   assert.deepEqual(comparable(r),comparable(original.data),'equivalence cannot change results');
   assert.equal(r.equivalence.sourceBase,original.data.equivalence?.sourceBase||original.data.base);
   assert.equal(r.equivalence.sourceCandidate,original.data.equivalence?.sourceCandidate||original.data.candidate);
   assert.equal(r.equivalence.root,original.data.equivalence?.root||digest(original));
   receipts.set(digest(data.receipt),data.receipt);
  }
 }
 return [...starts.values()].filter(s=>!s.completed).map(s=>s.data);
}

// Exactly one segment per contract in this unit. A contract may have separate
// independent units; subcontracts belong in the segment assessment, never its ID.
export function validateSegments(result, contracts, domains) {
 assert.ok(['approved','rejected','inconclusive'].includes(result.verdict));
 assert.ok(result.summary?.trim() && Array.isArray(result.findings));
 assert.ok(Array.isArray(result.reviewedDomains)&&Array.isArray(result.segments),'missing coverage arrays');
 assert.deepEqual([...result.reviewedDomains].sort(), [...domains].sort(), 'missing affected domain');
 assert.deepEqual(result.segments.map(s=>s.contract).sort(), [...contracts].sort(), 'exact contract IDs and cardinality required');
 for(const s of result.segments) {
  for(const key of ['source','consumer','evidence','assessment']) assert.ok(typeof s[key]==='string' && s[key].trim());
  assert.ok(['approved','rejected','inconclusive'].includes(s.verdict));
  if(result.verdict==='approved') assert.equal(s.verdict,'approved');
 }
}

// Scheduling is consolidated; the legacy coverage and units remain immutable
// provenance. A grouped execution never grants coverage to an omitted item.
export function buildConsolidatedCatalog(legacy) {
 validateCatalog(legacy);
 const catalog=structuredClone(legacy);
 assert.equal(catalog.consolidation,undefined,'already consolidated');
 const definitions=[
  ['fiscal','altan_domain_reviewer',['domain']],
  ['backend','altan_backend_reviewer',['backend']],
  ['security','altan_security_reviewer',[]],
  ['database','altan_data_reviewer',['data']],
  ['interface','altan_ui_reviewer',['ui','ux']],
  ['integration','altan_system_reviewer',['system']]
 ];
 const groups=definitions.map(([id,role,specialties])=>({id,role,specialties,obligations:[],complements:[],dependsOn:id==='integration'?definitions.slice(0,-1).map(d=>d[0]):[]}));
 const obligations=catalog.requiredCoverage.map(({specialty,domain})=>{
  const owner=groups.find(g=>g.specialties.includes(specialty));assert.ok(owner,'unsupported specialty');
  const units=catalog.units.filter(u=>u.specialty===specialty&&u.contracts.some(id=>(catalog.contracts.find(c=>c.id===id).domains||[catalog.contracts.find(c=>c.id===id).domain]).includes(domain)));
  const ids=[...new Set(units.flatMap(u=>u.contracts.filter(id=>{const c=catalog.contracts.find(c=>c.id===id);return(c.domains||[c.domain]).includes(domain);})))];
  const contracts=catalog.contracts.filter(c=>ids.includes(c.id));
  const id=specialty+':'+domain;owner.obligations.push(id);
  return{id,specialty,domain,owner:owner.id,units:units.map(u=>u.id),contracts:ids,
   acceptance:contracts.map(c=>({contract:c.id,criterion:c.acceptance})),
   evidence:[...new Set(contracts.flatMap(c=>c.evidence))],dependencies:[]};
 });
 for(const o of obligations){const required=new Set(catalog.units.filter(u=>o.units.includes(u.id)).flatMap(u=>u.dependsOn));o.dependencies=obligations.filter(other=>other.id!==o.id&&other.units.some(id=>required.has(id))).map(other=>other.id);}
 for(const g of groups)if(g.id!=='integration')g.dependsOn=[...new Set(obligations.filter(o=>o.owner===g.id).flatMap(o=>o.dependencies.map(id=>obligations.find(v=>v.id===id).owner)))].filter(id=>id!==g.id);
 // Security is complementary to, not a replacement for, any legacy specialty.
 groups.find(g=>g.id==='security').complements=catalog.contracts.map(c=>c.id);
 catalog.consolidation={version:1,origin:digest(legacy),groups,obligations};
 validateConsolidatedCatalog(catalog);return catalog;
}

export function validateConsolidatedCatalog(catalog) {
 validateCatalog(catalog);
 const plan=catalog.consolidation;assert.equal(plan?.version,1);
 const legacy=structuredClone(catalog);delete legacy.consolidation;
 assert.equal(plan.origin,digest(legacy),'legacy catalog changed');
 assert.deepEqual(plan.groups.map(g=>g.id),['fiscal','backend','security','database','interface','integration']);
 const roles={fiscal:'altan_domain_reviewer',backend:'altan_backend_reviewer',security:'altan_security_reviewer',database:'altan_data_reviewer',interface:'altan_ui_reviewer',integration:'altan_system_reviewer'};
 const owners={domain:'fiscal',backend:'backend',data:'database',ui:'interface',ux:'interface',system:'integration'};
 assert.deepEqual(plan.obligations.map(o=>o.id).sort(),catalog.requiredCoverage.map(o=>o.specialty+':'+o.domain).sort());
 unique(plan.obligations.map(o=>o.id));
 for(const o of plan.obligations){
  assert.equal(o.id,o.specialty+':'+o.domain);assert.equal(o.owner,owners[o.specialty]);
  const units=catalog.units.filter(u=>u.specialty===o.specialty&&u.contracts.some(id=>{const c=catalog.contracts.find(c=>c.id===id);return(c.domains||[c.domain]).includes(o.domain);}));
  assert.deepEqual(o.units,units.map(u=>u.id));assert.ok(o.units.length);
  const ids=[...new Set(units.flatMap(u=>u.contracts.filter(id=>{const c=catalog.contracts.find(c=>c.id===id);return(c.domains||[c.domain]).includes(o.domain);})))];
  assert.deepEqual(o.contracts,ids);
  const contracts=catalog.contracts.filter(c=>ids.includes(c.id));
  assert.deepEqual(o.acceptance,contracts.map(c=>({contract:c.id,criterion:c.acceptance})));
  assert.deepEqual(o.evidence,[...new Set(contracts.flatMap(c=>c.evidence))]);
  const required=new Set(units.flatMap(u=>u.dependsOn));
  assert.deepEqual(o.dependencies,plan.obligations.filter(other=>other.id!==o.id&&other.units.some(id=>required.has(id))).map(other=>other.id),'original review dependencies changed');
  unique(o.dependencies);for(const id of o.dependencies)assert.ok(plan.obligations.some(v=>v.id===id)&&id!==o.id);
 }
 for(const g of plan.groups){
  assert.equal(g.role,roles[g.id]);
  assert.deepEqual(g.obligations,plan.obligations.filter(o=>o.owner===g.id).map(o=>o.id));
  assert.deepEqual(g.complements,g.id==='security'?catalog.contracts.map(c=>c.id):[]);
  assert.deepEqual(g.dependsOn,g.id==='integration'?plan.groups.slice(0,-1).map(v=>v.id):[...new Set(plan.obligations.filter(o=>o.owner===g.id).flatMap(o=>o.dependencies.map(id=>plan.obligations.find(v=>v.id===id).owner)))].filter(id=>id!==g.id));
 }
 const seen=new Set();while(seen.size<plan.obligations.length){const ready=plan.obligations.filter(o=>!seen.has(o.id)&&o.dependencies.every(id=>seen.has(id)));assert.ok(ready.length,'cyclic obligation dependency');ready.forEach(o=>seen.add(o.id));}
 return catalog;
}

export function obligationContext(catalog,obligation,inputs,dependencyResults={}) {
 const ids=new Set(obligation.contracts);let before;
 do{before=ids.size;for(const c of catalog.contracts)if(ids.has(c.id))c.dependencies.forEach(id=>ids.add(id));}while(before!==ids.size);
 const contracts=catalog.contracts.filter(c=>ids.has(c.id));
 const fingerprints=[...new Set(contracts.flatMap(c=>[...c.files,...c.consumers,...c.evidence]))].sort().map(p=>{assert.match(inputs[p]||'',/^[a-f0-9]{64}$/,'missing input fingerprint');return[p,inputs[p]];});
 const dependencies=(obligation.dependencies||[]).map(id=>{assert.match(dependencyResults[id]||'',/^[a-f0-9]{64}$/,'missing obligation dependency');return[id,dependencyResults[id]];});
 const specialistResults=obligation.owner==='integration'?catalog.consolidation.groups.filter(g=>g.id!=='integration').map(g=>{const key='@group:'+g.id;assert.match(dependencyResults[key]||'',/^[a-f0-9]{64}$/,'missing specialist result');return[key,dependencyResults[key]];}):[];
 return digest({policy:catalog.policy,risk:catalog.risk,obligation,contracts,fingerprints,dependencies,specialistResults});
}

export function validateObligationResult(result,requested,complements) {
 assert.ok(['approved','inconclusive','rejected'].includes(result.verdict));text(result.summary);assert.ok(Array.isArray(result.findings));
 assert.ok(Array.isArray(result.obligations)&&Array.isArray(result.complementary));
 unique(result.obligations.map(o=>o.id));unique(result.complementary.map(o=>o.id));
 assert.ok(result.obligations.length+result.complementary.length>0,'empty review');
 for(const [items,allowed]of [[result.obligations,requested],[result.complementary,complements]])for(const item of items){
  assert.ok(allowed.includes(item.id),'unexpected review item');
  for(const key of ['source','consumer','evidence','assessment'])text(item[key]);
  assert.ok(['approved','inconclusive','rejected'].includes(item.verdict));
 }
 const items=[...result.obligations,...result.complementary];
 if(result.verdict==='approved'){
  assert.deepEqual(result.obligations.map(o=>o.id).sort(),[...requested].sort(),'partial result cannot approve');
  assert.deepEqual(result.complementary.map(o=>o.id).sort(),[...complements].sort(),'partial complementary coverage');
  assert.ok(items.every(i=>i.verdict==='approved'));assert.equal(result.findings.length,0);
 }
 if(items.some(i=>i.verdict==='rejected'))assert.equal(result.verdict,'rejected');
 if(result.verdict==='rejected')assert.ok(items.some(i=>i.verdict==='rejected'),'rejection must identify affected obligation');
}

export function consolidateObligations(catalog,receipts,{publicKey,authors,inputs,verifyProof}) {
 validateConsolidatedCatalog(catalog);assert.equal(typeof verifyProof,'function');
 const active=new Map(),plan=catalog.consolidation,identities=new Map();
 for(const receipt of receipts){
  const r=authenticateReceipt(receipt,publicKey);assert.ok(!authors.includes(r.reviewer),'reviewer is an author');
  const group=plan.groups.find(g=>g.id===r.unitId);assert.ok(group,'unknown group');assert.equal(r.competence,group.id);
  assert.ok(!identities.has(r.reviewer)||identities.get(r.reviewer)===group.id,'reviewer cannot approve different specialties');identities.set(r.reviewer,group.id);
  assert.equal(verifyProof(receipt),true,'execution proof mismatch');
  validateObligationResult({verdict:r.result,summary:r.summary,findings:r.risks,obligations:r.obligations,complementary:r.complementary},r.requested,r.requestedComplements);
  assert.ok(r.requested.every(id=>group.obligations.includes(id)));unique(r.requested);
  assert.ok(r.requestedComplements.every(id=>group.complements.includes(id)));unique(r.requestedComplements);
  for(const [id,item]of [...r.obligations.map(i=>[i.id,i]),...r.complementary.map(i=>['security:'+i.id,i])]){
   const old=active.get(id);
   assert.ok(!(old?.item.verdict==='rejected'&&old.r.candidate===r.candidate&&old.item.context===item.context&&item.verdict!=='rejected'),'unresolved rejection cannot be overwritten');
   active.set(id,{item,r,receipt});
  }
 }
 const approved=[],pending=[],invalid=[],rejected=[],inconclusive=[],hashes={},reviewers={};
 const expected=[...plan.obligations.filter(o=>o.owner!=='integration'),...catalog.contracts.map(c=>({id:'security:'+c.id,owner:'security',contracts:[c.id],dependencies:[],complement:true})),...plan.obligations.filter(o=>o.owner==='integration')];
 const visited=new Set();
 while(visited.size<expected.length){
  const ready=expected.filter(o=>!visited.has(o.id)&&o.dependencies.every(id=>visited.has(id)));assert.ok(ready.length);
  for(const o of ready){
   visited.add(o.id);const found=active.get(o.id);if(!found){pending.push(o.id);continue;}
   const {item,r,receipt}=found;
   if(o.owner==='integration')for(const g of plan.groups.filter(g=>g.id!=='integration')){const ids=[...g.obligations,...g.complements.map(id=>'security:'+id)];if(ids.every(id=>hashes[id]))hashes['@group:'+g.id]=digest(ids.map(id=>[id,hashes[id]]));}
   if(r.candidate!==catalog.candidate||r.base!==catalog.base||r.policy!==catalog.policy||!o.dependencies.every(id=>hashes[id])||(o.owner==='integration'&&plan.groups.filter(g=>g.id!=='integration').some(g=>!hashes['@group:'+g.id]))){invalid.push(o.id);continue;}
   if(item.context!==obligationContext(catalog,o,inputs,hashes)){invalid.push(o.id);continue;}
   if(item.verdict==='approved'){approved.push(o.id);hashes[o.id]=digest({receipt:receipt.data.equivalence?.root||digest(receipt),item});reviewers[o.id]=r.reviewer;}
   else if(item.verdict==='rejected')rejected.push(o.id);else inconclusive.push(o.id);
  }
 }
 const completedGroups=plan.groups.filter(g=>[...g.obligations,...g.complements.map(id=>'security:'+id)].every(id=>approved.includes(id))).map(g=>g.id);
 // Integration's own checks cannot approve a delivery while a specialist is pending.
 const complete=approved.length===expected.length;
 return{status:rejected.length?'correction_required':complete?'awaiting_homologation':approved.length?'partially_reviewed':'review',complete,approved,pending,invalid,rejected,inconclusive,completedGroups,hashes,reviewers};
}

// Rebinding preserves raw results, reviewer and contexts. Consolidation still
// invalidates each changed obligation; no rebind can promote an omitted result.
export async function attestEquivalentObligations({receipt,catalog,inputs,dependencies={},publicKey,authors,verifyProof,signEvent}) {
 validateConsolidatedCatalog(catalog);const r=authenticateReceipt(receipt,publicKey);
 assert.equal(r.consolidated,1);assert.ok(!authors.includes(r.reviewer));assert.equal(verifyProof(receipt),true);
 assert.equal(r.policy,catalog.policy);assert.equal(r.base,catalog.base,'changed base requires review');
 const compatible=r.obligations.some(item=>{const o=catalog.consolidation.obligations.find(o=>o.id===item.id);if(!o||item.verdict!=='approved')return false;try{return item.context===obligationContext(catalog,o,inputs,dependencies);}catch{return false;}})||r.complementary.some(item=>item.verdict==='approved'&&item.context===obligationContext(catalog,{id:'security:'+item.id,owner:'security',contracts:[item.id],dependencies:[],complement:true},inputs,dependencies));
 assert.ok(compatible,'no unchanged approved obligation');
 const data={...r,base:catalog.base,candidate:catalog.candidate,equivalence:{original:digest(receipt),root:r.equivalence?.root||digest(receipt),sourceBase:r.equivalence?.sourceBase||r.base,sourceCandidate:r.equivalence?.sourceCandidate||r.candidate,attestedAt:new Date().toISOString()}};
 const updated={data,signature:await signEvent(data)};authenticateReceipt(updated,publicKey);return updated;
}

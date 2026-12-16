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

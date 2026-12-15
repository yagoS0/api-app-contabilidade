import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {validateCatalog,unitContext,consolidateUnits,digest} from './review-units.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const catalog={version:2,base:'a'.repeat(40),candidate:'b'.repeat(40),policy:'v2',risk:'R4',
 contracts:['capture','custody'].map(id=>({id,domain:'guides',scope:id,acceptance:'idempotent',files:[id],consumers:['route'],evidence:['tests'],dependencies:[]})),
 units:['capture','custody'].map(id=>({id,specialty:'backend',scope:id,contracts:[id],dependsOn:[]})),
 requiredCoverage:[{domain:'guides',specialty:'backend'}]};
const inputs=Object.fromEntries(['capture','custody','route','tests'].map(id=>[id,'1'.repeat(64)]));
const receipt=(unit,result='approved')=>{const data={unitId:unit.id,reviewer:'independent',competence:'backend',executedAt:new Date().toISOString(),context:unitContext(catalog,unit,inputs,{}),base:catalog.base,candidate:catalog.candidate,policy:catalog.policy,scope:unit.scope,proof:'2'.repeat(64),contracts:unit.contracts,result,risks:[],reservations:[]};return {data,signature:sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64')};};
const options={publicKey,authors:['author'],inputs,verifyProof:()=>true};
test('two independent units complete one domain without monolithic review',()=>{
 const first=receipt(catalog.units[0]),second=receipt(catalog.units[1]);
 assert.equal(consolidateUnits(catalog,[first],options).status,'partially_reviewed');
 assert.equal(consolidateUnits(catalog,[first,second],options).complete,true);
});
test('required contract omission rejected',()=>assert.throws(()=>validateCatalog({...catalog,units:catalog.units.slice(0,1)})));
test('missing specialty rejected',()=>assert.throws(()=>validateCatalog({...catalog,requiredCoverage:[{domain:'guides',specialty:'security'}]})));
test('duplicate receipt rejected',()=>{const r=receipt(catalog.units[0]);assert.throws(()=>consolidateUnits(catalog,[r,r],options));});
test('tampering rejected',()=>{const r=receipt(catalog.units[0]);r.data.result='rejected';assert.throws(()=>consolidateUnits(catalog,[r],options));});
test('evidence mismatch rejected',()=>assert.throws(()=>consolidateUnits(catalog,[receipt(catalog.units[0])],{...options,verifyProof:()=>false})));
test('selective input invalidation preserves unaffected approval',()=>{
 const r=consolidateUnits(catalog,catalog.units.map(u=>receipt(u)),{...options,inputs:{...inputs,custody:'3'.repeat(64)}});
 assert.deepEqual(r.approved,['capture']);assert.deepEqual(r.invalid,['custody']);
});
test('inconclusive does not erase valid approval',()=>{
 const r=consolidateUnits(catalog,[receipt(catalog.units[0]),receipt(catalog.units[1],'inconclusive')],options);
 assert.deepEqual(r.approved,['capture']);assert.equal(r.status,'insufficient_evidence');
});
test('material defect blocks',()=>assert.equal(consolidateUnits(catalog,[receipt(catalog.units[0],'rejected')],options).status,'correction_required'));
test('environment failure separate',()=>assert.equal(consolidateUnits(catalog,[receipt(catalog.units[0],'environment_blocked')],options).status,'environment_blocked'));
test('stale candidate fails closed',()=>assert.deepEqual(consolidateUnits({...catalog,candidate:'c'.repeat(40)},[receipt(catalog.units[0])],options).invalid,['capture']));
test('author cannot review own work',()=>assert.throws(()=>consolidateUnits(catalog,[receipt(catalog.units[0])],{...options,authors:['independent']})));

test('signed persistence resumes and detects stale external anchor',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {openUnitJournal}=await import('./review-units.mjs');const dir=await mkdtemp(join(tmpdir(),'altan-review-test-'));
 try {
 const book=await openUnitJournal(dir,publicKey,'initial');
 const anchor=await book.append({type:'approved',receipt:receipt(catalog.units[0])},data=>sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64'));
 const resumed=await openUnitJournal(dir,publicKey,anchor);assert.equal(resumed.entries.length,1);
 await assert.rejects(()=>openUnitJournal(dir,publicKey,'initial'));
 } finally {await rm(dir,{recursive:true,force:true});}
});

test('authenticated equivalence across SHAs preserves only unchanged unit',async()=>{
 const {attestEquivalentUnit}=await import('./review-units.mjs');
 const original=receipt(catalog.units[0]);
 const newer={...catalog,candidate:'c'.repeat(40)};
 const args={receipt:original,oldCatalog:catalog,newCatalog:newer,oldInputs:inputs,newInputs:inputs,oldDependencies:{},newDependencies:{},publicKey,authors:['author'],verifyProof:()=>true,signEvent:data=>sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64')};
 const attested=await attestEquivalentUnit(args);
 assert.equal(attested.data.equivalence.original,digest(original));
 assert.deepEqual(consolidateUnits(newer,[attested],options).approved,['capture']);
 await assert.rejects(()=>attestEquivalentUnit({...args,newInputs:{...inputs,capture:'4'.repeat(64)}}));
});

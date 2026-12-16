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

test('result must bind to one prior dispatch with exact context',async()=>{
 const {validateUnitBindings}=await import('./review-units.mjs');
 const r=receipt(catalog.units[0]);r.data.executionPrefix='p';
 const dispatch={data:{type:'dispatch',prefix:'p',unit:r.data.unitId,context:r.data.context,base:r.data.base,candidate:r.data.candidate}};
 const result={data:{type:'result',receipt:r}};
 assert.throws(()=>validateUnitBindings([result]));
 assert.equal(validateUnitBindings([dispatch]).length,1);
 assert.equal(validateUnitBindings([dispatch,result]).length,0);
 assert.throws(()=>validateUnitBindings([dispatch,result,result]));
 assert.throws(()=>validateUnitBindings([{data:{...dispatch.data,context:'bad'}},result]));
});

test('human review requires actual identity, qualification, candidate and coverage',async()=>{
 const {validateHumanReview}=await import('./review-units-human.mjs');
 const unit=catalog.units[0];
 const result={unitId:unit.id,verdict:'approved',summary:'Reviewed',findings:[],reviewedDomains:['guides'],segments:[{contract:'capture',source:'capture:1',consumer:'route:1',evidence:'tests:1',assessment:'verified',verdict:'approved'}]};
 const review={commit_id:catalog.candidate,state:'APPROVED',user:{login:'human'},submitted_at:new Date().toISOString(),html_url:'https://github.com/example/repo/pull/1#review-1',body:JSON.stringify(result)};
 const args={candidate:catalog.candidate,reviewer:{login:'human',competences:['backend'],qualificationEvidence:'verified qualification record'},competence:'backend',authors:['author'],unit,domains:['guides']};
 assert.equal(validateHumanReview(review,args).verdict,'approved');
 assert.throws(()=>validateHumanReview({...review,commit_id:'d'.repeat(40)},args));
 assert.throws(()=>validateHumanReview(review,{...args,authors:['human']}));
 assert.throws(()=>validateHumanReview(review,{...args,reviewer:{...args.reviewer,competences:[]}}));
 assert.throws(()=>validateHumanReview({...review,state:'COMMENTED'},args));
});

test('G201-G213 exact segment coverage refuses decorated IDs, duplicates, missing contracts and partial approval',async()=>{
 const {validateSegments}=await import('./review-units.mjs');
 const segment=id=>({contract:id,source:'source:1',consumer:'consumer:2',evidence:'test:3',assessment:'full contract',verdict:'approved'});
 const result={verdict:'approved',summary:'complete',findings:[],reviewedDomains:['guides'],segments:[segment('capture'),segment('custody')]};
 validateSegments(result,['capture','custody'],['guides']);
 for(const segments of [[segment('capture')],[segment('capture'),segment('capture')],[segment('capture — operation'),segment('custody')],[segment('capture'),{...segment('custody'),verdict:'inconclusive'}]])assert.throws(()=>validateSegments({...result,segments},['capture','custody'],['guides']));
 assert.throws(()=>validateSegments({...result,reviewedDomains:[]},['capture','custody'],['guides']));
});
test('G211 transversal is required even after all domain contracts approve',()=>{
 const domainCatalog={...catalog,units:[...catalog.units,{id:'system',specialty:'system',scope:'consumer integration',contracts:['capture','custody'],dependsOn:['capture','custody']}],requiredCoverage:[...catalog.requiredCoverage,{domain:'guides',specialty:'system'}]};
 const result=consolidateUnits(domainCatalog,catalog.units.map(u=>receipt(u)),options);
 assert.equal(result.complete,false);assert.deepEqual(result.pending,['system']);
});

test('separate independent units may review the same contract without duplicate segments',()=>{
 const second={...catalog.units[0],id:'capture-second'};
 const c={...catalog,units:[...catalog.units,second]};
 const receipts=[...catalog.units,second].map(u=>receipt(u));
 assert.equal(consolidateUnits(c,receipts,options).complete,true);
});

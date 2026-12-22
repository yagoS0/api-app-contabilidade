import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {generateKeyPairSync,sign} from 'node:crypto';
import {buildConsolidatedCatalog,validateConsolidatedCatalog,obligationContext,validateObligationResult,consolidateObligations,attestEquivalentObligations,authenticateReceipt,digest} from './review-units.mjs';
import {validateCorrectionFindings,verifyEvidentialCorrection,verifyPendingExamination} from './review-units-run.mjs';

// Synthetic fixtures exercise behavior; the optional immutable catalog checks real provenance.
const specialties=['domain','backend','data','ui','ux','system'];
const legacy={version:2,base:'a'.repeat(40),candidate:'b'.repeat(40),policy:'test',risk:'R4',
 contracts:['a','b'].map(id=>({id,domain:id,scope:id,acceptance:'preserve '+id,files:[id+'.js'],consumers:[id+'.consumer'],evidence:[id+'.test.js'],dependencies:[]})),
 units:specialties.flatMap(s=>['a','b'].map(id=>({id:s+'-'+id,specialty:s,scope:id,contracts:[id],dependsOn:[]}))),
 requiredCoverage:specialties.flatMap(specialty=>['a','b'].map(domain=>({specialty,domain})))};
const catalog=buildConsolidatedCatalog(legacy);
const inputs=Object.fromEntries(legacy.contracts.flatMap(c=>[...c.files,...c.consumers,...c.evidence]).map(p=>[p,'1'.repeat(64)]));
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const signed=data=>({data,signature:sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64')});
const item=(id,context,verdict='approved')=>({id,context,verdict,source:'source:1',consumer:'consumer:1',evidence:'test:1',assessment:'verified'});
function receipt(groupId,ids,verdict='approved'){
 const group=catalog.consolidation.groups.find(g=>g.id===groupId);
 const obligations=(ids||group.obligations).map(id=>item(id,obligationContext(catalog,catalog.consolidation.obligations.find(o=>o.id===id),inputs)));
 const complementary=group.complements.map(id=>item(id,obligationContext(catalog,{id:'security:'+id,owner:'security',contracts:[id],dependencies:[],complement:true},inputs)));
 return signed({unitId:groupId,competence:groupId,reviewer:'independent-'+groupId,executedAt:'2026-12-22T00:00:00Z',context:'2'.repeat(64),base:catalog.base,candidate:catalog.candidate,policy:catalog.policy,scope:groupId,proof:'3'.repeat(64),contracts:legacy.contracts.map(c=>c.id),result:verdict,risks:[],reservations:[],summary:'Synthetic inspection',requested:ids||group.obligations,requestedComplements:group.complements,obligations,complementary});
}
const options={publicKey,authors:['author'],inputs,verifyProof:()=>true};
test('consolidation preserves nominal coverage, original units and individual acceptance/evidence',()=>{
 assert.deepEqual(catalog.units,legacy.units);assert.deepEqual(catalog.contracts,legacy.contracts);
 assert.equal(catalog.consolidation.groups.length,6);assert.equal(catalog.consolidation.obligations.length,12);
 for(const o of catalog.consolidation.obligations){assert.ok(o.owner&&o.acceptance.length&&o.evidence.length&&o.units.length);}
 assert.equal(catalog.consolidation.groups.find(g=>g.id==='interface').obligations.length,4);
});
test('real frozen catalog retains 72 obligations,16 contracts,24 original units', {skip:!process.env.ALTAN_QA_REAL_CATALOG},()=>{
 const original=JSON.parse(readFileSync(process.env.ALTAN_QA_REAL_CATALOG,'utf8')),actual=buildConsolidatedCatalog(original);
 assert.equal(actual.consolidation.obligations.length,72);assert.equal(actual.contracts.length,16);assert.equal(actual.units.length,24);
 assert.deepEqual(actual.units,original.units);assert.deepEqual(actual.requiredCoverage,original.requiredCoverage);
 assert.equal(actual.consolidation.groups.length,6);
 assert.deepEqual(actual.consolidation.obligations.map(o=>o.id).sort(),original.requiredCoverage.map(o=>o.specialty+':'+o.domain).sort());
});
test('missing, duplicated and reassigned obligations fail validation',()=>{
 for(const mutate of [c=>c.consolidation.obligations.pop(),c=>c.consolidation.obligations.push(c.consolidation.obligations[0]),c=>c.consolidation.obligations[0].owner='backend',c=>c.consolidation.obligations[0].acceptance=[],c=>c.consolidation.obligations[0].evidence=[]]){const c=structuredClone(catalog);mutate(c);assert.throws(()=>validateConsolidatedCatalog(c));}
});
test('partial result cannot claim full approval and requires individual evidence',()=>{
 const result={verdict:'approved',summary:'tested',findings:[],obligations:[item('domain:a','x')],complementary:[]};
 assert.throws(()=>validateObligationResult(result,['domain:a','domain:b'],[]));
 validateObligationResult({...result,verdict:'inconclusive'},['domain:a','domain:b'],[]);
 for(const key of ['source','consumer','evidence','assessment']){const bad=structuredClone(result);bad.obligations[0][key]='';assert.throws(()=>validateObligationResult(bad,['domain:a'],[]));}
});
test('partial coverage resumes per requirement preserving previous valid result',()=>{
 const first=receipt('fiscal',['domain:a']);const before=consolidateObligations(catalog,[first],options);
 assert.equal(before.complete,false);assert.ok(before.pending.includes('domain:b'));
 const after=consolidateObligations(catalog,[first,receipt('fiscal',['domain:b'])],options);
 assert.ok(after.approved.includes('domain:a'));assert.ok(after.approved.includes('domain:b'));assert.equal(after.complete,false);
 assert.equal(after.hashes['domain:a'],before.hashes['domain:a']);
});
test('tampering, unauthenticated execution proof and author-reviewer fail closed',()=>{
 const good=receipt('fiscal');const bad=structuredClone(good);bad.data.summary='changed';
 assert.throws(()=>consolidateObligations(catalog,[bad],options));
 assert.throws(()=>consolidateObligations(catalog,[good],{...options,verifyProof:()=>false}));
 assert.throws(()=>consolidateObligations(catalog,[good],{...options,authors:['independent-fiscal']}));
});
test('changed evidence selectively invalidates only pertinent obligations',()=>{
 const r=consolidateObligations(catalog,[receipt('fiscal')],{...options,inputs:{...inputs,'a.test.js':'4'.repeat(64)}});
 assert.ok(r.invalid.includes('domain:a'));assert.ok(r.approved.includes('domain:b'));assert.equal(r.complete,false);
});
test('partial approval of another obligation preserves rejection and cannot overwrite it',()=>{
 const rejected=receipt('fiscal',['domain:a']);rejected.data.result='rejected';rejected.data.risks=['material defect'];rejected.data.obligations[0].verdict='rejected';
 const first=signed(rejected.data),other=receipt('fiscal',['domain:b']);
 const state=consolidateObligations(catalog,[first,other],options);
 assert.deepEqual(state.rejected,['domain:a']);assert.ok(state.approved.includes('domain:b'));assert.equal(state.complete,false);assert.equal(state.status,'correction_required');
 assert.throws(()=>consolidateObligations(catalog,[first,other,receipt('fiscal',['domain:a'])],options),/rejection/);
});
test('contract dependencies participate in obligation fingerprints',()=>{
 const c=structuredClone(catalog);c.contracts[0].dependencies=['b'];const o=c.consolidation.obligations.find(o=>o.id==='domain:a');
 assert.notEqual(obligationContext(c,o,inputs),obligationContext(c,o,{...inputs,'b.js':'5'.repeat(64)}));
});
test('legacy reviewer dependencies bind backend to fiscal receipts even when source inputs stay identical',()=>{
 const dependent=structuredClone(legacy);dependent.units.find(u=>u.id==='backend-a').dependsOn=['domain-a'];
 const c=buildConsolidatedCatalog(dependent),o=c.consolidation.obligations.find(o=>o.id==='backend:a');
 assert.ok(o.dependencies.includes('domain:a'));assert.ok(c.consolidation.groups.find(g=>g.id==='backend').dependsOn.includes('fiscal'));
 const before=obligationContext(c,o,inputs,{'domain:a':'8'.repeat(64)});
 assert.notEqual(before,obligationContext(c,o,inputs,{'domain:a':'9'.repeat(64)}));
 assert.throws(()=>obligationContext(c,o,inputs,{}));
 const omitted=structuredClone(c);omitted.consolidation.obligations.find(o=>o.id==='backend:a').dependencies=[];assert.throws(()=>validateConsolidatedCatalog(omitted));
});
test('candidate migration preserves unchanged B and invalidates changed A without rewriting original results',async()=>{
 const previous=receipt('fiscal');previous.data.consolidated=1;const original=signed(previous.data),snapshot=structuredClone(original);
 const next=buildConsolidatedCatalog({...legacy,candidate:'c'.repeat(40)}),changed={...inputs,'a.js':'6'.repeat(64)};
 const args={receipt:original,catalog:next,inputs:changed,publicKey,authors:['author'],verifyProof:()=>true,signEvent:data=>sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64')};
 const rebound=await attestEquivalentObligations(args);authenticateReceipt(rebound,publicKey);
 assert.deepEqual(original,snapshot);assert.deepEqual(rebound.data.obligations,original.data.obligations);assert.equal(rebound.data.result,original.data.result);assert.equal(rebound.data.equivalence.original,digest(original));assert.equal(rebound.data.candidate,next.candidate);
 const state=consolidateObligations(next,[rebound],{...options,inputs:changed});assert.ok(state.approved.includes('domain:b'));assert.ok(state.invalid.includes('domain:a'));assert.equal(state.complete,false);
 await assert.rejects(()=>attestEquivalentObligations({...args,verifyProof:()=>false}));
 await assert.rejects(()=>attestEquivalentObligations({...args,inputs:{...changed,'b.js':'7'.repeat(64)}}));
 const tampered=structuredClone(original);tampered.data.obligations[0].verdict='rejected';await assert.rejects(()=>attestEquivalentObligations({...args,receipt:tampered}));
});
test('missing complementary security coverage prevents full completion',()=>{
 const receipts=catalog.consolidation.groups.filter(g=>!['security','integration'].includes(g.id)).map(g=>receipt(g.id));
 const r=consolidateObligations(catalog,receipts,options);assert.equal(r.complete,false);assert.ok(r.pending.includes('security:a'));
});
test('014 mixed productive and evidential correction requires pertinent changed tests and authenticated proof',()=>{
 const findings=['[P1] source defect','[Evidência insuficiente] revocation test'];
 const correction={findings:[{finding:findings[0],kind:'productive',sources:['a.js'],explanation:'fix'},{finding:findings[1],kind:'evidential',sources:['a.test.js'],explanation:'prove'}]};
 const args={correction,findings,changedProduct:['a.js'],changedTests:['a.test.js'],verifyEvidence:()=>true};
 assert.equal(validateCorrectionFindings(args),true);
 for(const change of [{changedProduct:[]},{changedTests:[]},{changedTests:['unrelated.test.js']},{verifyEvidence:()=>false},{findings:[...findings].reverse()}])assert.equal(validateCorrectionFindings({...args,...change}),false);
 const disguised=structuredClone(correction);disguised.findings[0].kind='evidential';disguised.findings[0].sources=['a.test.js'];
 assert.equal(validateCorrectionFindings({...args,correction:disguised}),false);
 const docs=structuredClone(correction);docs.findings[1].sources=['README.md'];
 assert.equal(validateCorrectionFindings({...args,correction:docs}),false);
});

test('015 pending examination allows no artificial source change but never waives a productive correction',()=>{
 const findings=['[P1] access defect','[Evidência insuficiente] cumulative examination missing'];
 const correction={findings:[{finding:findings[0],kind:'productive',sources:['a.js'],explanation:'fixed'},
  {finding:findings[1],kind:'review-pending',obligations:['domain:b'],explanation:'still pending'}]};
 const args={correction,findings,changedProduct:['a.js'],changedTests:[],verifyPending:()=>true};
 assert.equal(validateCorrectionFindings(args),true);
 assert.equal(validateCorrectionFindings({...args,changedProduct:[]}),false);
 assert.equal(validateCorrectionFindings({...args,verifyPending:undefined}),false);
 assert.equal(validateCorrectionFindings({...args,verifyPending:()=>false}),false);
 const disguised=structuredClone(correction);disguised.findings[0].kind='review-pending';
 assert.equal(validateCorrectionFindings({...args,correction:disguised}),false);
 const evidential=structuredClone(correction);evidential.findings[1].kind='evidential';
 assert.equal(validateCorrectionFindings({...args,correction:evidential,verifyEvidence:()=>true}),false);
});

test('016 coverage label still requires independent pending verification and every productive correction',()=>{
 const findings=['[P1] identity defect','[Cobertura] examination incomplete'];
 const correction={findings:[{kind:'productive',finding:findings[0],sources:['a.js'],explanation:'fixed'},
  {kind:'review-pending',finding:findings[1],obligations:['domain:b'],explanation:'remains pending'}]};
 const args={correction,findings,changedProduct:['a.js'],changedTests:[],verifyPending:()=>true};
 assert.equal(validateCorrectionFindings(args),true);
 for(const change of [{changedProduct:[]},{verifyPending:undefined},{verifyPending:()=>false}])assert.equal(validateCorrectionFindings({...args,...change}),false);
 const disguised=structuredClone(correction);disguised.findings[0].kind='review-pending';
 assert.equal(validateCorrectionFindings({...args,correction:disguised}),false);
});

test('015 authenticates exact pending classification and refuses identity, binding, coverage and approval substitutions',async()=>{
 const {mkdtempSync,writeFileSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');
 const root=mkdtempSync(join(tmpdir(),'altan-pending-review-'));
 const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
 const review=join(root,'review.json'),proof=join(root,'proof.json');
 const finding='[Evidência insuficiente] cumulative examination missing';
 const initial=receipt('fiscal');initial.data.consolidated=1;initial.data.executionPrefix='synthetic/015';
 initial.data.result='rejected';initial.data.risks=['[P1] defect',finding];
 initial.data.obligations[0].verdict='rejected';initial.data.obligations[1].verdict='inconclusive';
 const original=signed(initial.data);
 const actual={scope:{requested:original.data.requested,requestedComplements:[]},result:{verdict:'rejected',summary:'synthetic partial',findings:original.data.risks,obligations:original.data.obligations.map(({context,...o})=>o),complementary:[]}};
 const candidate='c'.repeat(40);
 const data={kind:'pending-examination',result:'pending',originalReceipt:digest(original),prefix:original.data.executionPrefix,previousCandidate:original.data.candidate,candidate,unit:'fiscal',finding,obligations:['domain:b'],reviewer:'independent-classifier'};
 const observation={...data,source:'collaboration',reviewedCommit:candidate,summary:'synthetic classification only, not approval',executedAt:'2026-12-22T00:00:00Z'};
 const seal=()=>{writeFileSync(review,JSON.stringify(observation));data.independentReview={path:review,hash:hash(review)};writeFileSync(proof,JSON.stringify(signed(data)));return {kind:'review-pending',finding,obligations:['domain:b'],evidence:{path:proof,hash:hash(proof)}};};
 const args={receipt:original,actual,candidate,publicKey,authors:['author']};
 assert.equal(verifyPendingExamination(seal(),args),true);
 const snapshot=structuredClone(original);
 assert.throws(()=>verifyPendingExamination(seal(),{...args,authors:['independent-classifier']}));
 assert.throws(()=>verifyPendingExamination(seal(),{...args,candidate:'d'.repeat(40)}));
 for(const [key,value] of [['originalReceipt','0'.repeat(64)],['prefix','other'],['previousCandidate','d'.repeat(40)],['unit','backend'],['finding','other'],['result','approved'],['kind','evidential-correction']]){
  const saved=data[key];data[key]=value;assert.throws(()=>verifyPendingExamination(seal(),args),key);data[key]=saved;
 }
 for(const obligations of [['domain:a'],['domain:unknown'],['domain:b','domain:b'],[]]){
  data.obligations=obligations;observation.obligations=obligations;const f=seal();f.obligations=obligations;
  assert.throws(()=>verifyPendingExamination(f,args));
 }
 data.obligations=['domain:b'];observation.obligations=['domain:b'];
 observation.reviewer='author';assert.throws(()=>verifyPendingExamination(seal(),args));observation.reviewer=data.reviewer;
 observation.result='approved';assert.throws(()=>verifyPendingExamination(seal(),args));observation.result='pending';
 const unsigned=seal();const changed=JSON.parse(readFileSync(proof,'utf8'));changed.signature='';writeFileSync(proof,JSON.stringify(changed));unsigned.evidence.hash=hash(proof);
 assert.throws(()=>verifyPendingExamination(unsigned,args));
 const approved=structuredClone(actual);approved.result.obligations[1].verdict='approved';
 assert.throws(()=>verifyPendingExamination(seal(),{...args,actual:approved}));
 const omitted=structuredClone(actual);omitted.result.obligations.pop();
 assert.equal(verifyPendingExamination(seal(),{...args,actual:omitted}),true);
 assert.deepEqual(original,snapshot);
 const state=consolidateObligations(catalog,[original],options);
 assert.equal(state.complete,false);assert.deepEqual(state.approved,[]);assert.ok(state.rejected.includes('domain:a'));assert.ok(state.inconclusive.includes('domain:b'));
});
test('014 verifies signed nominal evidence and rejects changed source, failed test and false independent identity',async()=>{
 const {mkdtempSync,writeFileSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');
 const root=mkdtempSync(join(tmpdir(),'altan-evidential-qa-'));
 const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
 const source=join(root,'a.test.js'),raw=join(root,'test.json'),review=join(root,'review.json'),proof=join(root,'proof.json');
 writeFileSync(source,'synthetic test');
 const output={testResults:[{name:source,assertionResults:[{fullName:'revocation',status:'passed'}]}]};
 writeFileSync(raw,JSON.stringify(output));
 const finding='[Evidência insuficiente] revocation';
 const data={kind:'evidential-correction',result:'approved',candidate:catalog.candidate,finding,reviewer:'independent',sources:[{path:'a.test.js',hash:hash(source)}],tests:[{source:'a.test.js',path:raw,hash:hash(raw),name:'revocation'}]};
 const observation={source:'collaboration',reviewer:data.reviewer,reviewedCommit:data.candidate,result:'approved',finding,sources:data.sources,tests:data.tests,summary:'synthetic independent observation',executedAt:'2026-12-22T00:00:00Z'};
 const seal=()=>{writeFileSync(review,JSON.stringify(observation));data.independentReview={path:review,hash:hash(review)};writeFileSync(proof,JSON.stringify(signed(data)));return {kind:'evidential',finding,sources:['a.test.js'],evidence:{path:proof,hash:hash(proof)}};};
 const args={root,candidate:catalog.candidate,publicKey,authors:['author']};
 const valid=seal();assert.equal(verifyEvidentialCorrection(valid,args),true);
 assert.throws(()=>verifyEvidentialCorrection(valid,{...args,authors:['independent']}));
 assert.throws(()=>verifyEvidentialCorrection(valid,{...args,candidate:'c'.repeat(40)}));
 writeFileSync(source,'changed');assert.throws(()=>verifyEvidentialCorrection(valid,args));writeFileSync(source,'synthetic test');
 observation.reviewer='other';assert.throws(()=>verifyEvidentialCorrection(seal(),args));observation.reviewer='independent';
 output.testResults[0].assertionResults[0].status='failed';writeFileSync(raw,JSON.stringify(output));data.tests[0].hash=hash(raw);assert.throws(()=>verifyEvidentialCorrection(seal(),args));
 output.testResults[0].assertionResults[0].status='passed';writeFileSync(raw,JSON.stringify(output));data.tests[0].hash=hash(raw);const restored=seal();
 const unsigned=JSON.parse(readFileSync(proof,'utf8'));unsigned.signature='';writeFileSync(proof,JSON.stringify(unsigned));restored.evidence.hash=hash(proof);assert.throws(()=>verifyEvidentialCorrection(restored,args));
});

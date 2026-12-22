import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {runUnits,reconcileCompletedResults} from './review-units-run.mjs';
import {digest} from './review-units.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const signEvent=data=>sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64');
const signed=data=>({data,signature:signEvent(data)});
function setup(){
 const tmp=mkdtempSync(join(tmpdir(),'altan-units-runner-')),root=join(tmp,'repo');mkdirSync(root);
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
 git('init','-q');git('config','user.email','synthetic@example.invalid');git('config','user.name','Synthetic');
 writeFileSync(join(root,'source'),'test');git('add','.');git('commit','-qm','fixture');const head=git('rev-parse','HEAD');
 const catalog={version:2,base:head,candidate:head,policy:'v2',risk:'R4',contracts:['a','b'].map(id=>({id,domain:'guides',domains:['guides'],scope:id,acceptance:'exact identity',files:['source'],consumers:['source'],evidence:['source'],dependencies:[]})),units:['a','b'].map(id=>({id,specialty:'domain',scope:id,contracts:[id],dependsOn:[]})),pilots:[{id:'custody',contracts:['a','b'],units:['a','b']}],requiredCoverage:[{specialty:'domain',domain:'guides'}]};
 const transcript=join(tmp,'native-synthetic.json');writeFileSync(transcript,JSON.stringify({source:'collaboration',reviewer:'independent',reviewedCommit:head,result:'approved',summary:'synthetic native result',scope:['runtime'],executedAt:new Date().toISOString()}));
 const evidence=join(tmp,'independent.json');writeFileSync(evidence,JSON.stringify(signed({result:'approved',governance:head,reviewer:'independent',executionProof:{path:transcript,hash:createHash('sha256').update(readFileSync(transcript)).digest('hex')}})));
 const descriptor={path:evidence,hash:createHash('sha256').update(readFileSync(evidence)).digest('hex')};
 const adoption=signed({state:'pilot-only',governance:head,ciGovernance:head,pilotScope:'custody',pilotUnits:['a','b'],catalog:digest(catalog),independentReview:descriptor});
 const options={root,catalog,adoption,publicKey,signEvent,journalDirectory:join(tmp,'journal'),anchor:'initial',runDir:join(tmp,'runs'),remote:{repository:'test/repo',trustedGovernance:head},authors:['author'],verifyRemote:async()=>({provenance:{head,base:head,prNumber:1}}),recheckRemote:async()=>{}};
 let calls=0;
 options.adapter=async({runDir,callId,schema,domains})=>{
  assert.deepEqual(schema.properties.segments.items.properties.contract.enum,[callId.endsWith('-a')?'a':'b']);assert.equal(schema.properties.segments.minItems,1);assert.equal(schema.properties.segments.maxItems,1);
  calls++;const prefix=resolve(runDir,callId),id=callId.endsWith('-a')?'a':'b';
  const result={verdict:'approved',summary:'synthetic inspection',findings:[],reviewedDomains:domains,segments:[{contract:id,source:'source:1',consumer:'source:1',evidence:'source:1',assessment:'synthetic',verdict:'approved'}]};
  writeFileSync(prefix+'.schema.json',JSON.stringify(schema));writeFileSync(prefix+'.stderr.log','');writeFileSync(prefix+'.result.json',JSON.stringify(result));
  writeFileSync(prefix+'.stdout.log',[{type:'thread.started',thread_id:'independent-'+callId},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},{type:'turn.completed'}].map(JSON.stringify).join('\n'));
  return result;
 };
 return{options,calls:()=>calls};
}
test('runner persists two synthetic independent executions and resumes without redispatch',async()=>{
 const f=setup();const first=await runUnits(f.options);assert.equal(first.pilotComplete,true);assert.equal(first.complete,false);assert.equal(f.calls(),2);
 const second=await runUnits({...f.options,anchor:first.anchor});assert.equal(second.pilotComplete,true);assert.equal(f.calls(),2);
});
test('runner rejects catalog candidate different from actual HEAD before any adapter',async()=>{
 const f=setup();f.options.catalog.candidate='c'.repeat(40);await assert.rejects(()=>runUnits(f.options),/HEAD/);assert.equal(f.calls(),0);
});
test('interrupted reserved execution requires reconciliation, never automatic redispatch',async()=>{
 const f=setup();f.options.adapter=async()=>{throw Error('synthetic interrupted');};
 const first=await runUnits(f.options);assert.equal(first.state,'environment_blocked');
 const second=await runUnits({...f.options,anchor:first.anchor});assert.equal(second.reason,'unreconciled_dispatch');
});


test('adoption cannot replace independent execution proof with a signed boolean claim',async()=>{
 const f=setup(),descriptor=f.options.adoption.data.independentReview;
 writeFileSync(descriptor.path,JSON.stringify(signed({result:'approved',governance:f.options.catalog.candidate,reviewer:'independent'})));
 descriptor.hash=createHash('sha256').update(readFileSync(descriptor.path)).digest('hex');
 f.options.adoption=signed(f.options.adoption.data);
 await assert.rejects(()=>runUnits(f.options));assert.equal(f.calls(),0);
});
test('mass adoption requires actual pilot receipts and accepts their historical journal prefix',async()=>{
 const f=setup(),pilot=await runUnits(f.options);
 const {openUnitJournal}=await import('./review-units.mjs');
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,pilot.anchor);
 const receipts=book.entries.filter(e=>e.data.type==='result').map(e=>digest(e.data.receipt));
 const proofPath=join(f.options.journalDirectory,'..','complex-proof.json');
 writeFileSync(proofPath,JSON.stringify(signed({result:'approved',governance:f.options.catalog.candidate,reviewer:'independent',kind:'complex-domain',scope:'custody',anchor:pilot.anchor,units:['a','b'],receipts})));
 const complexDomainProof={path:proofPath,hash:createHash('sha256').update(readFileSync(proofPath)).digest('hex')};
 const newer=await book.append({type:'checkpoint',reason:'synthetic prefix retention'},signEvent);
 const adoption=signed({...f.options.adoption.data,state:'adopted',complexDomainProof});
 const mass=await runUnits({...f.options,adoption,anchor:newer});assert.equal(mass.complete,true);assert.equal(f.calls(),2);
 const forged=JSON.parse(readFileSync(proofPath,'utf8'));forged.data.receipts=['0'.repeat(64),'1'.repeat(64)];writeFileSync(proofPath,JSON.stringify(signed(forged.data)));
 const changed={...complexDomainProof,hash:createHash('sha256').update(readFileSync(proofPath)).digest('hex')};
 await assert.rejects(()=>runUnits({...f.options,anchor:newer,adoption:signed({...adoption.data,complexDomainProof:changed})}),/pilot receipt/);
});

test('runner reattests unchanged approved units after new SHA without new dispatch',async()=>{
 const f=setup(),first=await runUnits(f.options);
 execFileSync('git',['commit','--allow-empty','-qm','synthetic metadata advance'],{cwd:f.options.root});
 const next=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();
 const catalog={...f.options.catalog,candidate:next};
 const adoption=signed({...f.options.adoption.data,catalog:digest(catalog)});
 const result=await runUnits({...f.options,catalog,adoption,anchor:first.anchor,verifyRemote:async()=>({provenance:{head:next,base:catalog.base,prNumber:1}})});
 assert.equal(result.pilotComplete,true);assert.equal(f.calls(),2);
 const {openUnitJournal}=await import('./review-units.mjs');
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,result.anchor);
 assert.equal(book.entries.filter(e=>e.data.type==='dispatch').length,2);
 assert.equal(book.entries.filter(e=>e.data.type==='equivalence').length,2);
});

test('signed reconciliation closes interrupted reservation without refunding consumed call',async()=>{
 const f=setup(),adapter=f.options.adapter;
 const first=await runUnits({...f.options,adapter:async()=>{throw Error('synthetic stopped process');}});
 const {openUnitJournal}=await import('./review-units.mjs');
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,first.anchor);
 const dispatch=book.entries.find(e=>e.data.type==='dispatch').data;
 const path=join(f.options.journalDirectory,'..','termination.json');writeFileSync(path,JSON.stringify({executionPrefix:dispatch.prefix,processTerminated:true,observer:'synthetic coordinator'}));
 const resolution=signed({decision:'terminated_without_result',source:'coordinator-observation',prefix:dispatch.prefix,context:dispatch.context,observedAt:new Date().toISOString(),reason:'synthetic termination verified',evidence:{path,hash:createHash('sha256').update(readFileSync(path)).digest('hex')}});
 const resumed=await runUnits({...f.options,adapter,anchor:first.anchor,reconciliations:[resolution]});
 assert.equal(resumed.pilotComplete,true);assert.equal(f.calls(),2);
 const final=await openUnitJournal(f.options.journalDirectory,publicKey,resumed.anchor);
 assert.equal(final.entries.filter(e=>e.data.type==='dispatch').length,3);
 assert.equal(final.entries.filter(e=>e.data.type==='interruption-resolved').length,1);
});
test('semantic dependency identity survives equivalent candidate migration',async()=>{
 const f=setup();
 // Unit b examines a boundary after the independent unit a.
 f.options.catalog.units[1].dependsOn=['a'];
 f.options.adoption=signed({...f.options.adoption.data,catalog:digest(f.options.catalog)});
 const first=await runUnits(f.options);assert.equal(first.pilotComplete,true);
 execFileSync('git',['commit','--allow-empty','-qm','synthetic second SHA'],{cwd:f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();
 const catalog={...f.options.catalog,candidate:head};
 const next=await runUnits({...f.options,catalog,anchor:first.anchor,adoption:signed({...f.options.adoption.data,catalog:digest(catalog)}),verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})});
 assert.equal(next.pilotComplete,true);assert.equal(f.calls(),2);
});

const hashFile=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
test('consolidated runner resumes partial fiscal review, adopts pilot and completes six groups without redispatch',async()=>{
 const {buildConsolidatedCatalog,openUnitJournal}=await import('./review-units.mjs');
 const f=setup(),specialties=['domain','backend','data','ui','ux','system'];
 f.options.catalog.units=specialties.map(s=>({id:s,specialty:s,scope:s,contracts:['a','b'],dependsOn:[]}));
 f.options.catalog.requiredCoverage=specialties.flatMap(specialty=>['guides','other'].map(domain=>({specialty,domain})));
 f.options.catalog.contracts[1].domains=['other'];
 f.options.catalog=buildConsolidatedCatalog(f.options.catalog);
 f.options.adoption=signed({...f.options.adoption.data,state:'consolidated-pilot',catalog:digest(f.options.catalog),budget:{previousConsumed:28,phaseMaximum:35,accumulatedMaximum:63}});
 let calls=0;const assignments=[];
 f.options.adapter=async({runDir,callId,schema})=>{
  calls++;const prefix=resolve(runDir,callId),scope=JSON.parse(readFileSync(prefix+'.scope.json','utf8'));
  assignments.push({group:scope.group.id,ids:scope.requested});
  const make=id=>({id,verdict:'approved',source:'source:1',consumer:'source:1',evidence:'source:1',assessment:'synthetic result'});
  const result={verdict:calls===1?'inconclusive':'approved',summary:'synthetic',findings:[],obligations:(calls===1?scope.requested.slice(0,1):scope.requested).map(make),complementary:scope.requestedComplements.map(make)};
  writeFileSync(prefix+'.schema.json',JSON.stringify(schema));writeFileSync(prefix+'.stderr.log','');writeFileSync(prefix+'.result.json',JSON.stringify(result));
  writeFileSync(prefix+'.stdout.log',[{type:'thread.started',thread_id:'independent-'+scope.group.id},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},{type:'turn.completed'}].map(JSON.stringify).join('\n'));
  return result;
 };
 const partial=await runUnits(f.options);assert.equal(partial.complete,false);assert.equal(calls,1);
 const pilot=await runUnits({...f.options,anchor:partial.anchor});assert.equal(pilot.pilotComplete,true);assert.equal(calls,2);
 assert.equal(assignments[1].ids.length,1);assert.ok(!assignments[1].ids.includes(assignments[0].ids[0]));
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,pilot.anchor);
 const receipts=book.entries.filter(e=>e.data.type==='result').map(e=>digest(e.data.receipt));
 const path=join(f.options.journalDirectory,'..','consolidated-proof.json');
 writeFileSync(path,JSON.stringify(signed({result:'approved',governance:f.options.catalog.candidate,reviewer:'independent',kind:'consolidated-domain',anchor:pilot.anchor,obligations:f.options.catalog.consolidation.groups.find(g=>g.id==='fiscal').obligations,receipts})));
 const adoption=signed({...f.options.adoption.data,state:'adopted',complexDomainProof:{path,hash:hashFile(path)}});
 const complete=await runUnits({...f.options,adoption,anchor:pilot.anchor});assert.equal(complete.complete,true);assert.equal(calls,7);
 assert.equal(assignments.at(-1).group,'integration');assert.equal(new Set(assignments.map(a=>a.group)).size,6);
 const resumed=await runUnits({...f.options,adoption,anchor:complete.anchor});assert.equal(resumed.complete,true);assert.equal(calls,7);
 // All fixture contracts consume source: changing it includes the fiscal checks.
 writeFileSync(join(f.options.root,'source'),'new reviewed behavior');execFileSync('git',['add','source'],{cwd:f.options.root});execFileSync('git',['commit','-qm','change fiscal source'],{cwd:f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();
 const legacy=structuredClone(f.options.catalog);delete legacy.consolidation;legacy.candidate=head;const nextCatalog=buildConsolidatedCatalog(legacy);
 const refreshed=await runUnits({...f.options,catalog:nextCatalog,adoption:signed({...adoption.data,catalog:digest(nextCatalog)}),anchor:resumed.anchor,verifyRemote:async()=>({provenance:{head,base:nextCatalog.base,prNumber:1}})});
 assert.equal(refreshed.complete,true);assert.equal(calls,13);assert.equal(assignments[7].group,'fiscal');assert.equal(assignments.at(-1).group,'integration');
});
test('consolidated rejection survives documentation-only new candidate without another dispatch',async()=>{
 const {buildConsolidatedCatalog,openUnitJournal}=await import('./review-units.mjs');const f=setup();
 f.options.catalog=buildConsolidatedCatalog(f.options.catalog);
 f.options.adoption=signed({...f.options.adoption.data,state:'consolidated-pilot',catalog:digest(f.options.catalog),budget:{previousConsumed:28,phaseMaximum:35,accumulatedMaximum:63}});
 let calls=0;
 f.options.adapter=async({runDir,callId,schema})=>{
  calls++;const prefix=resolve(runDir,callId),scope=JSON.parse(readFileSync(prefix+'.scope.json','utf8'));
  const result={verdict:'rejected',summary:'source:1 material defect',findings:['[P1] source:1 material defect'],obligations:scope.requested.map(id=>({id,verdict:'rejected',source:'source:1',consumer:'source:1',evidence:'source:1',assessment:'defect'})),complementary:[]};
  writeFileSync(prefix+'.schema.json',JSON.stringify(schema));writeFileSync(prefix+'.stderr.log','');writeFileSync(prefix+'.result.json',JSON.stringify(result));
  writeFileSync(prefix+'.stdout.log',[{type:'thread.started',thread_id:'independent-fiscal'},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},{type:'turn.completed'}].map(JSON.stringify).join('\n'));return result;
 };
 const rejected=await runUnits(f.options);assert.equal(rejected.complete,false);assert.equal(calls,1);
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,rejected.anchor);const original=book.entries.find(e=>e.data.type==='result').data.receipt;
 writeFileSync(join(f.options.root,'README.md'),'documentation only');execFileSync('git',['add','README.md'],{cwd:f.options.root});execFileSync('git',['commit','-qm','documentation only'],{cwd:f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();
 const legacy=structuredClone(f.options.catalog);delete legacy.consolidation;legacy.candidate=head;const catalog=buildConsolidatedCatalog(legacy);
 const result=await runUnits({...f.options,catalog,anchor:rejected.anchor,adoption:signed({...f.options.adoption.data,catalog:digest(catalog)}),verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})});
 assert.equal(result.complete,false);assert.equal(result.status,'correction_required');assert.equal(calls,1);
 const after=await openUnitJournal(f.options.journalDirectory,publicKey,result.anchor);assert.equal(after.entries.filter(e=>e.data.type==='dispatch').length,1);assert.deepEqual(after.entries.find(e=>e.data.type==='result').data.receipt,original);
});
test('015 runner retains mixed rejection, requires authenticated classification and accumulates only fresh reviewed coverage',async()=>{
 const {buildConsolidatedCatalog,openUnitJournal}=await import('./review-units.mjs');const f=setup();
 f.options.catalog.contracts[1].domains=['other'];
 f.options.catalog.units=[{id:'domain',specialty:'domain',scope:'fiscal',contracts:['a','b'],dependsOn:[]}];
 f.options.catalog.requiredCoverage=['guides','other'].map(domain=>({specialty:'domain',domain}));
 f.options.catalog=buildConsolidatedCatalog(f.options.catalog);
 f.options.adoption=signed({...f.options.adoption.data,state:'consolidated-pilot',catalog:digest(f.options.catalog),budget:{previousConsumed:28,phaseMaximum:35,accumulatedMaximum:63}});
 const findings=['[P1] source:1 access defect','[Evidência insuficiente] cumulative examination missing'];let calls=0;
 f.options.adapter=async({runDir,callId,schema})=>{
  calls++;const prefix=resolve(runDir,callId),scope=JSON.parse(readFileSync(prefix+'.scope.json','utf8'));
  const make=(id,verdict)=>({id,verdict,source:'source:1',consumer:'source:1',evidence:'source:1',assessment:'synthetic inspection'});
  const result=calls===1?{verdict:'rejected',summary:'source:1 mixed result',findings,obligations:[make('domain:guides','rejected'),make('domain:other','inconclusive')],complementary:[]}:
   {verdict:'inconclusive',summary:'synthetic measurable partial review',findings:[],obligations:[make('domain:other','approved')],complementary:[]};
  writeFileSync(prefix+'.schema.json',JSON.stringify(schema));writeFileSync(prefix+'.stderr.log','');writeFileSync(prefix+'.result.json',JSON.stringify(result));
  writeFileSync(prefix+'.stdout.log',[{type:'thread.started',thread_id:'independent-fiscal'},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},{type:'turn.completed'}].map(JSON.stringify).join('\n'));return result;
 };
 const rejected=await runUnits(f.options);assert.equal(calls,1);
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,rejected.anchor),original=book.entries.find(e=>e.data.type==='result').data.receipt;
 const previous=f.options.catalog.candidate;
 writeFileSync(join(f.options.root,'source'),'corrected source');execFileSync('git',['add','source'],{cwd:f.options.root});execFileSync('git',['commit','-qm','synthetic focal correction'],{cwd:f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();
 const legacy=structuredClone(f.options.catalog);delete legacy.consolidation;legacy.candidate=head;const catalog=buildConsolidatedCatalog(legacy);
 const correction={prefix:original.data.executionPrefix,previousCandidate:previous,candidate:head,unit:'fiscal',findings:[{kind:'productive',finding:findings[0],explanation:'source corrected',sources:['source']},{kind:'review-pending',finding:findings[1],explanation:'still requires examination',obligations:['domain:other']}]};
 const adoption=()=>signed({...f.options.adoption.data,catalog:digest(catalog),materialCorrections:[correction]});
 const options={...f.options,catalog,anchor:rejected.anchor,verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})};
 await assert.rejects(()=>runUnits({...options,adoption:adoption()}));assert.equal(calls,1);
 const review=join(f.options.runDir,'classification-observation.json'),proof=join(f.options.runDir,'classification.json');
 const data={kind:'pending-examination',result:'pending',originalReceipt:digest(original),prefix:original.data.executionPrefix,previousCandidate:previous,candidate:head,unit:'fiscal',finding:findings[1],obligations:['domain:other'],reviewer:'independent-classifier'};
 writeFileSync(review,JSON.stringify({...data,source:'collaboration',reviewedCommit:head,summary:'synthetic independent classification',executedAt:new Date().toISOString()}));
 writeFileSync(proof,JSON.stringify(signed({...data,independentReview:{path:review,hash:hashFile(review)}})));
 correction.findings[1].evidence={path:proof,hash:hashFile(proof)};
 const partial=await runUnits({...options,adoption:adoption()});assert.equal(calls,2);assert.equal(partial.complete,false);assert.equal(partial.pilotComplete,false);
 const after=await openUnitJournal(f.options.journalDirectory,publicKey,partial.anchor);
 const receipts=after.entries.filter(e=>e.data.type==='result').map(e=>e.data.receipt);
 assert.equal(receipts.length,2);assert.deepEqual(receipts[0],original);
 assert.deepEqual(receipts[1].data.obligations.map(o=>[o.id,o.verdict]),[['domain:other','approved']]);
 assert.equal(after.entries.filter(e=>e.data.type==='dispatch').length,2);
});

async function incompatibleFixture(rawResult,configure=()=>{}) {
 const f=setup();configure(f);let anchor='initial';
 const original=f.options.adapter;
 f.options.onAnchor=value=>{anchor=value;};
 f.options.adapter=async args=>{
  const valid=await original(args),prefix=resolve(args.runDir,args.callId);
  const result=rawResult||{...valid,verdict:'rejected',findings:['synthetic material defect'],segments:valid.segments.map(s=>({...s,contract:s.contract+' — suboperation',verdict:'rejected'}))};
  writeFileSync(prefix+'.result.json',JSON.stringify(result));
  writeFileSync(prefix+'.stdout.log',[{type:'thread.started',thread_id:'independent-'+args.callId},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},{type:'turn.completed'}].map(JSON.stringify).join('\n'));
  return result;
 };
 await assert.rejects(()=>runUnits(f.options));
 const {openUnitJournal}=await import('./review-units.mjs');
 const book=await openUnitJournal(f.options.journalDirectory,publicKey,anchor),dispatch=book.entries.find(e=>e.data.type==='dispatch').data;
 const adoption=signed({...f.options.adoption.data,state:'suspended',authors:f.options.authors,journalDirectory:f.options.journalDirectory});
 const artifacts=Object.fromEntries(['.schema.json','.stdout.log','.stderr.log','.result.json','.scope.json','.prompt.txt'].map(s=>[s,hashFile(dispatch.prefix+s)]));
 const resolution=signed({decision:'completed_incompatible_result',source:'coordinator-observation',observer:'synthetic coordinator',observedAt:new Date().toISOString(),reason:'existing completed result is incompatible',prefix:dispatch.prefix,context:dispatch.context,artifacts,governance:f.options.catalog.candidate,suspendedAdoption:digest(adoption)});
 const args={journalDirectory:f.options.journalDirectory,anchor,publicKey,signEvent,adoption,governance:f.options.catalog.candidate,authors:f.options.authors,reconciliations:[resolution]};
 return {f,args,resolution,dispatch,artifacts,openUnitJournal};
}
test('completed incompatible rejection is preserved, authenticated and never refunded or approved',async()=>{
 const x=await incompatibleFixture(),before=x.artifacts;
 const r=await reconcileCompletedResults(x.args);assert.equal(r.status,'suspended');assert.equal(r.consumed,1);
 const book=await x.openUnitJournal(x.args.journalDirectory,publicKey,r.anchor);
 const event=book.entries.at(-1).data;assert.equal(event.type,'completed-incompatible');assert.equal(event.rawVerdict,'rejected');assert.equal(event.rawResult.findings.length,1);
 assert.equal(book.entries.filter(e=>e.data.type==='result').length,0);
 for(const [suffix,hash] of Object.entries(before))assert.equal(hashFile(x.dispatch.prefix+suffix),hash);
 const again=await reconcileCompletedResults({...x.args,anchor:r.anchor});assert.equal(again.anchor,r.anchor);
 const resume=await runUnits({...x.f.options,anchor:r.anchor});assert.equal(resume.status,'correction_required');assert.equal(x.f.calls(),1);
});
test('completed result cannot be discarded as termination; forged observation and altered bytes fail closed',async()=>{
 const x=await incompatibleFixture();
 const termination=signed({...x.resolution.data,decision:'terminated_without_result'});
 await assert.rejects(()=>runUnits({...x.f.options,anchor:x.args.anchor,reconciliations:[termination]}),/completed result/);
 const forged=structuredClone(x.resolution);forged.data.observer='forged';
 await assert.rejects(()=>reconcileCompletedResults({...x.args,reconciliations:[forged]}),/signature/);
 writeFileSync(x.dispatch.prefix+'.stderr.log','changed');
 await assert.rejects(()=>reconcileCompletedResults(x.args),/artifacts changed/);
});
test('incompatible apparent approval is insufficient, never a completed domain',async()=>{
 const raw={verdict:'approved',findings:[],summary:'synthetic insufficient',reviewedDomains:['guides'],segments:[]};
 const x=await incompatibleFixture(raw),r=await reconcileCompletedResults(x.args);
 const resume=await runUnits({...x.f.options,anchor:r.anchor});assert.equal(resume.status,'insufficient_evidence');assert.equal(resume.complete,false);
});
test('corrected candidate can resume after preserved incompatible rejection under same journal',async()=>{
 const x=await incompatibleFixture(),r=await reconcileCompletedResults(x.args);
 writeFileSync(join(x.f.options.root,'source'),'synthetic corrected behavior');execFileSync('git',['add','source'],{cwd:x.f.options.root});execFileSync('git',['commit','-qm','synthetic correction identity'],{cwd:x.f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:x.f.options.root,encoding:'utf8'}).trim();
 const catalog={...x.f.options.catalog,candidate:head};const clean=setup();
 const materialCorrections=[{prefix:x.dispatch.prefix,previousCandidate:x.dispatch.candidate,candidate:head,unit:x.dispatch.unit,findings:[{finding:'synthetic material defect',sources:['source'],explanation:'synthetic corrected behavior'}]}];
 const result=await runUnits({...x.f.options,adapter:clean.options.adapter,catalog,adoption:signed({...x.f.options.adoption.data,catalog:digest(catalog),materialCorrections}),anchor:r.anchor,verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})});
 assert.equal(result.pilotComplete,true);
 const book=await x.openUnitJournal(x.args.journalDirectory,publicKey,result.anchor);assert.equal(book.entries.filter(e=>e.data.type==='dispatch').length,3);assert.equal(book.entries.filter(e=>e.data.type==='completed-incompatible').length,1);
});

// Exact public-to-this-workspace rejected response; no normalization or approval.
const realRejectedFixture={"verdict": "rejected", "findings": ["[P1] SerproPgdasDeclaracaoService.js:639-675,710-743 permite que a captura sobrescreva o imposto declarado antes da geração contábil com fonte EXTRATO. circularDasCapturado.js:38-40 grava o total da guia. AccountingEntryGeneratorService.js:221-230,502-503,529-553 pode substituir o principal provisionado pelo total com acréscimos quando a composição falha.", "[P1] SerproPgdasDeclaracaoService.js:555-587 chama ensureDasGuideRecord sem numeroDeclaracao quando o extrato retorna NOT_FOUND e o índice contém DAS. Sem guia local, a captura e a contabilização acontecem antes da recusa obrigatória de custódia estruturada em composition/custodiaSn.js:34-45.", "[P1] FechamentoService.js:1346-1395 ainda permite captura direta quando a sincronização retorna sem guia e sem erro, inclusive no retorno INCOMPLETE de SerproPgdasDeclaracaoService.js:594-616. Esse caminho ignora a custódia exata do DAS e pode liberar reenvio após selecionar a guia mais recente da competência.", "[P1] SerproHttpClient.js:11-24,135-148 exclui GERARDAS12 e GERARDASCOBRANCA17 da validação de resposta inconclusiva. Um HTTP 202 de emissão pode encerrar a reserva como sucesso antes da interpretação do documento, sem manter o bloqueio durável de resultado incerto."], "reviewedDomains": ["api", "fiscal", "accounting", "commercial", "communication", "guides", "operations", "portal", "web"], "summary": "Reprovado o contrato das-capture-accounting no intervalo 181ce1e9..64b66f2a. Manifesto conferido pelo SHA256 informado e árvore candidata confirmada. Captura autorizada e reserva têm proteção em SerproCallGuard.js:82-131,145-169, mas a emissão inconclusiva permanece descoberta em SerproHttpClient.js:11,135-148. Persistência e isolamento têm evidência em migration.sql de 20261214093000_sn_custodia:67-94 e AccountingEntryGeneratorService.js:633-699, porém a origem do valor se perde entre circularDasCapturado.js:38-40 e SerproPgdasDeclaracaoService.js:737-743. A prevenção de repetição em FechamentoService.js:1358-1372 cobre exceções explícitas, mas deixa uma captura alternativa sem custódia quando o extrato é incompleto. Os testes PostgreSQL dasPersistencia44:115-148 e dasContabilidade443:75-128 caracterizam concorrência, reserva e falhas parciais separadamente. custodiaRetryIndependent.test.js:56-68 usa ledger simulado. A revisão foi estática, sem execução de regressões, provedores ou alteração de arquivos. Os defeitos identificados no comportamento cumulativo incluem caminhos legados e não são todos atribuídos à introdução pelo delta.", "segments": [{"contract": "das-capture-accounting — Captura autorizada e reserva", "source": "SerproPgdasDeclaracaoService.js:27-186,227-292,464-552,579-587 e SerproHttpClient.js:11-24,41-72,133-148", "consumer": "API fiscal, accountingEntries.js:1420-1453, firm/index.js:4573-4582, client/index.js:1371-1383, SerproPaymentConfirmationService.js:139 e serproPgdasdWorker.js:235-274", "evidence": "SerproCallGuard.js:82-131,145-169,179-187 serializa reservas e protege chamadas reservadas ou incertas. dasPersistencia44.postgres.test.js:130-148 exercita conexões independentes e reconexão. SerproPgdasdService.js:4-5,21-57 identifica os dois serviços de emissão. http202.consulta.test.js:43-111 cobre consultas e cache. dasPagamentoIndice.test.js:3 e pagamentoAutomatico.test.js:114-116 distinguem confirmação e aviso.", "assessment": "A normalização de competência, leitura recursiva do índice e montagem da consulta permanecem compartilhadas com o fluxo de pagamento. O escritório mantém autorização por empresa e bloqueio de mês fechado. O portal e o recálculo por comunicação utilizam a mesma emissão. A validação de HTTP inconclusivo não abrange esses serviços. A reserva pode terminar como sucesso mesmo sem documento conclusivo. Na ausência de declaração, a captura também pode ocorrer antes de existir a identidade exigida para custódia.", "verdict": "rejected"}, {"contract": "das-capture-accounting — Persistência/idempotência contábil e isolamento", "source": "SerproPgdasDeclaracaoService.js:210-225,295-455,639-743, CaptureSerproGuidesService.js:136-205 e modules/accounting/application/contabilizarDasCapturado.js:11-53", "consumer": "Contabilidade, Guias, Fiscal, OperationsDocuments.js:53-83, fluxoPgdas.js:33-34, useManageCompaniesWorkspace.js:506,619-633 e HistoricoPgdas.jsx:57", "evidence": "AccountingEntryGeneratorService.js:221-230,480-553,633-709 e schema.prisma:2855-2863 documentam seleção por empresa, competência, evento e origem, proteção de recálculo e unicidade parcial. dasDocumento442.postgres.test.js:55-126 cobre preservação de pagamento e conflitos CAS. dasPersistencia44.postgres.test.js:103-128 caracteriza conflito de documento. dasContabilidade443.postgres.test.js:75-128 comprova preservação no recálculo isolado, falha parcial e uso do total integral quando falha a composição. pgdasSomenteDocumentos.test.js:162-163 verifica supressão contábil.", "assessment": "A extração de atividades em atividadesDoExtratoPgdas.js:20-100 mantém a classificação utilizada pelo extrato. A gravação de tributos continua delimitada por empresa e competência. A captura normal grava novamente dasTotal e executa o gerador com fonte GUIA. Depois, a sincronização relê a circular mutável com fonte EXTRATO. Se a composição falhar, o total atualizado pode substituir o principal original, apesar da proteção aplicada na primeira geração. A unicidade da provisão não protege seu valor. Os caminhos somenteDocumentos preservam a separação contábil.", "verdict": "rejected"}, {"contract": "das-capture-accounting — Não repetir após efeito externo ou contábil incerto", "source": "SerproPgdasDeclaracaoService.js:227-292,555-616,710-743,803-814 e FechamentoService.js:1327-1399,1484-1498", "consumer": "Transmissão individual e retificação em apuracaoV2.js:943,1044, OperationsExecution.js:193, OperationsDocuments.js:53-83, reenvio de Guias e RecalcularGuiaWhatsappService.js:27", "evidence": "custodiaRetryIndependent.test.js:19-54 exercita recuperação local, recusa, atualização explícita e captura inicial. As linhas 56-68 simulam o ledger. procedenciaDas.test.js:651-652 verifica bloqueio de retransmissão. dasPersistencia44.postgres.test.js:115-148 distingue corrida de persistência e reserva real. dasContabilidade443.postgres.test.js:91-112 demonstra que documento e circular podem permanecer após falha contábil.", "assessment": "O novo bloqueio após exceção ou guideFetchError evita a segunda captura dentro dessas ramificações. Entretanto, o retorno INCOMPLETE não fornece guideFetchError. O fechamento interativo pode então chamar diretamente a captura, consultar a guia mais recente e reabrir seu envio sem validar a versão fiscal. Operações em lote usam recuperação documental separada. A prova de concorrência do documento utiliza transporte simulado e não demonstra idempotência integrada da sequência financeira.", "verdict": "rejected"}, {"contract": "das-capture-accounting — Dependências documentais, consumidores indiretos e isolamento dos ensaios", "source": "composition/custodiaSn.js:9-64, infrastructure/prisma/custodiaSn.js:11-71, persistenciaSn.js:4-25 e migration.sql de 20261214093000_sn_custodia:61-96", "consumer": "PgdasHistoricoService.js:17-32, OperationsTransmissionDocuments.js:16-42, documentosPgdas.js:43-49, sugestaoAtividadesPgdas.js:19-20, firm/index.js:4984,5799, portal, web, comunicação e comercial", "evidence": "consumidoresCustodia.focal.test.js:74-174 cobre empresa, organização, versão, revogação e hash. custodiaSn.extra.test.js:105-106 e custodiaSn.fase5.test.js:89-90 caracterizam acesso e modo legado. perfilCustodiaLocal.js:6-31 e perfilCustodiaLocal.test.js:10-73 restringem o destino descartável. fs12ComandoCustodia.postgres.test.js:19-70 verifica identidade, migração e cadeia de comandos FS12.", "assessment": "A custódia estruturada exige ator, empresa, competência, declaração, hash e versão, com autorização SQL e serialização por posição. As leituras revalidam a prova após I/O. O perfil local é exclusivo dos ensaios. A cadeia FS12 não comprova a integração financeira da guia. Web e portal consomem os resultados de consulta e recálculo. Comunicação pode ser afetada pela reabertura de emailStatus e pelo recálculo compartilhado. O delta não altera diretamente o fluxo comercial de contratação ou pagamento comercial, e os consumidores rastreados não escrevem esses fatos. A cobertura documental não resolve os caminhos de captura alternativa identificados.", "verdict": "inconclusive"}]};
test('real pilot fixture reproduces exact-ID failure and preserves all four P1 findings on reconciliation',async()=>{
 const {validateSegments}=await import('./review-units.mjs');
 assert.equal(realRejectedFixture.verdict,'rejected');assert.equal(realRejectedFixture.findings.length,4);
 assert.throws(()=>validateSegments(realRejectedFixture,['das-capture-accounting'],realRejectedFixture.reviewedDomains),/exact contract IDs/);
 const x=await incompatibleFixture(realRejectedFixture),r=await reconcileCompletedResults(x.args);
 const book=await x.openUnitJournal(x.args.journalDirectory,publicKey,r.anchor);assert.deepEqual(book.entries.at(-1).data.rawResult,realRejectedFixture);assert.equal(r.consumed,1);
});

test('reconciliation refuses completed stdout/result divergence and wrong reserved context',async()=>{
 const x=await incompatibleFixture();
 const wrong=signed({...x.resolution.data,context:'f'.repeat(64)});
 await assert.rejects(()=>reconcileCompletedResults({...x.args,reconciliations:[wrong]}));
 const raw=JSON.parse(readFileSync(x.dispatch.prefix+'.result.json','utf8'));raw.findings=['altered'];writeFileSync(x.dispatch.prefix+'.result.json',JSON.stringify(raw));
 const artifacts={...x.artifacts,'.result.json':hashFile(x.dispatch.prefix+'.result.json')};
 await assert.rejects(()=>reconcileCompletedResults({...x.args,reconciliations:[signed({...x.resolution.data,artifacts})]}),/stdout\/result mismatch/);
});
test('budget remains cumulative and refuses unapproved expansion',async()=>{
 const f=setup();
 const budget={previousConsumed:28,phaseMaximum:36,accumulatedMaximum:64};
 await assert.rejects(()=>runUnits({...f.options,adoption:signed({...f.options.adoption.data,budget})}));assert.equal(f.calls(),0);
 await assert.rejects(()=>runUnits({...f.options,maxNewCalls:36}));assert.equal(f.calls(),0);
});

test('new SHA, policy or documentation cannot clear a material rejection without pertinent correction',async()=>{
 const x=await incompatibleFixture(),r=await reconcileCompletedResults(x.args);
 writeFileSync(join(x.f.options.root,'README.md'),'metadata only');execFileSync('git',['add','.'],{cwd:x.f.options.root});execFileSync('git',['commit','-qm','metadata only'],{cwd:x.f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:x.f.options.root,encoding:'utf8'}).trim();
 const catalog={...x.f.options.catalog,candidate:head,policy:'format-change'};
 const materialCorrections=[{prefix:x.dispatch.prefix,previousCandidate:x.dispatch.candidate,candidate:head,unit:x.dispatch.unit,findings:[{finding:'synthetic material defect',sources:['source'],explanation:'unsupported claim'}]}];
 const result=await runUnits({...x.f.options,catalog,adoption:signed({...x.f.options.adoption.data,catalog:digest(catalog),materialCorrections}),anchor:r.anchor,verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})});
 assert.equal(result.status,'correction_required');assert.equal(result.reason,'material_correction_required');assert.equal(x.f.calls(),1);
});

test('material source discovered in original review is compared by Git blobs and requires current contract coverage',async()=>{
 const raw={verdict:'rejected',summary:'discovered.js contains a material defect',findings:['discovered.js defect'],reviewedDomains:['guides'],segments:[]};
 const x=await incompatibleFixture(raw,f=>{
  writeFileSync(join(f.options.root,'discovered.js'),'old');execFileSync('git',['add','.'],{cwd:f.options.root});execFileSync('git',['commit','-qm','existing unindexed source'],{cwd:f.options.root});
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();f.options.catalog.candidate=head;f.options.adoption=signed({...f.options.adoption.data,catalog:digest(f.options.catalog)});f.options.verifyRemote=async()=>({provenance:{head,base:f.options.catalog.base,prNumber:1}});
 });
 const r=await reconcileCompletedResults(x.args);
 writeFileSync(join(x.f.options.root,'discovered.js'),'corrected');execFileSync('git',['add','.'],{cwd:x.f.options.root});execFileSync('git',['commit','-qm','correct discovered source'],{cwd:x.f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:x.f.options.root,encoding:'utf8'}).trim();
 const catalog=structuredClone(x.f.options.catalog);catalog.candidate=head;
 const correction={prefix:x.dispatch.prefix,previousCandidate:x.dispatch.candidate,candidate:head,unit:x.dispatch.unit,findings:[{finding:raw.findings[0],sources:['discovered.js'],explanation:'corrected discovered source'}]};
 const args={...x.f.options,catalog,anchor:r.anchor,verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})};
 const absent=await runUnits({...args,adoption:signed({...x.f.options.adoption.data,catalog:digest(catalog),materialCorrections:[correction]})});assert.equal(absent.status,'correction_required');
 catalog.contracts[0].files.push('discovered.js');const clean=setup();
 const resumed=await runUnits({...args,adapter:clean.options.adapter,adoption:signed({...x.f.options.adoption.data,catalog:digest(catalog),materialCorrections:[correction]})});assert.equal(resumed.pilotComplete,true);
});


for(const citation of ['src/a/Service.js:42','Service.js:42','OtherService.js:42'])test('correction refuses ambiguous or unrelated citation '+citation,async()=>{
 const raw={verdict:'rejected',summary:citation,findings:[citation+' defect'],reviewedDomains:['guides'],segments:[]};
 const x=await incompatibleFixture(raw,f=>{
  for(const p of ['src/a','src/b']){mkdirSync(join(f.options.root,p),{recursive:true});writeFileSync(join(f.options.root,p,'Service.js'),'old');}
  writeFileSync(join(f.options.root,'OtherService.js'),'old');
  execFileSync('git',['add','.'],{cwd:f.options.root});execFileSync('git',['commit','-qm','unindexed sources'],{cwd:f.options.root});
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:f.options.root,encoding:'utf8'}).trim();f.options.catalog.candidate=head;f.options.adoption=signed({...f.options.adoption.data,catalog:digest(f.options.catalog)});f.options.verifyRemote=async()=>({provenance:{head,base:f.options.catalog.base,prNumber:1}});
 });
 const r=await reconcileCompletedResults(x.args);
 writeFileSync(join(x.f.options.root,'src/b/Service.js'),'changed wrong source');execFileSync('git',['add','.'],{cwd:x.f.options.root});execFileSync('git',['commit','-qm','unrelated source'],{cwd:x.f.options.root});
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:x.f.options.root,encoding:'utf8'}).trim();
 const catalog=structuredClone(x.f.options.catalog);catalog.candidate=head;catalog.contracts[0].files.push('src/b/Service.js');
 const correction={prefix:x.dispatch.prefix,previousCandidate:x.dispatch.candidate,candidate:head,unit:x.dispatch.unit,findings:[{finding:raw.findings[0],sources:['src/b/Service.js'],explanation:'unsupported substitution'}]};
 const result=await runUnits({...x.f.options,catalog,anchor:r.anchor,adoption:signed({...x.f.options.adoption.data,catalog:digest(catalog),materialCorrections:[correction]}),verifyRemote:async()=>({provenance:{head,base:catalog.base,prNumber:1}})});
 assert.equal(result.status,'correction_required');assert.equal(x.f.calls(),1);
});


async function emptyCliInterruption({result='',final=false,alive=false,tamper=false}={}) {
 const f=setup(),adapter=f.options.adapter;
 const first=await runUnits({...f.options,adapter:async({runDir,callId})=>{
  const prefix=resolve(runDir,callId);
  writeFileSync(prefix+'.schema.json','{}');writeFileSync(prefix+'.stderr.log','synthetic model capacity');writeFileSync(prefix+'.result.json',result);
  writeFileSync(prefix+'.stdout.log',[{type:'thread.started',thread_id:'synthetic-empty'},{type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'Reading synthetic scope'}},...(final?[{type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'synthetic final result'}},{type:'turn.completed'}]:[{type:'error',message:'synthetic capacity'}])].map(JSON.stringify).join('\n'));
  throw Error('synthetic timeout');
 }});
 const {openUnitJournal}=await import('./review-units.mjs');const book=await openUnitJournal(f.options.journalDirectory,publicKey,first.anchor);const dispatch=book.entries.find(e=>e.data.type==='dispatch').data;
 const pid=alive?process.pid:Number(execFileSync(process.execPath,['-e','process.stdout.write(String(process.pid))'],{encoding:'utf8'}));
 const artifacts=Object.fromEntries(['.schema.json','.stdout.log','.stderr.log','.result.json','.scope.json','.prompt.txt'].map(s=>[s,hashFile(dispatch.prefix+s)]));
 const path=join(f.options.journalDirectory,'..','empty-termination.json');writeFileSync(path,JSON.stringify({executionPrefix:dispatch.prefix,processTerminated:true,observer:'synthetic coordinator',pid,emptyResultPlaceholder:true,artifacts}));
 const resolution=signed({decision:'terminated_without_result',source:'coordinator-observation',prefix:dispatch.prefix,context:dispatch.context,observedAt:new Date().toISOString(),reason:'synthetic process ended; empty placeholder preserved',evidence:{path,hash:hashFile(path)}});
 if(tamper)writeFileSync(dispatch.prefix+'.stderr.log','changed after observation');
 return {f,first,dispatch,args:{...f.options,adapter,anchor:first.anchor,reconciliations:[resolution]}};
}
test('empty CLI placeholder can resume with authenticated artifacts and a terminated process without refund',async()=>{
 const x=await emptyCliInterruption();const result=await runUnits(x.args);assert.equal(result.pilotComplete,true);
 assert.equal(readFileSync(x.dispatch.prefix+'.result.json').length,0);
 const {openUnitJournal}=await import('./review-units.mjs');const book=await openUnitJournal(x.f.options.journalDirectory,publicKey,result.anchor);
 assert.equal(book.entries.filter(e=>e.data.type==='dispatch').length,3);assert.equal(book.entries.filter(e=>e.data.type==='interruption-resolved').length,1);
});
for(const [name,options]of [['nonempty result',{result:'{"verdict":"rejected"}'}],['final stdout',{final:true}],['live process',{alive:true}],['changed artifact',{tamper:true}]])test('empty placeholder reconciliation rejects '+name,async()=>{
 const x=await emptyCliInterruption(options);await assert.rejects(()=>runUnits(x.args));assert.equal(x.f.calls(),0);
});

test('authorized 35/63 budget accepts bounded pilot without resetting consumption',async()=>{
 const f=setup();const budget={previousConsumed:28,phaseMaximum:35,accumulatedMaximum:63};
 const result=await runUnits({...f.options,adoption:signed({...f.options.adoption.data,budget}),maxNewCalls:35});assert.equal(result.pilotComplete,true);assert.equal(f.calls(),2);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {runUnits} from './review-units-run.mjs';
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

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {plan335,consolidate,contextId,reusable,validateChain} from './transition335.mjs';
const job=plan335[12], result={summary:'synthetic',findings:[],reviewedDomains:job.domains,verdict:'approved',
 segments:job.domains.map(domain=>({domain,source:'fixture.js L3',consumer:'caller',contract:'isolated',tests:'test.js L1',assessment:'fixture',verdict:'approved'}))};
const id={index:12,context:contextId('scope',job,['first'])}, approved={...id,type:'approved',result};
test('12+5, 72 segments and system last',()=>{
 assert.equal(plan335.length,17); assert.equal(plan335.at(-1).role,'altan_system_reviewer');
 assert.equal(plan335.flatMap(j=>j.domains).length,72);assert.equal(consolidate(job,result),result);
});
test('missing, duplicate, incomplete, or rejected segment',()=>{
 for(const segments of [result.segments.slice(1),result.segments.map(()=>result.segments[0]),...['source','consumer','contract','tests','assessment','verdict'].map(k=>result.segments.map(s=>({...s,[k]:k==='verdict'?'rejected':''})))])
 assert.throws(()=>consolidate(job,{...result,segments}));
});
test('invalid verdict, missing domains or artificial role override',()=>{
 for(const change of [{verdict:'inconclusive'},{reviewedDomains:[]},{role:'altan_system_reviewer'},{summary:''}])assert.throws(()=>consolidate(job,{...result,...change}));
});
test('valid prior preserved, interrupted next dispatch stays pending',()=>{
 const history=[approved,{index:13,type:'dispatch'}];assert.equal(reusable(history,id,job),result);
 assert.equal(reusable(history,{...id,index:13},plan335[13]),null);
 for(const type of ['dispatch','inconclusive'])assert.equal(reusable([approved,{...id,type}],id,job),null);
});
test('dependency or identity change invalidates approval',()=>{
 for(const args of [['other',job,['first']],['scope',job,['changed']],['scope',plan335[13],['first']]])
 assert.equal(reusable([approved],{...id,context:contextId(...args)},job),null);
});
test('material rejection is terminal',()=>assert.throws(()=>reusable([approved,{type:'blocked'}],id,job)));
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
function chain(n){
 let anchor='initial';const entries=[];
 for(let position=0;position<n;position++){
 const data={type:'dispatch',position,prev:anchor,index:position,context:'synthetic'};
 const signature=sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64');
 const entry={data,signature};entries.push(entry);anchor=createHash('sha256').update(JSON.stringify(entry)).digest('hex');
 }
 return {entries,anchor};
}
test('forgery, replay, truncation or foreign signer refused',()=>{
 const {entries,anchor}=chain(2);
 assert.equal(validateChain(entries,publicKey,anchor),2);
 assert.throws(()=>validateChain(entries,generateKeyPairSync('ed25519').publicKey,anchor));
 assert.throws(()=>validateChain(entries.slice(0,1),publicKey,anchor));
 assert.throws(()=>validateChain([...entries,...entries],publicKey,anchor));
 entries[0].data.type='approved';assert.throws(()=>validateChain(entries,publicKey,anchor));
});
test('interruption does not reset 27+17 cap',()=>{
 const ok=chain(17),over=chain(18);assert.equal(validateChain(ok.entries,publicKey,ok.anchor),17);
 assert.throws(()=>validateChain(over.entries,publicKey,over.anchor));
});
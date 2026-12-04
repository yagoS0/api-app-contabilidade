import { assertDisposablePostgres, assertRotinasPostgresDestination } from '../disposablePostgresGuard.js';
const raw='postgresql://usability_test@127.0.0.1:55490/usability_governance_test';
const env={NODE_ENV:'test',CI:'true',GITHUB_ACTIONS:'true',GITHUB_JOB:'usability-regression'};
const actual={name:'usability_governance_test',username:'usability_test',port:5432,versionNumber:'150014',address:'172.18.0.2'};
const custodyRaw='postgresql://altan_test:synthetic%40password@127.0.0.1:54661/altan_rotinas_governance_test';
const custodyActual={...actual,name:'altan_rotinas_governance_test',username:'altan_test',versionNumber:'160016'};
test('rotinas destination preserves authentication and the exact database purpose',()=>{
 for(const connection of [custodyRaw,custodyRaw.replace(':synthetic%40password','')]) {
  expect(()=>assertRotinasPostgresDestination({raw:connection,env})).not.toThrow();
  expect(()=>assertDisposablePostgres({raw:connection,env,actual:custodyActual})).not.toThrow();
 }
});
test.each([
 custodyRaw.replace('postgresql:','https:'),custodyRaw.replace('postgresql:','postgres:'),
 custodyRaw.replace('127.0.0.1','localhost'),custodyRaw.replace('127.0.0.1','172.18.0.2'),
 custodyRaw.replace('54661','55490'),custodyRaw.replace('altan_test:','usability_test:'),
 custodyRaw.replace('/altan_rotinas','/altan_piloto'),custodyRaw+'?host=elsewhere',custodyRaw+'#fragment','invalid',undefined,
])('rotinas rejects wrong purpose or destination %# without exposing authentication',connection=>{
 let error;try{assertRotinasPostgresDestination({raw:connection,env});}catch(caught){error=caught;}
 expect(error?.message).toBe('Disposable PostgreSQL identity refused');
 expect(error.message).not.toContain('synthetic');
});
test('rotinas refuses a non-test environment',()=>{
 expect(()=>assertRotinasPostgresDestination({raw:custodyRaw,env:{...env,NODE_ENV:'production'}})).toThrow();
});
test('custody CI identity refuses mismatched tuples, server identities and environment',()=>{
 for(const [key,value] of [['name','altan_piloto_governance_test'],['username','usability_test'],['address','172.18.0.3'],['port',54661],['versionNumber','150014'],['versionNumber','170001']]) {
  expect(()=>assertDisposablePostgres({raw:custodyRaw,env,actual:{...custodyActual,[key]:value}})).toThrow();
 }
 // Matching the server to a hybrid URL must not turn it into an approved tuple.
 for(const [connection,server] of [
  [custodyRaw.replace('54661','55490'),custodyActual],
  [custodyRaw.replace('altan_test:','usability_test:'),{...custodyActual,username:'usability_test'}],
  [custodyRaw.replace('/altan_rotinas','/altan_piloto'),{...custodyActual,name:'altan_piloto_governance_test'}],
  [custodyRaw.replace('127.0.0.1','localhost'),custodyActual],
 ])expect(()=>assertDisposablePostgres({raw:connection,env,actual:server})).toThrow();
 for(const [key,value] of [['CI',undefined],['GITHUB_ACTIONS','false'],['GITHUB_JOB','other'],['NODE_ENV','production']]) {
  expect(()=>assertDisposablePostgres({raw:custodyRaw,env:{...env,[key]:value},actual:custodyActual})).toThrow();
 }
});
test('accepts only the explicit existing CI Docker service identity',()=>{
 expect(()=>assertDisposablePostgres({raw,env,actual})).not.toThrow();
});
test('accepts the reviewed PG16 pilot identity without widening other Docker destinations',()=>{
 const pilotRaw=raw.replace('/usability_governance_test','/altan_piloto_governance_test');
 const pilot={...actual,name:'altan_piloto_governance_test',versionNumber:'160010'};
 expect(()=>assertDisposablePostgres({raw:pilotRaw,env,actual:pilot})).not.toThrow();
 for(const [key,value] of [['name','other_governance_test'],['username','altan_test'],['address','172.18.0.3'],['port',54661],['versionNumber','150014'],['versionNumber','170001']]) {
  expect(()=>assertDisposablePostgres({raw:pilotRaw,env,actual:{...pilot,[key]:value}})).toThrow();
 }
 for(const connection of [pilotRaw.replace('55490','54661'),pilotRaw.replace('127.0.0.1','localhost'),pilotRaw.replace('usability_test@','altan_test@'),pilotRaw.replace('altan_piloto','altan_rotinas')]) {
  expect(()=>assertDisposablePostgres({raw:connection,env,actual:pilot})).toThrow();
 }
 expect(()=>assertDisposablePostgres({raw:pilotRaw,env:{...env,GITHUB_JOB:'other'},actual:pilot})).toThrow();
});
test.each(['127.0.0.1','::1','::ffff:127.0.0.1'])('preserves local loopback guard: %s',address=>{
 expect(()=>assertDisposablePostgres({raw:'postgresql://altan_test@127.0.0.1:54661/altan_rotinas_governance_test',env:{NODE_ENV:'test'},actual:{name:'altan_rotinas_governance_test',username:'altan_test',address}})).not.toThrow();
});
test.each([
 ['CI',undefined],['CI','false'],['GITHUB_ACTIONS',undefined],['GITHUB_ACTIONS','false'],['GITHUB_JOB','other'],['NODE_ENV','production'],
])('rejects Docker when environment %s is %s',(key,value)=>{
 expect(()=>assertDisposablePostgres({raw,actual,env:{...env,[key]:value}})).toThrow();
});
test.each([
 ['name','production'],['username','postgres'],['port',55490],['versionNumber','160001'],['address','172.18.0.3'],['address','172.19.0.2'],['address','10.0.0.2'],['address','192.168.1.2'],['address','8.8.8.8'],['address','::ffff:172.18.0.2'],['address',null],
])('rejects changed server %s',(key,value)=>{
 expect(()=>assertDisposablePostgres({raw,env,actual:{...actual,[key]:value}})).toThrow();
});
test.each([
 raw.replace('127.0.0.1','172.18.0.2'),raw.replace('127.0.0.1','localhost'),raw.replace('55490','5432'),raw.replace('usability_test@','postgres@'),raw.replace('/usability_governance_test','/other_governance_test'),raw+'?host=other',raw+'#fragment','invalid',undefined,
])('rejects changed CI connection %s',connection=>{
 expect(()=>assertDisposablePostgres({raw:connection,env,actual})).toThrow();
});
test('loopback also requires disposable name and exact returned database',()=>{
 expect(()=>assertDisposablePostgres({raw:raw.replace('/usability_governance_test','/production'),env:{NODE_ENV:'test'},actual:{...actual,address:'127.0.0.1',name:'production'}})).toThrow();
 expect(()=>assertDisposablePostgres({raw,env:{NODE_ENV:'test'},actual:{...actual,address:'127.0.0.1',name:'different_governance_test'}})).toThrow();
});

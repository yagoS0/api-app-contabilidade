import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { validateReport, validateRun, readArtifact, workflowPath, identity, clean, selectArtifact, verifyGitHubEvidence, recheckGitHubEvidence, validateProfileManifest, selectedCatalog, verifyWorkflowMerge } from './remote-evidence.mjs';
import { ciDatabaseProfiles, custodySuites, validateDatabaseIdentity } from './run-jest-batches.mjs';
import { runOrchestration } from './orchestrate.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture() {
  const expected={head:'a'.repeat(40),tree:'b'.repeat(40),lock:'lock',catalog:'catalog',fingerprint:'fingerprint',base:'c'.repeat(40),repository:'owner/repo',runId:'123',attempt:'1',event:'pull_request',workflow:workflowPath,integrations:{INTEGRACAO_FIXTURE:'0'}};
  const catalog={gates:[{id:'api-regression'},{id:'web-regression'},{id:'portal-regression'}]};
  const report={version:1,...expected,environment:{node:'20.19.0',platform:'linux',TZ:'America/Sao_Paulo',NODE_ENV:'test',integrations:expected.integrations},gates:catalog.gates.map(g=>({...g,code:0,timedOut:false,signal:null})),files:{}};
  const files=new Map();
  for(const app of ['api','web','portal-cliente-web']) {
    const prefix=`.altan-governance/test-batches/${app}-fixture/`, path=`/runner/apps/${app}/a.test.js`;
    const totals={numTotalTestSuites:1,numPassedTestSuites:1,numPendingTestSuites:0,numTotalTests:3,numPassedTests:1,numPendingTests:1,numTodoTests:1};
    const profiles=Object.fromEntries(Object.entries(ciDatabaseProfiles).map(([id,p])=>[id,validateDatabaseIdentity(id,{name:p.database,username:p.username,address:'172.18.0.2',port:5432,versionNumber:'160010'})]));
    files.set(prefix+'manifest.json',Buffer.from(JSON.stringify({status:'passed',cwd:`/runner/apps/${app}`,discovered:[path],batches:[{files:[path],status:'passed',...(app==='api'?{databaseProfile:'pilot'}:{})}],...(app==='api'?{databaseProfiles:profiles}:{}),totals})));
    files.set(prefix+'batch-1.json',Buffer.from(JSON.stringify({success:true,wasInterrupted:false,numFailedTests:0,numFailedTestSuites:0,...totals,testResults:[{name:path,status:'focused',assertionResults:[{status:'passed'},{status:'pending'},{status:'todo'}]}]})));
  }
  for(const [name,bytes] of files) report.files[name]=hash(bytes);
  return {expected,catalog,report,files};
}
test('accepts complete authenticated-shape evidence without relabeling pending/todo',()=>{
  const f=fixture(); assert.equal(validateReport(f.report,f.expected,f.catalog,f.files),f.report);
});
test('CI profile manifest refuses reassignment, mixed custody batch and forged observed server',()=>{
  const f=fixture(), manifest=JSON.parse(f.files.get('.altan-governance/test-batches/api-fixture/manifest.json'));
  for(const suite of custodySuites)manifest.batches.push({files:[manifest.cwd+'/'+suite],status:'passed',databaseProfile:'custody'});
  validateProfileManifest(manifest);
  for(const mutate of [m=>m.batches[0].databaseProfile='custody',m=>m.batches[1].databaseProfile='pilot',m=>m.batches[2].databaseProfile='pilot',m=>m.batches[1].files.push(m.cwd+'/other.test.js'),m=>m.batches[1].files.push(m.batches[2].files[0]),m=>m.batches[2].files=[m.cwd+'/other/CicloAcompanhamentoGuiasService.postgres.test.js'],m=>m.databaseProfiles.custody.server.address='172.18.0.3',m=>m.databaseProfiles.pilot.server.versionNumber='150014',m=>delete m.databaseProfiles.custody,m=>m.databaseProfiles.custody.clientPort='55490']) {
    const altered=structuredClone(manifest);mutate(altered);assert.throws(()=>validateProfileManifest(altered));
  }
});
for(const key of ['head','tree','lock','catalog','fingerprint','base','repository','runId','attempt','event','workflow']) test('rejects stale or mismatched '+key,()=>{
  const f=fixture(); f.report[key]='different'; assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files),/identity mismatch/);
});
for(const field of ['node','platform','TZ','NODE_ENV']) test('rejects incompatible environment '+field,()=>{
  const f=fixture(); f.report.environment[field]='other'; assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files),/environment/);
});
test('rejects enabled integration, missing gate, failed gate and missing/tampered raw file',()=>{
  for(const mutate of [f=>f.report.environment.integrations={INTEGRACAO_FIXTURE:'1'},f=>f.report.gates.pop(),f=>f.report.gates[0].code=1,f=>f.files.delete([...f.files.keys()][0]),f=>f.files.set([...f.files.keys()][0],Buffer.from('{}'))]) {
    const f=fixture(); mutate(f); assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files));
  }
});
test('rejects incomplete discovery even when its digest is internally consistent',()=>{
  const f=fixture(), name=[...f.files.keys()][0], manifest=JSON.parse(f.files.get(name)); manifest.discovered.push('/missing.test.js');
  f.files.set(name,Buffer.from(JSON.stringify(manifest))); f.report.files[name]=hash(f.files.get(name));
  assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files),/coverage mismatch/);
});
test('rejects forged assertion counts',()=>{
  const f=fixture(), name=[...f.files.keys()][1], report=JSON.parse(f.files.get(name)); report.numPassedTests=3; report.numPendingTests=0;report.numTodoTests=0;
  f.files.set(name,Buffer.from(JSON.stringify(report))); f.report.files[name]=hash(f.files.get(name));
  assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files),/counts/);
});
test('rejects failed suite status or divergent manifest totals',()=>{
  for(const manifest of [false,true]) {
    const f=fixture(), name=[...f.files.keys()][manifest?0:1], report=JSON.parse(f.files.get(name));
    if(manifest)report.totals.numPassedTests=999;else report.testResults[0].status='failed';
    f.files.set(name,Buffer.from(JSON.stringify(report)));f.report.files[name]=hash(f.files.get(name));
    assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files),/counts|totals/);
  }
});
test('GitHub run provenance refuses fork, unrelated workflow, mutable attempt and non-success',()=>{
  const run={repository:{full_name:'owner/repo'},head_repository:{full_name:'owner/repo'},head_sha:'a'.repeat(40),event:'pull_request',path:workflowPath,status:'completed',conclusion:'success',run_attempt:1};
  const expected={repository:'owner/repo',head:'a'.repeat(40)};
  validateRun(run,expected);
  for(const patch of [{repository:{full_name:'other/repo'}},{head_repository:{full_name:'fork/repo'}},{head_sha:'b'.repeat(40)},{event:'workflow_dispatch'},{path:'.github/workflows/other.yml'},{status:'in_progress'},{conclusion:'failure'},{conclusion:'cancelled'},{run_attempt:0}]) assert.throws(()=>validateRun({...run,...patch},expected));
});
test('rejects expired, duplicate, wrong attempt or unbound artifact',()=>{
  const expected={head:'a'.repeat(40),runId:123,attempt:2};
  const artifact={id:42,name:`altan-gates-${expected.head}-2`,expired:false,workflow_run:{id:123,head_sha:expected.head},digest:'sha256:'+'b'.repeat(64)};
  assert.equal(selectArtifact({total_count:1,artifacts:[artifact]},expected),artifact);
  for(const patch of [{expired:true},{name:`altan-gates-${expected.head}-1`},{workflow_run:{id:456,head_sha:expected.head}},{digest:null}]) assert.throws(()=>selectArtifact({total_count:1,artifacts:[{...artifact,...patch}]},expected));
  assert.throws(()=>selectArtifact({total_count:2,artifacts:[artifact,artifact]},expected));
});
function zip(name='evidence.json',value=Buffer.from('{}')) {
  const filename=Buffer.from(name), local=Buffer.alloc(30), central=Buffer.alloc(46), end=Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);local.writeUInt32LE(value.length,18);local.writeUInt32LE(value.length,22);local.writeUInt16LE(filename.length,26);
  central.writeUInt32LE(0x02014b50);central.writeUInt32LE(value.length,20);central.writeUInt32LE(value.length,24);central.writeUInt16LE(filename.length,28);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+filename.length,12);end.writeUInt32LE(local.length+filename.length+value.length,16);
  return Buffer.concat([local,filename,value,central,filename,end]);
}
test('ZIP verifies digest before reading and rejects traversal or malformed lengths',()=>{
  const good=zip();assert.equal(readArtifact(good,'sha256:'+hash(good)).get('evidence.json').toString(),'{}');
  assert.throws(()=>readArtifact(good,'sha256:wrong'),/digest/);
  for(const name of ['../outside','/absolute','a\\b','C:secret']) {const bytes=zip(name);assert.throws(()=>readArtifact(bytes,'sha256:'+hash(bytes)),/Unsafe/);}
  const short=Buffer.from('invalid');assert.throws(()=>readArtifact(short,'sha256:'+hash(short)));
});
test('remote implementation pauses before any local gate or reviewer; Git identity detects dirty files',async t=>{
  const root=mkdtempSync(resolve(tmpdir(),'altan-remote-focal-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const dir of ['docs/governance','src'])mkdirSync(resolve(root,dir),{recursive:true});
  writeFileSync(resolve(root,'.gitignore'),'.altan-governance/\n');
  writeFileSync(resolve(root,'package-lock.json'),'{}');
  writeFileSync(resolve(root,'REGRAS_OPERACIONAIS.md'),'synthetic rules');
  writeFileSync(resolve(root,'docs/governance/operational-reference.json'),JSON.stringify({canonical:'absent',repositoryFallback:'REGRAS_OPERACIONAIS.md',snapshotSha256:hash('synthetic rules')}));
  writeFileSync(resolve(root,'docs/governance/domains.json'),JSON.stringify({version:1,domains:{core:{prefixes:['src/'],risk:'medium',reviewers:['altan_backend_reviewer'],consumers:[]}}}));
  writeFileSync(resolve(root,'docs/governance/gates.json'),JSON.stringify({version:1,gates:[{id:'must-not-run',domains:['*'],command:[process.execPath,'-e','throw Error("local gate forbidden")'],cwd:'.',timeoutMs:1000}]}));
  writeFileSync(resolve(root,'src/value.txt'),'before');
  const git=args=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
  git(['init','-q']);git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
  clean(root);const before=identity(root);const calls=[];
  const state=await runOrchestration({root,request:'Synthetic change',gateMode:'remote',adapter:async ctx=>{calls.push(ctx.kind);if(ctx.kind==='planner')return {paths:['src/value.txt'],summary:'one change',risks:[]};if(ctx.kind==='executor'){writeFileSync(resolve(root,'src/value.txt'),'after');return {summary:'changed'};}throw Error('review forbidden before CI');}});
  assert.equal(state.status,'awaiting_remote');assert.deepEqual(calls,['planner','executor']);assert.equal(state.rounds[0].gates.length,0);assert.throws(()=>clean(root),/clean committed/);
  assert.equal(identity(root).tree,before.tree);assert.equal(readFileSync(resolve(root,'src/value.txt'),'utf8'),'after');
});

test('authenticated merge equivalence requires exact SHA, full tree and ordered two-parent identity',async()=>{
  const expected={repository:'owner/repo',workflowSha:'a'.repeat(40),mergeSha:'b'.repeat(40),base:'c'.repeat(40),head:'d'.repeat(40),tree:'e'.repeat(40)};
  for(const changed of ['workflowSha','mergeSha']) for(const fault of ['sha','missing-sha','tree','missing-tree','reversed','one-parent','three-parents','different-base','different-head']) {
    const api=async path=>{
      const id=path.split('/').at(-1), result={sha:id,parents:[{sha:expected.base},{sha:expected.head}],commit:{tree:{sha:expected.tree}}};
      if(id!==expected[changed])return result;
      if(fault==='sha')result.sha='f'.repeat(40);
      if(fault==='missing-sha')delete result.sha;
      if(fault==='tree')result.commit.tree.sha='f'.repeat(40);
      if(fault==='missing-tree')delete result.commit.tree;
      if(fault==='reversed')result.parents.reverse();
      if(fault==='one-parent')result.parents.pop();
      if(fault==='three-parents')result.parents.push({sha:expected.head});
      if(fault==='different-base')result.parents[0].sha='f'.repeat(40);
      if(fault==='different-head')result.parents[1].sha='f'.repeat(40);
      return result;
    };
    await assert.rejects(()=>verifyWorkflowMerge(api,expected),undefined,`${changed}:${fault}`);
  }
  const reads=[];
  const api=async path=>{reads.push(path);return {sha:path.split('/').at(-1),parents:[{sha:expected.base},{sha:expected.head}],commit:{tree:{sha:expected.tree}}};};
  await verifyWorkflowMerge(api,expected);assert.equal(reads.length,2);
  await verifyWorkflowMerge(api,{...expected,mergeSha:expected.workflowSha});assert.equal(reads.length,3);
  await assert.rejects(()=>verifyWorkflowMerge(api,{...expected,mergeSha:null}),/identity/);
});

test('authenticated importer refuses altered jobs, digest, integration tree, parents and stale PR before review',async t=>{
  const root=mkdtempSync(resolve(tmpdir(),'altan-remote-import-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const dir of ['docs/governance','apps/api/src','.github/workflows','src'])mkdirSync(resolve(root,dir),{recursive:true});
  writeFileSync(resolve(root,'.gitignore'),'.altan-governance/\n');
  writeFileSync(resolve(root,'package-lock.json'),'{}\n');
  writeFileSync(resolve(root,workflowPath),'name: synthetic\n');
  writeFileSync(resolve(root,'apps/api/src/config.js'),'// INTEGRACAO_FIXTURE\n');
  writeFileSync(resolve(root,'src/value.txt'),'before\n');
  const f=fixture(); const catalog={version:1,gates:f.catalog.gates.map(g=>({...g,domains:['*'],command:['node','-e','process.exit(0)'],cwd:'.',timeoutMs:1000}))};
  writeFileSync(resolve(root,'docs/governance/gates.json'),JSON.stringify(catalog));
  writeFileSync(resolve(root,'docs/governance/domains.json'),JSON.stringify({version:1,domains:{core:{prefixes:['src/'],risk:'medium',reviewers:['altan_backend_reviewer'],consumers:[]}}}));
  const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  git(['init','-q']);git(['config','core.autocrlf','true']);git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','base']);
  const base=git(['rev-parse','HEAD']);writeFileSync(resolve(root,'src/value.txt'),'after\n');git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','candidate']);
  // CRLF worktree bytes must not change the Git-blob identity or hide real edits.
  const before=identity(root);writeFileSync(resolve(root,'package-lock.json'),'{}\r\n');git(['add','package-lock.json']);assert.equal(git(['status','--porcelain']), '');clean(root);assert.equal(identity(root).lock,before.lock);
  const head=before.head, mergeSha='d'.repeat(40), repository='owner/repo';
  const report={...f.report,...before,base,repository,workflowSha:mergeSha,selection:selectedCatalog(root,base).selection};
  const bytes=zip('evidence.json',Buffer.from(JSON.stringify({report,files:Object.fromEntries([...f.files].map(([name,value])=>[name,value.toString('base64')]))})));
  const run={id:123,repository:{full_name:repository},head_repository:{full_name:repository},head_sha:head,event:'pull_request',path:workflowPath,status:'completed',conclusion:'success',run_attempt:1,workflow_id:99,pull_requests:[{number:1}]};
  const pr={number:1,state:'open',head:{sha:head,repo:{full_name:repository}},base:{sha:base},merge_commit_sha:mergeSha};
  const jobs={total_count:1,jobs:[{name:'usability-regression',run_id:123,head_sha:head,status:'completed',conclusion:'success',steps:['Run unchanged mandatory catalog','Upload authenticated catalog evidence'].map(name=>({name,conclusion:'success'}))}]};
  const artifacts={total_count:1,artifacts:[{id:42,name:`altan-gates-${head}-1`,expired:false,workflow_run:{id:123,head_sha:head},digest:'sha256:'+hash(bytes)}]};
  const previous=process.env.GH_TOKEN;process.env.GH_TOKEN='synthetic-no-network';t.after(()=>{if(previous===undefined)delete process.env.GH_TOKEN;else process.env.GH_TOKEN=previous;});
  for(const scenario of ['valid','regenerated','regenerated-after-download','regenerated-after-review','invalid-after-download','invalid-after-review','job','digest','stale','integration-tree','missing-integration-tree','parents']) {
    let prReads=0;const requested=[];
    const mock=t.mock.method(globalThis,'fetch',async (url,options)=>{
      assert.equal(options.headers.Authorization,'Bearer synthetic-no-network');requested.push(url.pathname);
      const prefix='/repos/owner/repo';let value;
      if(url.pathname===prefix+'/actions/runs/123')value=run;
      else if(url.pathname===prefix+'/actions/workflows/99')value={path:workflowPath};
      else if(url.pathname===prefix+'/actions/runs/123/attempts/1/jobs')value=scenario==='job'?{...jobs,jobs:[{...jobs.jobs[0],conclusion:'failure'}]}:jobs;
      else if(url.pathname===prefix+'/pulls/1') {
        prReads++;value=scenario==='stale'&&prReads>1?{...pr,head:{...pr.head,sha:'e'.repeat(40)}}:pr;
        if(scenario==='regenerated' || ['regenerated-after-download','invalid-after-download'].includes(scenario)&&prReads>1
          || ['regenerated-after-review','invalid-after-review'].includes(scenario)&&prReads>2)value={...value,merge_commit_sha:'e'.repeat(40)};
      }
      else if(url.pathname===prefix+'/actions/runs/123/artifacts')value=scenario==='digest'?{...artifacts,artifacts:[{...artifacts.artifacts[0],digest:'sha256:'+'f'.repeat(64)}]}:artifacts;
      else if(url.pathname===prefix+'/actions/artifacts/42/zip')return new Response(bytes);
      else if([prefix+'/commits/'+mergeSha,prefix+'/commits/'+'e'.repeat(40)].includes(url.pathname)) {
        const id=url.pathname.split('/').at(-1);
        value={sha:id,parents:[{sha:scenario==='parents'?head:base},{sha:head}],commit:scenario==='missing-integration-tree'?{}:{tree:{sha:scenario==='integration-tree'||id!==mergeSha&&scenario.startsWith('invalid-')?'f'.repeat(40):before.tree}}};
      }
      else if(url.pathname===prefix+'/contents/'+workflowPath)value={encoding:'base64',content:Buffer.from('name: synthetic\n').toString('base64')};
      else throw Error('Unexpected network request');
      return new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
    });
    const operation=()=>verifyGitHubEvidence({root,repository,runId:'123',base,trustedGovernance:base});
    if(['valid','regenerated','regenerated-after-download','regenerated-after-review','invalid-after-review'].includes(scenario)) {
      const result=await operation();assert.equal(result.provenance.head,head);assert.ok(requested.includes('/repos/owner/repo/actions/artifacts/42/zip'));assert.equal(prReads,2);
      if(scenario==='invalid-after-review') {await assert.rejects(()=>recheckGitHubEvidence(root,result),/GitHub integration tree differs/);mock.mock.restore();continue;}
      await recheckGitHubEvidence(root,result);assert.equal(requested.filter(path=>path.endsWith('/zip')).length,1);
      if(scenario.startsWith('regenerated'))assert.ok(requested.includes('/repos/owner/repo/commits/'+'e'.repeat(40)));
      writeFileSync(resolve(result.target,[...f.files.keys()][0]),'tampered');
      await assert.rejects(()=>recheckGitHubEvidence(root,result),/evidence changed/);
    }
    else await assert.rejects(operation,scenario==='integration-tree'||scenario==='missing-integration-tree'?/GitHub integration tree differs/:scenario==='parents'?/Workflow merge ancestry mismatch/:undefined);
    mock.mock.restore();
  }
});

test('D058 remote report refuses forged classification or selection',()=>{
 const f=fixture();f.catalog.selection={risk:'high',classification:'conservative-map',files:['apps/api/a.js'],domains:['fiscal']};
 f.report.selection={...f.catalog.selection,risk:'low'};
 assert.throws(()=>validateReport(f.report,f.expected,f.catalog,f.files),/selection/);
 f.report.selection=f.catalog.selection;validateReport(f.report,f.expected,f.catalog,f.files);
});

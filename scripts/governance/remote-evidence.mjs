import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { runCommand } from './orchestrate.mjs';
import { committedPlan, selectGates } from './check.mjs';
import { custodySuites, ciDatabaseProfiles, validateDatabaseIdentity } from './run-jest-batches.mjs';

export const workflowPath = '.github/workflows/ci.yml';
const sha = value => createHash('sha256').update(value).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const git = (root, args) => execFileSync('git', args, {cwd:root, encoding:'utf8', maxBuffer:32*1024*1024}).trim();
const requireThat = (ok, message) => { if (!ok) throw Error(message); };
const commit = value => /^[a-f0-9]{40}$/.test(value || '');
export function selectedCatalog(root,base) {
  const impact=committedPlan(root,base);
  requireThat(impact.files.length>0 && !impact.unknown.length,'Unknown or empty CI scope');
  const catalog=json(resolve(root,'docs/governance/gates.json'));
  return {...catalog,selection:{risk:impact.risk,classification:impact.classification,files:impact.files,domains:impact.domains},gates:selectGates(catalog,impact)};
}
export function identity(root) {
  return {head:git(root,['rev-parse','HEAD']),tree:git(root,['rev-parse','HEAD^{tree}']),
    lock:sha(execFileSync('git',['show','HEAD:package-lock.json'],{cwd:root,maxBuffer:32*1024*1024})),catalog:sha(execFileSync('git',['show','HEAD:docs/governance/gates.json'],{cwd:root})),
    fingerprint:sha(git(root,['ls-tree','-r','--full-tree','HEAD']))};
}
export function clean(root) {
  requireThat(!git(root,['status','--porcelain','--untracked-files=normal']), 'Remote evidence requires a clean committed checkout');
}
export function testEnvironment(root, source = process.env) {
  const env = {...source,TZ:'America/Sao_Paulo',NODE_ENV:'test'};
  const config = readFileSync(resolve(root,'apps/api/src/config.js'),'utf8');
  for (const key of new Set([...Object.keys(env).filter(k => k.startsWith('INTEGRACAO_')),...config.matchAll(/INTEGRACAO_[A-Z_]+/g)].map(v => Array.isArray(v) ? v[0] : v))) env[key] = '0';
  return env;
}
const environmentRecord = env => ({node:process.versions.node,platform:process.platform,TZ:env.TZ,NODE_ENV:env.NODE_ENV,
  integrations:Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('INTEGRACAO_')).sort())});

// CI executes the unchanged catalog, not commands supplied in an artifact or journal.
export async function produceEvidence(root, base) {
  clean(root); requireThat(commit(base), 'Exact baseline SHA required');
  requireThat(process.env.GITHUB_ACTIONS === 'true' && process.versions.node.startsWith('20.'), 'GitHub CI with Node 20 required');
  const event = json(process.env.GITHUB_EVENT_PATH);
  const before = identity(root);
  const isPr=process.env.GITHUB_EVENT_NAME==='pull_request';
  requireThat(isPr ? event.pull_request?.head.sha===before.head && event.pull_request.base.sha===base : process.env.GITHUB_EVENT_NAME==='push' && event.after===before.head && event.before===base, 'Event identity mismatch');
  const output = resolve(root,'.altan-governance/remote'); mkdirSync(output,{recursive:true});
  const env = testEnvironment(root);
  const db = new URL(env.ALTAN_GOVERNANCE_TEST_DATABASE_URL || 'invalid:');
  requireThat(['postgresql:','postgres:'].includes(db.protocol) && db.hostname === '127.0.0.1' && db.pathname.endsWith('_governance_test'), 'Disposable loopback PostgreSQL required');
  const report = {version:1,...before,base,repository:process.env.GITHUB_REPOSITORY,runId:process.env.GITHUB_RUN_ID,
    attempt:process.env.GITHUB_RUN_ATTEMPT,event:process.env.GITHUB_EVENT_NAME,workflow:workflowPath,workflowSha:process.env.GITHUB_WORKFLOW_SHA,environment:environmentRecord(env),gates:[],files:{}};
  const catalog = selectedCatalog(root,base);
  report.selection = catalog.selection;
  // Same affected-domain selection as the controller, from actual committed paths.
  for (const gate of catalog.gates) {
    const args = gate.command.map(s => s.replaceAll('{root}',root).replaceAll('{governanceRoot}',root));
    const result = await runCommand(args[0],args.slice(1),{cwd:resolve(root,gate.cwd),env:{...env,...gate.env},timeoutMs:gate.timeoutMs,logPrefix:resolve(output,gate.id)});
    report.gates.push({id:gate.id,code:result.code,timedOut:result.timedOut,signal:result.signal});
  }
  clean(root); requireThat(JSON.stringify(identity(root)) === JSON.stringify(before), 'Tests changed candidate sources');
  // Include raw batch manifests and results (including pending/todo); never transform skips into passes.
  const collect = directory => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory,{withFileTypes:true})) {
      if (entry.isSymbolicLink()) throw Error('Symlink in CI evidence');
      const path = resolve(directory,entry.name);
      if (entry.isDirectory()) { if (!entry.name.startsWith('jest-cache')) collect(path); }
      else { const name=relative(root,path).replaceAll('\\','/'); report.files[name]=sha(readFileSync(path)); }
    }
  };
  collect(resolve(root,'.altan-governance/test-batches')); collect(output);
  const files=Object.fromEntries(Object.keys(report.files).map(name=>[name,readFileSync(resolve(root,name)).toString('base64')]));
  writeFileSync(resolve(output,'evidence.json'),JSON.stringify({report,files})+'\n');
  requireThat(report.gates.every(g => g.code === 0 && !g.timedOut && !g.signal), 'Remote catalog failed; retain evidence, do not approve');
}

// Decode only bounded ordinary files, after authenticating the entire artifact digest.
export function readArtifact(buffer, digest) {
  requireThat(digest === 'sha256:'+sha(buffer), 'Artifact digest mismatch');
  let eocd=-1;
  for (let i=buffer.length-22;i>=Math.max(0,buffer.length-65557);i--) if(buffer.readUInt32LE(i)===0x06054b50){eocd=i;break;}
  requireThat(eocd>=0,'Invalid artifact ZIP');
  const count=buffer.readUInt16LE(eocd+10), files=new Map(); let offset=buffer.readUInt32LE(eocd+16), total=0;
  requireThat(count<10000,'Oversized artifact');
  for(let i=0;i<count;i++) {
    requireThat(buffer.readUInt32LE(offset)===0x02014b50,'Invalid central directory');
    const method=buffer.readUInt16LE(offset+10), size=buffer.readUInt32LE(offset+20), inflated=buffer.readUInt32LE(offset+24);
    const n=buffer.readUInt16LE(offset+28), extra=buffer.readUInt16LE(offset+30), comment=buffer.readUInt16LE(offset+32), local=buffer.readUInt32LE(offset+42);
    const name=buffer.subarray(offset+46,offset+46+n).toString('utf8');
    requireThat(!name.includes('\\') && !name.startsWith('/') && !name.includes(':') && !name.split('/').includes('..') && !files.has(name),'Unsafe artifact path');
    total+=inflated; requireThat(total<=128*1024*1024 && inflated<=96*1024*1024,'Oversized evidence');
    requireThat([0,8].includes(method) && buffer.readUInt32LE(local)===0x04034b50,'Unsupported artifact entry');
    const start=local+30+buffer.readUInt16LE(local+26)+buffer.readUInt16LE(local+28);
    const compressed=buffer.subarray(start,start+size), value=method===8?inflateRawSync(compressed,{maxOutputLength:96*1024*1024}):compressed;
    requireThat(value.length===inflated,'Invalid artifact length');
    files.set(name,value); offset+=46+n+extra+comment;
  }
  return files;
}

export function validateReport(report, expected, catalog, files) {
  requireThat(JSON.stringify(report.selection)===JSON.stringify(catalog.selection),'Evidence selection mismatch');
  for(const key of ['head','tree','lock','catalog','fingerprint','base','repository','runId','attempt','event','workflow']) requireThat(report[key]===expected[key], 'Evidence identity mismatch: '+key);
  requireThat(report.version===1 && report.environment?.node?.startsWith('20.') && report.environment.platform==='linux' && report.environment.TZ==='America/Sao_Paulo' && report.environment.NODE_ENV==='test','Incompatible test environment');
  requireThat(JSON.stringify(report.environment.integrations)===JSON.stringify(expected.integrations),'Integration flags mismatch');
  const ids=catalog.gates.map(g=>g.id).sort();
  requireThat(Array.isArray(report.gates) && JSON.stringify(report.gates.map(g=>g.id).sort())===JSON.stringify(ids),'Incomplete catalog coverage');
  requireThat(report.gates.every(g=>g.code===0 && g.timedOut===false && g.signal===null),'Failed or inconclusive gate');
  requireThat(report.files && Object.keys(report.files).length===files.size,'Unaccounted evidence files');
  for(const [name,digest] of Object.entries(report.files || {})) requireThat(files.has(name) && sha(files.get(name))===digest,'Evidence file mismatch: '+name);
  for(const app of ['api','web','portal-cliente-web']) {
    const gateId=app==='portal-cliente-web'?'portal-regression':app+'-regression';
    if(!ids.includes(gateId)) continue;
    const manifests=[...files].filter(([name])=>name.startsWith('.altan-governance/test-batches/'+app+'-') && name.endsWith('/manifest.json'));
    requireThat(manifests.length===1,'Missing or ambiguous discovery: '+app);
    const [name,bytes]=manifests[0], manifest=JSON.parse(bytes);
    requireThat(manifest.status==='passed' && manifest.discovered?.length>0 && manifest.batches?.length>0 && manifest.batches.every(b=>b.status==='passed'),'Incomplete discovery: '+app);
    if(app==='api')validateProfileManifest(manifest);
    const discovered=manifest.discovered, covered=manifest.batches.flatMap(b=>b.files);
    requireThat(new Set(discovered).size===discovered.length && covered.length===discovered.length && new Set(covered).size===covered.length && covered.every(p=>discovered.includes(p)),'Discovery coverage mismatch');
    const totals={numTotalTestSuites:0,numPassedTestSuites:0,numPendingTestSuites:0,numTotalTests:0,numPassedTests:0,numPendingTests:0,numTodoTests:0};
    for(let i=0;i<manifest.batches.length;i++) {
      const resultName=name.replace('manifest.json',`batch-${i+1}.json`);
      requireThat(files.has(resultName) && report.files[resultName], 'Missing batch result');
      const result=JSON.parse(files.get(resultName));
      requireThat(result.success===true && result.wasInterrupted===false && result.numFailedTests===0 && result.numFailedTestSuites===0,'Failed batch');
      const actual=result.testResults.map(r=>r.name), wanted=manifest.batches[i].files;
      requireThat(actual.length===wanted.length && new Set(actual).size===actual.length && actual.every(p=>wanted.includes(p)),'Batch coverage mismatch');
      const assertions=result.testResults.flatMap(r=>r.assertionResults || []);
      requireThat(result.testResults.every(r=>['passed','focused','pending','skipped','todo'].includes(r.status) && Array.isArray(r.assertionResults)) && assertions.every(a=>['passed','pending','todo'].includes(a.status)) && result.numTotalTestSuites===wanted.length &&
        result.numPassedTestSuites+result.numPendingTestSuites===result.numTotalTestSuites &&
        result.numPassedTests+result.numPendingTests+result.numTodoTests===result.numTotalTests &&
        assertions.length===result.numTotalTests &&
        assertions.filter(a=>a.status==='passed').length===result.numPassedTests &&
        assertions.filter(a=>a.status==='pending').length===result.numPendingTests &&
        assertions.filter(a=>a.status==='todo').length===result.numTodoTests,'Invalid batch counts');
      for(const key of Object.keys(totals)) {
        requireThat(Number.isSafeInteger(result[key]) && result[key]>=0,'Invalid result count');
        totals[key]+=result[key];
      }
    }
    requireThat(totals.numTotalTests>0 && Object.entries(totals).every(([key,value])=>manifest.totals?.[key]===value),'Manifest totals mismatch');
  }
  return report;
}

export function validateProfileManifest(manifest) {
  requireThat(typeof manifest.cwd==='string' && manifest.cwd.startsWith('/') && manifest.cwd.endsWith('/apps/api'),'Invalid profiled workspace');
  requireThat(manifest.databaseProfiles && Object.keys(manifest.databaseProfiles).sort().join(',')==='custody,pilot','Missing observed CI database profiles');
  for(const profile of Object.keys(ciDatabaseProfiles)) {
    const observed=manifest.databaseProfiles[profile];
    const expected=validateDatabaseIdentity(profile,observed?.server);
    requireThat(Object.keys(observed).length===Object.keys(expected).length && Object.entries(expected).every(([key,value])=>key==='server'||observed[key]===value),'Database profile identity mismatch');
  }
  for(const batch of manifest.batches) {
    requireThat(Array.isArray(batch.files) && batch.files.length>0,'Empty profiled batch');
    const relatives=batch.files.map(file=>{
      requireThat(typeof file==='string' && file.startsWith(manifest.cwd+'/'),'Profiled suite outside workspace');
      return file.slice(manifest.cwd.length+1);
    });
    const custody=relatives.some(file=>custodySuites.includes(file));
    requireThat(batch.databaseProfile===(custody?'custody':'pilot') && (!custody || relatives.length===1),'Suite database profile mismatch');
  }
}

export function validateRun(run, {repository,head}) {
  requireThat(run.repository?.full_name===repository && run.head_repository?.full_name===repository && run.head_sha===head && run.event==='pull_request' && run.path===workflowPath && run.status==='completed' && run.conclusion==='success' && Number.isSafeInteger(run.run_attempt) && run.run_attempt>0,'Untrusted or unsuccessful GitHub run');
}
export function selectArtifact(artifacts,{head,runId,attempt}) {
  requireThat(Number.isSafeInteger(artifacts.total_count) && artifacts.total_count<=100 && Array.isArray(artifacts.artifacts),'Ambiguous artifact pagination');
  const name=`altan-gates-${head}-${attempt}`;
  const selected=artifacts.artifacts.filter(a=>a.name===name);
  requireThat(selected.length===1 && !selected[0].expired && selected[0].workflow_run?.head_sha===head && selected[0].workflow_run?.id===Number(runId) && /^sha256:[a-f0-9]{64}$/.test(selected[0].digest),'Artifact provenance mismatch');
  return selected[0];
}

// GitHub can regenerate a merge commit without changing its tested parents/tree.
// Authenticate every referenced commit; SHA inequality alone grants no equivalence.
export async function verifyWorkflowMerge(api,{repository,workflowSha,mergeSha,base,head,tree}) {
  requireThat([workflowSha,mergeSha,base,head,tree].every(commit),'Missing or invalid integration commit identity');
  for(const expectedSha of new Set([workflowSha,mergeSha])) {
    const integration=await api(`repos/${repository}/commits/${expectedSha}`);
    requireThat(integration.sha===expectedSha,'Workflow merge commit identity mismatch');
    requireThat(integration.parents?.length===2 && integration.parents[0].sha===base && integration.parents[1].sha===head,'Workflow merge ancestry mismatch');
    requireThat(integration.commit?.tree?.sha===tree,'GitHub integration tree differs from tested candidate');
  }
}

export function githubClient(root) {
  let token=process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if(!token) {
    try {
      const credential=execFileSync('git',['credential','fill'],{cwd:root,input:'protocol=https\nhost=github.com\n\n',encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:15000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}});
      token=credential.split(/\r?\n/).find(line=>line.startsWith('password='))?.slice(9);
    } catch { throw Error('GitHub authentication unavailable; personal authentication required'); }
  }
  requireThat(token,'GitHub authentication unavailable');
  return async (path,binary=false) => {
    let url=new URL('https://api.github.com/'+path), response;
    for(let redirects=0;redirects<5;redirects++) {
      response=await fetch(url,{headers:redirects===0?{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}:{},redirect:'manual',signal:AbortSignal.timeout(60000)});
      if(response.status<300 || response.status>=400) break;
      url=new URL(response.headers.get('location'),url);
      requireThat(binary && url.protocol==='https:' && !url.username && !url.password,'Unexpected GitHub redirect');
    }
    requireThat(response.ok,'GitHub verification request failed ('+response.status+')');
    let size=0; const chunks=[];
    for await(const chunk of response.body) { size+=chunk.length; requireThat(size<128*1024*1024,'Oversized GitHub response'); chunks.push(chunk); }
    const bytes=Buffer.concat(chunks); return binary?bytes:JSON.parse(bytes.toString('utf8'));
  };
}

export async function verifyGitHubEvidence({root,repository,runId,base,trustedGovernance}) {
  clean(root);
  requireThat(/^[\w.-]+\/[\w.-]+$/.test(repository) && /^\d+$/.test(String(runId)) && commit(base) && commit(trustedGovernance),'Exact repository, run and approved governance SHA required');
  // Trust is an external review decision, not a flag written by the executor in its report.
  const trustedPaths=['scripts/governance','docs/governance','.github/workflows','.codex','package.json','package-lock.json',':(exclude)docs/governance/changes'];
  requireThat(!git(root,['diff','--name-only',trustedGovernance,'HEAD','--',...trustedPaths]), 'Governance differs from externally reviewed revision');
  const api=githubClient(root);
  const run=await api(`repos/${repository}/actions/runs/${runId}`), current=identity(root);
  validateRun(run,{repository,head:current.head});
  const workflow=await api(`repos/${repository}/actions/workflows/${run.workflow_id}`);
  requireThat(workflow.path===workflowPath,'Workflow identity mismatch');
  const jobs=await api(`repos/${repository}/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const catalogJobs=jobs.jobs?.filter(job=>job.name==='usability-regression');
  requireThat(jobs.total_count<=100 && catalogJobs?.length===1 && catalogJobs[0].run_id===Number(runId) && catalogJobs[0].head_sha===current.head && catalogJobs[0].status==='completed' && catalogJobs[0].conclusion==='success','Catalog job missing or inconclusive');
  for(const name of ['Run unchanged mandatory catalog','Upload authenticated catalog evidence']) requireThat(catalogJobs[0].steps?.some(step=>step.name===name && step.conclusion==='success'),'Mandatory CI step missing');
  const prs=run.pull_requests || []; requireThat(prs.length===1,'Ambiguous PR identity');
  const pr=await api(`repos/${repository}/pulls/${prs[0].number}`);
  requireThat(pr.state==='open' && pr.head?.sha===current.head && pr.head.repo?.full_name===repository && pr.base?.sha===base,'PR changed or baseline mismatch');
  const artifacts=await api(`repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`);
  const artifact=selectArtifact(artifacts,{head:current.head,runId,attempt:run.run_attempt});
  const bytes=await api(`repos/${repository}/actions/artifacts/${artifact.id}/zip`,true);
  const archive=readArtifact(bytes,artifact.digest);
  requireThat(archive.size===1 && archive.has('evidence.json'),'Artifact must contain only evidence.json');
  const bundle=JSON.parse(archive.get('evidence.json')), files=new Map();
  requireThat(commit(bundle.report?.workflowSha),'Missing executed workflow revision');
  await verifyWorkflowMerge(api,{repository,workflowSha:bundle.report.workflowSha,mergeSha:pr.merge_commit_sha,base,head:current.head,tree:current.tree});
  const executedWorkflow=await api(`repos/${repository}/contents/${workflowPath}?ref=${bundle.report.workflowSha}`);
  const reviewedWorkflow=execFileSync('git',['show',`HEAD:${workflowPath}`],{cwd:root});
  requireThat(executedWorkflow.encoding==='base64' && sha(Buffer.from(executedWorkflow.content,'base64'))===sha(reviewedWorkflow),'Executed workflow differs from reviewed definition');
  for(const [name,value] of Object.entries(bundle.files || {})) {
    requireThat(/^\.altan-governance\/(remote|test-batches)\/[a-zA-Z0-9_./-]+$/.test(name) && !name.split('/').some(s=>s==='..'||s==='.'||s===''), 'Unsafe evidence member');
    files.set(name,Buffer.from(value,'base64'));
  }
  const report=validateReport(bundle.report,{...current,base,repository,runId:String(runId),attempt:String(run.run_attempt),event:'pull_request',workflow:workflowPath,integrations:environmentRecord(testEnvironment(root,{})).integrations},selectedCatalog(root,base),files);
  // Recheck mutable references after downloading, before importing any result.
  const again=await api(`repos/${repository}/pulls/${pr.number}`), latest=await api(`repos/${repository}/actions/runs/${runId}`);
  requireThat(again.head.sha===current.head && again.base.sha===base && again.state==='open' && latest.run_attempt===run.run_attempt && latest.conclusion==='success','Remote references changed during verification');
  await verifyWorkflowMerge(api,{repository,workflowSha:bundle.report.workflowSha,mergeSha:again.merge_commit_sha,base,head:current.head,tree:current.tree});
  clean(root); requireThat(JSON.stringify(identity(root))===JSON.stringify(current),'Local sources changed during verification');
  const target=resolve(root,'.altan-governance/verified',`${runId}-${run.run_attempt}`); mkdirSync(target,{recursive:true});
  for(const [name,value] of files) {
    if (!name.startsWith('.altan-governance/') || name.endsWith('/')) continue;
    const path=resolve(target,name); mkdirSync(resolve(path,'..'),{recursive:true}); writeFileSync(path,value);
  }
  return {report,target,provenance:{repository,runId:String(runId),attempt:run.run_attempt,artifactId:artifact.id,digest:artifact.digest,trustedGovernance,head:current.head,tree:current.tree,base,prNumber:pr.number,workflowSha:bundle.report.workflowSha}};
}

// Same in-memory verified receipt, fresh authenticated mutable references; no ZIP redownload.
export async function recheckGitHubEvidence(root, verified) {
  clean(root);const {report,target,provenance:p}=verified, current=identity(root);
  for(const key of ['head','tree','lock','catalog','fingerprint']) requireThat(current[key]===report[key],'Sources changed after remote review');
  const api=githubClient(root), run=await api(`repos/${p.repository}/actions/runs/${p.runId}`);
  validateRun(run,{repository:p.repository,head:p.head});
  requireThat(run.run_attempt===p.attempt,'Run attempt changed after review');
  const pr=await api(`repos/${p.repository}/pulls/${p.prNumber}`);
  requireThat(pr.state==='open' && pr.head?.sha===p.head && pr.head.repo?.full_name===p.repository && pr.base?.sha===p.base,'PR changed after review');
  await verifyWorkflowMerge(api,{repository:p.repository,workflowSha:p.workflowSha,mergeSha:pr.merge_commit_sha,base:p.base,head:p.head,tree:p.tree});
  const artifact=selectArtifact(await api(`repos/${p.repository}/actions/runs/${p.runId}/artifacts?per_page=100`),{head:p.head,runId:p.runId,attempt:p.attempt});
  requireThat(artifact.id===p.artifactId && artifact.digest===p.digest,'Authenticated artifact changed after review');
  for(const [name,digest] of Object.entries(report.files)) requireThat(sha(readFileSync(resolve(target,name)))===digest,'Local evidence changed after review');
  clean(root);
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv[2]!=='produce' || !commit(process.argv[3])) throw Error('Usage: remote-evidence.mjs produce BASE_SHA (GitHub CI only)');
  produceEvidence(process.cwd(),process.argv[3]).catch(error=>{console.error(error.message);process.exitCode=1;});
}

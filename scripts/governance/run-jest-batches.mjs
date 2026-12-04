import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const BATCH_SIZE = 25;
// Leave ten seconds for child-tree termination before the unchanged outer gate.
const TIMEOUT_MS = 1190000;
export const custodySuite = 'src/modules/fiscal/infrastructure/prisma/__tests__/fs12ComandoCustodia.postgres.test.js';
export const custodySuites = Object.freeze([
  custodySuite,
  'src/application/guides/__tests__/CicloAcompanhamentoGuiasService.postgres.test.js',
]);
export const ciDatabaseProfiles = Object.freeze({
  pilot: {database:'altan_piloto_governance_test',username:'usability_test',clientPort:'55490'},
  custody: {database:'altan_rotinas_governance_test',username:'altan_test',clientPort:'54661'},
});
export function useCiDatabaseProfiles(cwd, env=process.env) {
  return env.CI==='true' && env.GITHUB_ACTIONS==='true' && env.GITHUB_JOB==='usability-regression'
    && path.basename(cwd)==='api' && path.basename(path.dirname(cwd))==='apps'
    && fs.existsSync(path.resolve(cwd,'../../docs/governance/gates.json'))
    && fs.existsSync(path.join(cwd,'package.json')) && JSON.parse(fs.readFileSync(path.join(cwd,'package.json'),'utf8')).name==='@contabilidade/api';
}
export function profileEnvironment(source, profile) {
  const expected=ciDatabaseProfiles[profile];
  if(!expected)throw Error('Unknown CI database profile');
  const raw=profile==='custody'?source.ALTAN_CUSTODY_TEST_DATABASE_URL:source.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
  let url;try{url=new URL(raw);}catch{throw Error('Explicit CI database profile URL required');}
  if(source.NODE_ENV!=='test' || !['postgres:','postgresql:'].includes(url.protocol) || url.hostname!=='127.0.0.1' || url.port!==expected.clientPort || url.pathname!=='/'+expected.database || url.username!==expected.username || url.search || url.hash)throw Error('CI database profile destination refused');
  const env={...source,DATABASE_URL:raw,ALTAN_GOVERNANCE_TEST_DATABASE_URL:raw,TEST_CICLO_PG_URL:raw};
  delete env.ALTAN_CUSTODY_TEST_DATABASE_URL;
  return env;
}
export function validateDatabaseIdentity(profile, actual) {
  const expected=ciDatabaseProfiles[profile];
  if(!expected || !actual || actual.name!==expected.database || actual.username!==expected.username || actual.address!=='172.18.0.2' || Number(actual.port)!==5432 || !/^16[0-9]{4}$/.test(String(actual.versionNumber)))throw Error('CI PostgreSQL identity refused');
  return {profile,host:'127.0.0.1',clientPort:expected.clientPort,database:expected.database,username:expected.username,server:{name:actual.name,username:actual.username,address:actual.address,port:Number(actual.port),versionNumber:String(actual.versionNumber)}};
}
export function profileBatches(files,cwd,enabled) {
  const batches=[];
  for(const file of files) {
    const profile=enabled?(custodySuites.includes(path.relative(cwd,file).replaceAll('\\','/'))?'custody':'pilot'):null;
    let batch=batches.at(-1);
    if(!batch || batch.profile!==profile || batch.files.length>=BATCH_SIZE || profile==='custody') {batch={profile,files:[]};batches.push(batch);}
    batch.files.push(file);
  }
  return batches;
}
async function observeDatabaseProfiles(env) {
  const {Client}=createRequire(import.meta.url)('pg'), result={};
  for(const profile of Object.keys(ciDatabaseProfiles)) {
    const scoped=profileEnvironment(env,profile);
    const client=new Client({connectionString:scoped.DATABASE_URL,connectionTimeoutMillis:10000,query_timeout:10000});
    try {
      await client.connect();
      const {rows:[actual]}=await client.query("SELECT current_database() AS name,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS \"versionNumber\"");
      result[profile]=validateDatabaseIdentity(profile,actual);
    } catch {throw Error('CI PostgreSQL profile observation failed: '+profile);}
    finally {await client.end();}
  }
  return result;
}

// Windows readers (including virus scanners) can briefly lock the destination.
// Never unlink it: readers must see either the previous or the complete new file.
export async function saveManifestAtomically(directory, manifest, deadline, {
  platform = process.platform, rename = fs.renameSync, now = Date.now,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const temporary = path.join(directory, 'manifest.tmp');
  const destination = path.join(directory, 'manifest.json');
  fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2));
  const delays = [50, 100, 200, 200, 200];
  for (let attempt = 0; ; attempt++) {
    try {
      rename(temporary, destination);
      return;
    } catch (error) {
      const delay = delays[attempt];
      if (platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) ||
          delay === undefined || now() + delay >= deadline) throw error;
      await wait(delay);
      // A delayed timer must not start another attempt after the global deadline.
      if (now() >= deadline) throw error;
    }
  }
}

function command(args, cwd, deadline, signal, env) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Execução interrompida'));
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error('Tempo total esgotado'));
    const child = spawn(process.execPath, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32' });
    let stdout = '', stderr = '', failure;
    const killTree = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ }
      }
      child.kill('SIGKILL');
    };
    const stop = () => { failure = new Error('Execução interrompida'); killTree(); };
    signal?.addEventListener('abort', stop, { once: true });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    const timer = setTimeout(() => { failure = new Error('Tempo total esgotado'); killTree(); }, remaining);
    const collect = (name, chunk) => {
      if (name === 'stdout') stdout += chunk; else stderr += chunk;
      if (stdout.length + stderr.length > 32 * 1024 * 1024) {
        failure = new Error('Saída excedeu limite de captura'); killTree();
      }
    };
    child.stdout.setEncoding('utf8').on('data', chunk => collect('stdout', chunk));
    child.stderr.setEncoding('utf8').on('data', chunk => collect('stderr', chunk));
    child.on('error', error => { failure = error; });
    child.on('close', (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      process.removeListener('SIGTERM', stop);
      process.removeListener('SIGINT', stop);
      resolve({ code, signal: exitSignal, stdout, stderr, error: failure?.message });
    });
  });
}

function suitePath(value, cwd) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('Caminho de suíte inválido');
  const absolute = fs.realpathSync(value);
  const relative = path.relative(cwd, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Suíte fora do diretório do gate');
  }
  if (!fs.statSync(absolute).isFile()) throw new Error('Suíte não é arquivo');
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

// One process per lane: no shared JS globals, mock storage or process.env.
// Stop dispatch immediately on failure; await every active command's close before returning.
export async function runBatchQueue(items, concurrency, work, controller = new AbortController()) {
  if (![1, 2].includes(concurrency)) throw new Error('Concorrência inválida');
  let next = 0, failure;
  const worker = async lane => {
    while (!controller.signal.aborted) {
      const index = next++;
      if (index >= items.length) return;
      try { await work(items[index], index, lane, controller.signal); }
      catch (error) {
        if (!failure) failure = error;
        controller.abort();
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, (_, lane) => worker(lane)));
  if (failure) throw failure;
  if (controller.signal.aborted) throw new Error('Execução interrompida');
}

export function webConcurrency(cwd) {
  // Fixed workspace identity; no CLI flag or environment switch can raise concurrency.
  if (path.basename(cwd) !== 'web' || path.basename(path.dirname(cwd)) !== 'apps') return 1;
  const pkg = path.join(cwd, 'package.json');
  return fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg, 'utf8')).name === '@contabilidade/web' ? 2 : 1;
}
export async function runJestBatches({ cwd = process.cwd(), jestPath, evidenceRoot, timeoutMs = TIMEOUT_MS } = {}) {
  cwd = fs.realpathSync(cwd);
  jestPath ??= path.resolve(cwd, '../../node_modules/jest/bin/jest.js');
  evidenceRoot ??= path.resolve(cwd, '../../.altan-governance/test-batches');
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(evidenceRoot, `${path.basename(cwd)}-`));
  const concurrency = webConcurrency(cwd);
  const controller = new AbortController();
  const manifest = { cwd, jestPath, concurrency, batchSize: BATCH_SIZE, startedAt: new Date().toISOString(), status: 'running', discovered: [], batches: [] };
  const deadline = Date.now() + timeoutMs;
  let saveQueue = Promise.resolve();
  const save = () => {
    const snapshot = JSON.parse(JSON.stringify(manifest));
    saveQueue = saveQueue.then(() => saveManifestAtomically(directory, snapshot, deadline));
    return saveQueue;
  };
  async function execute(args, label, env) {
    const result = await command([jestPath, ...args], cwd, deadline, controller.signal, env);
    fs.writeFileSync(path.join(directory, `${label}.stdout.log`), result.stdout);
    fs.writeFileSync(path.join(directory, `${label}.stderr.log`), result.stderr);
    if (result.error || result.code !== 0 || result.signal) throw new Error(`${label}: ${result.error || `exit=${result.code}, signal=${result.signal}`}`);
    return result.stdout;
  }
  await save();
  try {
    const configuration = JSON.parse(await execute(['--showConfig'], 'configuration'));
    if (!Array.isArray(configuration.configs) || configuration.configs.length !== 1 || !configuration.globalConfig ||
      configuration.globalConfig.collectCoverage || configuration.globalConfig.coverageThreshold ||
      configuration.configs.some(config => config.globalSetup || config.globalTeardown || config.coverageThreshold)) {
      throw new Error('Configuração exige revisão: projetos múltiplos, hooks globais ou coverage não suportados por lotes');
    }
    const discovered = JSON.parse(await execute(['--runInBand', '--listTests', '--json'], 'discovery'));
    if (!Array.isArray(discovered) || !discovered.length) throw new Error('Discovery vazia ou inválida');
    const keys = discovered.map(name => suitePath(name, cwd));
    if (new Set(keys).size !== keys.length) throw new Error('Discovery duplicada');
    manifest.discovered = discovered;
    const profiled=useCiDatabaseProfiles(cwd);
    if(profiled)manifest.databaseProfiles=await observeDatabaseProfiles(process.env);
    await save();
    const covered = [];
    const totals = { numTotalTestSuites: 0, numPassedTestSuites: 0, numPendingTestSuites: 0, numTotalTests: 0, numPassedTests: 0, numPendingTests: 0, numTodoTests: 0 };
    const batches = profileBatches(discovered,cwd,profiled);
    // Private cache per lane avoids concurrent writes to Jest's transform/performance caches.
    const caches = Array.from({ length: concurrency }, (_, lane) => path.join(directory, `jest-cache-${lane}`));
    await runBatchQueue(batches, concurrency, async ({files,profile}, index, lane) => {
      const label = `batch-${index + 1}`;
      const outputFile = path.join(directory, `${label}.json`);
      const batch = { files, status: 'running', ...(profile?{databaseProfile:profile}:{}) };
      manifest.batches[index] = batch;
      await save();
      // Relative argv keeps Windows command length bounded without changing the selected files.
      await execute(['--runInBand', ...(concurrency === 2 ? ['--cacheDirectory', caches[lane]] : []), '--silent', '--json', '--outputFile', outputFile, '--runTestsByPath', ...files.map(file => `.${path.sep}${path.relative(cwd, file)}`)], label, profile?profileEnvironment(process.env,profile):undefined);
      const report = JSON.parse(fs.readFileSync(outputFile, 'utf8'));
      if (report.success !== true || report.wasInterrupted === true || report.numFailedTests !== 0 || report.numFailedTestSuites !== 0 || !Array.isArray(report.testResults)) throw new Error(`${label}: testes reprovados ou resultado inválido`);
      const assertions = { passed: 0, pending: 0, todo: 0 };
      const actual = report.testResults.map(result => {
        // Jest calls a passing suite with pending assertions "focused", even without test.only.
        if (!['passed', 'focused', 'pending', 'skipped', 'todo'].includes(result.status) || !Array.isArray(result.assertionResults)) throw new Error(`${label}: suíte reprovada`);
        for (const assertion of result.assertionResults) {
          if (!Object.hasOwn(assertions, assertion.status)) throw new Error(`${label}: assertion reprovada ou inválida`);
          assertions[assertion.status]++;
        }
        return suitePath(result.name, cwd);
      });
      const expected = files.map(file=>suitePath(file,cwd));
      if (actual.length !== expected.length || new Set(actual).size !== actual.length || actual.some(key => !expected.includes(key)) || report.numTotalTestSuites !== files.length) throw new Error(`${label}: cobertura de suítes divergente`);
      for (const key of Object.keys(totals)) {
        if (!Number.isSafeInteger(report[key]) || report[key] < 0) throw new Error(`${label}: contagem inválida ${key}`);
        totals[key] += report[key];
      }
      if (report.numPassedTestSuites + report.numPendingTestSuites !== report.numTotalTestSuites ||
        report.numPassedTests + report.numPendingTests + report.numTodoTests !== report.numTotalTests ||
        assertions.passed !== report.numPassedTests || assertions.pending !== report.numPendingTests || assertions.todo !== report.numTodoTests) throw new Error(`${label}: contagens divergentes`);
      covered.push(...actual);
      batch.status = 'passed';
      await save();
      console.log(`${label}: ${files.length} suítes; ${covered.length}/${discovered.length}`);
    }, controller);
    if (covered.length !== keys.length || new Set(covered).size !== keys.length || totals.numTotalTests === 0) throw new Error('Cobertura final divergente ou nenhum teste contabilizado');
    manifest.status = 'passed';
    manifest.totals = totals;
  } catch (error) {
    manifest.status = 'failed';
    manifest.error = error.message;
  }
  manifest.finishedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ ...manifest.totals, status: manifest.status, evidence: directory, error: manifest.error }));
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) { console.error('Este gate não aceita filtros ou argumentos'); process.exitCode = 1; }
  else runJestBatches().then(result => { process.exitCode = result.status === 'passed' ? 0 : 1; }).catch(error => { console.error(error); process.exitCode = 1; });
}

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runUnits,reconcileCompletedResults} from './review-units-run.mjs';
const here=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const trustedPublicKey=createPublicKey({key:Buffer.from('MCowBQYDK2VwAyEAveWj3Ph3KTm9vI/ulr1Vmhd/Dzjb2v4PQIZG9Zwjs78=','base64'),format:'der',type:'spki'});
const git=(...args)=>execFileSync('git',args,{cwd:here,encoding:'utf8'}).trim();
const json=path=>JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
async function main(){
 const [command,approvedRuntime,configPath,anchor]=process.argv.slice(2);
 assert.ok(['review','reconcile'].includes(command));assert.match(approvedRuntime||'',/^[a-f0-9]{40}$/);assert.ok(anchor);
 assert.equal(git('rev-parse','HEAD'),approvedRuntime);assert.equal(git('status','--porcelain'),'');
 const config=json(configPath);
 assert.equal(config.governance,approvedRuntime);
 assert.equal(config.budget.previousConsumed,28);assert.equal(config.budget.accumulatedMaximum,53);
 assert.equal(config.budget.phaseMaximum,25);
 const keyPath='C:/Users/yagoa/Documents/Codex/altan-fase6/adendo/confirmacao-409/transicao335/assinatura.dpapi';
 const ps="Add-Type -AssemblyName System.Security;[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes('"+keyPath+"'),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))";
 const privateKey=createPrivateKey({format:'der',type:'pkcs8',key:Buffer.from(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8'}).trim(),'base64')});
 assert.ok(createPublicKey(privateKey).equals(trustedPublicKey));
 const adoption=json(config.adoption);
 assert.equal(adoption.data.journalDirectory,resolve(config.journalDirectory));
 if(command==='reconcile'){const result=await reconcileCompletedResults({journalDirectory:resolve(config.journalDirectory),anchor,publicKey:trustedPublicKey,signEvent:data=>sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64'),adoption,governance:approvedRuntime,authors:config.authors,reconciliations:(config.reconciliations||[]).map(json),onAnchor:value=>console.log(JSON.stringify({anchor:value,custody:'record externally before continuation'}))});console.log(JSON.stringify(result));return;}
 assert.equal(adoption.data.governance,approvedRuntime);
 assert.equal(adoption.data.ciGovernance,config.remote.trustedGovernance);
 assert.deepEqual(adoption.data.authors,config.authors);assert.deepEqual(adoption.data.budget,config.budget);
 const result=await runUnits({root:config.root,catalog:json(config.catalog),adoption,publicKey:trustedPublicKey,
  signEvent:data=>sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64'),journalDirectory:resolve(config.journalDirectory),
  anchor,onAnchor:value=>console.log(JSON.stringify({anchor:value,custody:'record externally before continuation'})),runDir:resolve(config.runDir),remote:config.remote,authors:config.authors,reconciliations:(config.reconciliations||[]).map(json),humanReviews:config.humanReviews||{},maxNewCalls:config.maxNewCalls||25});
 console.log(JSON.stringify(result));
 if(!result.complete)process.exitCode=1;
}
main().catch(error=>{console.error(error.message);process.exitCode=1});

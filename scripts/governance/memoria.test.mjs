import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {operationalContext} from './orchestrate.mjs';
import {resolveOperationalReference} from './operational.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const run=(cwd,...args)=>execFileSync(process.execPath,['docs/memoria/consultar.mjs',...args],{cwd,encoding:'utf8',stdio:'pipe'});
const source=resolveOperationalReference(root,{fallbackOnly:true});
test('mapas completos, dependências fora de ordem e IDs exatos',()=>{
  assert.match(run(root,'--validar'),/sha256/);
  const das=run(root,'43.8','43.7');
  for (const id of ['43.7','43.8','43.5','43.6','44.1']) assert.ok(das.includes('### '+id+'.'));
  assert.equal(das.split('### 43.7.').length,2);
  assert.ok(!das.includes('### 43.11.'));
  assert.ok(!run(root,'43.1').includes('### 43.10.'));
  assert.ok(run(root,'43.12').includes('## 2.'));
  assert.ok(run(root,'43.3').includes('## 38.'));
  for(const section of ['32','33','34']) assert.ok(run(root,'28').includes('## '+section+'.'));
  for(const section of ['43.8','43.12']) assert.ok(run(root,'43.11').includes('### '+section+'.'));
  assert.throws(()=>run(root,'9999'),/ID ausente/);
});
test('orientação seletiva sem injetar o texto integral e fallback compatível',()=>{
  const context=operationalContext(source,root);
  assert.ok(context.includes('UNIVERSAIS.md') && context.includes('REGRAS.md'));
  assert.ok(context.length<source.content.length/10);
  assert.equal(operationalContext({...source,path:resolve(root,'AGENTS.md')},root),source.content);
  assert.equal(operationalContext({...source,path:resolve(root,'inexistente')},root),source.content);
  assert.equal(operationalContext({content:'legado'},root),'legado');
  assert.equal(operationalContext(source,resolve(root,'ausente')),source.content);
});
test('instrução local e remota usam o mesmo seletor',()=>{
  const code=readFileSync(resolve(root,'scripts/governance/orchestrate.mjs'),'utf8');
  for(const dir of ['root','governanceRoot']) assert.ok(code.includes('$'+'{operationalContext(operational,'+dir+')}'));
  assert.ok(!code.includes('$'+'{operational.content}'));
});
test('rejeita link quebrado, ausência de mapa e divergência de hash',t=>{
  const scratch=mkdtempSync(resolve(tmpdir(),'altan-leitura-'));
  const clone=resolve(scratch,"nested","repo");
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  for(const path of ['docs/memoria','docs/coordination/README.md','docs/governance/operational-reference.json','docs/governance/POLICY.md','docs/governance/ARQUITETURA.md','docs/design-review.md','REGRAS_OPERACIONAIS.md'])
    cpSync(resolve(root,path),resolve(clone,path),{recursive:true});
  run(clone,'--validar');
  writeFileSync(resolve(scratch,'AGENTS.md'),'altan-regras-operacionais/REGRAS_OPERACIONAIS.md');
  const auth=resolve(scratch,'altan-regras-operacionais/REGRAS_OPERACIONAIS.md');
  cpSync(resolve(clone,'REGRAS_OPERACIONAIS.md'),auth);
  writeFileSync(auth,'divergente');
  assert.throws(()=>run(clone,'43.8'),/divergente/);
  cpSync(resolve(clone,'REGRAS_OPERACIONAIS.md'),auth);
  const map=resolve(clone,'docs/memoria/modulos/guias/REGRAS.md');
  writeFileSync(map,'[inválido](inexistente.md)');
  assert.throws(()=>run(clone,'--validar'),/inexistente/);
  writeFileSync(map,'sem IDs');
  assert.throws(()=>run(clone,'--validar'),/Sem mapa/);
  writeFileSync(resolve(clone,'REGRAS_OPERACIONAIS.md'),'divergente');
  assert.throws(()=>run(clone,'43.8'),/divergente/);
});

// Leitura local e somente leitura. O conteúdo integral não vai para a saída por padrão.
import {readFileSync, readdirSync, existsSync, statSync} from 'node:fs';
import {dirname, resolve, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(dir, '../..');
const read = p => readFileSync(p, 'utf8');
const source = resolve(root,'REGRAS_OPERACIONAIS.md');
const rules = read(source);
const hash = createHash('sha256').update(rules).digest('hex');
const manifest = resolve(root,'docs/governance/operational-reference.json');
if (existsSync(manifest)) {
  const ref = JSON.parse(read(manifest));
  const canonical = resolve(root,ref.canonical);
  if (hash !== ref.snapshotSha256 || (existsSync(canonical) && read(canonical) !== rules))
    throw Error('Referência divergente. Reconcilie a fonte antes de selecionar.');
}
// Worktrees can be nested below the workspace instead of next to its authority.
for (let parent=dirname(root);parent!==dirname(parent);parent=dirname(parent)) {
  const instructions=resolve(parent,'AGENTS.md');
  if (!existsSync(instructions) || !read(instructions).includes('altan-regras-operacionais/REGRAS_OPERACIONAIS.md')) continue;
  const canonical=resolve(parent,'altan-regras-operacionais/REGRAS_OPERACIONAIS.md');
  if (!existsSync(canonical) || read(canonical)!==rules) throw Error('Fonte canônica do workspace ausente ou divergente.');
  break;
}
const sections = new Map();
const starts = [...rules.matchAll(/^#{2,3} (\d+(?:\.\d+)?)\.?[ \t]+(.+)$/gm)];
for (const [i,m] of starts.entries()) {
  if (sections.has(m[1])) throw Error('ID duplicado: '+m[1]);
  sections.set(m[1],rules.slice(m.index,starts[i+1]?.index).trim());
}
const dependencies = {
  '18.6':['21'], '27':['32','33','34'], '28':['32','33','34'], '36':['38'], '37':['38'], '43.3':['36','37'], '43.5':['43.4','43.6'],
  '43.8':['43.7','44.1','43.5'], // complemento sobre mandato está dentro de 44.1
  '43.11':['42','43.10','43.8','43.12'], '43.12':['43.11','2'], '44.2':['44']
};
function select(ids) {
  const seen = new Set();
  function add(id) {
    if (!sections.has(id)) throw Error('ID ausente: '+id+'. Consulte --lista e confira a fonte integral.');
    if (seen.has(id)) return;
    seen.add(id);
    for (const dep of dependencies[id] || []) add(dep);
  }
  ids.forEach(add);
  return [...seen].map(id=>sections.get(id)).join('\n\n');
}
function validate() {
  for (let i=1;i<=44;i++) select([String(i)]);
  select(Object.keys(dependencies));
  let links=0, docs=0;
  const visited=new Set();
  function visit(file) {
    if (visited.has(file)) return;
    visited.add(file);
    const s=read(file);
    docs++;
    if (!s.trim() || s.includes('\uFFFD')) throw Error('Documento inválido: '+file);
    for (const [,href] of s.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^(https?:|#)/.test(href)) continue;
      const to=resolve(dirname(file),href.split('#')[0]);
      if (!to.startsWith(root+sep) || !existsSync(to) || !statSync(to).isFile()) throw Error(file+' → '+href);
      links++;
      if (to.startsWith(dir+sep) && to.endsWith('.md')) visit(to);
    }
    if (file.endsWith(sep+'REGRAS.md')) {
      const cmds=[...s.matchAll(/\x60node docs\/memoria\/consultar\.mjs ([^\x60]+)\x60/g)].filter(m=>m[1]!=='--lista');
      if (!cmds.length) throw Error('Sem mapa de regras: '+file);
      for (const cmd of cmds) select(cmd[1].trim().split(/\s+/));
    }
  }
  visit(resolve(dir,'README.md'));
  for (const module of readdirSync(resolve(dir,'modulos'),{withFileTypes:true}).filter(d=>d.isDirectory()))
    for (const name of ['README','CONTEXTO','REGRAS','DECISOES','STATUS','TESTES']) {
      const file=resolve(dir,'modulos',module.name,name+'.md');
      if(!visited.has(file)) throw Error('Ausente ou sem acesso pelo índice: '+relative(root,file));
    }
  for(const path of readdirSync(dir,{recursive:true})) if(path.endsWith('.md')&&!visited.has(resolve(dir,path))) throw Error('Sem link: '+path);
  console.log({docs,links,secoes:sections.size,sha256:hash});
}
const args=process.argv.slice(2);
if (!args.length) console.log('Use IDs exatos (ex.: 43.8 43.10), --lista ou --validar. Subitens são independentes. Confira também referências cruzadas.');
else if (args.length===1 && args[0]==='--lista') console.log([...sections.values()].map(t=>t.split('\n')[0]).join('\n'));
else if (args.length===1 && args[0]==='--validar') validate();
else console.log(select(args));

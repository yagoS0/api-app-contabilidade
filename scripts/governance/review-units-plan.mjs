import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {validateCatalog,digest} from './review-units.mjs';
export const domains335='accounting api commercial communication data documentation fiscal governance guides operations portal web'.split(' ');
export const specialties335=['domain','backend','data','ui','ux','system'];
const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024}).trim();
// Planning is deliberately side-effect free except for the explicitly selected output.
export function plan335(root,base,indexText,evidenceDirectory) {
 const candidate=git(root,'rev-parse','HEAD');
 const paths=git(root,'diff','--name-only','--no-renames',base,candidate).split(/\r?\n/).filter(Boolean);
 const rows=indexText.trim().split(/\r?\n/).slice(1).map(line=>line.split('\t'));
 const indexed=new Map(rows.map(row=>[row[0],row]));
 assert.ok(paths.every(path=>indexed.has(path)),'cumulative diff has unclassified paths');
 const contracts=[];
 for(const domain of domains335) {
  const selected=paths.filter(path=>{const row=indexed.get(path);return [...row[1].split(','),...row[2].split(','),...(row[10]||'').split(',')].includes(domain);});
  assert.ok(selected.length,'domain has no classified evidence');
  for(const specialty of specialties335) contracts.push({id:specialty+':'+domain,domain,specialty,
   scope:`${specialty}: contratos cumulativos de ${domain}`,
   acceptance:'Examinar código base/candidato, consumidores diretos/indiretos, isolamento, concorrência, persistência, documentos e provas; ausência exige inconclusão; defeito material exige rejeição.',
   files:selected,consumers:selected,evidence:[resolve(evidenceDirectory,domain+'.md')],dependencies:[]});
 }
 const units=[];
 for(const specialty of specialties335) {
  // Three domain contracts per execution: 24 bounded units, preserving all 72 pairs.
  for(let offset=0;offset<domains335.length;offset+=3) {
   const group=domains335.slice(offset,offset+3);
   units.push({id:specialty+'-'+(offset/3+1),specialty,scope:`${specialty}: ${group.join(', ')}`,
    contracts:group.map(domain=>specialty+':'+domain),dependsOn:specialty==='system'?units.filter(u=>u.specialty!=='system').map(u=>u.id):[]});
  }
 }
 return validateCatalog({version:2,base,candidate,policy:'governance-units-v2',risk:'R4',contracts,units,
  requiredCoverage:specialties335.flatMap(specialty=>domains335.map(domain=>({specialty,domain}))),
  cumulativePaths:paths,indexDigest:createHash('sha256').update(indexText).digest('hex'),
  limitation:'Consumer expansion must be independently validated before catalog adoption; this generated draft is not an approval.'});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const [command,root,base,index,directory,output]=process.argv.slice(2);
 assert.equal(command,'plan');assert.ok(output);
 const catalog=plan335(root,base,readFileSync(index,'utf8').replace(/^\uFEFF/,''),directory);
 writeFileSync(output,JSON.stringify(catalog,null,2),{flag:'wx'});
 console.log(JSON.stringify({state:'planning',catalog:digest(catalog),units:catalog.units.length,obligations:catalog.contracts.length,output}));
}


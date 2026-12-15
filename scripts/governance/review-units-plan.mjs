import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {validateCatalog,digest} from './review-units.mjs';
export const domains335='accounting api commercial communication data documentation fiscal governance guides operations portal web'.split(' ');
const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const families=[
 ['policy',/^(REGRAS|docs\/)/],['migration',/prisma\/migrations/],['ui',/^apps\/web\//],
 ['http',/\/routes\//],['operations',/operacoes|Operations|BatchWorker/],
 ['das-custody',/custodia|Custodia|\/das[A-Z]|CaptureSerproGuidesService|SerproPgdasDeclaracaoService/],['document-access',/GuideStorage|GuideLock|Document|documento|Download/],
 ['group',/grupo|Grupo|revisaoLocal|RevisaoLocal/],['fs12',/fs12|Fs12|Folha|folha|Fator/],
 ['classification',/atividade|Atividade|tratamento|Tratamento|mercado|Mercado|tribut|Tribut/],
 ['dispatch',/Fechamento|despacho|Despacho|SerproCall|reserva|Reserva/],
 ['history',/Historico|historico|concili|Concili|recuper|Recuper/],
 ['calculation',/calculo|Calculo|Rbt12|rbt12|Simulacao/],
 ['serpro',/serpro|Serpro/],['integration',/.*/]];
export function plan335(root,base,indexText,evidenceDirectory,consumerText) {
 const candidate=git(root,'rev-parse','HEAD');
 const paths=git(root,'diff','--name-only','--no-renames',base,candidate).split(/\r?\n/).filter(Boolean);
 const ranges=new Map();let current;
 for(const line of git(root,'diff','--unified=8',base,candidate).split(/\r?\n/)){if(line.startsWith('+++ b/'))current=line.slice(6);const h=line.match(/^@@ .* \+(\d+)(?:,(\d+))? @@/);if(h&&current){const list=ranges.get(current)||[];list.push({start:Number(h[1]),count:Number(h[2]||1)});ranges.set(current,list);}}
 const index=new Map(indexText.trim().split(/\r?\n/).slice(1).map(line=>{const r=line.split('\t');return[r[0],r];}));
 const consumers=new Map();
 for(const line of consumerText.split(/\r?\n/).slice(1)){const r=line.split('\t');if(!r[0])continue;const set=consumers.get(r[0])||new Set();for(const p of (r[1]||'').split(' | ').filter(Boolean))set.add(p);consumers.set(r[0],set);}
 const indexedContracts=paths.map((path,i)=>{
  let row=index.get(path);
  if(!row && path.endsWith('/custodiaRetryIndependent.test.js'))row=[path,'api,fiscal','accounting,api,fiscal,guides'];
  assert.ok(row,'unclassified cumulative path: '+path);
  const domains=[...new Set([...row[1].split(','),...row[2].split(','),...(row[10]||'').split(',')].filter(d=>domains335.includes(d)))];
  assert.ok(domains.length);
  const content=git(root,'show',candidate+':'+path);
  const symbols=[...content.matchAll(/(?:export\s+)?(?:async\s+)?function\s+(\w+)|export\s+(?:const|class)\s+(\w+)/g)].map(m=>m[1]||m[2]);
  return{id:'contract-'+String(i+1).padStart(3,'0'),domain:domains[0],domains,
   scope:path+(symbols.length?' :: '+[...new Set(symbols)].join(', '):' :: contrato do arquivo'),
   acceptance:'Conferir delta cumulativo e cada interface/símbolo identificado, sem omitir consumidores HTTP/UI/indiretos, dados, concorrência, autorização, documentos e evidência de testes. Ausência de associação não comprova ausência de impacto.',
   files:[path],consumers:[...(consumers.get(path)||[]),path],
   evidence:[resolve(evidenceDirectory,'indice.tsv'),resolve(evidenceDirectory,domains[0]+'.md')],dependencies:[],
   sourceLines:(ranges.get(path)||[]).reduce((n,r)=>n+r.count,0),ranges:ranges.get(path)||[],family:families.find(([,pattern])=>pattern.test(path))[0]};
 });
 const meanings={policy:['Decisões de negócio vigentes e compatibilidade do registro de governança'],migration:['Organização e mandato','RLS/ACL e contexto transacional','Imutabilidade e isolamento da custódia'],ui:['Movimento local e estados de apuração','RBT12/FS12 e confirmação expressa','Documentos e histórico sem falso disponível'],http:['Autenticação/escopo de leitura','Validação e despacho de comandos','Resposta e consumidores HTTP'],operations:['Mesma operação individual/lote','Pendências e projeções após gravação','Isolamento de falha entre empresas'],
 'das-custody':['Capturar DAS e contabilizar uma vez','Registrar custódia sem repetir captura','Recuperar falha preservando identidade/versão'],
 'document-access':['Disponibilidade por bytes/identidade','Download autorizado e limites','Versões e recuperação local antes de consulta'],
 group:['Gravar revisão local independente','Compor pessoa jurídica com todas revisões','Revalidar versão antes de reserva/despacho'],
 fs12:['Fontes e confirmação explícita FS12','Vínculo imutável FS12/cálculo','Revalidação da folha antes do despacho'],classification:['Segregar receitas por atividade/mercado','Tratamento tributário e Fator R','Preservar classificações e dados insuficientes'],dispatch:['Reserva idempotente e autorização','Resultado confirmado/incerto e custódia','Retificação sem repetição fiscal'],history:['Consulta histórica sem fabricar transmissão','Conciliação por prova admissível','Recuperação sem sobrescrever versões'],calculation:['RBT12 e início de atividade','Memória/versão dos insumos','Cálculo não confirma nem transmite'],serpro:['Contratos de transporte e seleção','Isolamento da resposta por empresa/PA','Timeout e ausência sem repetição'],integration:['Composição e configuração de teste','Contratos compartilhados e compatibilidade']};
 const contracts=families.map(([family])=>{
 const members=indexedContracts.filter(c=>c.family===family);if(!members.length)return null;
 const domains=[...new Set(members.flatMap(c=>c.domains))];
 return {id:family,domain:domains[0],domains,family,scope:meanings[family].join('; '),subcontracts:meanings[family],
 acceptance:members[0].acceptance,files:members.flatMap(c=>c.files),consumers:[...new Set(members.flatMap(c=>c.consumers))],evidence:[...new Set(members.flatMap(c=>c.evidence))],dependencies:[],interfaces:members.map(c=>({file:c.files[0],scope:c.scope,ranges:c.ranges})),sourceLines:members.reduce((n,c)=>n+c.sourceLines,0)};
 }).filter(Boolean);
 const das=contracts.find(c=>c.id==='das-custody');
 if(das){const i=contracts.indexOf(das);contracts.splice(i,1,{...das,id:'das-capture-accounting',family:'das-capture-accounting',scope:'Captura e contabilização idempotentes do DAS',subcontracts:['Captura autorizada e reserva','Persistência/idempotência contábil e isolamento','Não repetir após efeito externo ou contábil incerto'],acceptance:das.acceptance+' Teste custodiaRetryIndependent usa ledger stub; não comprova integração financeira PostgreSQL. Examinar provas de persistência e concorrência existentes.'},{...das,id:'das-custody-recovery',family:'das-custody-recovery',scope:'Custódia e recuperação segura do DAS contabilizado',subcontracts:['Identidade, versão e integridade do PDF','Registro em custódia e autorização','Recuperação local e recusa de recaptura indevida']});}
 const byPath=new Map(contracts.flatMap(c=>c.files.map(p=>[p,c.id])));
 for(const c of contracts)c.dependencies=[...new Set(c.consumers.filter(p=>byPath.has(p)&&byPath.get(p)!==c.id).map(p=>byPath.get(p)))];
 const units=[];
 const add=(id,specialty,selected,dependsOn=[])=>{if(selected.length)units.push({id,specialty,scope:id,contracts:selected.map(c=>c.id),dependsOn,sourceLines:selected.reduce((n,c)=>n+c.sourceLines,0)});};
 const compact=['policy','classification','document-access'];
 add('domain-compatibility','domain',contracts.filter(c=>compact.includes(c.family)));
 add('domain-history-calculation','domain',contracts.filter(c=>['history','calculation'].includes(c.family)));
 for(const family of [...new Set(contracts.map(c=>c.family))])if(![...compact,'history','calculation'].includes(family))add('domain-'+family,'domain',contracts.filter(c=>c.family===family));
 const backendGroups=[['fiscal-compatibility',['fs12','classification','calculation','policy','migration','ui','history','integration']],['effects',['dispatch','das-capture-accounting','das-custody-recovery','document-access','serpro']],['integration',['http','operations','group']]];
 for(const [name,group] of backendGroups)add('backend-'+name,'backend',contracts.filter(c=>group.includes(c.family)));
 for(const specialty of ['data','system'])for(const [name,group]of [['facts',['migration','das-capture-accounting','das-custody-recovery','document-access','group','dispatch','serpro','history']],['consumers',['policy','ui','http','operations','fs12','classification','calculation','integration']]])
  add(specialty+'-'+name,specialty,contracts.filter(c=>group.includes(c.family)),specialty==='system'?units.filter(u=>u.specialty!=='system').map(u=>u.id):[]);
 for(const specialty of ['ui','ux']){add(specialty+'-input',specialty,contracts.filter(c=>['ui','group','fs12','calculation','classification'].includes(c.family)));add(specialty+'-outcomes',specialty,contracts.filter(c=>!['ui','group','fs12','calculation','classification'].includes(c.family)));}
 for(const u of units){
 const relevant=contracts.filter(c=>u.contracts.includes(c.id));
 const all=[...new Set(relevant.flatMap(c=>c.files))];
 const noTests=p=>!/(?:__tests__|\.test\.|test-support)/.test(p);
 const match=u.specialty==='domain'?(()=>true):u.specialty==='ui'||u.specialty==='ux'?(p=>p.startsWith('apps/web/')||/routes|public/.test(p)):u.specialty==='data'?(p=>/prisma|composition|grupo|Grupo|custodia|Custodia|persistencia|Persistencia|routes/.test(p)):u.specialty==='system'?(p=>/composition|public|routes|Operations|Fechamento|REGRAS/.test(p)):(p=>p.startsWith('apps/api/')&&!p.includes('prisma/migrations'));
 u.focusSources=all.filter(p=>match(p)&&(u.specialty==='domain'||noTests(p)));
 u.reviewMode=u.specialty==='domain'?'full-contract':'transversal-boundary';
 if(u.specialty!=='domain'&&u.specialty!=='system')u.dependsOn=units.filter(v=>v.specialty==='domain').map(v=>v.id);
 u.acceptance=u.specialty==='domain'?'Examinar comportamento completo pertinente aos recortes, subcontratos e consumidores. Recortes não limitam investigação necessária.':'Confrontar pareceres de domínio autenticados com fronteiras e consumidores desta especialidade. Demonstrar cada obrigação ou não impacto com referência concreta; não repetir implementação interna já validada nem presumir sua aprovação.';
 u.sourceLines=relevant.flatMap(c=>c.interfaces).filter(i=>u.focusSources.includes(i.file)).reduce((n,i)=>n+i.ranges.reduce((sum,r)=>sum+r.count,0),0);
 }
 // System reviews depend on all other specialists, regardless of construction order.
 for(const u of units.filter(u=>u.specialty==='system'))u.dependsOn=units.filter(v=>v.specialty!=='system').map(v=>v.id);
 return validateCatalog({version:2,base,candidate,policy:'governance-units-v2',risk:'R4',contracts,units,
 pilots:[{id:'das-custody',contracts:['das-capture-accounting','das-custody-recovery'],units:['domain-das-capture-accounting','domain-das-custody-recovery'],acceptance:'Comprovar captura, contabilização, custódia, recuperação, identidade/versão/isolamento e consumidores por revisões independentes reais. Não declara todo guides aprovado.'}],
 requiredCoverage:['domain','backend','data','ui','ux','system'].flatMap(specialty=>domains335.map(domain=>({specialty,domain}))),cumulativePaths:paths,
 limitation:'Draft consumer index includes indirect references, but dynamic/SQL edges and reading capacity require independent validation. UI/UX must inspect all effective consumers, not claim no impact by file type.'});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [command,root,base,index,directory,output,consumerIndex]=process.argv.slice(2);assert.equal(command,'plan');
 const catalog=plan335(root,base,readFileSync(index,'utf8').replace(/^\uFEFF/,''),directory,readFileSync(consumerIndex,'utf8'));
 writeFileSync(output,JSON.stringify(catalog,null,2),{flag:'wx'});console.log(JSON.stringify({state:'planning',catalog:digest(catalog),units:catalog.units.length,contracts:catalog.contracts.length,obligations:catalog.requiredCoverage.length}));
}

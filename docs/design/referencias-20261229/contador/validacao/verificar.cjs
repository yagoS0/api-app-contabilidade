const {chromium}=require('playwright');
const fs=require('fs');
const path=require('path');
const {pathToFileURL}=require('url');
(async()=>{
 const root=path.resolve(__dirname,'..'), base=pathToFileURL(path.join(root,'prototipo/index.html')).href;
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 const checks=[], errors=[];
 const assert=(ok,msg)=>{checks.push({ok:!!ok,msg});if(!ok)throw Error(msg)};
 const screens=['operacoes','visao-geral','a-lancar','emissor-retencoes','apuracao'];
 for(const size of [{name:'desktop',width:1440,height:900},{name:'mobile',width:390,height:844}]){
  fs.mkdirSync(path.join(root,'validacao','capturas-acervo',size.name),{recursive:true});
  const page=await browser.newPage({viewport:{width:size.width,height:size.height},deviceScaleFactor:1});
  page.on('pageerror',e=>errors.push(e.message));
  for(const k of screens){
   await page.goto(base+'#'+k);await page.waitForFunction(()=>document.querySelector('#screen').complete&&document.querySelector('#screen').naturalWidth>0);
   assert(await page.locator('nav a[aria-current="page"]').count()===1,size.name+' '+k+' navegação');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),size.name+' '+k+' sem rolagem horizontal no acervo');
   await page.screenshot({path:path.join(root,'validacao','capturas-acervo',size.name,k+'.png'),fullPage:true});
   const versions=await page.locator('#versions option').evaluateAll(o=>o.map(x=>x.value));
   for(const value of versions){
    await page.selectOption('#versions',value);await page.waitForFunction(()=>document.querySelector('#screen').complete&&document.querySelector('#screen').naturalWidth>0);
    assert(await page.locator('#screen').getAttribute('src')==='../'+value,size.name+' '+value+' selecionável');
   }
   await page.selectOption('#versions',versions[0]);await page.waitForFunction(()=>document.querySelector('#screen').complete&&document.querySelector('#screen').naturalWidth>0);
   if(k==='operacoes'){
    await page.selectOption('#versions','assets/originais/operacoes-tabela-base.webp');
    await page.waitForFunction(()=>document.querySelector('#screen').complete&&document.querySelector('#screen').naturalWidth>0);
    await page.screenshot({path:path.join(root,'validacao','capturas-acervo',size.name,'operacoes-tabela.png'),fullPage:true});
    await page.selectOption('#versions',versions[0]);
   }
   await page.locator('#toggle').click();
   await page.locator('.spot').first().click();
   assert(await page.locator('dialog').evaluate(d=>d.open),size.name+' '+k+' hotspot abre referência');
   await page.keyboard.press('Escape'); assert(!(await page.locator('dialog').evaluate(d=>d.open)),size.name+' '+k+' Escape fecha');
   await page.locator('#toggle').click();
   await page.locator('#journey button').first().click();
   assert(await page.locator('dialog').evaluate(d=>d.open),size.name+' '+k+' jornada abre referência');
   await page.locator('#close').click();
  }
  await page.close();
 }
 await browser.close();
 assert(errors.length===0,'sem erros JavaScript');
 fs.writeFileSync(path.join(root,'validacao','resultado.json'),JSON.stringify({checks,errors,scope:'Navegação do acervo; não é teste da UI original.'},null,2));
 console.log(checks.length+' verificações aprovadas');
})().catch(e=>{console.error(e);process.exit(1)});

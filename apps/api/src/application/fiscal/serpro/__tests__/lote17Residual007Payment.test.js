
import fs from 'node:fs';import path from 'node:path';
function production(deps){const s=fs.readFileSync(path.join(__dirname,'../SerproPgdasDeclaracaoService.js'),'utf8'),start=s.indexOf('async function ensureDasGuideRecord('),end=s.indexOf('\nfunction parseSerproDados',start);return new Function(...Object.keys(deps),s.slice(start,end)+';return ensureDasGuideRecord;')(...Object.values(deps));}
test.each(['D2','D1',null])('007 payment index D1 cannot identify latest document %s by declaration alone',async document=>{
 const guide={id:'g',portalClientId:'p',competencia:'2026-10',cnpj:'11222333000181',tipo:'SIMPLES',source:'SERPRO',status:'PROCESSED',pdfBytes:Buffer.from('%PDF-test'),hash:'hash',updatedAt:new Date(),extracted:{numeroDocumento:document,custodiaDas:{numeroDeclaracao:'123'}}};
 const paid=jest.fn(),open=jest.fn(),capture=jest.fn();
 const fn=production({onlyDigits:v=>String(v).replace(/\D/g,''),prisma:{portalClient:{findUnique:async()=>({id:'p',cnpj:guide.cnpj})},companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:'123',pgdasDeclaracaoFileId:'file'})},serproChamada:{findFirst:async()=>null},guide:{findFirst:async()=>guide,findUnique:async()=>guide}},selecionarDasDisponivel:async()=>({guide:null,disponibilidade:{das:false}}),consultarDisponibilidadePgdas:async()=>({das:false}),registrarCustodiaDasPgdas:async()=>{},custodiaDasConfere:()=>true,contextoSerproAtual:()=>({userId:'u'}),capturePgdasGuideForCompany:capture,markGuidePaidBySerpro:paid,markGuideOpenBySerpro:open,getGuideNumeroDocumento:g=>String(g.extracted?.numeroDocumento||'').trim()||null});
 await fn({arquivoEsperado:'file',cnpjOriginal:guide.cnpj,portalClientId:'p',competencia:guide.competencia,numeroDeclaracao:'123',dasIndex:{numeroDeclaracao:'123',numeroDocumento:'D1',dasPago:true}});
 if(document==='D1')expect(paid).toHaveBeenCalledWith(expect.objectContaining({esperado:expect.objectContaining({numeroDocumento:'D1'})}));else expect(paid).not.toHaveBeenCalled();
 expect(open).not.toHaveBeenCalled();expect(capture).not.toHaveBeenCalled();
});

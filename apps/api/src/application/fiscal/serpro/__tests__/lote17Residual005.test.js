jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../application/guides/GuideStorageService.js', () => ({ GuideStorageService: { create: jest.fn() } }));
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { documentosPgdas, exigirCustodiaDas } from '../../../../modules/fiscal/domain/disponibilidadeDocumentosPgdas.js';
import { exigirCustodiaDasVigente } from '../../../../composition/custodiaSn.js';
import * as historico from '../../../../composition/custodiaSn.js';
import { getGuidePdfBuffer } from '../../../../modules/guides/infrastructure/documentos/leituraPdfGuia.js';
import { contabilizarDasCapturado } from '../../../../modules/accounting/application/contabilizarDasCapturado.js';
import { resolveAmount } from '../../../accounting/AccountingEntryGeneratorService.js';
const bytes=Buffer.from('%PDF-1.4 synthetic');
function guia(){const g={id:'g',portalClientId:'p',competencia:'2026-10',tipo:'SIMPLES',source:'SERPRO',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex')};g.extracted={custodiaDas:{numeroDeclaracao:'A',portalClientId:g.portalClientId,competencia:g.competencia,hash:g.hash}};return g;}
afterEach(()=>jest.restoreAllMocks());
test.each([undefined,null,{}, {pgdasNumeroDeclaracao:undefined},{pgdasNumeroDeclaracao:null},{pgdasNumeroDeclaracao:''}])('005 absent current declaration rejects availability and dispatch %j',async circular=>{
 const g=guia(); expect(()=>exigirCustodiaDas(g)).not.toThrow();
 expect(documentosPgdas(circular,g,{}).das).toBe(false);
 await expect(exigirCustodiaDasVigente(g,{guide:{findUnique:async()=>g},companyMonthlyCircular:{findUnique:async()=>circular}})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
});
test.each([null,false,'invalid',{}])('005 present invalid custody never takes historical fallback %j',async marker=>{
 const g=guia();g.extracted.custodiaDas=marker;
 const fallback=jest.spyOn(historico,'autorizarDownloadDasHistorico').mockResolvedValue();
 await expect(getGuidePdfBuffer(g,{autorId:'actor'})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
 expect(fallback).not.toHaveBeenCalled();
});
test('005 truly absent marker keeps authorized historical download',async()=>{
 const g=guia();g.extracted={};const fallback=jest.spyOn(historico,'autorizarDownloadDasHistorico').mockResolvedValue();
 expect(await getGuidePdfBuffer(g,{autorId:'actor'})).toEqual(bytes);expect(fallback).toHaveBeenCalledWith(g,'actor');
});
test('005 incomplete B preserves historical financial state and reports pending',async()=>{
 const circular={id:'c',pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:null,dasTotal:100,acrescimos:{DAS:{principal:90}}};
 const deps={lerCircularDasCapturado:jest.fn(async()=>circular),gravarCircularDasCapturado:jest.fn(async()=>circular),lerComposicaoDas:jest.fn(async()=>null),gravarAcrescimosDasCapturado:jest.fn(),gerarLancamentosDasCapturado:jest.fn(async()=>({ok:true}))};
 const r=await contabilizarDasCapturado({portalClient:{id:'p'},normalizedCompetencia:'2026-10',mapped:{pgdasNumeroDeclaracao:'B',pdfBuffer:bytes,parsed:{valor:115}},somenteDocumentos:false},deps);
 expect(r.accounting).toMatchObject({ok:false,reason:'declaracao_incompleta'});
 expect(deps.gravarCircularDasCapturado).not.toHaveBeenCalled();expect(deps.gravarAcrescimosDasCapturado).not.toHaveBeenCalled();expect(deps.gerarLancamentosDasCapturado).not.toHaveBeenCalled();
 expect(circular.dasTotal).toBe(100);expect(resolveAmount(circular,'das_total')).toBeNull();
});
// Execute the private production function with explicit boundary doubles, not a rewritten implementation.
function ensure(deps){const src=fs.readFileSync(path.join(__dirname,'../SerproPgdasDeclaracaoService.js'),'utf8');const start=src.indexOf('async function ensureDasGuideRecord(');const end=src.indexOf('\nfunction parseSerproDados',start);return new Function(...Object.keys(deps),src.slice(start,end)+';return ensureDasGuideRecord;')(...Object.values(deps));}
test('005 declaration A is propagated and replacement B cannot receive its payment index',async()=>{
 let current='A';const g=guia();g.extracted.custodiaDas.numeroDeclaracao='B';
 const paid=jest.fn(),open=jest.fn();const capture=jest.fn(async options=>{current='B';if(options.validacaoDocumental)await options.validacaoDocumental.autorizar();return {guide:{guideId:'g'}};});
 const fn=ensure({onlyDigits:v=>String(v||'').replace(/\D+/g,''),selecionarDasDisponivel:async()=>({guide:null,disponibilidade:{das:false}}),consultarDisponibilidadePgdas:async()=>({das:false}),prisma:{serproChamada:{findFirst:async()=>null},companyMonthlyCircular:{findUnique:async()=>({pgdasNumeroDeclaracao:current,pgdasDeclaracaoFileId:'file'})},portalClient:{findUnique:async()=>({cnpj:'11222333000181'})},guide:{findFirst:async()=>null,findUnique:async()=>g}},capturePgdasGuideForCompany:capture,markGuidePaidBySerpro:paid,markGuideOpenBySerpro:open,SERPRO_PGDASD_SERVICE_NORMAL:'GERARDAS12',custodiaDasConfere:()=>false});
 await expect(fn({cnpjOriginal:'11222333000181',arquivoEsperado:'file',portalClientId:'p',competencia:'2026-10',numeroDeclaracao:'A',dasIndex:{dasPago:true}})).rejects.toMatchObject({code:'SN_DAS_CUSTODIA_PENDENTE'});
 expect(capture).toHaveBeenCalledWith(expect.objectContaining({validacaoDocumental:expect.objectContaining({numeroDeclaracao:'A',autorizar:expect.any(Function)})}));expect(paid).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
});

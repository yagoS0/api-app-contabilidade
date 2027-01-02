import { revisaoConferenciaDas } from '../../../../modules/fiscal/publicPgdas.js';
function conferirManualFixture(guia, numeroDeclaracao = '123') {
 guia.extracted = {...(guia.extracted || {}), conferenciaManualDas:{autorId:'contador-sintetico',
 conferidaEm:'2026-12-16T00:00:00.001Z',numeroDeclaracao,revisao:revisaoConferenciaDas(guia)}};
 return guia;
}

import PDFDocument from 'pdfkit';
import {createHash} from 'node:crypto';
let mockState;
const mockCapture=jest.fn(),mockSync=jest.fn(),mockIndice=jest.fn();
jest.mock('../../../../infrastructure/db/prisma.js',()=>({prisma:{
 portalClient:{findUnique:async()=>mockState.company},companyMonthlyCircular:{findUnique:async()=>mockState.circular},
 apuracaoSnapshot:{findUnique:async()=>null},guide:{findMany:async()=>mockState.guides},
 entregaObrigacaoArquivo:{findFirst:async()=>null},appSetting:{findMany:async()=>[]},
 companyFirmAccess:{findUnique:async()=>({role:'ACCOUNTANT',status:'ACTIVE',scopes:[]})},
}}));
jest.mock('../../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js',()=>({persistenciaSnAtiva:()=>false,transacaoSn:jest.fn()}));
jest.mock('../../../guides/GuideStorageService.js',()=>({GuideStorageService:{create:()=>({downloadBuffer:async()=>mockState.pdf})}}));
jest.mock('../CaptureSerproGuidesService.js',()=>({capturePgdasGuideForCompany:(...args)=>mockCapture(...args)}));
jest.mock('../SerproPgdasDeclaracaoService.js',()=>({syncPgdasByCompetencia:(...args)=>mockSync(...args)}));
jest.mock('../SerproPgdasdService.js',()=>({SerproPgdasdService:jest.fn(()=>({consultarDeclaracaoIndice:(...args)=>mockIndice(...args)}))}));
jest.mock('../SerproRuntimeSettings.js',()=>({getResolvedSerproCredentials:jest.fn()}));
jest.mock('../SerproProcurationService.js',()=>({SerproProcurationService:jest.fn()}));
import {consultarDocumentosDaApuracao,recuperarDocumentosDaApuracao} from '../../../../composition/fluxoPgdas.js';
async function pdf(numero){return new Promise(resolve=>{const d=new PDFDocument({compress:false}),p=[];d.on('data',b=>p.push(b));d.on('end',()=>resolve(Buffer.concat(p)));d.text('CNPJ: 11222333000181\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: '+numero);d.end();});}
test.each(['historical-first','invalid-first','valid-only'])('007 individual uses validated current PDF: %s',async mode=>{
 jest.clearAllMocks();const current=await pdf('123'),old=await pdf('122');
 const guide=(id,bytes)=>({id,portalClientId:'p',competencia:'2026-10',source:'UPLOAD',tipo:'SIMPLES',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex'),paymentStatus:'UNPAID'});
 const valid=conferirManualFixture(guide('valid',current)),invalid=conferirManualFixture(guide('old',mode==='historical-first'?old:current),'122');if(mode==='invalid-first')invalid.hash='incorrect';
 mockState={pdf:current,company:{id:'p',cnpj:'11222333000181'},guides:mode==='valid-only'?[valid]:[invalid,valid],
 circular:{portalClientId:'p',competencia:'2026-10',pgdasNumeroDeclaracao:'123',dasTotal:100,
 pgdasDeclaracaoFileId:'serpro/pgdas/p/2026-10/PGDAS_DECLARACAO-123.pdf',pgdasReciboFileId:'serpro/pgdas/p/2026-10/PGDAS_RECIBO-123.pdf'}};
 const entrada={portalClientId:'p',competencia:'2026-10',confirmCompetencia:'2026-10'},opcoes={auth:{user:{id:'u',role:'contador',accountType:'FIRM',status:'active'}}};
 const state=await consultarDocumentosDaApuracao(entrada,opcoes);
 expect(state).toMatchObject({completos:true,documentos:{guia:{guideId:'valid',estado:'DISPONIVEL'}},pagamento:{estado:'NAO_CONFIRMADO'}});
 expect(await recuperarDocumentosDaApuracao(entrada,opcoes)).toMatchObject({completos:true});
 expect(mockCapture).not.toHaveBeenCalled();expect(mockSync).not.toHaveBeenCalled();expect(mockIndice).not.toHaveBeenCalled();
});

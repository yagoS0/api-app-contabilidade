import {createHash} from 'node:crypto';
jest.mock('../../infrastructure/db/prisma.js',()=>{const db={guide:{findMany:jest.fn(),count:jest.fn(async()=>1),findUnique:jest.fn()},companyMonthlyCircular:{findMany:jest.fn(),findUnique:jest.fn()},apuracaoSnapshot:{findMany:jest.fn(),findUnique:jest.fn()},portalClient:{findUnique:jest.fn(async()=>({id:'p',cnpj:'11222333000181'}))},appSetting:{findMany:jest.fn(async()=>[])},arquivoWhatsapp:{findMany:jest.fn(async()=>[])},envioGuia:{findMany:jest.fn(async()=>[])}};db.$transaction=ops=>Promise.all(ops);return {prisma:db};});
import {prisma} from '../../infrastructure/db/prisma.js';
import {listGuidesByCompany,toGuideResponse,PUBLICO} from '../../application/guides/GuideService.js';
import {exigirCustodiaDasVigente} from '../custodiaSn.js';
import {revisaoConferenciaDas} from '../../modules/fiscal/publicPgdas.js';
test.each([true,false])('lista e envio distinguem marco fiscal de horário técnico posterior: confirmado=%s',async confirmado=>{
 const pdfBytes=Buffer.from('%PDF-sintetico'),hash=createHash('sha256').update(pdfBytes).digest('hex');
 const guia={id:'g',portalClientId:'p',competencia:'2026-11',tipo:'SIMPLES',source:'UPLOAD',status:'PROCESSED',valor:100,pdfBytes,hash,updatedAt:new Date('2026-12-17')};
 guia.extracted={conferenciaManualDas:{autorId:'u',conferidaEm:'2026-12-17',revisao:revisaoConferenciaDas(guia),numeroDeclaracao:'B'}};
 const circular={portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'C',dasTotal:100,serproLastSyncAt:new Date('2026-12-17'),updatedAt:new Date('2026-12-17')};
 if(confirmado)circular.metadata={declaracaoConfirmadaEm:'2026-12-17T00:00:00.000Z'};
 const snapshot={portalClientId:'p',competencia:'2026-11',estado:'transmitida',numeroDeclaracao:'B',transmitidoEm:new Date('2026-12-16'),updatedAt:new Date('2026-12-16'),simulacaoSerpro:{_portalCalculo:{reaberturaReferencia:'reaberta:r'}}};
 prisma.guide.findMany.mockResolvedValue([guia]);prisma.guide.findUnique.mockResolvedValue(guia);
 prisma.companyMonthlyCircular.findMany.mockImplementation(async({select})=>[Object.fromEntries(Object.keys(select).map(key=>[key,circular[key]]))]);prisma.companyMonthlyCircular.findUnique.mockResolvedValue(circular);
 prisma.apuracaoSnapshot.findMany.mockResolvedValue([snapshot]);prisma.apuracaoSnapshot.findUnique.mockResolvedValue(snapshot);
 const {items}=await listGuidesByCompany({portalClientId:'p',publico:PUBLICO.ESCRITORIO});
 const dto=toGuideResponse(items[0],{publico:PUBLICO.ESCRITORIO});expect(dto.envioDas).toMatchObject(confirmado?{estado:'ATUALIZAR_DAS',motivo:'SN_DAS_DESATUALIZADO'}:{estado:'ENVIAR',motivo:null});expect(dto.hash).toBe(hash);
 if(confirmado)await expect(exigirCustodiaDasVigente(guia,prisma)).rejects.toHaveProperty('code',dto.envioDas.motivo);
 else await expect(exigirCustodiaDasVigente(guia,prisma)).resolves.toBeUndefined();
});

test.each(['B','C'])('índice B antigo superado por circular C: paridade da guia %s',async numero=>{
 const pdfBytes=Buffer.from('%PDF-sintetico'),hash=createHash('sha256').update(pdfBytes).digest('hex');
 const guia={id:'g',portalClientId:'p',competencia:'2026-11',tipo:'SIMPLES',source:'UPLOAD',status:'PROCESSED',valor:100,pdfBytes,hash,updatedAt:new Date('2026-12-17')};
 guia.extracted={conferenciaManualDas:{autorId:'u',conferidaEm:'2026-12-17',revisao:revisaoConferenciaDas(guia),numeroDeclaracao:numero}};
 const circular={portalClientId:'p',competencia:'2026-11',pgdasNumeroDeclaracao:'C',dasTotal:100,serproSyncStatus:'SUCCESS',pgdasDeclaracaoFileId:'decl-C',pgdasReciboFileId:'rec-C',serproLastSyncAt:new Date('2026-12-17'),updatedAt:new Date('2026-12-17')};
 prisma.guide.findMany.mockResolvedValue([guia]);prisma.guide.findUnique.mockResolvedValue(guia);
 prisma.companyMonthlyCircular.findMany.mockImplementation(async({select})=>[Object.fromEntries(Object.keys(select).map(key=>[key,circular[key]]))]);prisma.companyMonthlyCircular.findUnique.mockResolvedValue(circular);
 prisma.apuracaoSnapshot.findMany.mockResolvedValue([]);prisma.apuracaoSnapshot.findUnique.mockResolvedValue(null);
 prisma.appSetting.findMany.mockResolvedValue([{value:{versao:1,portalClientId:'p',competencia:'2026-11',cnpj:'11222333000181',servico:'CONSDECLARACAO13',numeroDeclaracao:'B',atorId:'u',consultadoEm:'2026-12-16T00:00:00Z'}}]);
 const {items}=await listGuidesByCompany({portalClientId:'p',publico:PUBLICO.ESCRITORIO});
 const dto=toGuideResponse(items[0],{publico:PUBLICO.ESCRITORIO});expect(dto.envioDas.estado).toBe(numero==='C'?'ENVIAR':'ATUALIZAR_DAS');
 if(numero==='C')await expect(exigirCustodiaDasVigente(guia,prisma)).resolves.toBeUndefined();else await expect(exigirCustodiaDasVigente(guia,prisma)).rejects.toHaveProperty('code','SN_DAS_DESATUALIZADO');
});

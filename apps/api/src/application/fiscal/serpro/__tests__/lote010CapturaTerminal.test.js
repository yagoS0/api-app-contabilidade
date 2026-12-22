// A autorização é uma fronteira explícita aqui; vínculos reais são provados no PG.
jest.mock('../../../../composition/grupoEstabelecimentosPgdas.js', () => ({ contextoInclusaoDasMensal: jest.fn(async ({ portalClientId }) => ({ portalClientIds: [portalClientId] })) }));
jest.mock('../../../../infrastructure/db/prisma.js',()=>({prisma:{
 portalClient:{findUnique:jest.fn(async()=>({id:'p',cnpj:'11222333000181'}))},
 guide:{findFirst:jest.fn(async({where})=>where.status==='CANCELLED'?{id:'old',status:'CANCELLED'}:null),findUnique:jest.fn(async()=>({id:'old',status:'CANCELLED'}))},
 user:{findUnique:jest.fn(async()=>({id:'u',status:'active',accountType:'FIRM'}))},
 companyFirmAccess:{findUnique:jest.fn(async()=>({status:'ACTIVE',role:'ACCOUNTANT'}))},
 apuracaoSnapshot: { findUnique: jest.fn(async () => null) }, companyMonthlyCircular:{findUnique:jest.fn(async()=>({portalClientId:'p',competencia:'2026-10',pgdasNumeroDeclaracao:'A'}))},serproChamada:{findFirst:jest.fn(async()=>null)}
}}));
jest.mock('../SerproRuntimeSettings.js',()=>({getResolvedSerproCredentials:jest.fn(async()=>{throw Object.assign(Error('fronteira simulada'),{code:'PROVEDOR_SIMULADO'});})}));
jest.mock('../pgdasDocumentos.js',()=>({whereDasSalvo:jest.fn(),selecionarDasDisponivel:jest.fn(async()=>({guide:null,disponibilidade:{das:false}}))}));
import {prisma} from '../../../../infrastructure/db/prisma.js';
import {contextoInclusaoDasMensal} from '../../../../composition/grupoEstabelecimentosPgdas.js';
import {getResolvedSerproCredentials} from '../SerproRuntimeSettings.js';
import {capturePgdasGuideForCompany} from '../CaptureSerproGuidesService.js';
const entrada={portalClientId:'p',competencia:'2026-10',validacaoDocumental:{numeroDeclaracao:'A',autorizar:async()=>{}}};
beforeEach(()=>{jest.clearAllMocks();contextoInclusaoDasMensal.mockImplementation(async({portalClientId})=>({portalClientIds:[portalClientId]}));prisma.companyFirmAccess.findUnique.mockResolvedValue({status:'ACTIVE',role:'ACCOUNTANT'});});
test('43.8 exclusao nao exige ator humano adicional quando a autorizacao atual foi comprovada',async()=>{
 await expect(capturePgdasGuideForCompany(entrada)).rejects.toMatchObject({code:'PROVEDOR_SIMULADO'});
 expect(getResolvedSerproCredentials).toHaveBeenCalledTimes(1);
});
test('010 ID terminal nao admite recuperacao em lugar nem consulta externa',async()=>{
 await expect(capturePgdasGuideForCompany({...entrada,existingGuideId:'old',autorIdRecuperacao:'u'})).rejects.toMatchObject({code:'GUIA_CANCELADA'});
 expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
});
test('010 ator revogado nao autoriza consulta de nova referencia',async()=>{
 prisma.companyFirmAccess.findUnique.mockResolvedValue({status:'REVOKED',role:'ACCOUNTANT'});
 contextoInclusaoDasMensal.mockRejectedValueOnce(Object.assign(Error('acesso revogado'),{code:'DAS_VINCULO_FISCAL_NECESSARIO'}));
 await expect(capturePgdasGuideForCompany({...entrada,autorIdRecuperacao:'u'})).rejects.toMatchObject({code:'DAS_VINCULO_FISCAL_NECESSARIO'});
 expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
});
test('010 recuperacao explicita autenticada pode chegar a fronteira simulada',async()=>{
 await expect(capturePgdasGuideForCompany({...entrada,autorIdRecuperacao:'u'})).rejects.toMatchObject({code:'PROVEDOR_SIMULADO'});
 expect(getResolvedSerproCredentials).toHaveBeenCalledTimes(1);
});
test('010 conta CLIENT com role admin nao autoriza recuperacao fiscal',async()=>{
 prisma.user.findUnique.mockResolvedValueOnce({id:'u',status:'active',accountType:'CLIENT',role:'admin'});
 contextoInclusaoDasMensal.mockRejectedValueOnce(Object.assign(Error('conta sem autorizacao'),{code:'DAS_VINCULO_FISCAL_NECESSARIO'}));
 await expect(capturePgdasGuideForCompany({...entrada,autorIdRecuperacao:'u'})).rejects.toMatchObject({code:'DAS_VINCULO_FISCAL_NECESSARIO'});
 expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
});

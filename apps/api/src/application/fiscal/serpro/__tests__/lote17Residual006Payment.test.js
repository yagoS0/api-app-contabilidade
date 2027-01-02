jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: { guide: { findUnique: jest.fn(), findMany: jest.fn() }, appSetting: { findUnique: jest.fn(), upsert: jest.fn() } } }));
jest.mock("../SerproPagtoWebService.js", () => ({ confirmarPagamento: jest.fn() }));
jest.mock("../SerproPgdasDeclaracaoService.js", () => ({ consultarDasIndexPorCompetencia: jest.fn() }));
jest.mock("../../../guides/GuideStorageService.js", () => ({ GuideStorageService: { create: jest.fn() } }));
jest.mock("../../../guides/GuidePaymentStatusService.js", () => ({ isGuidePaid: g => g.paymentStatus === "PAID", markGuideOpenBySerpro: jest.fn(), markGuidePaidByComprovante: jest.fn(), CHECK_RESULT_NAO_LOCALIZADO: "NAO_LOCALIZADO" }));
jest.mock("../../../guides/AvisoPagamentoService.js", () => ({ avisarPagamentoNaoConfirmado: jest.fn(async () => ({ status: "ENVIADO" })) }));
jest.mock("../../../accounting/InssPagamentoService.js", () => ({ gerarPagamentoInssFromGuide: jest.fn() }));
jest.mock("../../../accounting/parcelamento/ParcelamentoV2Service.js", () => ({ recalcularEstadosParcelasEmAberto: jest.fn(async () => ({})), gerarPagamentoParcelaFromGuide: jest.fn() }));
jest.mock("../CompanyRotinasService.js", () => ({ idsComRotinaAtiva: jest.fn(async () => new Set(["c"])) }));
jest.mock("../SerproParcelaPagamentoService.js", () => ({ confirmarPagamentoParcela: jest.fn(), confirmarPagamentosParcelasEmLote: jest.fn(async () => ({ total: 0, results: [] })) }));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { confirmarPagamento } from "../SerproPagtoWebService.js";
import { consultarDasIndexPorCompetencia } from "../SerproPgdasDeclaracaoService.js";
import { avisarPagamentoNaoConfirmado } from "../../../guides/AvisoPagamentoService.js";
import { confirmarPagamentoGuia, runPaymentConfirmationOnce } from "../SerproPaymentConfirmationService.js";
import { buscarPagamentoDaGuia } from "../buscarPagamentoDaGuia.js";
import { GuideStorageService } from "../../../guides/GuideStorageService.js";
import { markGuidePaidByComprovante } from "../../../guides/GuidePaymentStatusService.js";
import { gerarPagamentoInssFromGuide } from "../../../accounting/InssPagamentoService.js";
import { confirmarPagamentoParcela } from "../SerproParcelaPagamentoService.js";
const scheduledAt = "2026-09-24T11:00:00Z";
beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date("2026-09-24T15:00:00Z"));
  jest.clearAllMocks(); const ledger = new Map();
  prisma.$transaction = async run => run(prisma);
  prisma.appSetting.create = jest.fn(async ({data}) => {if(ledger.has(data.key))throw Object.assign(Error('duplicate'),{code:'P2002'});ledger.set(data.key,data);return data;});
  prisma.appSetting.update = jest.fn(async ({where,data}) => {ledger.set(where.key,{key:where.key,...data});return data;});
  prisma.appSetting.findUnique.mockImplementation(async ({ where }) => ledger.get(where.key));
  prisma.appSetting.upsert.mockImplementation(async ({ create }) => { ledger.set(create.key, create); return create; });
  prisma.guide.findUnique.mockResolvedValue({ id: "g", tipo: "SIMPLES", competencia: "2026-09", vencimento: "2026-09-20", portalClientId: "c", portalClient: { cnpj: "11111111000191" }, paymentStatus: "OPEN" });
  prisma.guide.findMany.mockResolvedValue([{ id: "g", tipo: "SIMPLES", competencia: "2026-09", portalClientId: "c" }]);
  consultarDasIndexPorCompetencia.mockResolvedValue({ dasPago: false });
  avisarPagamentoNaoConfirmado.mockResolvedValue({ status: "ENVIADO" });
});
afterEach(() => jest.useRealTimers());


jest.mock('../../../../composition/documentosPgdas.js',()=>({consultarDisponibilidadePgdas:jest.fn(async()=>({das:true,extrato:true}))}));
import {markGuideOpenBySerpro} from '../../../guides/GuidePaymentStatusService.js';
beforeEach(async()=>{
 const g=await prisma.guide.findUnique();prisma.guide.findUnique.mockResolvedValue({...g,cnpj:'11111111000191',status:'PROCESSED',source:'SERPRO',hash:'hash-B',updatedAt:new Date('2026-09-24T14:00:00Z'),extracted:{numeroDocumento:'12345678901234568',custodiaDas:{numeroDeclaracao:'B'}}});
 prisma.companyMonthlyCircular={findUnique:jest.fn(async()=>({id:'circ',pgdasNumeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B'}))};
});
test.each(['declaration','document','missing'])('006 confirmation cannot apply unrelated index: %s',async mode=>{
 consultarDasIndexPorCompetencia.mockResolvedValue({dasPago:true,numeroDocumento:mode==='document'?'12345678901234567':'12345678901234568',...(mode==='missing'?{}:{numeroDeclaracao:mode==='declaration'?'A':'B'})});
 await confirmarPagamentoGuia({guideId:'g'}).catch(()=>{});
 expect(markGuidePaidByComprovante).not.toHaveBeenCalled();expect(markGuideOpenBySerpro).not.toHaveBeenCalled();
});
test.each([true,false])('006 bound confirmation preserves positive and negative: %s',async dasPago=>{
 consultarDasIndexPorCompetencia.mockResolvedValue({dasPago,numeroDocumento:'12345678901234568',numeroDeclaracao:'B'});
 await confirmarPagamentoGuia({guideId:'g'});
 expect(dasPago?markGuidePaidByComprovante:markGuideOpenBySerpro).toHaveBeenCalledWith(expect.objectContaining({guideId:'g',esperado:expect.objectContaining({numeroDeclaracao:'B',pgdasDeclaracaoFileId:'file-B',hash:'hash-B',numeroDocumento:'12345678901234568'})}));
});

import {consultarDisponibilidadePgdas} from '../../../../composition/documentosPgdas.js';
test('006 zero exemption never substitutes a validated document for payment',async()=>{
 consultarDisponibilidadePgdas.mockImplementation(async(_c,_g,_company,_pa,options)=>({das:!options?.exigirGuia,extrato:true}));
 consultarDasIndexPorCompetencia.mockResolvedValue({dasPago:true,numeroDocumento:'12345678901234568',numeroDeclaracao:'B'});
 await expect(confirmarPagamentoGuia({guideId:'g'})).rejects.toMatchObject({code:'DAS_PAGAMENTO_INDISPONIVEL'});
 expect(markGuidePaidByComprovante).not.toHaveBeenCalled();expect(markGuideOpenBySerpro).not.toHaveBeenCalled();expect(consultarDasIndexPorCompetencia).not.toHaveBeenCalled();
});

test.each(["numeroDas", "numeroDoc", "numeroDocumentoArrecadacao"])("DAS recusa alias divergente %s antes da consulta", async campo => {
  const g = await prisma.guide.findUnique();
  prisma.guide.findUnique.mockResolvedValue({ ...g, extracted: { ...g.extracted, [campo]: "12345678901234567" } });
  consultarDisponibilidadePgdas.mockResolvedValue({ das: true });
  consultarDasIndexPorCompetencia.mockResolvedValue({ dasPago: true, numeroDocumento: g.extracted.numeroDocumento, numeroDeclaracao: "B" });
  await expect(confirmarPagamentoGuia({ guideId: "g" })).rejects.toMatchObject({ code: "DAS_PAGAMENTO_INDISPONIVEL" });
  expect(consultarDasIndexPorCompetencia).not.toHaveBeenCalled();
  expect(markGuidePaidByComprovante).not.toHaveBeenCalled();
  expect(markGuideOpenBySerpro).not.toHaveBeenCalled();
});

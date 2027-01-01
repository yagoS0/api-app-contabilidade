jest.mock("../SerproPaymentConfirmationService.js",()=>({confirmarPagamentoGuia:jest.fn()}));
import { confirmarPagamentoGuia } from "../SerproPaymentConfirmationService.js";
import { buscarPagamentoDaGuia } from "../buscarPagamentoDaGuia.js";

test("Circular recebe só campos públicos da última tentativa de parcela",async()=>{
  const r={ ok:false, skipped:"intervalo_minimo", consultadoEm:"2026-09-24T01:30:00Z", resultadoAnterior:"DIVERGENTE", motivo:"PRINCIPAL_DIVERGENTE", proximaConsultaEm:"2026-09-25T01:30:00Z" };
  confirmarPagamentoGuia.mockResolvedValue({...r,raw:"segredo"});
  expect(await buscarPagamentoDaGuia({guideId:"g"})).toEqual({...r,status:r.skipped,encontrado:false});
});

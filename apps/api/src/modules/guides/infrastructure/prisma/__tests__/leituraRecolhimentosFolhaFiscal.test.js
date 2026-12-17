import { lerRecolhimentosFolhaFiscal } from '../leituraRecolhimentosFolhaFiscal.js';
const entrada={portalClientId:'p',meses:['2026-10']};
const guia={id:'g',portalClientId:'p',tipo:'FGTS',competencia:'2026-09',valor:100,updatedAt:new Date('2026-10-15'),paymentStatusSource:'SERPRO',serproLastCheckResult:'COMPROVANTE_FOUND',comprovantePdfFileId:'pdf',extracted:{comprovante:{confiavel:true,principal:100,total:100,dataArrecadacao:'15/10/2026'}}};
const ler=async rows=>{const db={guide:{findMany:jest.fn(async()=>rows)}};return {db,out:await lerRecolhimentosFolhaFiscal(db,entrada)}};
test('projeta somente recolhimento comprovado no mês de pagamento, sem escrita',async()=>{
 const {db,out}=await ler([guia]); expect(out.componentes).toEqual([expect.objectContaining({mes:'2026-10',tipo:'FGTS',valorCentavos:10000,evidenciaId:'pdf',situacao:'PAGO_COMPROVADO'})]);
 expect(db.guide.findMany.mock.calls[0][0].where.portalClientId).toBe('p'); expect(out.cobertura).toEqual([]);
});
test.each([{paymentStatusSource:'CLIENTE'},{serproLastCheckResult:'NOT_FOUND'},{comprovantePdfFileId:null},{parcelamentoId:'parcelamento'},{extracted:{comprovante:{...guia.extracted.comprovante,principal:50}}}])('não promove declaração, heurística, pagamento parcial ou parcela %#',async patch=>{
 const {out}=await ler([{...guia,...patch}]);expect(out.componentes).toEqual([]);expect(out.pendencias).toHaveLength(1);
});
test.each(['INSS','SIMPLES'])('%s não vira CPP sem composição e vínculo',async tipo=>{
 const {out}=await ler([{...guia,tipo}]);expect(out.componentes).toEqual([]);expect(out.pendencias[0].motivo).toBe('CPP_COMPOSICAO_E_VINCULO_NECESSARIOS');
});
test('isola empresa, limita leitura e não inventa data de pagamento',async()=>{
 await expect(ler([{...guia,portalClientId:'outro'}])).rejects.toThrow('Identidade');
 expect((await ler([{...guia,extracted:{comprovante:{confiavel:true,principal:100}}}])).out.componentes).toEqual([]);
 expect((await ler(Array.from({length:501},()=>guia))).out.limitado).toBe(true);
});
test('guia na janela sem data efetiva permanece lacuna, não zero nem mês de pagamento inferido', async () => {
 const { out } = await ler([{ ...guia, competencia: '2026-10', extracted: { comprovante: { confiavel: true, principal: 100 } } }]);
 expect(out.componentes).toEqual([]);
 expect(out.pendencias[0]).toMatchObject({ mes: null, dataPagamento: null, competenciaGuia: '2026-10', motivo: 'DATA_EFETIVA_RECOLHIMENTO_NAO_COMPROVADA' });
});

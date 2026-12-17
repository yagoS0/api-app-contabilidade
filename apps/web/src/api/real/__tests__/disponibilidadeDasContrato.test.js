import { createRealApi } from '../realApi';
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });
test('conferência e cancelamento preservam revisão e intenção explícita no HTTP', async () => {
  global.fetch = jest.fn(async () => ({ok:true,status:200,json:async()=>({ok:true})}));
  const api=createRealApi();
  const conferir={revisao:'2026-12-17T10:00:00.000Z',hash:'hash-exibido',confirmado:true};
  await api.conferirDas('g',conferir);
  expect(String(global.fetch.mock.calls[0][0])).toContain('/firm/guides/g/conferir-das');
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual(conferir);
  const cancelar={revisaoEsperada:'reaberta:r',confirmCompetencia:'2026-11',confirmarValidadeAnterior:true};
  await api.cancelarRetificacao('c','2026-11',cancelar);
  expect(String(global.fetch.mock.calls[1][0])).toContain('/firm/companies/c/fechamento/2026-11/cancelar-retificacao');
  expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual(cancelar);
});

test('cancelamento de envio transmite apenas identidade/revisão da guia e competência, sem lote ou ator forjado', async () => {
  global.fetch=jest.fn(async()=>({ok:true,status:200,json:async()=>({ok:true,cancelamentoConfirmado:true,guideId:'g'})}));
  const out=await createRealApi().cancelarEnvioDas('empresa','2026-11',{guideId:'g',revisaoDocumento:'r1',confirmCompetencia:'2026-11',requestId:'f31a5472-e239-4d3f-b3d1-3bce61fe73c4',loteId:'alheio',autorId:'forjado'});
  expect(String(global.fetch.mock.calls[0][0])).toContain('/firm/companies/empresa/fechamento/2026-11/cancelar-envio');
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({guideId:'g',revisaoDocumento:'r1',confirmCompetencia:'2026-11',requestId:'f31a5472-e239-4d3f-b3d1-3bce61fe73c4'});
  expect(out).toEqual({ok:true,cancelamentoConfirmado:true,guideId:'g'});
});
test.each(['SN_DAS_ENVIO_PENDENTE','SN_DAS_ENVIO_EM_ANDAMENTO'])('reabertura conserva detalhes autenticados do bloqueio HTTP %s',async error=>{
  const payload={ok:false,error,message:'Bloqueio de envio',details:{cancelavel:false,envios:[{guideId:'g',revisaoDocumento:'r1',cancelavel:false}]}};
  global.fetch=jest.fn(async()=>({ok:false,status:409,json:async()=>payload}));
  await expect(createRealApi().reabrirFechamento('empresa','2026-11','Revisar')).rejects.toMatchObject({status:409,code:error,payload});
});

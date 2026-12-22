import { consultarFolhaDocumentalPgdas } from '../consultarFolhaDocumentalPgdas.js';
const entrada = { portalClientId: 'sintetica', competencia: '2026-11', meses: ['2026-09'] };
const texto = '2.3) Folha de Salários Anteriores (R$) 09/2026 321,00 2.4)';
test('candidatos contábeis não se somam ao agregado nem preenchem folha ausente', async () => {
 const contabilidade = { candidatos: [{ lancamentoId: 'c1', brutoCentavos: null }], componentes: [], cobertura: [], pendencias: [] };
 const lerFatosContabeis = jest.fn(async () => contabilidade);
 const portas = { lerFontes: async () => ({ fontes: [] }), lerFatosContabeis };
 const ausente = await consultarFolhaDocumentalPgdas(entrada, portas);
 expect(lerFatosContabeis).toHaveBeenCalledWith(entrada);
 expect(ausente.contabilidade).toEqual(contabilidade);
 expect(ausente.composicao[0]).toMatchObject({ situacao: 'PENDENTE', valorCentavos: null, confirmada: false });
 const agregado = await consultarFolhaDocumentalPgdas(entrada, { ...portas,
  lerFontes: async () => ({ fontes: [{ situacao: 'VIGENTE', competencia: '2026-10' }] }), lerDocumento: async () => ({ rawText: texto }) });
 expect(agregado.composicao[0]).toMatchObject({ valorCentavos: 32100, confirmada: false });
});
test('falha contábil preserva documento e informa leitura indisponível', async () => {
 const r = await consultarFolhaDocumentalPgdas(entrada, {
  lerFontes: async () => ({ fontes: [{ situacao: 'VIGENTE', competencia: '2026-10' }] }), lerDocumento: async () => ({ rawText: texto }),
  lerFatosContabeis: async () => { throw Error('db'); } });
 expect(r.meses[0]).toMatchObject({ valorCentavos: 32100 });
 expect(r.contabilidade).toMatchObject({ limitado: true, pendencias: [{ motivo: 'LEITURA_CONTABIL_INDISPONIVEL' }] });
});
test('consulta só versões vigentes, limita extração e mantém erro sem confirmação', async () => {
  const fontes = [...Array.from({ length: 13 }, (_, i) => ({ situacao: 'VIGENTE', competencia: '2026-10', numeroDeclaracao: String(i) })),
    { situacao: 'SUBSTITUIDA', numeroDeclaracao: 'antiga' }, { situacao: 'INCONCLUSIVA', numeroDeclaracao: 'incerta' }];
  const lerDocumento = jest.fn(async (f, { reservarArquivo }) => reservarArquivo()
    ? { rawText: texto, meio: 'PDF_ENVELOPE' } : { erro: 'LIMITE_ARQUIVOS' });
  const out = await consultarFolhaDocumentalPgdas(entrada, { lerFontes: async () => ({ fontes }), lerDocumento });
  expect(lerDocumento).toHaveBeenCalledTimes(13);
  expect(out.confirmada).toBe(false); expect(out.evidencias).toHaveLength(13);
  expect(out.evidencias[12]).toMatchObject({ erro: 'LIMITE_ARQUIVOS', serie: [] });
  expect(out.meses[0]).toMatchObject({ situacao: 'DISPONIVEL', valorCentavos: 32100 });
});
test('falha de leitura não fabrica ausência nem confirmação', async () => {
  await expect(consultarFolhaDocumentalPgdas(entrada, { lerFontes: async () => { throw Error('indisponível'); } }))
    .rejects.toThrow('indisponível');
  const out = await consultarFolhaDocumentalPgdas(entrada, { lerFontes: async () => ({ fontes: [{ situacao: 'VIGENTE', competencia: '2026-10' }] }),
    lerDocumento: async () => ({ erro: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' }) });
  expect(out).toMatchObject({ confirmada: false, evidencias: [{ serie: [], erro: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' }],
    meses: [{ situacao: 'AUSENTE', valorCentavos: null }] });
});

test('compõe agregado válido sem acrescentar FGTS novamente e preserva CPP apurada distinta de paga', async () => {
 const out=await consultarFolhaDocumentalPgdas(entrada,{lerFontes:async()=>({fontes:[{id:'v1',situacao:'VIGENTE',competencia:'2026-10',numeroDeclaracao:'d1'}]}),
  lerDocumento:async()=>({rawText:texto,tributos:{somaConfere:true,total:100,reparticao:{'INSS/CPP':40,ISS:60}}}),
  lerRecolhimentos:async()=>({componentes:[{empresaId:'sintetica',mes:'2026-09',tipo:'FGTS',valorCentavos:100,evidenciaId:'g1',versao:'1',situacao:'PAGO_COMPROVADO',dataPagamento:'2026-09-15'}],cobertura:[],pendencias:[]})});
 expect(out.meses[0].valorCentavos).toBe(32100);
 expect(out.composicao[0]).toMatchObject({valorCentavos:32100,encargosNaoSomados:['g1'],confirmada:false});
 expect(out.tributosDeclarados[0]).toMatchObject({cppApuradaCentavos:4000,cppPagaCentavos:null});
});
test('falha dos recolhimentos preserva a evidência documental já recuperada',async()=>{
 const out=await consultarFolhaDocumentalPgdas(entrada,{lerFontes:async()=>({fontes:[{situacao:'VIGENTE',competencia:'2026-10',numeroDeclaracao:'d1'}]}),
 lerDocumento:async()=>({rawText:texto}),lerRecolhimentos:async()=>{throw Error('db')}});
 expect(out.meses[0]).toMatchObject({situacao:'DISPONIVEL',valorCentavos:32100});
 expect(out.pendenciasRecolhimentos).toEqual([{motivo:'LEITURA_RECOLHIMENTOS_INDISPONIVEL'}]);expect(out.confirmada).toBe(false);
});
test('divergência comprovada preserva agregado original sem oferecer preenchimento automático',async()=>{
 const out=await consultarFolhaDocumentalPgdas(entrada,{lerFontes:async()=>({fontes:[{situacao:'VIGENTE',competencia:'2026-10',numeroDeclaracao:'d1'}]}),
 lerDocumento:async()=>({rawText:texto}),lerRecolhimentos:async()=>({componentes:[{empresaId:'sintetica',mes:'2026-09',tipo:'FGTS',valorCentavos:40000,evidenciaId:'g1',versao:'1',situacao:'PAGO_COMPROVADO',dataPagamento:'2026-09-15'}],cobertura:[],pendencias:[]})});
 expect(out.meses[0]).toMatchObject({situacao:'CONFLITO',valorCentavos:null,valorDeclaradoCentavos:32100});
 expect(out.composicao[0].impedimentos).toContain('COMPONENTES_SUPERAM_FS12_DOCUMENTAL');
});

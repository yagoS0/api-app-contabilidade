import axios from 'axios';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { jsonPagamento, dataCivilPagamento, centavosPagamento } from '../validacaoPagamento.js';
jest.mock('axios', () => ({request:jest.fn()}));
jest.mock('../SerproCallGuard.js', () => ({autorizarChamada:async()=>({id:'a'}),autorizarDespacho:async()=>{},concluirChamada:async()=>{}}));
jest.mock('../SerproRuntimeSettings.js', () => ({getResolvedSerproCredentials:async()=>({baseUrl:'https://invalid.test'})}));
jest.mock('../SerproRespostaCache.js', () => ({lerResposta:async()=>null,guardarResposta:async()=>{}}));
jest.mock('../../automacaoCicloFiscalContext.js',()=>({execucaoDasAutomaticaAtual:()=>null,conferirTransporteCicloFiscal:async()=>{},conferirContribuinteCicloFiscal:async()=>{}}));
const client=new SerproHttpClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>({})}});
const repetido='{"status":200,"dados":{"pago":false,"p\\u0061go":true}}';
test.each([['PARCSN','DETPAGTOPARC165'],['PARCMEI','DETPAGTOPARC205'],['PGDASD','CONSDECLARACAO13'],['PAGTOWEB','COMPARRECADACAO72']])('não colapsa chave duplicada antes de validar %s',async(idSistema,idServico)=>{
  axios.request.mockImplementationOnce(async config=>({status:200,data:(config.transformResponse?.[0]||JSON.parse)(repetido)}));
  const res=await client.post('/Consultar',{pedidoDados:{idSistema,idServico}},{raw:true});
  expect(res.data).toBeNull();
});
test('JSON aninhado com dois pontos em texto não perde conteúdo',()=>{
  expect(jsonPagamento('{"x":[{"y":"a:b"}]}')).toEqual({x:[{y:'a:b'}]});
  expect(jsonPagamento(repetido)).toBeNull();
});
test('data civil respeita a virada de São Paulo e centavos não arredondam',()=>{
  const agora=new Date('2026-12-31T02:59:00Z');
  expect(dataCivilPagamento(20261231,agora)).toBeNull();
  expect(dataCivilPagamento('2026-12-30',agora)).toEqual(new Date('2026-12-30Z'));
  expect(centavosPagamento('0.29')).toBe(29);
  for(const v of [true,[1],1.001,Infinity,'1e2'])expect(centavosPagamento(v)).toBeNull();
});

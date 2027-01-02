jest.mock('axios',()=>({request:jest.fn()}));
jest.mock('../SerproRuntimeSettings.js',()=>({getResolvedSerproCredentials:async()=>({baseUrl:'https://synthetic.invalid'})}));
jest.mock('../SerproAuthService.js',()=>({SerproAuthService:jest.fn()}));
jest.mock('../SerproCallGuard.js',()=>({autorizarChamada:jest.fn(async()=>({id:'synthetic'})),autorizarDespacho:jest.fn(),concluirChamada:jest.fn()}));
jest.mock('../SerproRespostaCache.js',()=>({lerResposta:jest.fn(async()=>null),guardarResposta:jest.fn()}));
import axios from 'axios';
import {SerproHttpClient} from '../SerproHttpClient.js';
import {concluirChamada} from '../SerproCallGuard.js';

test.each([502,503,504].flatMap(status=>['reject','resolve','raw'].map(mode=>({status,mode}))))('006 ambiguous emission preserves uncertainty $status/$mode',async({status,mode})=>{
 jest.clearAllMocks();const response={status,data:{status},headers:{}};
 if(mode==='reject')axios.request.mockRejectedValue(Object.assign(Error('gateway'),{isAxiosError:true,response}));else axios.request.mockResolvedValue(response);
 const validarDocumento=jest.fn();const client=new SerproHttpClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
 await client.post('/Emitir',{contribuinte:{numero:'12345678000199'},pedidoDados:{idSistema:'PGDASD',idServico:'GERARDAS12',dados:'{"periodoApuracao":"202610"}'}},{raw:mode==='raw',validarDocumento}).catch(()=>{});
 expect(concluirChamada).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({httpStatus:status,erroCodigo:'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA'}));
 expect(validarDocumento).not.toHaveBeenCalled();expect(axios.request).toHaveBeenCalledTimes(1);
});

jest.mock('axios',()=>({request:jest.fn()}));
jest.mock('../SerproRuntimeSettings.js',()=>({getResolvedSerproCredentials:async()=>({baseUrl:'https://synthetic.invalid'})}));
jest.mock('../SerproAuthService.js',()=>({SerproAuthService:jest.fn()}));
jest.mock('../SerproCallGuard.js',()=>({autorizarChamada:jest.fn(async()=>({id:'synthetic'})),autorizarDespacho:jest.fn(),concluirChamada:jest.fn()}));
jest.mock('../SerproRespostaCache.js',()=>({lerResposta:jest.fn(async()=>null),guardarResposta:jest.fn()}));
import axios from 'axios';
import {SerproHttpClient} from '../SerproHttpClient.js';
import {concluirChamada} from '../SerproCallGuard.js';
test.each(['GERARDAS12','GERARDASCOBRANCA17'])('P1 HTTP200 without document must not conclude %s',async idServico=>{
 jest.clearAllMocks();axios.request.mockResolvedValue({status:200,data:{status:200},headers:{}});
 const client=new SerproHttpClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
 await client.post('/Emitir',{contribuinte:{numero:'12345678000199'},pedidoDados:{idSistema:'PGDASD',idServico,dados:JSON.stringify({periodoApuracao:'202610'})}}).catch(()=>{});
 expect(axios.request).toHaveBeenCalledTimes(1);
 expect(concluirChamada.mock.calls.some(([,result])=>result.httpStatus===200&&!result.erroCodigo)).toBe(false);
});

import { documentosPgdas } from '../../../../modules/fiscal/domain/disponibilidadeDocumentosPgdas.js';
test('P1 bytes alone never prove DAS availability',()=>{
 expect(documentosPgdas({pgdasNumeroDeclaracao:'123',dasTotal:100},{pdfBytes:Buffer.from('%PDF-synthetic')},{declaracao:{ok:true},recibo:{ok:true}}).das).toBe(false);
});

test('document validation failure after HTTP200 cannot release reservation as success',async()=>{
 jest.clearAllMocks();axios.request.mockResolvedValue({status:200,data:{status:200,pdf:'invalid'},headers:{}});
 const client=new SerproHttpClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
 const failure=Object.assign(Error('synthetic invalid PDF'),{code:'PGDAS_DAS_INCOMPLETO'});
 const validarDocumento=jest.fn(async()=>{throw failure;});
 await expect(client.post('/Emitir',{contribuinte:{numero:'12345678000199'},pedidoDados:{idSistema:'PGDASD',idServico:'GERARDAS12',dados:'{"periodoApuracao":"202610"}'}},{validarDocumento})).rejects.toThrow();
 expect(validarDocumento).toHaveBeenCalledTimes(1);
 expect(concluirChamada.mock.calls.some(([,r])=>r.httpStatus===200&&!r.erroCodigo)).toBe(false);
});

test('HTTP200 success is concluded only after documentary callback completes',async()=>{
 jest.clearAllMocks();axios.request.mockResolvedValue({status:200,data:{status:200,pdf:'synthetic'},headers:{}});
 const client=new SerproHttpClient({authService:{authenticate:async()=>({}),buildHttpsAgent:async()=>null}});
 let complete=false;
 const validarDocumento=jest.fn(async()=>{expect(concluirChamada).not.toHaveBeenCalled();complete=true;});
 await client.post('/Emitir',{contribuinte:{numero:'12345678000199'},pedidoDados:{idSistema:'PGDASD',idServico:'GERARDAS12',dados:'{"periodoApuracao":"202610"}'}},{validarDocumento});
 expect(complete).toBe(true);expect(validarDocumento).toHaveBeenCalledTimes(1);
 expect(concluirChamada.mock.calls.some(([,r])=>r.httpStatus===200&&!r.erroCodigo)).toBe(true);
});

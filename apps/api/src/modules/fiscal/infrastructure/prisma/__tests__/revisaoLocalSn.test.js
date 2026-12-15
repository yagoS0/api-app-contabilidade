jest.mock('../persistenciaSn.js',()=>({ persistenciaSnAtiva:jest.fn(()=>true),transacaoSn:jest.fn((db,fn)=>fn(db)),contextoSn:jest.fn(async()=>({orgId:'org',carteiraId:'carteira',vinculoId:'local',papel:'FILIAL'})) }));
import { consultarRevisaoLocalSn, confirmarRevisaoLocalSn, listarRevisoesSn } from '../revisaoLocalSn.js';
const e={portalClientId:'portal',autorId:'autenticado',competencia:'2026-11'};
const membro={vinculoId:'local',portalClientId:'portal',papel:'FILIAL',cnpj:'12345678000199'};
test('matriz sem acesso integral não expõe membros nem presume empresa única',async()=>{
  const db={$queryRaw:jest.fn().mockResolvedValueOnce([{...membro,papel:'MATRIZ'}]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ok:false}])};
  expect(await consultarRevisaoLocalSn(db,e)).toMatchObject({grupo:true,pendencias:[{motivo:'CONSOLIDACAO_ACESSO_INCOMPLETO'}]});
  expect(db.$queryRaw).toHaveBeenCalledTimes(3);
});
test('matriz comprovadamente única retorna grupo false',async()=>{
  const matriz={...membro,papel:'MATRIZ'};
  const db={$queryRaw:jest.fn().mockResolvedValueOnce([matriz]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ok:true}]).mockResolvedValueOnce([matriz]).mockResolvedValueOnce([{ok:true}]).mockResolvedValueOnce([matriz]).mockResolvedValueOnce([])};
  expect(await consultarRevisaoLocalSn(db,e)).toMatchObject({grupo:false});
});
test('consulta filial não lê formulários alheios',async()=>{
  const db={$queryRaw:jest.fn().mockResolvedValueOnce([membro]).mockResolvedValueOnce([])};
  expect(await consultarRevisaoLocalSn(db,e)).toMatchObject({formulario:null,revisao:0,pendencias:[]});
  expect(db.$queryRaw).toHaveBeenCalledTimes(2);
});
test('listagem interna exige matriz mesmo com ACL integral',async()=>{
  const db={$queryRaw:jest.fn().mockResolvedValueOnce([membro]).mockResolvedValueOnce([{ok:true}])};
  await expect(listarRevisoesSn(db,e)).rejects.toThrow();
});
test('conflito não grava',async()=>{
  const db={$queryRaw:jest.fn().mockResolvedValueOnce([membro]).mockResolvedValueOnce([]),$executeRaw:jest.fn()};
  await expect(confirmarRevisaoLocalSn(db,{...e,revisaoEsperada:1,formulario:{atividades:[],valorInterno:0,valorExterno:0,semMovimento:true,regimeApuracao:'CAIXA'}})).rejects.toThrow();
  expect(db.$executeRaw).not.toHaveBeenCalled();
});

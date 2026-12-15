import { normalizarRevisaoLocalSn, formularioLocalEmReais } from '../revisaoLocalSn.js';
const cnpj='12345678000199';
const formulario=()=>({ atividades:[{ idAtividade:1,valorInterno:1.23,valorExterno:0 }],valorInterno:1.23,valorExterno:0,semMovimento:false,regimeApuracao:'COMPETENCIA' });
test('conserva centavos e descarta tributação fornecida',()=>{
  const f=formulario(); f.atividades[0].aliquota=99;
  const r=normalizarRevisaoLocalSn(f,cnpj);
  expect(r.valorInterno).toBe(123);
  expect(r.atividades[0]).not.toHaveProperty('aliquota');
  expect(formularioLocalEmReais(r).valorInterno).toBe(1.23);
});
test.each([undefined,NaN,Infinity,-1,0.001])('recusa valor inválido %s',v=>{
  expect(()=>normalizarRevisaoLocalSn({...formulario(),valorExterno:v},cnpj)).toThrow();
});
test('recusa soma divergente e identidade injetada em tratamento',()=>{
  expect(()=>normalizarRevisaoLocalSn({...formulario(),valorInterno:2},cnpj)).toThrow();
  const f=formulario(); f.atividades[0].tratamento={cnpjEstabelecimento:'99999999000199'};
  expect(()=>normalizarRevisaoLocalSn(f,cnpj)).toThrow();
});
test('zero precisa de declaração explícita',()=>{
  const f={...formulario(),atividades:[],valorInterno:0};
  expect(()=>normalizarRevisaoLocalSn(f,cnpj)).toThrow();
  expect(normalizarRevisaoLocalSn({...f,semMovimento:true},cnpj).semMovimento).toBe(true);
});

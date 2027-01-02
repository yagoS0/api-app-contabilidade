import { normalizarRevisaoLocalSn, formularioLocalEmReais } from '../revisaoLocalSn.js';
const cnpj='12345678000199';
const formulario=()=>({ atividades:[{ idAtividade:1,valorInterno:1.23,valorExterno:0 }],valorInterno:1.23,valorExterno:0,semMovimento:false,regimeApuracao:'COMPETENCIA' });
test('preserva tratamento e referência na reconstrução em reais',()=>{
  const f=formulario();
  Object.assign(f.atividades[0], { isencoes:[{codTributo:1007,valor:1,identificador:1}], referenciasTributarias:[{codigoTributo:1007,tipo:'isencoes',referencia:'Fundamento conferido'}], anexo:5, imposto:99 });
  const a=formularioLocalEmReais(normalizarRevisaoLocalSn(f,cnpj,'2026-11')).atividades[0];
  expect(a.isencoes).toEqual(f.atividades[0].isencoes);
  expect(a.referenciasTributarias).toEqual(f.atividades[0].referenciasTributarias);
  expect(a).not.toHaveProperty('anexo'); expect(a).not.toHaveProperty('imposto');
});
test('mercado não aplicável pode ser omitido, receita aplicável não',()=>{
  const f=formulario(); delete f.atividades[0].valorExterno;
  expect(normalizarRevisaoLocalSn(f,cnpj).atividades[0].valorExterno).toBe(0);
  delete f.atividades[0].valorInterno;
  expect(()=>normalizarRevisaoLocalSn(f,cnpj)).toThrow();
});
test('recusa atividade desconhecida e injeção no tratamento',()=>{
  const f=formulario(); f.atividades[0].idAtividade=44;
  expect(()=>normalizarRevisaoLocalSn(f,cnpj)).toThrow();
  f.atividades[0].idAtividade=1;
  f.atividades[0].isencoes=[{codTributo:1007,valor:1,identificador:1,imposto:0}];
  expect(()=>normalizarRevisaoLocalSn(f,cnpj)).toThrow();
});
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

import { composicaoTributariaPgdas } from '../composicaoTributariaPgdas.js';
test('CPP apurada não se torna paga pela declaração',()=>{
 expect(composicaoTributariaPgdas({somaConfere:true,total:100,reparticao:{'INSS/CPP':40,ISS:60}},{id:'v1',competencia:'2026-09',numeroDeclaracao:'d1'}))
 .toMatchObject({cppApuradaCentavos:4000,cppPagaCentavos:null,situacao:'APURADO',ordemVerificada:false,fonteId:'v1'});
});
test.each([null,{somaConfere:false},{somaConfere:true,total:100,reparticao:{'INSS/CPP':null}}])('recusa composição não comprovada %#',v=>expect(composicaoTributariaPgdas(v,{})).toBeNull());

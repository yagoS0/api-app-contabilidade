import { montarEstabelecimentosGrupo, validarComposicaoGrupo } from '../grupoEstabelecimentosPgdas.js';

const membros = [{portalClientId:'matriz',companyId:'a',cnpj:'12345678000200'}, {portalClientId:'filial',companyId:'b',cnpj:'12345678000100'}];
const entrada = () => ({
  grupoEstabelecimentos:{estabelecimentos:membros},
  atividades:[
    {cnpjEstabelecimento:membros[0].cnpj,idAtividade:1,valorInterno:10.01,valorExterno:0},
    {cnpjEstabelecimento:membros[0].cnpj,idAtividade:1,valorInterno:2.02,valorExterno:0,codigoOutroMunicipio:'0123456',outraUf:'SP'},
  ],
  totaisEstabelecimentos:[{cnpj:membros[0].cnpj,valorInterno:12.03,valorExterno:0},{cnpj:membros[1].cnpj,valorInterno:0,valorExterno:0}],
  totaisConsolidados:{valorInterno:12.03,valorExterno:0},
});
describe('composição PGDAS',()=>{
  test('matriz explícita não depende do sufixo 0001',()=>{
    expect(validarComposicaoGrupo(membros,'matriz',['matriz','filial'])).toHaveLength(2);
    expect(()=>validarComposicaoGrupo(membros,'oculta',['matriz','oculta'])).toThrow();
  });
  test('um ID por estabelecimento, parcelas distintas e estabelecimento zerado preservado',()=>{
    const payload=montarEstabelecimentosGrupo(entrada());
    expect(payload[0].atividades).toHaveLength(1);
    expect(payload[0].atividades[0]).toEqual({idAtividade:1,valorAtividade:12.03,receitasAtividade:[{valor:10.01},{valor:2.02,codigoOutroMunicipio:'0123456',outraUf:'SP'}]});
    expect(payload[1]).toEqual({cnpjCompleto:membros[1].cnpj});
  });
  test('alocação desconhecida, ausência e divergência não viram zero',()=>{
    const p=entrada();p.atividades[0].cnpjEstabelecimento='99999999000100';
    expect(()=>montarEstabelecimentosGrupo(p)).toThrow();
    const q=entrada();q.totaisConsolidados.valorInterno=12.02;
    expect(()=>montarEstabelecimentosGrupo(q)).toThrow();
    const r=entrada();delete r.atividades[0].valorExterno;
    expect(()=>montarEstabelecimentosGrupo(r)).toThrow();
  });
});

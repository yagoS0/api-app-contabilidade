import { montarEstabelecimentosGrupo, validarComposicaoGrupo } from '../grupoEstabelecimentosPgdas.js';

const membros = [{portalClientId:'matriz',companyId:'a',cnpj:'12345678000200'}, {portalClientId:'filial',companyId:'b',cnpj:'12345678000100'}];
const entrada = () => ({
  grupoEstabelecimentos:{estabelecimentos:membros},
  atividades:[
    {cnpjEstabelecimento:membros[0].cnpj,idAtividade:13,valorInterno:10.01,valorExterno:0,codigoOutroMunicipio:'0765432'},
    {cnpjEstabelecimento:membros[0].cnpj,idAtividade:13,valorInterno:2.02,valorExterno:0,codigoOutroMunicipio:'0123456',outraUf:'SP'},
  ],
  totaisEstabelecimentos:[{cnpj:membros[0].cnpj,valorInterno:12.03,valorExterno:0},{cnpj:membros[1].cnpj,valorInterno:0,valorExterno:0}],
  totaisConsolidados:{valorInterno:12.03,valorExterno:0},
});
describe('composição PGDAS',()=>{
  test.each([false, [], '   ', null, undefined])('valor %j não é convertido implicitamente em zero', valor => {
    const p=entrada();p.totaisEstabelecimentos[1].valorInterno=valor;
    expect(()=>montarEstabelecimentosGrupo(p)).toThrow('Informe valores completos');
    const q=entrada();q.atividades[0].valorExterno=valor;
    expect(()=>montarEstabelecimentosGrupo(q)).toThrow('Informe valores de receita completos');
    const r=entrada();r.atividades[0].valorInterno=valor;
    expect(()=>montarEstabelecimentosGrupo(r)).toThrow('Informe valores de receita completos');
  });
  test('agregação de parcelas soma também a base monetária do benefício', () => {
    const p = entrada();
    p.atividades = [10.01, 2.02].map(valorInterno => ({ cnpjEstabelecimento: membros[0].cnpj,
      idAtividade: 1, valorInterno, valorExterno: 0,
      isencoes: [{ codTributo: 1007, identificador: 1, valor: 1 }] }));
    const r = montarEstabelecimentosGrupo(p);
    expect(r[0].atividades[0].receitasAtividade).toEqual([{ valor: 12.03, isencoes: [{ codTributo: 1007, identificador: 1, valor: 2 }] }]);
  });
  test('matriz explícita não depende do sufixo 0001',()=>{
    expect(validarComposicaoGrupo(membros,'matriz',['matriz','filial'])).toHaveLength(2);
    expect(()=>validarComposicaoGrupo(membros,'oculta',['matriz','oculta'])).toThrow();
  });
  test('um ID por estabelecimento, parcelas distintas e estabelecimento zerado preservado',()=>{
    const payload=montarEstabelecimentosGrupo(entrada());
    expect(payload[0].atividades).toHaveLength(1);
    expect(payload[0].atividades[0]).toEqual({idAtividade:13,valorAtividade:12.03,receitasAtividade:[{valor:10.01,codigoOutroMunicipio:'0765432'},{valor:2.02,codigoOutroMunicipio:'0123456',outraUf:'SP'}]});
    expect(payload[1]).toEqual({cnpjCompleto:membros[1].cnpj});
  });
  test('alocação desconhecida, ausência e divergência não viram zero',()=>{
    const p=entrada();p.atividades[0].cnpjEstabelecimento='99999999000100';
    expect(()=>montarEstabelecimentosGrupo(p)).toThrow();
    const q=entrada();q.totaisConsolidados.valorInterno=12.02;
    expect(()=>montarEstabelecimentosGrupo(q)).toThrow();
    const r=entrada();delete r.atividades[0].valorExterno;
    const payload=montarEstabelecimentosGrupo(r);
    expect(payload).toEqual(montarEstabelecimentosGrupo(entrada()));
    expect(payload[0].atividades[0].valorAtividade).toBe(12.03);
    const s=entrada();delete s.atividades[0].valorInterno;
    expect(()=>montarEstabelecimentosGrupo(s)).toThrow('Informe valores de receita completos');
  });
});

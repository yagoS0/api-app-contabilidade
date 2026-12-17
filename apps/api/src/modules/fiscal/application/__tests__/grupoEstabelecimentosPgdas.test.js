import { consultarGrupo, confirmarGrupo, exigirGrupo } from '../grupoEstabelecimentosPgdas.js';
import { portasGrupoPgdas } from '../../infrastructure/prisma/grupoEstabelecimentosPgdas.js';
const membros=[{portalClientId:'m',companyId:'cm',cnpj:'12345678000100'},{portalClientId:'f',companyId:'cf',cnpj:'12345678000200'}];
const entrada={portalClientId:'m',competencia:'2026-10',autorId:'contador'};
const hash=portasGrupoPgdas({}).hash;
function portas(salvo=null,opcoes=membros) {
  return {hash,necessario:jest.fn(async()=>true),opcoes:jest.fn(async()=>opcoes),ler:jest.fn(async()=>salvo),gravar:jest.fn(),historico:jest.fn()};
}
test('empresa única mantém execução interna sem identidade adicional',async()=>{
  const p=portas();p.necessario.mockResolvedValue(false);
  await expect(exigirGrupo({portalClientId:'m',competencia:'2026-10'},p)).resolves.toBeNull();
  expect(p.opcoes).not.toHaveBeenCalled();
});
test('omissão não elimina necessidade de composição informada pela porta',async()=>{
  await expect(exigirGrupo(entrada,portas(null,[membros[0]]))).rejects.toMatchObject({code:'GRUPO_CONFIRMACAO_NECESSARIA'});
});

test('seleção de novo membro sem acesso é recusada antes de gravar',async()=>{
  const p=portas(null,[membros[0]]);
  await expect(confirmarGrupo({...entrada,revisaoEsperada:0,manifestoEsperado:hash([membros[0]]),matrizPortalClientId:'m',estabelecimentos:['m','f']},p)).rejects.toMatchObject({status:403});
  expect(p.gravar).not.toHaveBeenCalled();expect(p.historico).not.toHaveBeenCalled();
});
test('perda de acesso ao conjunto anterior bloqueia leitura e substituição',async()=>{
  const p=portas({revisao:3,estabelecimentos:membros},[membros[0]]);
  await expect(consultarGrupo(entrada,p)).rejects.toMatchObject({status:403});
  await expect(confirmarGrupo({...entrada,revisaoEsperada:3,estabelecimentos:['m']},p)).rejects.toMatchObject({status:403});
  expect(p.gravar).not.toHaveBeenCalled();expect(p.historico).not.toHaveBeenCalled();
});
test('hash recursivo preserva equivalência após JSONB e diferencia valores',()=>{
  expect(hash({a:[{x:1,y:2}],b:3})).toBe(hash({b:3,a:[{y:2,x:1}]}));
  expect(hash({a:[{x:1,y:2}],b:3})).not.toBe(hash({b:4,a:[{y:2,x:1}]}));
});
test('reserva concorrente impede confirmação antes de escrita',async()=>{
  const p=portas();p.conferirDisponibilidade=jest.fn(async()=>{throw Object.assign(Error('ocupado'),{code:'GRUPO_EXECUCAO_PENDENTE'});});
  await expect(confirmarGrupo({...entrada,revisaoEsperada:0,manifestoEsperado:hash(membros),matrizPortalClientId:'m',estabelecimentos:['m','f']},p)).rejects.toMatchObject({code:'GRUPO_EXECUCAO_PENDENTE'});
  expect(p.gravar).not.toHaveBeenCalled();
});

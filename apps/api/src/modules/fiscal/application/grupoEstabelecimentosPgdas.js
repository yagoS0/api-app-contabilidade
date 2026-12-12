import { erroGrupo, validarComposicaoGrupo } from '../domain/grupoEstabelecimentosPgdas.js';
export async function consultarGrupo(entrada,p) {
  const opcoes=await p.opcoes(entrada), key=`pgdas_grupo:${opcoes[0].cnpj.slice(0,8)}:${entrada.competencia}`;
  const salvo=await p.ler(key);
  const composicao=salvo && salvo.estabelecimentos.every(e=>opcoes.some(o=>o.portalClientId===e.portalClientId && o.companyId===e.companyId && o.cnpj===e.cnpj))?salvo:null;
  return {opcoes,composicao,revisao:salvo?.revisao||0,manifesto:p.hash(opcoes),exigeConfirmacao:opcoes.length>1 || Boolean(salvo),key};
}
export async function confirmarGrupo(entrada,p) {
  const atual=await consultarGrupo(entrada,p);
  if (entrada.revisaoEsperada!==atual.revisao || entrada.manifestoEsperado!==atual.manifesto) throw erroGrupo('GRUPO_REVISAO_CONFLITO','Recarregue a composição.');
  const estabelecimentos=validarComposicaoGrupo(atual.opcoes,entrada.matrizPortalClientId,entrada.estabelecimentos);
  if (!estabelecimentos.some(e=>e.portalClientId===entrada.portalClientId)) throw erroGrupo('GRUPO_INVALIDO','Inclua a empresa do contexto.');
  const composicao={versao:1,competencia:entrada.competencia,matrizPortalClientId:entrada.matrizPortalClientId,estabelecimentos,manifesto:atual.manifesto,revisao:atual.revisao+1,autorId:entrada.autorId,confirmadoEm:new Date().toISOString()};
  await p.historico(`pgdas_grupo_historico:${entrada.matrizPortalClientId}:${entrada.competencia}:${composicao.revisao}`,composicao);
  await p.gravar(atual.key,composicao);
  return composicao;
}
export async function exigirGrupo(entrada,p) {
  const atual=await consultarGrupo(entrada,p), prova=entrada.grupoEstabelecimentos;
  if (!atual.exigeConfirmacao && !atual.composicao && !prova) return null;
  if (!prova || !atual.composicao || p.hash(prova)!==p.hash(atual.composicao) || prova.manifesto!==atual.manifesto || prova.matrizPortalClientId!==entrada.portalClientId || prova.competencia!==entrada.competencia) throw erroGrupo('GRUPO_CONFIRMACAO_NECESSARIA','Confirme a composição vigente e calcule no contexto da matriz.');
  return atual.composicao;
}

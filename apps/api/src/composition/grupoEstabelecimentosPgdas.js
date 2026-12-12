import { prisma } from '../infrastructure/db/prisma.js';
import { portasGrupoPgdas } from '../modules/fiscal/infrastructure/prisma/grupoEstabelecimentosPgdas.js';
import { consultarGrupo, confirmarGrupo, exigirGrupo } from '../modules/fiscal/application/grupoEstabelecimentosPgdas.js';
import { erroGrupo } from '../modules/fiscal/domain/grupoEstabelecimentosPgdas.js';
export { montarEstabelecimentosGrupo } from '../modules/fiscal/domain/grupoEstabelecimentosPgdas.js';
const transacao=async(db,fn)=>{
  try {return await db.$transaction(tx=>fn(portasGrupoPgdas(tx)),{isolationLevel:'Serializable'});}
  catch(e){if(['P2034','P2002'].includes(e.code)) throw Object.assign(new Error('Composição alterada concorrentemente. Recarregue.'),{code:'GRUPO_REVISAO_CONFLITO',status:409});throw e;}
};
export const consultarGrupoEstabelecimentos=(entrada,db=prisma)=>transacao(db,async p=>{const {key,...out}=await consultarGrupo(entrada,p);return out;});
export const confirmarGrupoEstabelecimentos=(entrada,db=prisma)=>transacao(db,p=>confirmarGrupo(entrada,p));
// A porta de grupo Prisma é completa. Adaptadores individuais legados não são
// clientes Prisma e não podem representar uma composição consolidada.
function portasDoContexto(db) {
  const p=portasGrupoPgdas(db);
  if (typeof db.portalClient?.findMany === 'function' && typeof db.appSetting?.findUnique === 'function') return p;
  const negar=()=>{throw erroGrupo('GRUPO_ACESSO_NEGADO','Porta de composição indisponível.',403);};
  return {...p, opcoes:negar, necessario:async ({portalClientId,competencia})=>{
    const snapshot=await db.apuracaoSnapshot?.findUnique?.({where:{portalClientId_competencia:{portalClientId,competencia}}});
    if(snapshot?.simulacaoSerpro?._portalCalculo?.formulario?.grupoEstabelecimentos) negar();
    const portal=await db.portalClient?.findUnique?.({where:{id:portalClientId},select:{cnpj:true}});
    const cnpj=String(portal?.cnpj||'').replace(/\D/g,'');
    if(cnpj.length===14 && await db.appSetting?.findUnique?.({where:{key:`pgdas_grupo:${cnpj.slice(0,8)}:${competencia}`}})) negar();
    return false;
  }};
}
export const exigirGrupoEstabelecimentos=(entrada,db=prisma)=>exigirGrupo(entrada,portasDoContexto(db));
// Replay usa a prova original, não o snapshot nem a composição vigente.
// A autorização individual é feita pelo runtime FS12 antes desta verificação.
export async function autorizarProvaGrupo(entrada,db=prisma) {
  const prova=entrada.grupoEstabelecimentos;
  if (!prova) return;
  if (prova.competencia!==entrada.competencia || prova.matrizPortalClientId!==entrada.portalClientId
    || !Array.isArray(prova.estabelecimentos) || !prova.estabelecimentos.length
    || !prova.estabelecimentos.some(e=>e.portalClientId===entrada.portalClientId)) throw erroGrupo('GRUPO_ACESSO_NEGADO','Prova de composição inválida.',403);
  const opcoes=await portasDoContexto(db).opcoes(entrada);
  if (!prova.estabelecimentos.every(e=>opcoes.some(o=>o.portalClientId===e.portalClientId && o.companyId===e.companyId && o.cnpj===e.cnpj))) throw erroGrupo('GRUPO_ACESSO_NEGADO','Composição não autorizada.',403);
}
// Leitura autoriza todos os membros antes de devolver qualquer valor consolidado.
export async function autorizarLeituraGrupo(entrada,db=prisma) {
  const p=portasDoContexto(db);
  const snapshot=await db.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:entrada.portalClientId,competencia:entrada.competencia}}});
  const historico=snapshot?.simulacaoSerpro?._portalCalculo?.formulario?.grupoEstabelecimentos;
  // Fora do Simples, não impor composição PGDAS a uma leitura individual.
  // Um snapshot consolidado continua protegido mesmo após mudança de regime.
  const cadastro=await db.cadastroFiscal?.findUnique?.({where:{portalClientId:entrada.portalClientId}});
  if (!historico && cadastro?.regime && cadastro.regime!=='SIMPLES_NACIONAL') return;
  if(historico || await p.necessario(entrada)) {
    const atual=await consultarGrupo(entrada,p);
    if(historico && (!Array.isArray(historico.estabelecimentos) || !historico.estabelecimentos.every(e=>atual.opcoes.some(o=>o.portalClientId===e.portalClientId && o.companyId===e.companyId && o.cnpj===e.cnpj)))) throw erroGrupo('GRUPO_ACESSO_NEGADO','Composição não autorizada.',403);
  }
}

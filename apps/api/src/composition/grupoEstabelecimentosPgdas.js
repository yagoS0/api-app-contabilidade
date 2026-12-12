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
export const exigirGrupoEstabelecimentos=(entrada,db=prisma)=>exigirGrupo(entrada,portasGrupoPgdas(db));
// Leitura autoriza todos os membros antes de devolver qualquer valor consolidado.
export async function autorizarLeituraGrupo(entrada,db=prisma) {
  const p=portasGrupoPgdas(db);
  const snapshot=await db.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:entrada.portalClientId,competencia:entrada.competencia}}});
  const historico=snapshot?.simulacaoSerpro?._portalCalculo?.formulario?.grupoEstabelecimentos;
  if(historico || await p.necessario(entrada)) {
    const atual=await consultarGrupo(entrada,p);
    if(historico && (!Array.isArray(historico.estabelecimentos) || !historico.estabelecimentos.every(e=>atual.opcoes.some(o=>o.portalClientId===e.portalClientId && o.companyId===e.companyId && o.cnpj===e.cnpj)))) throw erroGrupo('GRUPO_ACESSO_NEGADO','Composição não autorizada.',403);
  }
}

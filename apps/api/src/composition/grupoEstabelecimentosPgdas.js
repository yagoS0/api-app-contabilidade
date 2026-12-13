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
// Capacidade interna de uso único: não é flag de request nem inferência a partir
// das portas incompletas do adapter. Os registros vêm da leitura agrupada na
// mesma transação; composição e ACL sempre usam a conexão original completa.
const leiturasResumo = new WeakMap();
function portasLeitura(db) {
  if (typeof db?.$queryRaw !== 'function' || typeof db.user?.findUnique !== 'function'
    || typeof db.companyFirmAccess?.findMany !== 'function' || typeof db.portalClient?.findUnique !== 'function'
    || typeof db.portalClient?.findMany !== 'function' || typeof db.company?.findMany !== 'function'
    || typeof db.appSetting?.findUnique !== 'function') {
    throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Cliente de autorização indisponível.', 403);
  }
  return portasGrupoPgdas(db);
}

function validarGrupoLeitura(grupo, entrada, cnpj) {
  const membros = grupo?.estabelecimentos;
  if (grupo?.competencia !== entrada.competencia || !Array.isArray(membros) || !membros.length
    || !membros.some(e => e.portalClientId === grupo.matrizPortalClientId)
    || new Set(membros.map(e => e.portalClientId)).size !== membros.length
    || new Set(membros.map(e => e.cnpj)).size !== membros.length
    || membros.some(e => !e.portalClientId || !e.companyId || !/^\d{14}$/.test(e.cnpj)
      || e.cnpj.slice(0, 8) !== cnpj.slice(0, 8))) {
    throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403);
  }
}

export async function prepararLeituraGrupoResumo(adapter, entrada, db, { portal, snapshots, settings }) {
  const negar = () => { throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403); };
  if (portal?.id !== entrada.portalClientId || !Array.isArray(snapshots) || !Array.isArray(settings)) negar();
  const cnpj = String(portal.cnpj || '').replace(/\D/g, '');
  const key = `pgdas_grupo:${cnpj.slice(0, 8)}:${entrada.competencia}`;
  const atual = cnpj.length === 14 ? settings.find(s => s.key === key) : null;
  if (atual) {
    const grupo = atual.value;
    validarGrupoLeitura(grupo, entrada, cnpj);
    const opcoes = await portasLeitura(db).opcoes(entrada);
    if (!opcoes.some(o => o.portalClientId === portal.id && o.companyId === portal.companyId && o.cnpj === cnpj)) negar();
    // Participação fiscal não concede nem retira o acesso aos dados próprios.
    // Somente participantes podem consumir a evidência consolidada.
    if (grupo.estabelecimentos.some(e => e.portalClientId === entrada.portalClientId)
      && !grupo.estabelecimentos.every(e => opcoes.some(o => o.portalClientId === e.portalClientId
      && o.companyId === e.companyId && o.cnpj === e.cnpj))) negar();
  }
  // Inclui versões antigas dentro do snapshot e provas da tentativa operacional.
  // Autorizar só a composição atual permitiria vazar um membro removido dela.
  const visitar = async (value, vinculo = null) => {
    if (!value || typeof value !== 'object') return;
    if (value.formulario?.grupoEstabelecimentos) {
      if (value.portalClientId !== entrada.portalClientId || value.competencia !== entrada.competencia) negar();
      vinculo = value;
    }
    for (const [nome, child] of Object.entries(value)) {
      if (nome === 'grupoEstabelecimentos' && child != null) {
        validarGrupoLeitura(child, entrada, cnpj);
        if (vinculo && (child.matrizPortalClientId !== vinculo.portalClientId || child.competencia !== vinculo.competencia)) negar();
        await autorizarProvaGrupo({ ...entrada, grupoEstabelecimentos: child }, db);
      } else await visitar(child, vinculo);
    }
  };
  for (const snapshot of snapshots) {
    if (snapshot.portalClientId !== entrada.portalClientId || snapshot.competencia !== entrada.competencia) negar();
    await visitar(snapshot);
  }
  for (const setting of settings) {
    if (setting.key === `operations_calculation:${entrada.portalClientId}:${entrada.competencia}`
      || setting.key === `operations:v1:${entrada.portalClientId}:${entrada.competencia}`) await visitar(setting.value);
  }
  leiturasResumo.set(adapter, { db, ...entrada });
}

// Leitura autoriza todos os membros antes de devolver qualquer valor consolidado.
export async function autorizarLeituraGrupo(entrada,db=prisma,adapter) {
  const resumo = adapter && leiturasResumo.get(adapter);
  if (resumo) {
    leiturasResumo.delete(adapter);
    if (resumo.db !== db || resumo.portalClientId !== entrada.portalClientId
      || resumo.competencia !== entrada.competencia || resumo.autorId !== entrada.autorId) {
      throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Contexto de leitura incompatível.', 403);
    }
    return;
  }
  const p = portasLeitura(db);
  const opcoes = await p.opcoes(entrada);
  const proprio = opcoes.find(o => o.portalClientId === entrada.portalClientId);
  const portal = await db.portalClient.findUnique({ where: { id: entrada.portalClientId }, select: { id: true, companyId: true, cnpj: true } });
  if (!proprio || portal?.id !== entrada.portalClientId || portal.companyId !== proprio.companyId
    || String(portal.cnpj || '').replace(/\D/g, '') !== proprio.cnpj
    || typeof db.apuracaoSnapshot?.findUnique !== 'function') {
    throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Identidade de leitura indisponível.', 403);
  }
  // Autorizar antes de consultar snapshots ou verificar a prova pela raiz.
  const key = `pgdas_grupo:${proprio.cnpj.slice(0, 8)}:${entrada.competencia}`;
  const atual = await db.appSetting.findUnique({ where: { key } });
  if (atual) {
    validarGrupoLeitura(atual.value, entrada, proprio.cnpj);
    if (atual.value.estabelecimentos.some(e => e.portalClientId === entrada.portalClientId)
      && !atual.value.estabelecimentos.every(e => opcoes.some(o => o.portalClientId === e.portalClientId
        && o.companyId === e.companyId && o.cnpj === e.cnpj))) {
      throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403);
    }
  }
  const snapshot = await db.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:entrada.portalClientId,competencia:entrada.competencia}}});
  const settings = await Promise.all(['operations_calculation', 'operations:v1'].map(prefix =>
    db.appSetting.findUnique({ where: { key: `${prefix}:${entrada.portalClientId}:${entrada.competencia}` } })));
  const capacidade = {};
  await prepararLeituraGrupoResumo(capacidade, entrada, db, {
    portal: { id: proprio.portalClientId, companyId: proprio.companyId, cnpj: proprio.cnpj },
    snapshots: snapshot ? [snapshot] : [], settings: settings.filter(Boolean),
  });
  leiturasResumo.delete(capacidade);
}

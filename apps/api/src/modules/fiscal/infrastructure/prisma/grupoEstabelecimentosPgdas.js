import { createHash } from 'node:crypto';
import { administradorGlobal, avaliarAcessoEmpresaEscritorio } from '../../../identity/public.js';
import { cnpjGrupo, erroGrupo } from '../../domain/grupoEstabelecimentosPgdas.js';
import { persistenciaSnAtiva, opcoesGrupoSn, lerGrupoSn, gravarGrupoSn } from './persistenciaSn.js';
const canonico = v => Array.isArray(v) ? v.map(canonico) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,canonico(v[k])])) : v;
export function portasGrupoPgdas(db) {
  const estruturada = persistenciaSnAtiva();
  async function acessiveis(autorId, portalClientId) {
    await db.$queryRaw`SELECT id FROM "User" WHERE id = ${autorId} FOR SHARE`;
    await db.$queryRaw`SELECT id FROM "CompanyFirmAccess" WHERE "userId" = ${autorId} FOR SHARE`;
    const user=await db.user.findUnique({where:{id:autorId},select:{role:true,status:true,accountType:true}});
    if (!user || user.status!=='active' || (!administradorGlobal(user) && user.accountType!=='FIRM')) throw erroGrupo('GRUPO_ACESSO_NEGADO','Acesso não autorizado.',403);
    const links=administradorGlobal(user)?null:await db.companyFirmAccess.findMany({where:{userId:autorId,status:'ACTIVE'}});
    const ids=links?.filter(link=>!avaliarAcessoEmpresaEscritorio({user,link,minRole:'ACCOUNTANT'}).error).map(l=>l.companyId) ?? null;
    if (ids && !ids.includes(portalClientId)) throw erroGrupo('GRUPO_ACESSO_NEGADO','Acesso não autorizado.',403);
    return ids;
  }
  async function descobrir(raiz, ids = null) {
    // Prisma real normaliza também espaços/formatações legadas, com parâmetros.
    // Adaptadores injetados conservam sua porta findMany e a mesma normalização.
    const rows = db._runtimeDataModel
      ? await db.$queryRaw`SELECT id, "companyId", cnpj, razao FROM "PortalClient"
          WHERE left(regexp_replace(cnpj, '[^0-9]', '', 'g'), 8) = ${raiz}
          AND (${ids === null} OR id = ANY(${ids ?? []}::text[]))`
      : await db.portalClient.findMany({where:ids?{id:{in:ids}}:{},select:{id:true,companyId:true,cnpj:true,razao:true}});
    return rows.filter(p=>(!ids || ids.includes(p.id)) && cnpjGrupo(p.cnpj).length===14 && cnpjGrupo(p.cnpj).slice(0,8)===raiz);
  }
  return {
    ...(estruturada ? {
      lerComposicao: entrada => lerGrupoSn(db, entrada),
      salvarComposicao: (entrada, grupo) => gravarGrupoSn(db, entrada, grupo),
    } : {}),
    hash: v=>createHash('sha256').update(JSON.stringify(canonico(v))).digest('hex'),
    async necessario({portalClientId,competencia,autorId}) {
      if (estruturada) {
        const entrada = { portalClientId, competencia, autorId };
        return Boolean(await lerGrupoSn(db, entrada)) || (await opcoesGrupoSn(db, entrada)).length > 1;
      }
      const portal=await db.portalClient.findUnique({where:{id:portalClientId},select:{cnpj:true}});
      const cnpj=cnpjGrupo(portal?.cnpj);
      if(cnpj.length!==14) return false; // identidade legada continua validada pelo fluxo dono
      if(await db.appSetting.findUnique({where:{key:`pgdas_grupo:${cnpj.slice(0,8)}:${competencia}`}})) return true;
      if (db._runtimeDataModel && autorId) {
        const candidatos=await descobrir(cnpj.slice(0,8),await acessiveis(autorId,portalClientId));
        return new Set(candidatos.map(p=>cnpjGrupo(p.cnpj))).size>1;
      }
      let candidatos=await descobrir(cnpj.slice(0,8));
      if (new Set(candidatos.map(p=>cnpjGrupo(p.cnpj))).size<=1) return false;
      if (autorId) candidatos=await descobrir(cnpj.slice(0,8),await acessiveis(autorId,portalClientId));
      return new Set(candidatos.map(p=>cnpjGrupo(p.cnpj)).filter(c=>c.length===14 && c.slice(0,8)===cnpj.slice(0,8))).size>1;
    },
    async conferirDisponibilidade({competencia, portalClientId}, membros, { lease } = {}) {
      for(const membro of membros) {
        const id=`apuracao-calculo:${membro.portalClientId}:${competencia}`;
        await db.$queryRaw`SELECT id FROM "GuideIngestionLock" WHERE id = ${id} FOR UPDATE`;
        const lock=await db.guideIngestionLock.findUnique({where:{id}});
        const propria = lease && membro.portalClientId === portalClientId;
        if (propria && !lease.possuiReserva(id, lock?.lockedUntil)) throw erroGrupo('GUIDE_LEASE_LOST','Reserva da execução perdida.');
        const snapshot=await db.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:membro.portalClientId,competencia}}});
        if((!propria && lock?.lockedUntil>new Date()) || ['transmitindo','erro_transmissao'].includes(snapshot?.estado)) throw erroGrupo('GRUPO_EXECUCAO_PENDENTE','Há uma execução a conferir nesta competência.');
      }
    },
    async opcoes({autorId,portalClientId,competencia}) {
      if (estruturada) return opcoesGrupoSn(db, { autorId, portalClientId, competencia });
      if (!autorId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia)) throw erroGrupo('GRUPO_IDENTIDADE_INVALIDA','Identidade ou competência inválida.',400);
      const ids=await acessiveis(autorId,portalClientId);
      const origem=await db.portalClient.findUnique({where:{id:portalClientId},select:{id:true,companyId:true,cnpj:true}}), cnpj=cnpjGrupo(origem?.cnpj);
      if (!origem?.companyId || cnpj.length!==14) throw erroGrupo('GRUPO_IDENTIDADE_INVALIDA','Cadastro não identificado.');
      await db.$queryRaw`SELECT id FROM "PortalClient" WHERE id = ${portalClientId} FOR SHARE`;
      const candidatos=await descobrir(cnpj.slice(0,8),ids);
      for (const p of candidatos) {
        await db.$queryRaw`SELECT id FROM "PortalClient" WHERE id = ${p.id} FOR SHARE`;
        if (p.companyId) await db.$queryRaw`SELECT id FROM "Company" WHERE id = ${p.companyId} FOR SHARE`;
      }
      const companies=await db.company.findMany({where:{id:{in:candidatos.map(p=>p.companyId).filter(Boolean)}},select:{id:true,cnpj:true}});
      if (candidatos.some(p=>!companies.some(c=>c.id===p.companyId && cnpjGrupo(c.cnpj)===cnpjGrupo(p.cnpj)))) throw erroGrupo('GRUPO_IDENTIDADE_INVALIDA','Vínculo cadastral exige conferência.');
      return candidatos.map(p=>({portalClientId:p.id,companyId:p.companyId,cnpj:cnpjGrupo(p.cnpj),identificacao:p.razao})).sort((a,b)=>a.cnpj.localeCompare(b.cnpj));
    },
    ler:async key=>{ if (estruturada) throw erroGrupo('SN_PORTA_LEGADA_BLOQUEADA','Use a composição estruturada.'); return (await db.appSetting.findUnique({where:{key}}))?.value||null; },
    gravar:(key,value)=>{ if (estruturada) throw erroGrupo('SN_PORTA_LEGADA_BLOQUEADA','Use a composição estruturada.'); return db.appSetting.upsert({where:{key},create:{key,value},update:{value}}); },
    historico:(key,value)=>{ if (estruturada) throw erroGrupo('SN_PORTA_LEGADA_BLOQUEADA','Use a composição estruturada.'); return db.appSetting.create({data:{key,value}}); },
  };
}

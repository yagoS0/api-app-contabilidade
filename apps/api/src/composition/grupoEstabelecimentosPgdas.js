import { prisma } from '../infrastructure/db/prisma.js';
import { execucaoDasAutomaticaAtual, conferirAutorizacaoDasAutomatica } from '../application/fiscal/automacaoCicloFiscalContext.js';
import { Prisma } from '@prisma/client';
import { verificarConsolidacaoLocalSn } from '../modules/fiscal/infrastructure/prisma/consolidacaoLocalSn.js';
import { portasGrupoPgdas } from '../modules/fiscal/infrastructure/prisma/grupoEstabelecimentosPgdas.js';
import { consultarGrupo, confirmarGrupo, exigirGrupo } from '../modules/fiscal/application/grupoEstabelecimentosPgdas.js';
import { erroGrupo } from '../modules/fiscal/domain/grupoEstabelecimentosPgdas.js';
import { persistenciaSnAtiva, transacaoSn, lerGrupoSn, autorizarProvaSn, prepararGruposSn, contextoSn, opcoesGrupoSn } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
export { persistenciaSnAtiva, transacaoSn, prepararGruposSn };
export { montarEstabelecimentosGrupo } from '../modules/fiscal/domain/grupoEstabelecimentosPgdas.js';

// Novas inclusões mensais exigem o vínculo cadastral fiscal também no runtime legado.
// Leitura histórica não passa por esta guarda e continua usando suas próprias permissões.
export async function contextoInclusaoDasMensal(entrada, db = prisma) {
  const negar = () => { throw Object.assign(new Error('Regularize o vínculo fiscal da pessoa jurídica e da matriz antes de adicionar o DAS.'), { code: 'DAS_VINCULO_FISCAL_NECESSARIO', status: 409 }); };
  if (!entrada.portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(entrada.competencia || '')) negar();
  if (!entrada.autorId && execucaoDasAutomaticaAtual()) {
    return transacaoSn(db, async tx => {
      const execucao = await conferirAutorizacaoDasAutomatica(tx, entrada);
      const rows = await tx.$queryRaw`SELECT * FROM public.sn_contexto_das_rotina(
        ${execucao.key}, ${execucao.owner}, ${entrada.portalClientId}, ${entrada.competencia + '-01'}::date)`;
      if (rows.length !== 1 || !rows[0].portais?.includes(entrada.portalClientId)) negar();
      const r = rows[0];
      return { orgId: r.org_id, carteiraId: r.carteira_id, vinculoId: r.vinculo_id,
        identidadeFiscal: r.identidade_fiscal, papel: 'MATRIZ', portalClientIds: r.portais,
        executor: 'SISTEMA', execucaoChave: execucao.key, execucaoOwner: execucao.owner };
    });
  }
  if (!entrada.autorId) negar();
  try {
    return await transacaoSn(db, async tx => {
      const contexto = await contextoSn(tx, entrada);
      if (contexto.papel !== 'MATRIZ') negar();
      const [acesso] = await tx.$queryRaw`SELECT public.sn_acesso_carteira(${contexto.orgId}::uuid, ${contexto.carteiraId}::uuid, true) AS permitido`;
      if (!acesso?.permitido) negar();
      const membros = await opcoesGrupoSn(tx, entrada);
      if (!membros.some(m => m.portalClientId === entrada.portalClientId)) negar();
      return { ...contexto, portalClientIds: membros.map(m => m.portalClientId) };
    });
  } catch (error) {
    if (error.code === 'GRUPO_ACESSO_NEGADO' || /SN_CONTEXTO_/.test(error.message || '')) negar();
    throw error;
  }
}
const transacao=async(db,fn)=>{
  try {return persistenciaSnAtiva() ? await transacaoSn(db, tx=>fn(portasGrupoPgdas(tx))) : await db.$transaction(tx=>fn(portasGrupoPgdas(tx)),{isolationLevel:'Serializable'});}
  catch(e){if(['P2034','P2002'].includes(e.code)) throw Object.assign(new Error('Composição alterada concorrentemente. Recarregue.'),{code:'GRUPO_REVISAO_CONFLITO',status:409});throw e;}
};
export const consultarGrupoEstabelecimentos=(entrada,db=prisma)=>transacao(db,async p=>{const {key,...out}=await consultarGrupo(entrada,p);return out;});
export const confirmarGrupoEstabelecimentos=(entrada,db=prisma)=>transacao(db,p=>confirmarGrupo(entrada,p));
// A porta de grupo Prisma é completa. Adaptadores individuais legados não são
// clientes Prisma e não podem representar uma composição consolidada.
function portasDoContexto(db) {
  const p=portasGrupoPgdas(db);
  if (persistenciaSnAtiva()) return p;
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
export const exigirGrupoEstabelecimentos=(entrada,db=prisma)=>persistenciaSnAtiva()
  ? transacaoSn(db, async tx=>{
    const grupo = await exigirGrupo(entrada,portasGrupoPgdas(tx));
    await verificarConsolidacaoLocalSn(tx, entrada);
    return grupo;
  }) : exigirGrupo(entrada,portasDoContexto(db));
// Replay usa a prova original, não o snapshot nem a composição vigente.
// A autorização individual é feita pelo runtime FS12 antes desta verificação.
export async function autorizarProvaGrupo(entrada,db=prisma) {
  const prova=entrada.grupoEstabelecimentos;
  if (!prova) return;
  if (persistenciaSnAtiva()) return transacaoSn(db, tx=>autorizarProvaSn(tx, entrada));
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
// Preserva Decimal/Date e sua serialização original no fingerprint. O clone
// estruturado nativo não conserva os valores Decimal retornados pelo Prisma.
function copiarRegistros(value) {
  if (Prisma.Decimal.isDecimal(value)) return new Prisma.Decimal(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(copiarRegistros);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copiarRegistros(child)]));
  return value;
}
function portasLeitura(db) {
  if (persistenciaSnAtiva()) return portasGrupoPgdas(db);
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

async function prepararRegistrosLeitura(adapter, entrada, db, { portal, snapshots, settings }, porChave = false) {
  const negar = () => { throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403); };
  if (portal?.id !== entrada.portalClientId || !Array.isArray(snapshots) || !Array.isArray(settings)) negar();
  snapshots = copiarRegistros(snapshots);
  settings = copiarRegistros(settings);
  const cnpj = String(portal.cnpj || '').replace(/\D/g, '');
  const key = `pgdas_grupo:${cnpj.slice(0, 8)}:${entrada.competencia}`;
  const estruturada = persistenciaSnAtiva();
  const grupoSn = estruturada ? await lerGrupoSn(db, entrada) : null;
  const atual = estruturada ? (grupoSn ? { value: grupoSn } : null) : cnpj.length === 14 ? settings.find(s => s.key === key) : null;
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
        if (estruturada) await autorizarProvaSn(db, { ...entrada, grupoEstabelecimentos: child });
        else await autorizarProvaGrupo({ ...entrada, grupoEstabelecimentos: child }, db);
      } else await visitar(child, vinculo);
    }
  };
  for (const snapshot of snapshots) {
    // Só a consulta individual pela chave exata admite a identidade omitida
    // no envelope legado. O vínculo interno deve comprová-la integralmente;
    // não acrescentar campos ao snapshot usado no fingerprint.
    const vinculo = snapshot.simulacaoSerpro?._portalCalculo;
    const identidadeInterna = porChave && vinculo?.portalClientId === entrada.portalClientId
      && vinculo?.competencia === entrada.competencia && vinculo?.formulario?.grupoEstabelecimentos;
    if ((snapshot.portalClientId !== entrada.portalClientId && !(snapshot.portalClientId == null && identidadeInterna))
      || (snapshot.competencia !== entrada.competencia && !(snapshot.competencia == null && identidadeInterna))) negar();
    await visitar(snapshot);
  }
  for (const setting of settings) {
    if (setting.key === `operations_calculation:${entrada.portalClientId}:${entrada.competencia}`
      || setting.key === `operations:v1:${entrada.portalClientId}:${entrada.competencia}`) await visitar(setting.value);
  }
  leiturasResumo.set(adapter, { db, ...entrada, registros: {
    snapshot: snapshots[0] ?? null,
    saved: settings.find(s => s.key === `operations:v1:${entrada.portalClientId}:${entrada.competencia}`) ?? null,
  } });
}

export async function prepararLeituraGrupoResumo(adapter, entrada, db, registros) {
  await prepararRegistrosLeitura(adapter, entrada, db, registros);
}

// Leitura autoriza todos os membros antes de devolver qualquer valor consolidado.
export async function autorizarLeituraGrupo(entrada,db=prisma,adapter,criarErroIdentidadeDivergente) {
  await lerRegistrosOperacaoAutorizados(entrada, db, adapter, criarErroIdentidadeDivergente);
}

// Uso interno de Operações: consome a mesma versão que passou pela ACL,
// inclusive na prévia sem transação. O wrapper público conserva retorno void.
export async function lerRegistrosOperacaoAutorizados(entrada,db=prisma,adapter,criarErroIdentidadeDivergente) {
  const resumo = adapter && leiturasResumo.get(adapter);
  if (resumo) {
    leiturasResumo.delete(adapter);
    if (resumo.db !== db || resumo.portalClientId !== entrada.portalClientId
      || resumo.competencia !== entrada.competencia || resumo.autorId !== entrada.autorId) {
      throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Contexto de leitura incompatível.', 403);
    }
    return resumo.registros;
  }
  if (persistenciaSnAtiva() && typeof db.$transaction === 'function') {
    return transacaoSn(db, tx=>lerRegistrosOperacaoAutorizados(entrada,tx,adapter,criarErroIdentidadeDivergente));
  }
  const negar = () => { throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403); };
  // Factory interna do fechamento: somente divergência explícita de identidade
  // retornada por chave. Ausência de dados e recusas de ACL mantêm seus erros.
  const negarIdentidadeDivergente = () => {
    if (criarErroIdentidadeDivergente) throw criarErroIdentidadeDivergente();
    negar();
  };
  if (typeof db?.apuracaoSnapshot?.findUnique !== 'function') {
    throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Identidade de leitura indisponível.', 403);
  }
  // O caller já autoriza a leitura individual. Descobrir composição não exige
  // promover adaptadores locais legados a clientes completos de autorização.
  const portal = await db.portalClient?.findUnique?.({ where: { id: entrada.portalClientId }, select: { id: true, companyId: true, cnpj: true } });
  if (portal?.id != null && portal.id !== entrada.portalClientId) negarIdentidadeDivergente();
  const cnpj = String(portal?.cnpj || '').replace(/\D/g, '');
  const key = `pgdas_grupo:${cnpj.slice(0, 8)}:${entrada.competencia}`;
  const grupoSn = persistenciaSnAtiva() ? await lerGrupoSn(db, entrada) : null;
  const atual = persistenciaSnAtiva() ? (grupoSn ? { value: grupoSn } : null) : cnpj.length === 14 ? await db.appSetting?.findUnique?.({ where: { key } }) : null;
  // Grupo atual exige identidade própria e ACL antes de qualquer snapshot,
  // inclusive quando o estabelecimento consultado não participa da composição.
  if (atual) {
    const opcoes = await portasLeitura(db).opcoes(entrada);
    const proprio = opcoes.find(o => o.portalClientId === entrada.portalClientId);
    if (!proprio || portal?.id !== entrada.portalClientId || portal.companyId !== proprio.companyId
      || cnpj !== proprio.cnpj) negar();
    validarGrupoLeitura(atual.value, entrada, cnpj);
    if (atual.value.estabelecimentos.some(e => e.portalClientId === entrada.portalClientId)
      && !atual.value.estabelecimentos.every(e => opcoes.some(o => o.portalClientId === e.portalClientId
        && o.companyId === e.companyId && o.cnpj === e.cnpj))) {
      throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Composição não autorizada.', 403);
    }
  }
  const snapshot = copiarRegistros(await db.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:entrada.portalClientId,competencia:entrada.competencia}}}));
  if ((snapshot?.portalClientId != null && snapshot.portalClientId !== entrada.portalClientId)
    || (snapshot?.competencia != null && snapshot.competencia !== entrada.competencia)) negarIdentidadeDivergente();
  const settings = await Promise.all(['operations_calculation', 'operations:v1'].map(async prefix => {
    const key = `${prefix}:${entrada.portalClientId}:${entrada.competencia}`;
    const setting = await db.appSetting?.findUnique?.({ where: { key } });
    if (setting?.key != null && setting.key !== key) negar();
    return setting ? copiarRegistros({ ...setting, key }) : null;
  }));
  const registros = { snapshot, saved: settings[1] };
  const temGrupo = value => Boolean(value && typeof value === 'object'
    && Object.entries(value).some(([nome, child]) => nome === 'grupoEstabelecimentos'
      ? child != null : temGrupo(child)));
  const historico = temGrupo(snapshot) || settings.some(setting => temGrupo(setting?.value));
  if (atual || historico) {
    // A identidade interna exata pode comprovar o envelope legado individual;
    // grupos antigos/aninhados continuam sujeitos à mesma visita e ACL.
    portasLeitura(db);
    const capacidade = {};
    await prepararRegistrosLeitura(capacidade, entrada, db, {
      portal, snapshots: snapshot ? [snapshot] : [],
      settings: [...(atual ? [{ ...atual, key }] : []), ...settings.filter(Boolean)],
    }, true);
    leiturasResumo.delete(capacidade);
    return registros;
  }
  // Conserva a exigência legada para múltiplos CNPJs acessíveis no Simples,
  // sem impor opcoes/autorId a toda leitura individual ou fora desse regime.
  const cadastro = await db.cadastroFiscal?.findUnique?.({ where: { portalClientId: entrada.portalClientId } });
  if (cadastro?.regime && cadastro.regime !== 'SIMPLES_NACIONAL') return registros;
  const p = portasDoContexto(db);
  if (await p.necessario(entrada)) await consultarGrupo(entrada, p);
  return registros;
}

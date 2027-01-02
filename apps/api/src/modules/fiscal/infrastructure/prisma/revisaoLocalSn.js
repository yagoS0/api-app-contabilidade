import { createHash, randomUUID } from 'node:crypto';
import { contextoSn, transacaoSn, persistenciaSnAtiva } from './persistenciaSn.js';
import { erroGrupo } from '../../domain/grupoEstabelecimentosPgdas.js';
import { POLITICA_ENTRADA_LOCAL_SN as politica, normalizarRevisaoLocalSn, formularioLocalEmReais } from '../../domain/revisaoLocalSn.js';

const negar = (code = 'SN_ACESSO_NEGADO') => { throw erroGrupo(code, 'Confira o contexto e a revisão local.'); };
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const tokenRevisaoLocalSn = id => id ? hash(['SN_ENTRADA_LOCAL', id]) : null;
async function contexto(tx, e) {
  if (!persistenciaSnAtiva()) negar('SN_PERSISTENCIA_ESTRUTURADA_OBRIGATORIA');
  const c = await contextoSn(tx, e);
  const [m] = await tx.$queryRaw`SELECT id::text AS "vinculoId",portal_id AS "portalClientId",cnpj_completo AS cnpj,papel
    FROM public.sn_vinculo WHERE org_id=${c.orgId}::uuid AND carteira_id=${c.carteiraId}::uuid AND id=${c.vinculoId}::uuid
    AND portal_id=${e.portalClientId} AND situacao='ATIVO' AND daterange(inicio,fim,'[)') @> ${e.competencia + '-01'}::date
    AND public.sn_acesso_portal(org_id,portal_id,true)`;
  if (!m) negar();
  return { ...c, ...m };
}
async function ultima(tx,c,e, somenteEntrada = true) {
  const rows = await tx.$queryRaw`SELECT id::text,rev::text,memoria,hash_fonte FROM public.sn_apuracao_local
    WHERE org_id=${c.orgId}::uuid AND carteira_id=${c.carteiraId}::uuid AND vinculo_id=${c.vinculoId}::uuid
    AND pa=${e.competencia + '-01'}::date AND (${!somenteEntrada} OR politica=${politica}) ORDER BY rev DESC LIMIT 1`;
  return rows[0];
}
// Uso interno apenas: ACL integral precede qualquer leitura de formulário alheio.
export async function listarRevisoesSn(tx,e) {
  const c = await contexto(tx,e);
  const [acl] = await tx.$queryRaw`SELECT public.sn_acesso_carteira(${c.orgId}::uuid,${c.carteiraId}::uuid,true) AS ok`;
  if (c.papel !== 'MATRIZ' || !acl?.ok) negar();
  const membros = await tx.$queryRaw`SELECT v.id::text AS "vinculoId",v.portal_id AS "portalClientId",v.cnpj_completo AS cnpj,v.papel,v.situacao,pc.razao AS identificacao
    FROM public.sn_vinculo v JOIN public."PortalClient" pc ON pc.id=v.portal_id
    WHERE v.org_id=${c.orgId}::uuid AND v.carteira_id=${c.carteiraId}::uuid
    AND daterange(v.inicio,v.fim,'[)') @> ${e.competencia + '-01'}::date ORDER BY v.cnpj_completo`;
  const revisoes = [], pendencias = [];
  for (const m of membros) {
    const r = await ultima(tx,{ ...c, vinculoId:m.vinculoId },e);
    if (!r || m.situacao !== 'ATIVO') pendencias.push({ portalClientId:m.portalClientId, identificacao:m.identificacao, motivo: !r ? 'REVISAO_LOCAL_PENDENTE' : 'VIGENCIA_A_CONFERIR' });
    if (r) revisoes.push({ ...m, id:r.id, revisao:Number(r.rev), formulario:formularioLocalEmReais(r.memoria.formulario) });
  }
  return { membros,pendencias,revisoes };
}
async function resposta(tx,c,e,r) {
  let pendencias = [], grupo = true;
  if (c.papel === 'MATRIZ') {
    const [acl] = await tx.$queryRaw`SELECT public.sn_acesso_carteira(${c.orgId}::uuid,${c.carteiraId}::uuid,true) AS ok`;
    if (acl?.ok) {
      const resultado = await listarRevisoesSn(tx,e);
      pendencias = resultado.pendencias;
      grupo = !(resultado.membros.length === 1 && resultado.membros[0].vinculoId === c.vinculoId && resultado.membros[0].papel === 'MATRIZ');
    } else pendencias = [{ motivo: 'CONSOLIDACAO_ACESSO_INCOMPLETO' }];
  }
  return { papel:c.papel, portalClientId:e.portalClientId, competencia:e.competencia, cnpj:c.cnpj,
    revisao:Number(r?.rev || 0), ...(r?.id ? { tokenRevisao: tokenRevisaoLocalSn(r.id) } : {}), formulario:formularioLocalEmReais(r?.memoria?.formulario), grupo, pendencias };
}
export async function consultarRevisaoLocalSn(db,e) {
  return transacaoSn(db,async tx => { const c = await contexto(tx,e); return resposta(tx,c,e,await ultima(tx,c,e)); });
}
// autorId é capacidade do chamador autenticado no servidor, jamais extraído do formulário.
export async function confirmarRevisaoLocalSn(db,e) {
  return transacaoSn(db,async tx => {
    const c = await contexto(tx,e), formulario = normalizarRevisaoLocalSn(e.formulario,c.cnpj,e.competencia);
    const atual = await ultima(tx,c,e), digest = hash(formulario);
    if (!Number.isSafeInteger(e.revisaoEsperada) || e.revisaoEsperada < 0) negar('SN_REVISAO_CONFLITO');
    if (atual?.hash_fonte === digest && [Number(atual.rev),Number(atual.memoria.revisaoEsperada)].includes(e.revisaoEsperada)) return resposta(tx,c,e,atual);
    if (Number(atual?.rev || 0) !== e.revisaoEsperada) negar('SN_REVISAO_CONFLITO');
    // A cadeia SQL é global por vínculo/PA, embora a leitura funcional filtre a política.
    const pred = await ultima(tx,c,e,false), id=randomUUID(), rev=String(BigInt(pred?.rev || 0)+1n);
    const memoria = { formulario, revisaoEsperada:e.revisaoEsperada, fonte:'MANUAL', autorId:e.autorId };
    await tx.$executeRaw`INSERT INTO public.sn_apuracao_local
      (id,org_id,carteira_id,vinculo_id,pa,rev,anterior_id,movimento,suficiencia,confirmacao_sem_movimento,politica,memoria,receita_interna,receita_externa,hash_fontes,autor_id,correlacao,hash_fonte)
      VALUES (${id}::uuid,${c.orgId}::uuid,${c.carteiraId}::uuid,${c.vinculoId}::uuid,${e.competencia+'-01'}::date,${rev}::bigint,${pred?.id || null}::uuid,
      ${formulario.semMovimento ? 'SEM_MOVIMENTO' : 'COM_MOVIMENTO'},${formulario.semMovimento ? 'COMPLETA' : 'INCOMPLETA'},${formulario.semMovimento ? digest : null},${politica},${JSON.stringify(memoria)}::jsonb,
      ${formulario.valorInterno}::bigint,${formulario.valorExterno}::bigint,${digest},${e.autorId},${randomUUID()}::uuid,${digest})`;
    return resposta(tx,c,e,{ id,rev,memoria });
  });
}

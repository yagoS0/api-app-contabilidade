import { createHash, randomUUID } from 'node:crypto';
import { erroGrupo } from '../../domain/grupoEstabelecimentosPgdas.js';

export function persistenciaSnAtiva() {
  const modo = process.env.ALTAN_SN_PERSISTENCIA;
  if (modo === undefined || modo === 'legado') return false;
  if (modo === 'estruturada') return true;
  throw erroGrupo('SN_CONFIGURACAO_INVALIDA', 'Modo de persistência fiscal inválido.', 500);
}

const negar = () => { throw erroGrupo('GRUPO_ACESSO_NEGADO', 'Contexto fiscal não autorizado.', 403); };
const caches = new WeakMap();
const chave = e => JSON.stringify([e.autorId, e.competencia, e.portalClientId]);
const canonico = value => Array.isArray(value) ? value.map(canonico) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonico(value[k])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonico(value)) ?? 'null').digest('hex');
function validarEntrada(e) {
  if (!e.autorId || !e.portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(e.competencia)) negar();
}
export async function transacaoSn(db, fn) {
  if (typeof db.$transaction === 'function') {
    return db.$transaction(tx => fn(tx), { isolationLevel: 'Serializable' });
  }
  const [estado] = await db.$queryRaw`SELECT current_setting('transaction_isolation') AS isolamento`;
  if (estado?.isolamento !== 'serializable') throw erroGrupo('SN_TRANSACAO_INVALIDA', 'Transação serializável obrigatória.');
  return fn(db);
}
async function definirContexto(tx, autorId, orgId = '') {
  await tx.$queryRaw`SELECT set_config('altan.user_id', ${autorId}, true), set_config('altan.org_id', ${orgId}, true)`;
}

// Cache apenas da leitura agrupada na mesma transacao; nunca atravessa requests.
export async function prepararGruposSn(tx, entradas) {
  if (!entradas.length) return;
  entradas.forEach(validarEntrada);
  const { autorId, competencia } = entradas[0];
  if (entradas.some(e => e.autorId !== autorId || e.competencia !== competencia)) negar();
  await definirContexto(tx, autorId);
  const ids = [...new Set(entradas.map(e => e.portalClientId))];
  const contextos = await tx.$queryRaw`
    SELECT p.id AS "portalClientId", c.org_id::text AS "orgId", c.carteira_id::text AS "carteiraId",
      c.vinculo_id::text AS "vinculoId", c.papel, c.identidade_fiscal AS "identidadeFiscal"
    FROM unnest(${ids}::text[]) AS p(id)
    CROSS JOIN LATERAL public.sn_contexto(p.id, ${autorId}, ${competencia + '-01'}::date) c`;
  if (contextos.length !== ids.length || ids.some(id => contextos.filter(c => c.portalClientId === id).length !== 1)) negar();
  const cache = caches.get(tx) || new Map();
  for (const orgId of new Set(contextos.map(c => c.orgId))) {
    await definirContexto(tx, autorId, orgId);
    const carteiras = [...new Set(contextos.filter(c => c.orgId === orgId).map(c => c.carteiraId))];
    const vinculos = await tx.$queryRaw`
      SELECT v.id::text AS "vinculoId", v.carteira_id::text AS "carteiraId", v.portal_id AS "portalClientId",
        v.empresa_id AS "companyId", v.cnpj_completo AS cnpj, v.papel, pc.razao AS identificacao
      FROM public.sn_vinculo v
      JOIN public."PortalClient" pc ON pc.id=v.portal_id AND pc."companyId"=v.empresa_id
      JOIN public."Company" co ON co.id=v.empresa_id
      WHERE v.org_id=${orgId}::uuid AND v.carteira_id=ANY(${carteiras}::uuid[])
        AND daterange(v.inicio,v.fim,'[)') @> ${competencia + '-01'}::date
        AND public.sn_acesso_portal(v.org_id,v.portal_id,true)
        AND regexp_replace(pc.cnpj,'[^0-9]','','g')=v.cnpj_completo
        AND regexp_replace(co.cnpj,'[^0-9]','','g')=v.cnpj_completo
      ORDER BY v.cnpj_completo`;
    const composicoes = await tx.$queryRaw`
      SELECT c.id::text, c.carteira_id::text AS "carteiraId", c.rev::text,
        c.portal_id AS "portalClientId", c.manifesto, c.autorizado, c.participante
      FROM public.sn_grupos_contexto(${orgId}::uuid, ${ids}::text[], ${competencia + '-01'}::date) c
      WHERE c.carteira_id=ANY(${carteiras}::uuid[])
      ORDER BY c.rev DESC`;
    for (const contexto of contextos.filter(c => c.orgId === orgId)) {
      const membros = vinculos.filter(v => v.carteiraId === contexto.carteiraId);
      if (!membros.some(v => v.vinculoId === contexto.vinculoId)) negar();
      const historico = composicoes.filter(c => c.carteiraId === contexto.carteiraId && c.portalClientId === contexto.portalClientId);
      cache.set(chave({ ...contexto, autorId, competencia }), { contexto, membros, historico });
    }
  }
  caches.set(tx, cache);
}
async function dadosSn(tx, entrada) {
  validarEntrada(entrada);
  if (!caches.get(tx)?.has(chave(entrada))) await prepararGruposSn(tx, [entrada]);
  const dados = caches.get(tx).get(chave(entrada));
  return dados;
}
export async function contextoSn(tx, entrada) {
  const { contexto: { portalClientId, ...contexto } } = await dadosSn(tx, entrada);
  await definirContexto(tx, entrada.autorId, contexto.orgId);
  return contexto;
}
export async function opcoesGrupoSn(tx, entrada) {
  const { membros } = await dadosSn(tx, entrada);
  return membros.map(({ portalClientId, companyId, cnpj, identificacao }) => ({ portalClientId, companyId, cnpj, identificacao }));
}
function grupoAutorizado(dados, entrada, row) {
  if (row?.participante && !row.autorizado) negar();
  const grupo = row?.manifesto?.grupoEstabelecimentos;
  if (row?.participante && !grupo) {
    const unico = dados.membros.length === 1 ? dados.membros[0] : null;
    if (grupo !== null || !row.autorizado
      || typeof row.manifesto?.calculoId !== 'string' || !row.manifesto.calculoId.trim()
      || !/^[a-f0-9]{64}$/.test(row.manifesto?.insumosHash || '')
      || !unico || unico.papel !== 'MATRIZ' || dados.contexto.papel !== 'MATRIZ'
      || unico.vinculoId !== dados.contexto.vinculoId || unico.portalClientId !== entrada.portalClientId) negar();
    return null;
  }
  if (!grupo) return null;
  if (!Array.isArray(grupo.estabelecimentos) || !grupo.estabelecimentos.length
    || !Number.isSafeInteger(grupo.revisao) || grupo.revisao < 1
    || new Set(grupo.estabelecimentos.map(e => e.portalClientId)).size !== grupo.estabelecimentos.length
    || new Set(grupo.estabelecimentos.map(e => e.cnpj)).size !== grupo.estabelecimentos.length) negar();
  if (!grupo.estabelecimentos.some(e => e.portalClientId === entrada.portalClientId)) return null;
  if (!row.autorizado || grupo.competencia !== entrada.competencia
    || !grupo.estabelecimentos.every(e => dados.membros.some(m => m.portalClientId === e.portalClientId && m.companyId === e.companyId && m.cnpj === e.cnpj))
    || !dados.membros.some(m => m.portalClientId === grupo.matrizPortalClientId && m.papel === 'MATRIZ')) negar();
  return grupo;
}
export async function lerGrupoSn(tx, entrada) {
  const dados = await dadosSn(tx, entrada);
  return grupoAutorizado(dados, entrada, dados.historico[0]);
}
export async function autorizarProvaSn(tx, entrada) {
  const dados = await dadosSn(tx, entrada);
  const prova = entrada.grupoEstabelecimentos;
  if (!prova || prova.competencia !== entrada.competencia || prova.matrizPortalClientId !== entrada.portalClientId) negar();
  const row = dados.historico.find(r => hash(r.manifesto?.grupoEstabelecimentos) === hash(prova));
  if (!row || !grupoAutorizado(dados, entrada, row)) negar();
}
export async function gravarGrupoSn(tx, entrada, grupo) {
  // Releitura de todas as evidencias na conexao da escrita; nao reutilizar previa.
  caches.delete(tx);
  const dados = await dadosSn(tx, entrada);
  const anterior = dados.historico[0];
  const atual = grupoAutorizado(dados, entrada, anterior);
  if (anterior && !atual) negar();
  if ((atual?.revisao || 0) !== entrada.revisaoEsperada) throw erroGrupo('GRUPO_REVISAO_CONFLITO', 'Recarregue a composição.');
  const matriz = dados.membros.find(m => m.portalClientId === grupo.matrizPortalClientId && m.papel === 'MATRIZ');
  if (!matriz || !grupo.estabelecimentos.every(e => dados.membros.some(m => m.portalClientId === e.portalClientId && m.companyId === e.companyId && m.cnpj === e.cnpj))) negar();
  const { orgId, carteiraId } = dados.contexto;
  await definirContexto(tx, entrada.autorId, orgId);
  const id = randomUUID(), correlacao = randomUUID();
  const manifesto = JSON.stringify({ grupoEstabelecimentos: grupo });
  const digest = hash(grupo);
  const rev = (BigInt(anterior?.rev || 0) + 1n).toString();
  const inseridas = await tx.$executeRaw`
    INSERT INTO public.sn_composicao (id,org_id,carteira_id,pa,rev,anterior_id,matriz_id,estado,manifesto,regra,memoria,totais,hash,autor_id,correlacao,hash_fonte)
    SELECT ${id}::uuid,${orgId}::uuid,${carteiraId}::uuid,${entrada.competencia + '-01'}::date,
      ${rev}::bigint,${anterior?.id || null}::uuid,${matriz.vinculoId}::uuid,'RASCUNHO',${manifesto}::jsonb,
      'GRUPO_ESTABELECIMENTOS_V1','{}'::jsonb,'{}'::jsonb,${digest},${entrada.autorId},${correlacao}::uuid,${digest}
    WHERE public.sn_acesso_carteira(${orgId}::uuid,${carteiraId}::uuid,true)`;
  if (inseridas !== 1) negar();
  const participantes = grupo.estabelecimentos.map(e => {
    const membro = dados.membros.find(m => m.portalClientId === e.portalClientId);
    return { vinculo_id: membro.vinculoId, papel: membro.papel };
  });
  const quantidade = await tx.$executeRaw`
    INSERT INTO public.sn_participante (org_id,carteira_id,pa,composicao_id,vinculo_id,papel,participacao,autor_id,correlacao,hash_fonte)
    SELECT ${orgId}::uuid,${carteiraId}::uuid,${entrada.competencia + '-01'}::date,${id}::uuid,
      x.vinculo_id,x.papel,'INCLUIDO',${entrada.autorId},${correlacao}::uuid,${digest}
    FROM jsonb_to_recordset(${JSON.stringify(participantes)}::jsonb) AS x(vinculo_id uuid,papel text)
    WHERE public.sn_acesso_carteira(${orgId}::uuid,${carteiraId}::uuid,true)`;
  if (quantidade !== participantes.length) negar();
  caches.delete(tx);
}

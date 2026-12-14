import { createHash, randomUUID } from 'node:crypto';
import { contextoSn, prepararGruposSn, lerGrupoSn, transacaoSn } from './persistenciaSn.js';
import { insumosMensaisSn, parcelasLocaisSn, conferirBaseSn, recusarSn } from '../../domain/insumosSn.js';

const canonico = v => Array.isArray(v) ? v.map(canonico) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canonico(v[k])])) : v;
const hash = v => createHash('sha256').update(JSON.stringify(canonico(v))).digest('hex');
const json = v => JSON.stringify(v);

export async function prepararApuracaoSn(db, entrada) {
  return transacaoSn(db, async tx => {
    // Refazer a leitura também no commit, sem reutilizar cache de prévia.
    await prepararGruposSn(tx, [entrada]);
    const ctx = await contextoSn(tx, entrada);
    const { orgId, carteiraId } = ctx;
    if (ctx.papel !== 'MATRIZ') recusarSn('SN_MATRIZ_OBRIGATORIA');
    const [acl] = await tx.$queryRaw`SELECT public.sn_acesso_carteira(${orgId}::uuid,${carteiraId}::uuid,true) AS ok`;
    if (!acl?.ok) recusarSn('SN_ACESSO_NEGADO');
    const membros = await tx.$queryRaw`SELECT id::text,portal_id AS "portalClientId",empresa_id AS "companyId",cnpj_completo AS cnpj,papel,situacao
      FROM public.sn_vinculo WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
      AND daterange(inicio,fim,'[)') @> ${entrada.competencia + '-01'}::date ORDER BY cnpj_completo`;
    const grupo = await lerGrupoSn(tx, entrada);
    if (hash(grupo) !== hash(entrada.grupoEstabelecimentos || null)) recusarSn('SN_GRUPO_OBSOLETO');
    const matriz = membros.find(m => m.id === ctx.vinculoId && m.papel === 'MATRIZ');
    if (!matriz || membros.some(m => m.situacao !== 'ATIVO')) recusarSn('SN_VIGENCIA_A_CONFERIR');
    // O caso simples não cria confirmação de grupo fictícia no manifesto.
    const distribuicao = grupo || { competencia: entrada.competencia, matrizPortalClientId: entrada.portalClientId, estabelecimentos: membros };
    if ((!grupo && membros.length !== 1) || distribuicao.estabelecimentos.length !== membros.length
      || membros.some(m => !distribuicao.estabelecimentos.some(e => e.cnpj === m.cnpj && e.portalClientId === m.portalClientId && e.companyId === m.companyId))) recusarSn('SN_GRUPO_INCOMPLETO');
    const atividades = grupo ? entrada.atividades : entrada.atividades.map(a => ({ ...a, cnpjEstabelecimento: matriz.cnpj }));
    const totais = grupo ? entrada.totaisEstabelecimentos : [{ cnpj: matriz.cnpj,
      valorInterno: atividades.reduce((s,a) => s + Number(a.valorInterno || 0), 0), valorExterno: atividades.reduce((s,a) => s + Number(a.valorExterno || 0), 0) }];
    if (!grupo && !atividades.length && entrada.semMovimento !== true) recusarSn('SN_ZERO_NAO_CONFIRMADO');
    const locais = parcelasLocaisSn({ ...entrada, grupoEstabelecimentos: distribuicao, atividades,
      totaisEstabelecimentos: totais, totaisConsolidados: grupo ? entrada.totaisConsolidados : totais[0] });
    const insumos = insumosMensaisSn(entrada);
    const bases = [];
    for (const insumo of insumos) {
      const vigentes = await tx.$queryRaw`SELECT id::text FROM public.sn_vinculo WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
        AND situacao='ATIVO' AND daterange(inicio,fim,'[)') @> ${insumo.mes + '-01'}::date ORDER BY id`;
      const [base] = await tx.$queryRaw`SELECT id::text,rev::text,valor::text,estado,cobertura,hash_fonte
        FROM public.sn_base_mensal WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
        AND mes=${insumo.mes + '-01'}::date AND natureza=${insumo.natureza} AND mercado=${insumo.mercado} ORDER BY rev DESC LIMIT 1`;
      if (base) {
        conferirBaseSn(base, insumo, vigentes);
        bases.push({ ...insumo, base });
      } else {
        // Uma fonte da matriz não comprova a cobertura histórica de uma PJ com filiais.
        if (vigentes.length !== 1 || vigentes[0].id !== matriz.id || membros.length !== 1 || insumo.natureza === 'FOLHA') recusarSn('SN_BASE_PJ_NAO_CONFIRMADA');
        bases.push({ ...insumo, base: null, cobertura: [{ vinculo_id: matriz.id, valor: insumo.valor, hash: hash(insumo.fonte) }] });
      }
    }
    const prova = { ctx, grupo, membros, locais, bases, politica: entrada.rbt.politica, manifestoRbt: entrada.rbt.manifesto };
    const conteudo = { ...prova, bases: bases.map(({ base, cobertura, ...b }) => ({ ...b, cobertura: base?.cobertura || cobertura })) };
    return { ...prova, hash: hash(prova), conteudoHash: hash(conteudo) };
  });
}

// Somente cliente transacional: a projeção legada e estes fatos devem confirmar juntos.
export async function persistirApuracaoSn(tx, entrada, esperado, snapshot, estado) {
  if (typeof tx.$transaction === 'function' || !snapshot?.id || !entrada.calculoId
    || snapshot.idempotencyKey !== entrada.calculoId || !['RASCUNHO','FECHADA'].includes(estado)) recusarSn('SN_COMMIT_INVALIDO');
  const atual = await prepararApuracaoSn(tx, entrada);
  if (!esperado || esperado.hash !== atual.hash) recusarSn('SN_INSUMOS_OBSOLETOS');
  const { orgId, carteiraId } = atual.ctx;
  const pa = entrada.competencia + '-01', autor = entrada.autorId, correlacao = randomUUID();
  const [anterior] = await tx.$queryRaw`SELECT id::text,rev::text,manifesto,estado,hash FROM public.sn_composicao
    WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid AND pa=${pa}::date ORDER BY rev DESC LIMIT 1`;
  const digest = hash({ prova: atual.conteudoHash, calculoId: entrada.calculoId, estado, resultado: snapshot.dasSimuladoSerpro });
  if (anterior?.manifesto?.calculoId === entrada.calculoId && anterior.estado === estado) {
    if (anterior.hash !== digest) recusarSn('SN_REPLAY_DIVERGENTE');
    return anterior.id;
  }
  if (estado === 'FECHADA' && anterior?.manifesto?.calculoId !== entrada.calculoId) recusarSn('SN_CALCULO_NAO_PERSISTIDO');
  if (estado === 'FECHADA' && anterior.manifesto.insumosHash !== atual.conteudoHash) recusarSn('SN_INSUMOS_OBSOLETOS');
  const participantes = [];
  for (const local of atual.locais) {
    const membro = atual.membros.find(m => m.cnpj === local.cnpj);
    const [pred] = await tx.$queryRaw`SELECT id::text,rev::text FROM public.sn_apuracao_local WHERE org_id=${orgId}::uuid
      AND carteira_id=${carteiraId}::uuid AND vinculo_id=${membro.id}::uuid AND pa=${pa}::date ORDER BY rev DESC LIMIT 1`;
    const id = randomUUID(), fonte = hash(local), rev = String(BigInt(pred?.rev || 0) + 1n);
    await tx.$executeRaw`INSERT INTO public.sn_apuracao_local
      (id,org_id,carteira_id,vinculo_id,pa,rev,anterior_id,movimento,suficiencia,confirmacao_sem_movimento,politica,memoria,receita_interna,receita_externa,hash_fontes,snapshot_id,autor_id,correlacao,hash_fonte)
      VALUES (${id}::uuid,${orgId}::uuid,${carteiraId}::uuid,${membro.id}::uuid,${pa}::date,${rev}::bigint,${pred?.id || null}::uuid,
      ${local.movimento},'COMPLETA',${local.provaZero ? hash(local.provaZero) : null},'SN_CALCULO_V1',${json({ local, calculoId: entrada.calculoId, politica: atual.politica })}::jsonb,
      ${local.interno}::bigint,${local.externo}::bigint,${fonte},${membro.portalClientId === entrada.portalClientId ? snapshot.id : null},${autor},${correlacao}::uuid,${fonte})`;
    for (const [i, parcela] of local.parcelas.entries()) {
      await tx.$executeRaw`INSERT INTO public.sn_parcela
        (org_id,carteira_id,apuracao_id,item,origem,mercado,atividade,anexo,tratamento,valor,hash_origem,autor_id,correlacao,hash_fonte)
        VALUES (${orgId}::uuid,${carteiraId}::uuid,${id}::uuid,${i + 1},${parcela.origem},${parcela.mercado},${parcela.atividade},${parcela.anexo},
        ${json(parcela.tratamento)}::jsonb,${parcela.valor}::bigint,${hash(parcela)},${autor},${correlacao}::uuid,${fonte})`;
    }
    participantes.push({ vinculo_id: membro.id, local_id: id, papel: membro.papel });
  }
  const bases = [];
  for (const b of atual.bases) {
    let id = b.base?.id;
    if (!id) {
      id = randomUUID();
      await tx.$executeRaw`INSERT INTO public.sn_base_mensal
        (id,org_id,carteira_id,mes,natureza,mercado,rev,cobertura,valor,estado,fonte,memoria_fontes,autor_id,correlacao,hash_fonte)
        VALUES (${id}::uuid,${orgId}::uuid,${carteiraId}::uuid,${b.mes + '-01'}::date,${b.natureza},${b.mercado},1,
        ${json(b.cobertura)}::jsonb,${b.valor}::bigint,'CONFIRMADA',${b.fonte.fonteId ? 'DOCUMENTAL' : 'MANUAL'},${json(b.fonte)}::jsonb,${autor},${correlacao}::uuid,${hash(b.fonte)})`;
    }
    bases.push({ ...b, id });
  }
  const id = randomUUID(), rev = String(BigInt(anterior?.rev || 0) + 1n);
  const insumos = bases.map(b => ({ mes: b.mes + '-01', natureza: b.natureza, mercado: b.mercado }));
  const manifesto = { grupoEstabelecimentos: atual.grupo, calculoId: entrada.calculoId, insumosHash: atual.conteudoHash, insumos, prova_politica: hash(atual.politica) };
  const interno = atual.locais.reduce((s,l) => s + l.interno, 0), externo = atual.locais.reduce((s,l) => s + l.externo, 0);
  if (!Number.isSafeInteger(interno) || !Number.isSafeInteger(externo)) recusarSn('SN_TOTAL_FORA_DO_LIMITE');
  await tx.$executeRaw`INSERT INTO public.sn_composicao
    (id,org_id,carteira_id,pa,rev,anterior_id,matriz_id,estado,manifesto,regra,memoria,totais,receita_interna,receita_externa,hash,autor_id,correlacao,hash_fonte)
    VALUES (${id}::uuid,${orgId}::uuid,${carteiraId}::uuid,${pa}::date,${rev}::bigint,${anterior?.id || null}::uuid,${atual.ctx.vinculoId}::uuid,${estado},
    ${json(manifesto)}::jsonb,'SN_CALCULO_V1',${json({ calculo: snapshot.simulacaoSerpro, politica: atual.politica })}::jsonb,
    ${json({ receitaInterna: interno, receitaExterna: externo, dasSimulado: snapshot.dasSimuladoSerpro })}::jsonb,${interno}::bigint,${externo}::bigint,${digest},${autor},${correlacao}::uuid,${atual.hash})`;
  for (const p of participantes) await tx.$executeRaw`INSERT INTO public.sn_participante
    (org_id,carteira_id,pa,composicao_id,vinculo_id,local_id,papel,participacao,autor_id,correlacao,hash_fonte)
    VALUES (${orgId}::uuid,${carteiraId}::uuid,${pa}::date,${id}::uuid,${p.vinculo_id}::uuid,${p.local_id}::uuid,${p.papel},'INCLUIDO',${autor},${correlacao}::uuid,${atual.hash})`;
  for (const b of bases) await tx.$executeRaw`INSERT INTO public.sn_insumo
    (org_id,carteira_id,composicao_id,base_id,mes,natureza,mercado,autor_id,correlacao,hash_fonte)
    VALUES (${orgId}::uuid,${carteiraId}::uuid,${id}::uuid,${b.id}::uuid,${b.mes + '-01'}::date,${b.natureza},${b.mercado},${autor},${correlacao}::uuid,${atual.hash})`;
  return id;
}

export async function conferirReplayApuracaoSn(db, entrada, snapshot) {
  return transacaoSn(db, async tx => {
    const atual = await prepararApuracaoSn(tx, entrada);
    const { orgId, carteiraId } = atual.ctx;
    const [row] = await tx.$queryRaw`SELECT manifesto FROM public.sn_composicao WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
      AND pa=${entrada.competencia + '-01'}::date ORDER BY rev DESC LIMIT 1`;
    if (row?.manifesto?.calculoId !== snapshot.idempotencyKey || row.manifesto.insumosHash !== atual.conteudoHash) recusarSn('SN_REPLAY_NAO_COMPROVADO');
  });
}

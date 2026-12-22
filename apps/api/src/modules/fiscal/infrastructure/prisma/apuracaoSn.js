import { createHash, randomUUID } from 'node:crypto';
import { contextoSn, prepararGruposSn, lerGrupoSn, transacaoSn } from './persistenciaSn.js';
import { verificarConsolidacaoLocalSn } from './consolidacaoLocalSn.js';
import { insumosMensaisSn, parcelasLocaisSn, resolverAnexosSn, conferirBaseSn, consolidarParcelasBaseSn, revisaoBaseSn, recusarBaseSn, recusarSn, centavosSn } from '../../domain/insumosSn.js';
import { comPortasB31NaTransacao } from './comandoFs12.js';
import { prepararFs12ParaNovoCalculo } from '../../application/vincularFs12AoCalculo.js';
import { encryptSecret, decryptSecret } from '../../../../utils/crypto.js';

const canonico = v => Array.isArray(v) ? v.map(canonico) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, canonico(v[k])])) : v;
const hash = v => createHash('sha256').update(JSON.stringify(canonico(v))).digest('hex');
const json = v => JSON.stringify(v);

// Somente a preparação interna carrega esta prova; nunca faz parte do snapshot público.
export async function cifrarPreparacaoSn(entrada, prova, snapshotAnterior) {
  return encryptSecret(json({ finalidade: 'SN_SIMULAR_V1', entrada, prova, snapshotAnterior }));
}
export async function lerPreparacaoSn(cifrada, comando, preparacao) {
  if (typeof cifrada !== 'string' || !/^(kms-v1|v1):/.test(cifrada)) recusarSn('SN_PREPARO_AUSENTE');
  let dados;
  try { dados = JSON.parse(await decryptSecret(cifrada)); } catch { recusarSn('SN_PREPARO_INVALIDO'); }
  const e = dados?.entrada;
  if (dados?.finalidade !== 'SN_SIMULAR_V1' || !e || e.portalClientId !== comando.portalClientId
    || e.competencia !== comando.competencia || e.autorId !== comando.autorId
    || e.calculoId !== preparacao.calculoId || hash(dados.snapshotAnterior) !== hash(preparacao.snapshotAnterior)
    || hash(e.folhas) !== hash(preparacao.parametros.folhasSalario)
    || hash(e.rbt) !== hash(preparacao.calculoConfirmado.rbt12Base)) recusarSn('SN_PREPARO_INVALIDO');
  return dados;
}

export async function prepararApuracaoSn(db, entrada) {
  return transacaoSn(db, async tx => {
    // Refazer a leitura também no commit, sem reutilizar cache de prévia.
    await prepararGruposSn(tx, [entrada]);
    await verificarConsolidacaoLocalSn(tx, entrada);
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
      valorInterno: atividades.reduce((s,a) => s + centavosSn(a.valorInterno === undefined ? 0 : a.valorInterno), 0) / 100,
      valorExterno: atividades.reduce((s,a) => s + centavosSn(a.valorExterno === undefined ? 0 : a.valorExterno), 0) / 100 }];
    if (!grupo && !atividades.length && entrada.semMovimento !== true) recusarSn('SN_ZERO_NAO_CONFIRMADO');
    let provaFs12 = null;
    if (entrada.competencia >= '2026-11') {
      provaFs12 = await comPortasB31NaTransacao(tx, p => prepararFs12ParaNovoCalculo(entrada, { transacionar: fn => fn(p) }));
      if (entrada.fs12?.revisaoId !== provaFs12.revisaoFs12Id || entrada.fs12?.revisao !== provaFs12.revisaoFs12
        || entrada.fs12?.contextoHash !== provaFs12.contextoHash || entrada.fs12?.politicaVersao !== provaFs12.politicaVersao
        || hash(entrada.folhas) !== hash(provaFs12.serie.map(m => ({ pa: m.mes, valor: m.valorCentavos / 100 })))) recusarSn('SN_FS12_OBSOLETA');
    }
    const insumos = insumosMensaisSn({ ...entrada, provaFs12 });
    const dataReferencia = new Date(`${entrada.competencia}-01T00:00:00.000Z`);
    const catalogo = atividades.length ? await tx.atividadePgdasd.findMany({
      where: { idAtividade: { in: [...new Set(atividades.map(a => Number(a.idAtividade)))] },
        vigenciaInicio: { lte: dataReferencia },
        OR: [{ vigenciaFim: null }, { vigenciaFim: { gte: dataReferencia } }] },
      orderBy: { vigenciaInicio: 'desc' },
    }) : [];
    const resolvidas = resolverAnexosSn({ atividades, catalogo, insumos, rbt: entrada.rbt, competencia: entrada.competencia });
    const locais = parcelasLocaisSn({ ...entrada, grupoEstabelecimentos: distribuicao, atividades: resolvidas,
      totaisEstabelecimentos: totais, totaisConsolidados: grupo ? entrada.totaisConsolidados : totais[0] });
    const bases = [];
    for (const insumo of insumos) {
      const vigentes = await tx.$queryRaw`SELECT id::text,portal_id,papel FROM public.sn_vinculo WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
        AND situacao='ATIVO' AND daterange(inicio,fim,'[)') @> ${insumo.mes + '-01'}::date ORDER BY id`;
      const [base] = await tx.$queryRaw`SELECT id::text,rev::text,valor::text,estado,cobertura,hash_fonte,fs12_id
        FROM public.sn_base_mensal WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
        AND mes=${insumo.mes + '-01'}::date AND natureza=${insumo.natureza} AND mercado=${insumo.mercado} ORDER BY rev DESC LIMIT 1`;
      const matrizUnica = vigentes.length === 1 && vigentes[0].papel === 'MATRIZ' && vigentes[0].portal_id === entrada.portalClientId;
      let cobertura;
      if (insumo.natureza === 'RECEITA' && insumo.mes === entrada.competencia && entrada.rbt.politica.fase === 'PRIMEIRO_PERIODO') {
        cobertura = consolidarParcelasBaseSn(insumo, vigentes, locais.map(l => ({
          vinculo_id: membros.find(m => m.cnpj === l.cnpj).id,
          valor: insumo.mercado === 'INTERNO' ? l.interno : l.externo, hash: hash(l),
        })));
      } else if (insumo.natureza === 'RECEITA' && !matrizUnica) {
        // Última composição, sem retroceder a uma FECHADA substituída por rascunho.
        const parcelas = await tx.$queryRaw`WITH vigente AS (
          SELECT id,estado,rev FROM public.sn_composicao WHERE org_id=${orgId}::uuid AND carteira_id=${carteiraId}::uuid
            AND pa=${insumo.mes + '-01'}::date ORDER BY rev DESC LIMIT 1)
          SELECT p.vinculo_id::text,l.id::text AS local_id,l.rev::text AS revisao,c.id::text AS composicao_id,c.rev::text AS composicao_revisao,
            l.receita_interna::text,l.receita_externa::text,l.hash_fontes,l.hash_fonte
          FROM vigente c JOIN public.sn_participante p ON p.composicao_id=c.id
          JOIN public.sn_apuracao_local l ON l.id=p.local_id AND l.org_id=p.org_id AND l.carteira_id=p.carteira_id AND l.vinculo_id=p.vinculo_id AND l.pa=p.pa
          JOIN public.sn_vinculo v ON v.id=p.vinculo_id AND v.org_id=p.org_id AND v.carteira_id=p.carteira_id
          WHERE c.estado='FECHADA' AND p.org_id=${orgId}::uuid AND p.carteira_id=${carteiraId}::uuid
            AND p.pa=${insumo.mes + '-01'}::date AND p.participacao='INCLUIDO' AND l.suficiencia='COMPLETA'
            AND (l.movimento<>'SEM_MOVIMENTO' OR l.confirmacao_sem_movimento IS NOT NULL)
            AND v.situacao='ATIVO' AND daterange(v.inicio,v.fim,'[)') @> ${insumo.mes + '-01'}::date
            AND public.sn_acesso_portal(v.org_id,v.portal_id,true)
            AND NOT EXISTS (SELECT 1 FROM public.sn_apuracao_local n WHERE n.org_id=l.org_id AND n.carteira_id=l.carteira_id
              AND n.vinculo_id=l.vinculo_id AND n.pa=l.pa AND n.rev>l.rev) ORDER BY p.vinculo_id`;
        cobertura = consolidarParcelasBaseSn(insumo, vigentes, parcelas.map(p => ({ vinculo_id: p.vinculo_id,
          valor: insumo.mercado === 'INTERNO' ? p.receita_interna : p.receita_externa,
          local_id: p.local_id, revisao: p.revisao, hash: hash(p) })));
      } else if (matrizUnica && (insumo.natureza === 'RECEITA' || provaFs12)) {
        cobertura = consolidarParcelasBaseSn(insumo, vigentes, [{ vinculo_id: vigentes[0].id, valor: insumo.valor, hash: hash(insumo.fonte) }]);
      } else {
        // Folha agregada do portal não prova distribuição. Só reutilizar cobertura
        // já confirmada para a MESMA revisão imutável, sem atribuir tudo à matriz.
        if (!provaFs12 || base?.fs12_id !== provaFs12.revisaoFs12Id || base?.hash_fonte !== hash(insumo.fonte))
          recusarBaseSn('SN_FS12_COBERTURA_NAO_COMPROVADA', insumo);
        try { conferirBaseSn(base, insumo, vigentes); } catch { recusarBaseSn('SN_FS12_COBERTURA_NAO_COMPROVADA', insumo); }
        cobertura = consolidarParcelasBaseSn(insumo, vigentes, base.cobertura);
      }
      const hashFonte = insumo.natureza === 'FOLHA' ? hash(insumo.fonte) : hash({ fonte: insumo.fonte, cobertura });
      bases.push({ ...insumo, hashFonte, cobertura, ...revisaoBaseSn(base, insumo, cobertura, hashFonte) });
    }
    const prova = { ctx, grupo, membros, locais, bases, politica: entrada.rbt.politica, manifestoRbt: entrada.rbt.manifesto };
    const conteudo = { ...prova, bases: bases.map(({ base, anterior, cobertura, ...b }) => ({ ...b, cobertura: base?.cobertura || cobertura })) };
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
        (id,org_id,carteira_id,mes,natureza,mercado,rev,anterior_id,cobertura,valor,estado,fonte,memoria_fontes,fs12_id,autor_id,correlacao,hash_fonte)
        VALUES (${id}::uuid,${orgId}::uuid,${carteiraId}::uuid,${b.mes + '-01'}::date,${b.natureza},${b.mercado},${String(BigInt(b.anterior?.rev || 0) + 1n)}::bigint,${b.anterior?.id || null}::uuid,
        ${json(b.cobertura)}::jsonb,${b.valor}::bigint,'CONFIRMADA',${b.natureza === 'FOLHA' ? 'FS12' : b.fonte.fonteId ? 'DOCUMENTAL' : 'MANUAL'},${json(b.fonte)}::jsonb,${b.natureza === 'FOLHA' ? b.fonte.revisaoId : null},${autor},${correlacao}::uuid,${b.hashFonte})`;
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

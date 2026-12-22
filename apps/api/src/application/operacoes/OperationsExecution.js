import { janelaRbt12 } from '../../modules/fiscal/domain/composicaoHistoricaRbt12.js';
import { exigirGrupoEstabelecimentos } from '../../composition/grupoEstabelecimentosPgdas.js';
import { comDocumentosAutomaticosRbt12, conferirTextoDocumentoRbt12 } from '../../composition/composicaoRbt12.js';
import { conferirCalculoManualOperacoes } from './OperationsCalculationService.js';
import { contextoOrigemCalculo } from '../notas/apuracao/v2/RecuperacaoCalculo.js';
import { lerOperacao } from './OperationsService.js';
import { procuracaoPermitePgdas } from '../fiscal/serpro/pgdasDocumentos.js';
import { createHash } from 'node:crypto';
import { comContextoSerpro } from '../fiscal/serpro/serproCallContext.js';
import { completarDocumentosOperacao, motivosBloqueioDocumental } from './OperationsDocuments.js';
import { comVerificacaoTentativaAutomatica } from '../fiscal/automacaoCicloFiscalContext.js';
import { transmissaoAguardandoConfirmacao } from '../notas/apuracao/v2/CalculoConfirmado.js';

const fail = message => Object.assign(new Error(message), { status: 409 });
const digits = value => String(value || '').replace(/\D/g, '');
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' && !(value instanceof Date)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
// JSONB não conserva a ordem de inserção das propriedades. Comparar conteúdo,
// mantendo arrays ordenados e todos os campos, inclusive ids documentais.
const proofHash = value => createHash('sha256').update(JSON.stringify(canonical(value ?? null))).digest('hex');
const documentalFail = () => Object.assign(fail('A declaração ou sua evidência mudou. Confira os documentos antes de continuar.'), { code: 'AUTOMACAO_EMPRESA_VERIFICACAO_INDISPONIVEL' });
// Continuidade da consulta documental não comprova que o cálculo local foi enviado.
const estadoCompativelComDocumento = (snapshot, evidence) => snapshot?.estado === 'transmitida'
  || (evidence?.origem === 'CONSULTA_EXTERNA' && !snapshot?.numeroDeclaracao
    && ['calculada', 'fechada'].includes(evidence.estadoCalculo) && snapshot?.estado === evidence.estadoCalculo);
export function identidadeDocumental(circular) {
  return { id: circular?.id || null, portalClientId: circular?.portalClientId || null,
    competencia: circular?.competencia || null, numeroDeclaracao: circular?.pgdasNumeroDeclaracao || null,
    declaracaoFileId: circular?.pgdasDeclaracaoFileId || null, reciboFileId: circular?.pgdasReciboFileId || null };
}

async function conferirSerieDocumental(snapshot, circular, portal, competencia) {
  const base = snapshot?.simulacaoSerpro?._rbt12Base || snapshot?.simulacaoSerpro?._portalCalculo?.rbt12Base || snapshot?.simulacaoSerpro?._portalCalculo?.preparacaoAutomatica?.prova?.rbt;
  const periodos = janelaRbt12(competencia, base?.evidencia?.contextoTributario?.inicioAtividade);
  const corrente = base?.origem === 'RECEITA_CORRENTE_COMPROVADA';
  if ((!corrente && !['EXTRATO_PGDAS', 'COMPOSICAO_MANUAL'].includes(base?.origem)) || base.elegivelCalculo !== true || !base.manifesto || !Array.isArray(base.detalhePorMes)) throw documentalFail();
  const serie = rows => periodos.map(pa => {
    const values = rows.filter(row => row.pa === pa).map(row => [row.valorInterno, row.valorExterno]);
    if (!values.length || values.some(v => v.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0))
      || values.some(v => proofHash(v) !== proofHash(values[0]))) throw documentalFail();
    return { pa, valorInterno: values[0][0], valorExterno: values[0][1] };
  });
  if (base.detalhePorMes.length !== periodos.length) throw documentalFail();
  let provaCorrente = null;
  if (corrente) {
    const vinculo = snapshot.simulacaoSerpro?._portalCalculo;
    provaCorrente = base.evidencia?.receitaAtual;
    const vinculada = vinculo?.rbt12Base || vinculo?.preparacaoAutomatica?.prova?.rbt;
    if (periodos.length !== 1 || periodos[0] !== competencia || base.politica?.fase !== 'PRIMEIRO_PERIODO'
      || base.evidencia?.portalClientId !== portal.id || base.evidencia?.competencia !== competencia
      || provaCorrente?.portalClientId !== portal.id || provaCorrente?.competencia !== competencia
      || !['FORMULARIO_ATUAL','COLETA_ADN_CONFERIDA'].includes(provaCorrente?.origem)
      || !/^[a-f0-9]{64}$/.test(provaCorrente?.revisao || '') || !/^[a-f0-9]{64}$/.test(provaCorrente?.contextoHash || '')
      || provaCorrente.contextoHash !== vinculo?.contextoOrigem?.hash
      || (vinculada && proofHash(vinculada) !== proofHash(base))
      || proofHash(serie([{ pa: competencia, valorInterno: provaCorrente.valorInterno, valorExterno: provaCorrente.valorExterno }])) !== proofHash(serie(base.detalhePorMes))) throw documentalFail();
  }
  const atual = await conferirTextoDocumentoRbt12({ portalClientId: portal.id, cnpj: digits(portal.cnpj), competencia,
    id: circular.metadata?.pgdasHistoricoId || circular.id, numeroDeclaracao: String(circular.pgdasNumeroDeclaracao), situacao: 'VIGENTE',
    metadata: circular.metadata || null, storageKey: circular.pgdasDeclaracaoFileId || null, rawText: circular.metadata?.parsedPgdas?.rawText || null }, periodos, { somenteReceitaAtual: corrente });
  const valores = serie(base.detalhePorMes);
  if (proofHash(serie(atual.receitas)) !== proofHash(valores)) throw documentalFail();
  const baseHash = proofHash(corrente ? { serie: valores, provaCorrente } : valores);
  return { baseHash, manifesto: base.manifesto };
}
// Evidência suplementar da mesma tentativa; nunca substitui a prova fiscal original.
export async function conferirEvolucaoDocumental(db, { companyId, competencia, releaseId, calculoId, calculationProof, modoHistorico = false }) {
  const saved = (await db.appSetting.findUnique({ where: { key: `operations_execution:${companyId}:${competencia}:${releaseId}` } }))?.value;
  const evidence = saved?.evolucaoDocumental;
  if (!evidence) return null;
  const circular = await db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
  const portal = await db.portalClient.findUnique({ where: { id: companyId } });
  const snapshot = await db.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
  if (saved.status !== (modoHistorico ? 'DONE' : 'RUNNING') || saved.companyId !== companyId || saved.competencia !== competencia
    || evidence.releaseId !== releaseId || evidence.calculoId !== calculoId || evidence.proofHash !== proofHash(calculationProof)
    || !estadoCompativelComDocumento(snapshot, evidence) || snapshot.idempotencyKey !== calculoId
    || proofHash(snapshot.simulacaoSerpro?._portalCalculo) !== evidence.proofHash
    || (snapshot.numeroDeclaracao && snapshot.numeroDeclaracao !== evidence.documento.numeroDeclaracao)
    || evidence.cnpj !== digits(portal?.cnpj) || !(circular?.pgdasNumeroDeclaracao && circular?.pgdasDeclaracaoFileId && circular?.pgdasReciboFileId)
    || proofHash(evidence.documento) !== proofHash(identidadeDocumental(circular))) throw documentalFail();
  if (evidence.contextoDocumental) {
    const bridge = evidence.contextoDocumental;
    const state = (await db.appSetting.findUnique({ where: { key: `operations:v1:${companyId}:${competencia}` } }))?.value;
    const atual = await contextoOrigemCalculo({ portalClientId: companyId, competencia }, db);
    const serie = await conferirSerieDocumental(snapshot, circular, portal, competencia);
    if (bridge.antes !== state?.contextHash || bridge.antes !== calculationProof?.contextoOrigem?.hash
      || bridge.depois !== atual.hash || bridge.demaisFatos !== atual.hashSemDocumentoPa
      || bridge.serie !== serie.baseHash || bridge.manifestoBase !== serie.manifesto
      || bridge.manifestoBase !== calculationProof?.contextoOrigem?.manifestoRbt12) throw documentalFail();
  }
  return evidence;
}
export async function conferirExecucao(db, { companyId, competencia, userId, isAdmin, contextHash, releaseId, calculoId, calculationProof, despachoDocumental = false }, procurador) {
  await exigirGrupoEstabelecimentos({portalClientId:companyId,competencia,autorId:userId,grupoEstabelecimentos:calculationProof?.formulario?.grupoEstabelecimentos},db);
  await conferirCalculoManualOperacoes(db, companyId, competencia, { autorId: userId });
  if (!isAdmin) {
    const access = await db.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId, userId: String(userId) } } });
    if (access?.status !== 'ACTIVE' || !['ACCOUNTANT', 'FIRM_ADMIN'].includes(access.role)) throw fail('Acesso à empresa alterado. Execução bloqueada.');
  }
  if (await db.pendenciaPosFechamento.count({ where: { portalClientId: companyId, competencia, resolvida: false } })) throw fail('Nota ou evento posterior à apuração. Revise a competência antes de transmitir.');
  const context = await contextoOrigemCalculo({ portalClientId: companyId, competencia }, db);
  if (context.hash !== contextHash) {
    if (!despachoDocumental) throw fail('Os dados fiscais mudaram após a confirmação. Confira novamente.');
    const evidence = await conferirEvolucaoDocumental(db, { companyId, competencia, releaseId, calculoId, calculationProof });
    if (evidence?.contextoDocumental?.antes !== contextHash || evidence.contextoDocumental.depois !== context.hash) throw documentalFail();
  }
  const stored = (await db.appSetting.findUnique({ where: { key: `serpro_procuration_status:${companyId}` } }))?.value;
  const age = Date.now() - new Date(stored?.checkedAt).getTime();
  if (!procuracaoPermitePgdas(stored) || !(new Date(stored?.validUntil).getTime() > Date.now()) || !(age >= 0 && age < 86400000)
    || digits(stored?.cnpj) !== context.contribuinteCnpj || digits(stored?.procuradorCnpj) !== digits(procurador)) throw fail('Procuração válida para PGDAS-D não comprovada. Atualize a procuração na empresa antes de liberar; nenhuma consulta fiscal foi iniciada.');
}

// Apenas a ação explícita aceita executa. Tentativa registrada jamais é repetida em polling/startup.
export async function executarOperacao(db, args, deps = {}) {
  return comDocumentosAutomaticosRbt12(db, [args.companyId], args.competencia, () => executarOperacaoPreparada(db, args, deps), { autorId: args.userId });
}
async function executarOperacaoPreparada(db, args, deps) {
  const { companyId, competencia, userId, revision } = args;
  const runtime = deps.credentials || (await import('../fiscal/serpro/SerproRuntimeSettings.js')).getResolvedSerproCredentials;
  const transmit = deps.transmit || (await import('../notas/apuracao/v2/FechamentoService.js')).transmitirFechamento;
  const procurador = (await runtime()).certificate.document;
  const claim = await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`operations:v1:${companyId}:${competencia}`}))::text`;
    const state = (await tx.appSetting.findUnique({ where: { key: `operations:v1:${companyId}:${competencia}` } }))?.value;
    if (!state?.releaseId) throw fail('Nenhuma liberação disponível.');
    const key = `operations_execution:${companyId}:${competencia}:${state.releaseId}`;
    if (await tx.appSetting.findUnique({ where: { key } })) throw fail('Esta liberação já teve uma tentativa. Confira o resultado em Tarefas; não haverá reenvio automático.');
    const current = await lerOperacao(tx, companyId, competencia, { rootDb: db, fiscalDb: tx, autorId: userId });
    if (current.status !== 'RELEASED' || current.revision !== revision || current.blocked) throw fail(current.blocked || 'A liberação mudou. Atualize antes de executar.');
    const context = await contextoOrigemCalculo({ portalClientId: companyId, competencia }, tx);
    const calculation = await tx.apuracaoSnapshot?.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
    const guardArgs = { ...args, contextHash: context.hash, releaseId: state.releaseId, calculoId: current.calculation.calculoId, calculationProof: calculation?.simulacaoSerpro?._portalCalculo };
    await conferirExecucao(tx, guardArgs, procurador);
    await deps.beforeDispatch?.(tx);
    const circular = await tx.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });

    const value = { companyId, competencia, userId: String(userId), status: 'RUNNING', startedAt: new Date().toISOString() };
    await tx.appSetting.create({ data: { key, value } });
    return { key, value, releaseId: state.releaseId, estadoCalculo: calculation?.estado, calculationProofHash: proofHash(calculation?.simulacaoSerpro?._portalCalculo), calculoId: current.calculation.calculoId, guardArgs, contextoAntes: context, declaracaoComprovada: Boolean(circular?.pgdasNumeroDeclaracao) };
  }, { isolationLevel: 'Serializable', timeout: 20000 });
  const registrarEvolucaoDocumental = ({ before, result }) => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`operations:v1:${companyId}:${competencia}`}))::text`;
    const saved = (await tx.appSetting.findUnique({ where: { key: claim.key } }))?.value;
    const state = (await tx.appSetting.findUnique({ where: { key: `operations:v1:${companyId}:${competencia}` } }))?.value;
    const snapshot = await tx.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
    const circular = await tx.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
    const portal = await tx.portalClient.findUnique({ where: { id: companyId } });
    const document = identidadeDocumental(circular), returned = identidadeDocumental(result?.circular);
    const procedencia = snapshot?.estado === 'transmitida' ? {} : { origem: 'CONSULTA_EXTERNA', estadoCalculo: claim.estadoCalculo };
    if (saved?.status !== 'RUNNING' || state?.status !== 'RELEASED' || state.releaseId !== claim.releaseId || state.contextHash !== claim.guardArgs.contextHash
      || snapshot?.idempotencyKey !== claim.calculoId || !estadoCompativelComDocumento(snapshot, procedencia)
      || proofHash(snapshot.simulacaoSerpro?._portalCalculo) !== claim.calculationProofHash
      || result?.company?.id !== companyId || !digits(portal?.cnpj) || digits(result.company.cnpj) !== digits(portal.cnpj)
      || document.portalClientId !== companyId || document.competencia !== competencia || !(circular?.pgdasNumeroDeclaracao && circular?.pgdasDeclaracaoFileId && circular?.pgdasReciboFileId)
      || proofHash(document) !== proofHash(returned) || String(result?.dados?.numeroDeclaracao || '') !== String(document.numeroDeclaracao)
      || result?.files?.declaracaoFileId !== document.declaracaoFileId || result?.files?.reciboFileId !== document.reciboFileId
      || (before.id && before.id !== document.id) || (before.numeroDeclaracao && before.numeroDeclaracao !== document.numeroDeclaracao)
      || (snapshot.numeroDeclaracao && snapshot.numeroDeclaracao !== document.numeroDeclaracao)) throw documentalFail();
    const evidence = { ...procedencia, releaseId: claim.releaseId, calculoId: claim.calculoId, proofHash: proofHash(snapshot.simulacaoSerpro?._portalCalculo),
      cnpj: digits(portal.cnpj), before, documento: document, recordedAt: new Date().toISOString() };
    const depois = await contextoOrigemCalculo({ portalClientId: companyId, competencia }, tx);
    if (depois.hash !== claim.contextoAntes.hash) {
      if (!claim.contextoAntes.hashSemDocumentoPa || claim.contextoAntes.hashSemDocumentoPa !== depois.hashSemDocumentoPa) throw documentalFail();
      const anteriores = claim.contextoAntes.fontesDocumentoPa, posteriores = depois.fontesDocumentoPa;
      if (!Array.isArray(anteriores) || !Array.isArray(posteriores)
        || anteriores.some(f => !posteriores.some(p => proofHash(p) === proofHash(f)))) throw documentalFail();
      const novas = posteriores.filter(p => !anteriores.some(f => proofHash(p) === proofHash(f)));
      if (novas.length !== 1 || novas[0][0] !== (circular.metadata?.pgdasHistoricoId || circular.id)
        || novas[0][1] !== competencia || novas[0][2] !== String(document.numeroDeclaracao)
        || novas[0][3] !== 'VIGENTE' || novas[0][4] !== document.declaracaoFileId) throw documentalFail();
      const serie = await conferirSerieDocumental(snapshot, circular, portal, competencia);
      if (serie.manifesto !== claim.contextoAntes.manifestoRbt12) throw documentalFail();
      evidence.contextoDocumental = { antes: claim.contextoAntes.hash, depois: depois.hash,
        demaisFatos: depois.hashSemDocumentoPa, serie: serie.baseHash, manifestoBase: serie.manifesto };
    }
    if (saved.evolucaoDocumental) {
      if (proofHash(saved.evolucaoDocumental.documento) !== proofHash(document)) throw documentalFail();
      return;
    }
    await tx.appSetting.update({ where: { key: claim.key }, data: { value: { ...saved, evolucaoDocumental: evidence } } });
  }, { isolationLevel: 'Serializable', timeout: 20000 });
  const finish = patch => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`operations:v1:${companyId}:${competencia}`}))::text`;
    const saved = (await tx.appSetting.findUnique({ where: { key: claim.key } }))?.value;
    if (saved?.status !== 'RUNNING' || saved.startedAt !== claim.value.startedAt) throw documentalFail();
    await tx.appSetting.update({ where: { key: claim.key }, data: { value: { ...saved, ...patch, finishedAt: new Date().toISOString() } } });
  });
  try {
    const run = () => comContextoSerpro({ origem: 'operacoes:liberacao', userId, forcar: false, registrarEvolucaoDocumental }, async () => {
      await conferirExecucao(db, claim.guardArgs, procurador);
      if (claim.declaracaoComprovada) return { ok: true, jaDeclarado: true, posTransmissao: await completarDocumentosOperacao(db, { portalClientId: companyId, competencia }, deps.documents) };
      return transmit({ portalClientId: companyId, competencia, userId,
        calculoId: claim.calculoId, somenteDocumentosFaltantes: true, antesDeTransmitir: () => conferirExecucao(db, claim.guardArgs, procurador) });
    });
    const result = deps.beforeDispatch
      ? await comVerificacaoTentativaAutomatica({ portalClientId: companyId, competencia, verificar: async ({ db: tx, despacho }) => {
        const despachoDocumental = despacho?.rota === '/Emitir' && ['GERARDAS12', 'GERARDASCOBRANCA17'].includes(despacho?.idServico);
        await conferirExecucao(tx, { ...claim.guardArgs, despachoDocumental }, procurador);
        await deps.beforeDispatch(tx, { despachoDocumental });
      } }, run)
      : await run();
    if (transmissaoAguardandoConfirmacao(result)) throw Object.assign(fail('Transmissão aguardando confirmação. Confira a situação da transmissão.'), { code: 'TRANSMISSAO_RESULTADO_INCERTO' });
    if (result?.ok !== true) throw fail('A execução não confirmou o resultado. Confira a apuração antes de uma nova ação.');
    const missing = Object.values(result.posTransmissao || {}).some(r => r?.skipped || r?.ok === false);
    const blockingReason = Object.values(result.posTransmissao || {}).map(r => motivosBloqueioDocumental[r?.code]).find(Boolean);
    await finish({ status: 'DONE', documentos: result.posTransmissao || null, message: blockingReason || (missing ? 'Apuração processada, mas há documentos faltantes. Confira Tarefas e Guias; não será feita nova consulta automaticamente.' : null) });
    return result;
  } catch (error) {
    const pendente = ['TRANSMISSAO_RESULTADO_INCERTO', 'TRANSMISSAO_PENDENTE_CONFERENCIA', 'FS12_TENTATIVA_PENDENTE'].includes(error?.code);
    await finish({ status: 'ATTENTION', message: pendente ? 'Transmissão aguardando confirmação. Confira a situação da transmissão.' : motivosBloqueioDocumental[error?.code] || 'Confira o resultado e os documentos antes de nova ação. A tentativa não será repetida automaticamente.' }).catch(() => {});
    throw error;
  }
}

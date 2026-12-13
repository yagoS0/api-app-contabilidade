import { conferirEvolucaoDocumental } from './OperationsExecution.js';
import { autorizarLeituraGrupo } from '../../composition/grupoEstabelecimentosPgdas.js';
import { comDocumentosAutomaticosRbt12 } from '../../composition/composicaoRbt12.js';
import { regimeComprovado } from './OperationsEligibility.js';
import { conferirCalculoManualOperacoes } from './OperationsCalculationService.js';
import { avaliarAptidaoFiscalOperacoes, clienteLeituraFs12 } from '../../composition/execucaoFs12.js';
import { validarUsoFs12DoCalculo } from '../../composition/fs12DoCalculo.js';
import { createHash } from 'node:crypto';
import { contextoOrigemCalculo, recuperarCalculo } from '../notas/apuracao/v2/RecuperacaoCalculo.js';
import { conferirProvaAutomatica } from '../notas/apuracao/v2/PreparacaoAutomaticaSimples.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const keyFor = (id, competencia) => `operations:v1:${id}:${competencia}`;
export function validarCompetencia(competencia) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(competencia || '')) throw fail('Competência inválida.', 422);
}

// Estado operacional independente. Nunca escreve em apuração, fechamento, guia ou Calendário.
export async function lerOperacao(db, companyId, competencia, { rootDb = db, fiscalDb = rootDb, autorId, avaliarFiscal = avaliarAptidaoFiscalOperacoes, conferirProva = conferirProvaAutomatica, validarVinculo = validarUsoFs12DoCalculo } = {}) {
  validarCompetencia(competencia);
  await autorizarLeituraGrupo({portalClientId:companyId,competencia,autorId},fiscalDb,db);
  const contexto = await contextoOrigemCalculo({ portalClientId: companyId, competencia }, db);
  const [snapshot, pending, saved] = await Promise.all([
    db.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } }),
    db.pendenciaPosFechamento.findMany({ where: { portalClientId: companyId, competencia, resolvida: false }, orderBy: { id: 'asc' }, select: { id: true, motivo: true, observacoes: true, createdAt: true } }),
    db.appSetting.findUnique({ where: { key: keyFor(companyId, competencia) } }),
  ]);
  let aptidaoFiscal = null;
  if (competencia >= '2026-11') {
    const portal = await db.portalClient.findUnique({ where: { id: companyId } });
    const [history, cadastro, company] = await Promise.all([
      portal?.companyId ? db.regimeHistorico.findMany({ where: { companyId: portal.companyId }, orderBy: { vigenciaInicio: 'asc' } }) : [],
      db.cadastroFiscal.findUnique({ where: { portalClientId: companyId } }),
      portal?.companyId ? db.company.findUnique({ where: { id: portal.companyId } }) : null,
    ]);
    if (regimeComprovado(history, competencia, cadastro, company) === 'SIMPLES') {
      try { aptidaoFiscal = await avaliarFiscal({ portalClientId: companyId, competencia, calculoId: snapshot?.idempotencyKey, autorId }, { db: fiscalDb }); }
      catch (error) {
        if (Number(error.status || error.statusCode) !== 403) throw error;
        aptidaoFiscal = { portalClientId: companyId, competencia, capacidades: { calcular: false, transmitir: false, retificar: false, reconciliar: false }, impedimentos: [{ code: 'ACESSO_INSUFICIENTE', mensagem: 'Seu acesso não permite conferir a aptidão fiscal.' }] };
      }
    }
  }
  const fingerprint = hash([contexto.hash, snapshot, pending.map(p => p.id), ...(aptidaoFiscal ? [aptidaoFiscal.fs12] : [])]);
  const state = saved?.value || { status: 'PENDING', schedule: null };
  let preparacaoAtual, proofError;
  if (snapshot?.simulacaoSerpro?._portalCalculo?.origemCalculo === 'AUTOMATICO_SIMPLES' || String(snapshot?.idempotencyKey || '').startsWith('fech:auto:')) {
    try {
      if (typeof rootDb.$transaction !== 'function') throw fail('Raiz de leitura indisponível.');
      preparacaoAtual = await conferirProva(snapshot, { portalClientId: companyId, competencia }, { db: rootDb });
      // A captura RR independente não pode validar outra versão que a do consumidor.
      const atual = await rootDb.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
      if (!preparacaoAtual || preparacaoAtual.contexto.hash !== contexto.hash || hash(atual) !== hash(snapshot)) throw fail('Prova alterada.');
    } catch { proofError = 'A prova do preparo automático não foi confirmada. Confira a tentativa antes de continuar.'; }
  }
  const recovery = proofError ? { calculoRecuperacaoMotivo: proofError } : recuperarCalculo(snapshot, { portalClientId: companyId, competencia, contextoOrigem: contexto, cnpj: contexto.contribuinteCnpj, regimeApuracao: contexto.regimeApuracao, preparacaoAtual });
  const historico = aptidaoFiscal?.fiscal?.calculoHistorico;
  const historicoComprovado = aptidaoFiscal?.fiscal?.estado === 'CONFIRMADA'
    && historico?.somenteLeitura === true && historico.autorizaEfeitoFiscal === false
    && historico.portalClientId === companyId && historico.competencia === competencia
    && historico.comandoId === aptidaoFiscal.fiscal.comandoId && snapshot?.estado === 'transmitida'
    && historico.calculoId === snapshot.idempotencyKey
    && typeof historico.dasValor === 'number' && Number.isFinite(historico.dasValor) && historico.dasValor >= 0;
  // Keep command blocking intact. Consumers distinguish a completed fiscal fact
  // from an error without treating historical values as new-action authority.
  const blockingForNewActionOnly = Boolean(historicoComprovado && !pending.length && !aptidaoFiscal.impedimentos?.length);
  let fiscalBlock = null;
  // Apenas novas ações dependentes de cálculo; histórico transmitido/documental
  // mantém seu caminho. A guarda final também cobre liberações antigas e lotes.
  if (aptidaoFiscal && aptidaoFiscal.capacidades?.transmitir !== true) {
    fiscalBlock = aptidaoFiscal.impedimentos?.map(p => typeof p === 'string' ? p : p.mensagem).join(' ') || aptidaoFiscal.fiscal?.motivo || 'Transmissão não autorizada para o contexto atual.';
  }
  const blocked = pending.length ? 'Há notas ou eventos posteriores à apuração. Revise as pendências da competência.'
    : fiscalBlock ? fiscalBlock
    : !recovery.calculoRecuperavel ? recovery.calculoRecuperacaoMotivo || 'Abra a apuração para conferir um cálculo válido antes de confirmar.' : null;
  // Human review does not dispatch. Only an explicitly identified custody outage
  // can differ from the legacy dispatch guard, and only with a currently valid
  // fiscal calculation/link. Unknown codes, missing evidence and uncertainty fail closed.
  let confirmationBlocked = blocked;
  const custodyOnly = aptidaoFiscal?.impedimentos?.length > 0
    && aptidaoFiscal.impedimentos.every(p => p?.code === 'FS12_CUSTODIA_INDISPONIVEL');
  if (!pending.length && recovery.calculoRecuperavel && custodyOnly
    && aptidaoFiscal.fs12?.situacao === 'CONFIRMADA'
    && aptidaoFiscal.fiscal?.estado === 'NAO_TRANSMITIDA'
    && ['calculada', 'fechada'].includes(snapshot?.estado) && snapshot.idempotencyKey) {
    try {
      await validarVinculo({ portalClientId: companyId, competencia, calculoId: snapshot.idempotencyKey, autorId },
        { db: clienteLeituraFs12(fiscalDb), tx: typeof fiscalDb.$transaction === 'function' ? undefined : fiscalDb });
      confirmationBlocked = null;
    } catch { /* The original refusal remains, including ACL/revision/link failures. */ }
  }
  const execution = state.releaseId ? (await db.appSetting.findUnique({ where: { key: `operations_execution:${companyId}:${competencia}:${state.releaseId}` } }))?.value : null;
  let evolucaoHistorica = false;
  if (execution?.status === 'DONE' && !pending.length && state.contextHash !== contexto.hash) {
    try {
      const evidence = await conferirEvolucaoDocumental(db, { companyId, competencia, releaseId: state.releaseId,
        calculoId: snapshot?.idempotencyKey, calculationProof: snapshot?.simulacaoSerpro?._portalCalculo, modoHistorico: true });
      evolucaoHistorica = evidence?.contextoDocumental?.antes === state.contextHash && evidence.contextoDocumental.depois === contexto.hash;
    } catch { /* Histórico só permanece concluído com a evolução nominal integralmente comprovada. */ }
  }
  const status = execution?.status === 'DONE' ? (pending.length || (state.contextHash !== contexto.hash && !evolucaoHistorica) ? 'INVALIDATED' : 'EXECUTED')
    : execution ? 'ATTENTION' : ['CONFIRMED', 'RELEASED'].includes(state.status) && (state.fingerprint !== fingerprint || (state.status === 'CONFIRMED' ? confirmationBlocked : blocked)) ? 'INVALIDATED' : state.status;
  return { companyId, competencia, aptidaoFiscal, fingerprint, revision: hash([state, fingerprint]), status, schedule: state.schedule,
    changedAt: state.changedAt || null, blocked, confirmationBlocked, blockingForNewActionOnly, pending, execution: execution ? { status: execution.status, message: execution.message || null } : null,
    calculation: historicoComprovado ? historico : recovery.calculoRecuperavel || recovery.calculoSalvo || null };
}

export async function salvarOperacao(db, companyId, competencia, userId, input, { isAdmin = false, transaction = null, rootDb = db } = {}) {
  validarCompetencia(competencia);
  const { action, expectedRevision, requestId, schedule } = input || {};
  if (!['confirm', 'review', 'release', 'schedule'].includes(action) || !/^[a-f0-9]{64}$/.test(expectedRevision || '') || !/^[\w-]{8,100}$/.test(requestId || '')) throw fail('Atualize os dados e confira a ação escolhida.', 422);
  if (action === 'schedule' && schedule !== null && (!/^20\d{2}-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/.test(schedule || '') || !Number.isFinite(Date.parse(`${schedule}:00Z`)) || new Date(`${schedule}:00Z`).toISOString().slice(0, 16) !== schedule)) throw fail('Informe uma data e horário válidos.', 422);
  const requestKey = `operations_request:${userId}:${requestId}`;
  const requestHash = hash([companyId, competencia, action, expectedRevision, schedule ?? null]);
  const write = async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${keyFor(companyId, competencia)}))::text`;
    if (!isAdmin) {
      const access = await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId, userId: String(userId) } } });
      if (access?.status !== 'ACTIVE' || !['ACCOUNTANT', 'FIRM_ADMIN'].includes(access.role)) throw fail('Seu acesso não permite alterar esta empresa.', 403);
    }
    const previousRequest = await tx.appSetting.findUnique({ where: { key: requestKey } });
    if (previousRequest) {
      if (previousRequest.value.hash !== requestHash) throw fail('Solicitação já utilizada para outra alteração.');
      return previousRequest.value.result;
    }
    if (['confirm', 'release'].includes(action)) await conferirCalculoManualOperacoes(tx, companyId, competencia, { autorId: userId });
    const before = await lerOperacao(tx, companyId, competencia, { rootDb, fiscalDb: tx, autorId: userId });
    if (action !== 'schedule' && before.execution && before.execution.status !== 'DONE') throw fail('Há uma tentativa em andamento ou a conferir. Consulte Tarefas e a central de apuração antes de nova ação.');
    if (before.revision !== expectedRevision) throw fail('Os dados mudaram. Atualize e confira novamente antes de continuar.');
    if (action === 'confirm' && before.confirmationBlocked) throw fail(before.confirmationBlocked);
    if (action === 'release' && before.blocked) throw fail(before.blocked);
    if (action === 'release' && before.status !== 'CONFIRMED') throw fail('Confirme os dados atuais antes de liberar.');
    const savedState = (await tx.appSetting.findUnique({ where: { key: keyFor(companyId, competencia) } }))?.value;
    const context = await contextoOrigemCalculo({ portalClientId: companyId, competencia }, tx);
    const value = { status: action === 'schedule' ? savedState?.status || before.status : { confirm: 'CONFIRMED', review: 'IN_REVIEW', release: 'RELEASED' }[action],
      releaseId: action === 'release' ? requestId : action === 'schedule' ? savedState?.releaseId || null : null,
      contextHash: action === 'schedule' ? savedState?.contextHash || context.hash : context.hash,
      fingerprint: before.fingerprint, schedule: action === 'schedule' ? schedule : before.schedule,
      changedAt: new Date().toISOString(), changedBy: String(userId) };
    await tx.appSetting.upsert({ where: { key: keyFor(companyId, competencia) }, create: { key: keyFor(companyId, competencia), value }, update: { value } });
    const result = await lerOperacao(tx, companyId, competencia, { rootDb, fiscalDb: tx, autorId: userId });
    await tx.appSetting.create({ data: { key: requestKey, value: { hash: requestHash, companyId, competencia, action, userId: String(userId), before, result } } });
    return result;
  };
  return transaction ? write(transaction) : comDocumentosAutomaticosRbt12(db, [companyId], competencia, () => db.$transaction(write, { isolationLevel: 'Serializable', timeout: 20000 }), { autorId: userId });
}

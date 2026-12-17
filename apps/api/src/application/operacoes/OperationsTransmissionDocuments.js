import { criarLeitorDownloadDocumentoPgdas } from '../../composition/documentosPgdas.js';
import { autorizarHistoricoSn } from '../../composition/custodiaSn.js';
import { arquivoHistoricoPgdas, listarHistoricoPgdas, baixarArquivoHistoricoPgdas } from '../fiscal/serpro/PgdasHistoricoService.js';

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const money = value => !['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
export function validateTransmissionContext(companyId, competencia) {
  if (typeof companyId !== 'string' || !companyId || companyId.length > 100 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia || '')) throw fail('Empresa ou competência inválida.');
}

// Only an immutable history record AND the persisted execution proof establish
// this relationship. The mutable snapshot/circular must never supply old values.
export async function readTransmissionDocuments(db, companyId, competencia, { verificarDisponibilidade = true, autorId } = {}) {
  validateTransmissionContext(companyId, competencia);
  await autorizarHistoricoSn({ portalClientId: companyId, competencia, autorId }, db);
  const prefix = `operations_execution:${companyId}:${competencia}:`;
  const [executions, history] = await Promise.all([
    db.appSetting.findMany({ where: { key: { startsWith: prefix } }, select: { key: true, value: true }, orderBy: [{ createdAt: 'desc' }, { key: 'desc' }], take: 101 }),
    db.appSetting.findMany({ where: { key: { startsWith: `pgdas_historico:${companyId}:${competencia}:` } }, select: { key: true, value: true }, orderBy: [{ createdAt: 'desc' }, { key: 'desc' }], take: 501 }),
  ]);
  const versions = history.slice(0, 500).filter(r => r.key === `pgdas_historico:${companyId}:${competencia}:${r.value?.id}`).map(r => r.value).filter(v => v?.companyId === companyId && v.competencia === competencia && hash(v.id) && !v.legado);
  const items = [], unavailable = [];
  const confirmations = await db.appSetting.findMany({ where: { key: { startsWith: 'operations_request:' }, value: { path: ['companyId'], equals: companyId } }, orderBy: [{ createdAt: 'desc' }, { key: 'desc' }], take: 101 });
  const confirmed = confirmations.slice(0,100).map(r => r.value).find(v => v?.companyId === companyId && v.competencia === competencia && v.action === 'confirm'
    && v.result?.companyId === companyId && v.result?.competencia === competencia && v.result?.status === 'CONFIRMED' && v.result?.changedAt && v.userId && v.result?.fingerprint);
  const confirmation = confirmed ? { at: confirmed.result.changedAt, by: confirmed.userId, fingerprint: confirmed.result.fingerprint } : null;
  for (const record of executions.slice(0, 100)) {
    const execution = record.value, proof = execution?.evolucaoDocumental, document = proof?.documento;
    if (execution?.companyId !== companyId || execution.competencia !== competencia) continue;
    const valid = typeof proof?.releaseId === 'string' && proof.releaseId && record.key === prefix + proof.releaseId
      && typeof proof.calculoId === 'string' && proof.calculoId && hash(proof.proofHash)
      && document?.portalClientId === companyId && document.competencia === competencia
      && typeof document.numeroDeclaracao === 'string' && document.numeroDeclaracao && typeof document.declaracaoFileId === 'string' && document.declaracaoFileId;
    const matches = valid ? versions.filter(v => String(v.numeroDeclaracao) === String(document.numeroDeclaracao)
      && v.declaracaoFileId === document.declaracaoFileId && (v.reciboFileId || null) === (document.reciboFileId || null)) : [];
    if (matches.length !== 1) {
      unavailable.push({ estado: 'INDISPONIVEL', motivo: 'Vínculo imutável entre execução, revisão e documentos não comprovado.' });
      continue;
    }
    const version = matches[0];
    try { await autorizarHistoricoSn({ portalClientId: companyId, competencia, autorId, numeroDeclaracao: version.numeroDeclaracao }, db); }
    catch (error) {
      if (error.code !== 'SN_LEITURA_SEM_PROVA') throw error;
      unavailable.push({ estado: 'INDISPONIVEL', motivo: 'Versão sem prova documental autorizável.' });
      continue;
    }
    items.push({ companyId, competencia, releaseId: proof.releaseId, calculoId: proof.calculoId, proofHash: proof.proofHash,
      versionId: version.id, numeroDeclaracao: version.numeroDeclaracao, receitaBruta: money(version.receitaBruta), dasTotal: money(version.dasTotal),
      registradaEm: proof.recordedAt || null, estadoExecucao: execution.status || null,
      documentos: { extrato: Boolean(version.declaracaoFileId), recibo: Boolean(version.reciboFileId) } });
  }
  // Historical consultation is independent of execution/FS12 causality. Keep it in
  // a separate collection so existing consumers cannot promote it to execution proof.
  const historical = await listarHistoricoPgdas(companyId, competencia, db, { verificarDisponibilidade, autorId });
  // Current in the documentary history is presentation metadata, not proof of
  // execution or FS12. Preserve it also when that document already has a link.
  for (const item of items) {
    const version = historical.versoes.find(v => v.id === item.versionId);
    item.atual = version ? version.atual === true : null;
    item.podeAbrirDocumentos = { extrato: version?.podeAbrirDeclaracao ?? item.documentos.extrato, recibo: version?.podeAbrirRecibo ?? item.documentos.recibo };
    item.documentos = { extrato: version?.temDeclaracao ?? null, recibo: version?.temRecibo ?? null };
  }
  const historicalItems = historical.versoes.filter(v => hash(v.id) && !items.some(i => i.versionId === v.id)).map(v => ({
    companyId, competencia, origem: 'HISTORICO', versionId: v.id,
    numeroDeclaracao: v.numeroDeclaracao, receitaBruta: money(v.receitaBruta), dasTotal: money(v.dasTotal),
    registradaEm: v.observadaEm || null, consultadaEm: v.consultadaEm || null,
    legado: Boolean(v.legado), origemRegistro: v.origem || null, atual: v.atual === true,
    documentos: { extrato: v.temDeclaracao ?? null, recibo: v.temRecibo ?? null },
    podeAbrirDocumentos: { extrato: (v.podeAbrirDeclaracao ?? v.temDeclaracao) === true, recibo: (v.podeAbrirRecibo ?? v.temRecibo) === true },
  }));
  for (const item of [...items, ...historicalItems]) await autorizarHistoricoSn({
    portalClientId: companyId, competencia, autorId, numeroDeclaracao: item.numeroDeclaracao }, db);
  return { companyId, competencia, items, historicalItems, unavailable, confirmation,
    limitado: executions.length > 100 || history.length > 500 || confirmations.length > 100 || historical.limitado };
}

export async function downloadTransmissionDocument(db, storage, selection, { autorId } = {}) {
  const { companyId, competencia, releaseId, versionId, origem, tipo = 'extrato' } = selection || {};
  validateTransmissionContext(companyId, competencia);
  if (!hash(versionId) || (origem === 'HISTORICO' ? releaseId != null : typeof releaseId !== 'string') || (origem != null && origem !== 'HISTORICO') || !['extrato', 'recibo'].includes(tipo)) throw fail('Seleção documental inválida.');
  // No download, a listagem só resolve referências. O leitor abaixo valida o conteúdo uma vez.
  const data = await readTransmissionDocuments(db, companyId, competencia, { verificarDisponibilidade: false, autorId });
  const candidates = value => origem === 'HISTORICO' ? value.historicalItems : value.items;
  const item = candidates(data).find(i => i.releaseId === releaseId && i.versionId === versionId);
  if (!item || !item.podeAbrirDocumentos[tipo]) throw fail('Documento desta revisão indisponível.', 404);
  const key = await arquivoHistoricoPgdas(companyId, competencia, versionId, tipo === 'extrato' ? 'declaracao' : 'recibo', db, ...(autorId ? [{ autorId }] : []));
  const documento = await baixarArquivoHistoricoPgdas(companyId, competencia, versionId, tipo === 'extrato' ? 'declaracao' : 'recibo', db,
    criarLeitorDownloadDocumentoPgdas(entrada => storage.downloadBuffer(entrada)), { autorId });
  if (documento.erro) throw fail('Arquivo, identidade ou leitura documental indisponível.', ['PDF_AUSENTE', 'PDF_ARMAZENAMENTO_INDISPONIVEL'].includes(documento.erro) ? 404 : 422);
  const buffer = documento.buffer;
  const fresh = await readTransmissionDocuments(db, companyId, competencia, { verificarDisponibilidade: false, autorId });
  if (!candidates(fresh).some(i => i.releaseId === releaseId && i.versionId === versionId && JSON.stringify(i) === JSON.stringify(item))) throw fail('O vínculo documental mudou. Confira novamente.', 409);
  const freshKey = await arquivoHistoricoPgdas(companyId, competencia, versionId, tipo === 'extrato' ? 'declaracao' : 'recibo', db, ...(autorId ? [{ autorId }] : []));
  if (freshKey !== key) throw fail('O documento mudou. Confira novamente.', 409);
  const revisao = await baixarArquivoHistoricoPgdas(companyId, competencia, versionId, tipo === 'extrato' ? 'declaracao' : 'recibo', db, async () => ({ buffer }), { autorId });
  if (revisao.erro || revisao.revisaoDocumental !== documento.revisaoDocumental) throw fail('O documento mudou. Confira novamente.', 409);
  return { buffer, item, tipo };
}

// Caller supplies an authorization check for EACH item. Never put a denied
// identity, raw storage error or storage key in the returned manifest.
export async function prepareTransmissionArchive(db, storage, selections, authorize, { autorId } = {}) {
  if (!Array.isArray(selections) || !selections.length || selections.length > 30) throw fail('Selecione de 1 a 30 documentos.');
  const identities = selections.map(i => JSON.stringify([i?.companyId, i?.competencia, i?.origem || 'EXECUCAO', i?.releaseId, i?.versionId, i?.tipo || 'extrato']));
  if (new Set(identities).size !== identities.length) throw fail('Documento repetido na seleção.');
  const files = [], results = [], included = [];
  let bytes = 0;
  for (const [index, selection] of selections.entries()) {
    if (!selection || !await authorize(selection.companyId)) { results.push({ item: index + 1, status: 'INDISPONIVEL' }); continue; }
    const identity = { item: index + 1, companyId: selection.companyId, competencia: selection.competencia, versionId: selection.versionId, tipo: selection.tipo || 'extrato' };
    try {
      const { buffer, item } = await downloadTransmissionDocument(db, storage, selection, { autorId });
      if (bytes + buffer.length > 32 * 1024 * 1024) throw fail('Limite total de 32 MiB excedido.');
      if (!await authorize(selection.companyId)) { results.push({ item: index + 1, status: 'INDISPONIVEL' }); continue; }
      const name = `${index + 1}-${String(selection.companyId).replace(/[^a-z0-9_-]/gi, '_')}-${selection.competencia}-${identity.tipo}.pdf`;
      files.push({ name, buffer }); bytes += buffer.length;
      included.push({ selection, item, buffer });
      results.push({ ...identity, status: 'INCLUIDO', arquivo: name });
    } catch (error) {
      if (error.status === 403) throw fail('Acesso documental não autorizado.', 403);
      results.push({ ...identity, status: 'INDISPONIVEL', motivo: 'Arquivo, vínculo ou limite de tamanho indisponível.' });
    }
  }
  // Earlier files may have lost access while later files were being prepared.
  // Recheck the exact version and the already-held bytes, without a second download.
  for (const { selection, item, buffer } of included) {
    if (!await authorize(selection.companyId)) throw fail('Seu acesso à empresa mudou.', 403);
    const checked = await baixarArquivoHistoricoPgdas(selection.companyId, selection.competencia,
      selection.versionId, (selection.tipo || 'extrato') === 'extrato' ? 'declaracao' : 'recibo',
      db, async () => ({ buffer }), { autorId });
    if (checked.erro) throw fail('O vínculo documental mudou. Confira novamente.', 409);
    await autorizarHistoricoSn({ portalClientId: selection.companyId, competencia: selection.competencia,
      numeroDeclaracao: item.numeroDeclaracao, autorId }, db);
  }
  return { files, manifest: { completo: results.every(r => r.status === 'INCLUIDO'), solicitados: selections.length, incluidos: files.length, results } };
}

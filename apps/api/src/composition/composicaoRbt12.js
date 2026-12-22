import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { comFontesDasRevisoesFs12 } from './fontesConferenciaFs12.js';
import { createHash } from 'node:crypto';
import { prisma } from '../infrastructure/db/prisma.js';
import { GuideStorageService } from '../application/guides/GuideStorageService.js';
import { criarConsultaComposicaoRbt12 } from '../modules/fiscal/application/consultarComposicaoRbt12.js';
import { lerFontesRbt12 } from '../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { criarLeituraDocumentoRbt12 } from '../modules/fiscal/infrastructure/documentos/leituraDocumentoRbt12.js';
import { criarSalvamentoComposicaoManualRbt12 } from '../modules/fiscal/application/salvarComposicaoManualRbt12.js';
import { transacionarComposicaoManualRbt12 } from '../modules/fiscal/infrastructure/prisma/composicaoManualRbt12.js';
import { acquireGuideLease } from '../application/guides/GuideLockService.js';
import { criarConfirmacaoDecisaoRbt12 } from '../modules/fiscal/application/confirmarDecisaoComposicaoRbt12.js';
import { transacionarDecisaoRbt12 } from '../modules/fiscal/infrastructure/prisma/decisaoComposicaoRbt12.js';
import { comReservaOpcao } from './opcaoApuracaoCompetencia.js';

const documentosDaOperacao = new AsyncLocalStorage();
// O mapa vive somente na chamada assíncrona. Solicitações concorrentes não o compartilham.
export const comDocumentosRbt12 = run => documentosDaOperacao.getStore() ? run() : documentosDaOperacao.run(new Map(), run);
export const comDocumentosAutomaticosRbt12 = (db, companyIds, competencia, run, { autorId, consulta = false } = {}) => comFontesDasRevisoesFs12(db, companyIds, competencia, autorId, () => comDocumentosRbt12(async () => {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(competencia || '')) throw Object.assign(new Error('Competência inválida.'), { status: 422 });
  const documentos = documentosDaOperacao.getStore();
  if (documentos.somentePreparados) return run();
  const snapshots = companyIds.length ? await db.apuracaoSnapshot.findMany({
    where: { portalClientId: { in: companyIds }, competencia },
    select: { portalClientId: true, idempotencyKey: true, simulacaoSerpro: true },
  }) : [];
  // Sequencial e restrito a provas automáticas: consulta manual não lê PDFs.
  for (const snapshot of snapshots) {
    if (snapshot.simulacaoSerpro?._portalCalculo?.origemCalculo === 'AUTOMATICO_SIMPLES' || String(snapshot.idempotencyKey || '').startsWith('fech:auto:')) {
      await consultarComposicaoRbt12({ portalClientId: snapshot.portalClientId, competencia }, db);
    }
  }
  documentos.somentePreparados = true;
  try { return await run(); } finally { documentos.somentePreparados = false; }
}), { consulta });
const manifesto = fonte => createHash('sha256').update(JSON.stringify([
  fonte.portalClientId, fonte.cnpj, fonte.competencia, fonte.id, fonte.numeroDeclaracao,
  fonte.situacao, fonte.storageKey, fonte.rawText, fonte.metadata?.dados, fonte.metadata?.rawPayload,
])).digest('hex');

// Resposta documental já persistida: valida texto integral sem I/O sob transação.
export async function conferirTextoDocumentoRbt12(fonte, periodos, { somenteReceitaAtual = false } = {}) {
  const resultado = await criarLeituraDocumentoRbt12({
    downloadBuffer: async () => { throw new Error('Leitura externa não permitida nesta conferência.'); },
    parsePdf: async () => { throw new Error('Extração externa não permitida nesta conferência.'); },
  })(fonte, { periodos, somenteReceitaAtual, reservarArquivo: () => false });
  if (resultado.erro || resultado.meio !== 'TEXTO_SALVO') throw Object.assign(new Error('Série histórica do documento não comprovada.'), { code: 'RBT12_DOCUMENTO_NAO_COMPROVADO', status: 409 });
  // A projeção estrita do PA não substitui a leitura histórica completa no cache.
  if (!somenteReceitaAtual) documentosDaOperacao.getStore()?.set(manifesto(fonte), resultado);
  return resultado;
}

export const consultarComposicaoRbt12 = (entrada, db = prisma) => criarConsultaComposicaoRbt12({
  lerFontes: e => db.$transaction ? db.$transaction(tx => lerFontesRbt12(tx, e), { isolationLevel: 'RepeatableRead' }) : lerFontesRbt12(db, e),
  lerDocumento: async (fonte, options) => {
    const documentos = documentosDaOperacao.getStore();
    const chave = manifesto(fonte);
    if (documentos?.has(chave)) return documentos.get(chave);
    // Cliente transacional não possui $transaction. Nunca buscar arquivo sob seus locks.
    if (documentos?.somentePreparados || typeof db.$transaction !== 'function') throw Object.assign(new Error('Documento RBT12 requer preparação fora da transação ou sua fonte foi alterada.'), { code: 'RBT12_DOCUMENTO_NAO_PREPARADO', status: 409 });
    const resultado = await criarLeituraDocumentoRbt12({
      downloadBuffer: entrada => GuideStorageService.create().downloadBuffer(entrada), parsePdf: pdfParse,
    })(fonte, options);
    documentos?.set(chave, resultado);
    return resultado;
  },
})(entrada);

export const salvarComposicaoManualRbt12 = criarSalvamentoComposicaoManualRbt12({
  consultar: entrada => comDocumentosRbt12(() => consultarComposicaoRbt12(entrada)),
  transacionar: transacionarComposicaoManualRbt12(prisma, async (entrada, executar) => {
    const lease = await acquireGuideLease(`apuracao-calculo:${entrada.portalClientId}:${entrada.competencia}`);
    if (!lease) throw Object.assign(new Error('Há uma operação em andamento. Aguarde antes de alterar o RBT12.'), { code: 'RBT12_EXECUCAO_PENDENTE', status: 409 });
    try { return await executar(lease); } finally { await lease.release(); }
  }),
  hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  agora: () => new Date().toISOString(),
});
export const confirmarDecisaoComposicaoRbt12 = entrada => comDocumentosRbt12(() => criarConfirmacaoDecisaoRbt12({
  preparar: e => consultarComposicaoRbt12(e),
  transacionar: transacionarDecisaoRbt12(prisma, comReservaOpcao, consultarComposicaoRbt12),
  hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  agora: () => new Date().toISOString(),
})(entrada));

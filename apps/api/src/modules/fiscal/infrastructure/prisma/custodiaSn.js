import { guiaParaLeituraHistorica } from '../../../guides/domain/classificacaoDocumento.js';
import { createHash } from 'node:crypto';
import { contextoSn, transacaoSn } from './persistenciaSn.js';
import { encryptSecret, decryptSecret } from '../../../../utils/crypto.js';
import { hashDespachoSn } from './despachoSn.js';
import { buildPgdasGuidePayload } from '../../domain/interpretacaoDas.js';

const recusar = () => { throw Object.assign(new Error('Custódia documental não comprovada.'), { code: 'SN_CUSTODIA_INCOMPATIVEL' }); };

export const negarLeituraSn = () => { throw Object.assign(new Error('Acesso fiscal consolidado não autorizado ou custódia não comprovada.'), { code: 'GRUPO_ACESSO_NEGADO', status: 403 }); };

// No root-CNPJ lookup, mutable composition or request-supplied authorization.
export async function autorizarLeituraCustodiaSn(db, entrada) {
  return lerCustodiaAutorizadaSn(db, entrada);
}

// The digest comes only from an exact persisted document, never from the request.
export async function autorizarGuiaCustodiadaSn(db, entrada, guia) {
  const prova = await lerCustodiaAutorizadaSn(db, entrada, async tx => {
    const persistida = await tx.guide.findUnique({ where: { id: guia.id } });
    const atual = persistida ? guiaParaLeituraHistorica(persistida) : null;
    if (!atual || atual.portalClientId !== entrada.portalClientId || atual.competencia !== entrada.competencia
      || atual.source !== 'SERPRO' || atual.tipo !== 'SIMPLES' || atual.status !== 'PROCESSED'
      || atual.parcelamentoId || atual.parcelaId || atual.hash !== guia.hash
      || String(atual.updatedAt) !== String(guia.updatedAt)
      || !Buffer.from(atual.pdfBytes || []).equals(Buffer.from(guia.pdfBytes || []))) negarLeituraSn();
    const documentos = await tx.$queryRaw`SELECT a.identificador_oficial AS digest
      FROM public.sn_documento a JOIN public.documents d ON d.id=a.documento_id
      WHERE a.guia_id=${guia.id} AND d."guideId"=a.guia_id
        AND a.portal_id=${entrada.portalClientId} AND d."portalClientId"=a.portal_id
        AND a.pa=${entrada.competencia + '-01'}::date AND a.tipo='DAS'
        AND a.hash=${guia.hash} AND d."contentHash"=a.hash
        AND a.prova_validacao=a.hash AND a.validado_em IS NOT NULL`;
    if (documentos.length !== 1 || !/^[a-f0-9]{64}$/.test(documentos[0]?.digest || '')) negarLeituraSn();
    return documentos[0].digest;
  });
  const documentos = prova?.documentos.filter(d => d.tipo === 'DAS' && d.hash === guia.hash
    && d.storageKey === `database:Guide:${guia.id}:${guia.hash}`);
  if (documentos?.length !== 1) negarLeituraSn();
  return prova;
}

async function lerCustodiaAutorizadaSn(db, entrada, obterDigest) {
  if (!entrada.autorId || !entrada.portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(entrada.competencia || '')) negarLeituraSn();
  if (Object.hasOwn(entrada, 'numeroDeclaracao') && (entrada.numeroDeclaracao == null || !String(entrada.numeroDeclaracao).trim())) negarLeituraSn();
  let digest = entrada.numeroDeclaracao == null ? null : hashDespachoSn(String(entrada.numeroDeclaracao));
  let rows;
  try {
    rows = await transacaoSn(db, async tx => {
      await contextoSn(tx, entrada);
      if (obterDigest) digest = await obterDigest(tx);
      return tx.$queryRaw`SELECT * FROM public.sn_autorizar_leitura(
        ${entrada.portalClientId},${entrada.autorId},${entrada.competencia + '-01'}::date,${digest})`;
    });
  } catch (error) {
    if (/SN_LEITURA_SEM_PROVA/.test(error.message || '')) {
      throw Object.assign(new Error('Versão sem prova documental autorizável.'), { code: 'SN_LEITURA_SEM_PROVA', status: 403 });
    }
    if (error.status === 403 || /SN_|GRUPO_|no rows|more than one row/i.test(error.message || '')) negarLeituraSn();
    throw error;
  }
  if (!Array.isArray(rows) || (digest && (!rows.length || rows.some(r => r.digest !== digest)))) negarLeituraSn();
  if (!digest) return null;
  if (new Set(rows.map(r => r.declaracaoId)).size !== 1 || new Set(rows.map(r => r.posicaoId)).size !== 1
    || rows.some(r => !r.posicaoId || !r.declaracaoId)) negarLeituraSn();
  const documentos = [];
  for (const row of rows) {
    if (!row.documentoId) continue;
    let local;
    try { local = JSON.parse(await decryptSecret(row.localizacao)); } catch { negarLeituraSn(); }
    if (!local?.storageKey || local.hash !== row.hash || !/^[a-f0-9]{64}$/.test(row.hash || '')) negarLeituraSn();
    documentos.push({ id: row.documentoId, tipo: row.tipo, hash: row.hash, storageKey: local.storageKey });
  }
  return { declaracaoId: rows[0].declaracaoId, posicaoId: rows[0].posicaoId, digest, documentos };
}

// Receives bytes already validated by the documentary reader, never request-body proof.
// No payment, accounting or external calls. All attachments commit together.
export async function custodiarDocumentosSn(db, entrada, documentos) {
  if (!entrada.numeroDeclaracao || !documentos.length) recusar();
  const sistema = entrada.execucaoSistema;
  if (sistema && (entrada.autorId || sistema.executor !== 'SISTEMA' || sistema.rotina !== 'das'
    || documentos.some(d => d.tipo !== 'DAS' || !d.guiaId))) recusar();
  const preparados = [];
  for (const d of documentos) {
    if (!Buffer.isBuffer(d.buffer) || !d.buffer.length || d.buffer.length > 8 * 1024 * 1024
      || !d.buffer.subarray(0, 1024).includes(Buffer.from('%PDF-')) || !d.storageKey
      || !['DECLARACAO', 'RECIBO', 'DAS'].includes(d.tipo)) recusar();
    const hash = createHash('sha256').update(d.buffer).digest('hex');
    if (hash !== d.hash) recusar();
    const local = await encryptSecret(JSON.stringify({ storageKey: d.storageKey, hash }));
    if (!/^(kms-v1|v1):/.test(local || '')) recusar();
    preparados.push({ ...d, hash, local });
  }
  return transacaoSn(db, async tx => {
    if (!sistema) await contextoSn(tx, entrada);
    const ids = [];
    for (const d of preparados) {
      if (sistema) {
        // Compatibilidade do envelope anterior: deriva somente da resposta
        // persistida da reserva exata. Não fabrica a proveniência do despacho.
        const guia = await tx.guide.findUnique({ where: { id: d.guiaId }, select: { extracted: true } });
        const reservaId = guia?.extracted?.operacaoDas?.reservaId;
        const reserva = reservaId ? await tx.serproChamada.findUnique({ where: { id: reservaId }, select: { assinatura: true } }) : null;
        const cache = reserva ? await tx.serproRespostaCache.findUnique({ where: { chave: reserva.assinatura } }) : null;
        const envelope = cache?.resposta;
        if (envelope?.tipo === 'ALTAN_DAS_CACHE_V1' && envelope.reservaId === reservaId
          && !Object.hasOwn(envelope, 'hashDocumento')) {
          let bytes;
          try { bytes = buildPgdasGuidePayload({ response: envelope.resposta }).pdfBuffer; } catch { recusar(); }
          if (!bytes.equals(d.buffer) || createHash('sha256').update(bytes).digest('hex') !== d.hash) recusar();
          const changed = await tx.serproRespostaCache.updateMany({
            where: { chave: cache.chave, resposta: { equals: envelope } },
            data: { resposta: { ...envelope, hashDocumento: d.hash } },
          });
          if (changed.count !== 1) recusar();
        }
      }
      const [r] = sistema ? await tx.$queryRaw`SELECT public.sn_custodiar_documento(
        ${entrada.portalClientId},${null}::text,${entrada.competencia + '-01'}::date,
        ${hashDespachoSn(String(entrada.numeroDeclaracao))},${d.tipo},${d.hash},${d.local},${d.guiaId},
        ${JSON.stringify(sistema)}::jsonb)::text AS id` : await tx.$queryRaw`SELECT public.sn_custodiar_documento(
        ${entrada.portalClientId},${entrada.autorId},${entrada.competencia + '-01'}::date,
        ${hashDespachoSn(String(entrada.numeroDeclaracao))},${d.tipo},${d.hash},${d.local},${d.guiaId || null})::text AS id`;
      if (!r?.id) recusar();
      ids.push(r.id);
    }
    return ids;
  });
}

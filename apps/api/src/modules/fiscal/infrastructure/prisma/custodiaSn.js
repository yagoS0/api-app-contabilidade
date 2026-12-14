import { createHash } from 'node:crypto';
import { contextoSn, transacaoSn } from './persistenciaSn.js';
import { encryptSecret } from '../../../../utils/crypto.js';
import { hashDespachoSn } from './despachoSn.js';

const recusar = () => { throw Object.assign(new Error('Custódia documental não comprovada.'), { code: 'SN_CUSTODIA_INCOMPATIVEL' }); };

// Receives bytes already validated by the documentary reader, never request-body proof.
// No payment, accounting or external calls. All attachments commit together.
export async function custodiarDocumentosSn(db, entrada, documentos) {
  if (!entrada.numeroDeclaracao || !documentos.length) recusar();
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
    await contextoSn(tx, entrada);
    const ids = [];
    for (const d of preparados) {
      const [r] = await tx.$queryRaw`SELECT public.sn_custodiar_documento(
        ${entrada.portalClientId},${entrada.autorId},${entrada.competencia + '-01'}::date,
        ${hashDespachoSn(String(entrada.numeroDeclaracao))},${d.tipo},${d.hash},${d.local},${d.guiaId || null})::text AS id`;
      if (!r?.id) recusar();
      ids.push(r.id);
    }
    return ids;
  });
}

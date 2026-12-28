import { createHash } from 'node:crypto';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { guiaCancelada, guiaParaLeituraHistorica } from '../../domain/classificacaoDocumento.js';
import { exigirCustodiaDas } from '../../../fiscal/publicPgdas.js';
import { exigirGuiaArrecadatoria } from '../../../../application/guides/lib/documentoNaoArrecadatorio.js';
import { GuideStorageService } from '../../../../application/guides/GuideStorageService.js';

export async function getGuidePdfBuffer(guide, { autorId, historico = false } = {}) {
  if (!guide) return null;

  let hashHistorico = null;
  if (guiaCancelada(guide)) {
    if (!historico || !autorId) exigirGuiaArrecadatoria(guide);
    const atual = await prisma.guide.findUnique({where:{id:guide.id}});
    if (!atual || atual.portalClientId !== guide.portalClientId || !guiaCancelada(atual)
      || String(atual.updatedAt)!==String(guide.updatedAt))
      throw Object.assign(new Error('A guia mudou.'),{code:'GUIA_ALTERADA',status:409});
    guide = guiaParaLeituraHistorica(atual);
    hashHistorico = guide.hash;
  }
  if (String(guide.sourceFileId || '').startsWith('serpro:dctfweb:lp:') && guide.status !== 'PROCESSED') throw Object.assign(new Error('DARF ainda indisponível.'),{code:'GUIA_DOCUMENTO_INVALIDO',status:409});
  if(!guide.source || (!guide.tipo && !['UPLOAD','LOCAL'].includes(guide.source)))throw Object.assign(new Error('Identidade do documento não comprovada.'),{code:'GUIA_CONTEXTO_INCOMPLETO'});
  exigirGuiaArrecadatoria(guide);
  try { exigirCustodiaDas(guide); }
  catch (error) {
    if (error.code !== 'SN_DAS_CUSTODIA_PENDENTE' || Object.hasOwn(guide.extracted || {}, 'custodiaDas') || !autorId) throw error;
    await (await import('../../../../composition/custodiaSn.js')).autorizarDownloadDasHistorico(guide, autorId);
  }
  const raw = guide.pdfBytes;
  if (raw != null && raw.length) {
    const bytes=Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if(hashHistorico && createHash('sha256').update(bytes).digest('hex')!==hashHistorico) throw Object.assign(new Error('Documento histórico incompatível.'),{code:'GUIA_HISTORICO_INCOMPLETO',status:409});
    return bytes;
  }
  if (guide.storageKey) {
    const storage = GuideStorageService.create();
    const bytes=await storage.downloadBuffer({ key: guide.storageKey });
    if(hashHistorico && createHash('sha256').update(bytes).digest('hex')!==hashHistorico) throw Object.assign(new Error('Documento histórico incompatível.'),{code:'GUIA_HISTORICO_INCOMPLETO',status:409});
    return bytes;
  }
  return null;
}

import { exigirCustodiaDas } from '../../../fiscal/publicPgdas.js';
import { exigirGuiaArrecadatoria } from '../../../../application/guides/lib/documentoNaoArrecadatorio.js';
import { GuideStorageService } from '../../../../application/guides/GuideStorageService.js';

export async function getGuidePdfBuffer(guide) {
  if (!guide) return null;
  if(!guide.source || (!guide.tipo && !['UPLOAD','LOCAL'].includes(guide.source)))throw Object.assign(new Error('Identidade do documento não comprovada.'),{code:'GUIA_CONTEXTO_INCOMPLETO'});
  exigirGuiaArrecadatoria(guide);
  exigirCustodiaDas(guide);
  const raw = guide.pdfBytes;
  if (raw != null && raw.length) {
    return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  }
  if (guide.storageKey) {
    const storage = GuideStorageService.create();
    return storage.downloadBuffer({ key: guide.storageKey });
  }
  return null;
}

import { createHash } from 'node:crypto';
import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { custodiarDocumentosSn } from '../modules/fiscal/infrastructure/prisma/custodiaSn.js';
import { lerDownloadDocumentoPgdas } from './documentosPgdas.js';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { identidadeDocumentoPgdasConfere } from '../modules/fiscal/domain/identidadeDocumentoPgdas.js';

// A guide without exact declaration identity is a pending custody item, never
// silently attached to the latest declaration of the period.
export async function registrarCustodiaDasPgdas(entrada, guia, db = prisma) {
  if (!persistenciaSnAtiva()) return null;
  const buffer = guia?.pdfBytes ? Buffer.from(guia.pdfBytes) : null;
  const negar = () => { throw Object.assign(new Error('DAS sem prova da versão fiscal exata.'), { code: 'SN_DAS_CUSTODIA_PENDENTE' }); };
  if (!buffer?.length || buffer.length > 8 * 1024 * 1024 || !entrada.numeroDeclaracao
    || guia.portalClientId !== entrada.portalClientId || guia.competencia !== entrada.competencia
    || guia.tipo !== 'SIMPLES' || guia.parcelamentoId || guia.parcelaId
    || createHash('sha256').update(buffer).digest('hex') !== guia.hash) negar();
  const pdf = await pdfParse(new Uint8Array(buffer), { max: 50 });
  if (pdf.numpages > 50 || pdf.text?.length > 2 * 1024 * 1024
    || !identidadeDocumentoPgdasConfere(pdf.text, entrada)) negar();
  return custodiarDocumentosSn(db, entrada, [{ tipo: 'DAS', guiaId: guia.id,
    buffer, hash: guia.hash, storageKey: `database:Guide:${guia.id}:${guia.hash}` }]);
}

export async function registrarCustodiaPgdas(entrada, arquivos, db = prisma) {
  if (!persistenciaSnAtiva()) return null;
  const documentos = [];
  for (const [tipo, arquivo] of Object.entries(arquivos)) {
    if (!arquivo) continue;
    const r = await lerDownloadDocumentoPgdas({ portalClientId: entrada.portalClientId,
      cnpj: entrada.cnpj, competencia: entrada.competencia, numeroDeclaracao: String(entrada.numeroDeclaracao),
      storageKey: arquivo.storageKey }, { tipo });
    if (r.erro || !Buffer.isBuffer(r.buffer) || !r.buffer.equals(arquivo.buffer)) {
      throw Object.assign(new Error('Documento sem prova de identidade, versão ou conteúdo.'), { code: 'SN_CUSTODIA_INCOMPATIVEL' });
    }
    documentos.push({ tipo: tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO', storageKey: arquivo.storageKey,
      buffer: r.buffer, hash: createHash('sha256').update(r.buffer).digest('hex') });
  }
  return custodiarDocumentosSn(db, entrada, documentos);
}

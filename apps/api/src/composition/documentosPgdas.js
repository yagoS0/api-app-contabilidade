import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { GuideStorageService } from '../application/guides/GuideStorageService.js';
import { criarLeituraDocumentoPgdas } from '../modules/fiscal/infrastructure/documentos/leituraDocumentoPgdas.js';
import { documentosPgdas } from '../modules/fiscal/publicPgdas.js';

export const criarLeitorDocumentoPgdas = (downloadBuffer, parsePdfImpl = pdfParse) => criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf: parsePdfImpl });
export const criarLeitorDownloadDocumentoPgdas = (downloadBuffer, parsePdfImpl = pdfParse) => criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf: parsePdfImpl, finalidade: 'DOWNLOAD' });
export const lerDownloadDocumentoPgdas = criarLeitorDownloadDocumentoPgdas(entrada => GuideStorageService.create().downloadBuffer(entrada));
export const lerDocumentoPgdas = criarLeituraDocumentoPgdas({
  downloadBuffer: entrada => GuideStorageService.create().downloadBuffer(entrada), parsePdf: pdfParse,
});
export const fonteDocumentoPgdas = (circular, company, competencia, tipo = 'declaracao') => ({
  contextoIncompativel: Boolean((circular?.portalClientId && circular.portalClientId !== company?.id)
    || (circular?.competencia && circular.competencia !== competencia)),
  portalClientId: company?.id, cnpj: company?.cnpj, competencia,
  numeroDeclaracao: circular?.pgdasNumeroDeclaracao, metadata: circular?.metadata,
  storageKey: tipo === 'recibo' ? circular?.pgdasReciboFileId : circular?.pgdasDeclaracaoFileId,
});
export async function conferirDisponibilidadePgdas(circular, company, competencia, ler = lerDownloadDocumentoPgdas) {
  const disponibilidade = {};
  for (const tipo of ['declaracao', 'recibo']) {
    const r = await ler(fonteDocumentoPgdas(circular, company, competencia, tipo), { tipo });
    disponibilidade[tipo] = { ok: !r.erro, erro: r.erro, meio: r.meio };
  }
  return disponibilidade;
}
export async function consultarDisponibilidadePgdas(circular, guide, company, competencia) {
  return documentosPgdas(circular, guide, await conferirDisponibilidadePgdas(circular, company, competencia));
}

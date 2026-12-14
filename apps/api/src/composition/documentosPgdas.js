import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { createHash } from 'node:crypto';
const hash = value => createHash('sha256').update(value).digest('hex');
const dinheiro = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
export function versaoPgdas(circular, companyId, competencia, hashes = null) {
  if (!circular?.pgdasNumeroDeclaracao) return null;
  const dados = {
    numeroDeclaracao: String(circular.pgdasNumeroDeclaracao),
    receitaBruta: dinheiro(circular.receitaBruta), dasTotal: dinheiro(circular.dasTotal),
    declaracaoFileId: circular.pgdasDeclaracaoFileId || null,
    reciboFileId: circular.pgdasReciboFileId || null,
  };
  const identidade = { companyId, competencia, numero: dados.numeroDeclaracao,
    receita: dados.receitaBruta, das: dados.dasTotal,
    documentos: hashes || [dados.declaracaoFileId, dados.reciboFileId] };
  const id = !hashes && /^[a-f0-9]{64}$/.test(circular.metadata?.pgdasHistoricoId || "")
    ? circular.metadata.pgdasHistoricoId : hash(JSON.stringify(identidade));
  return { id, ...dados };
}

import { GuideStorageService } from '../application/guides/GuideStorageService.js';
import { criarLeituraDocumentoPgdas } from '../modules/fiscal/infrastructure/documentos/leituraDocumentoPgdas.js';
import { documentosPgdas } from '../modules/fiscal/publicPgdas.js';
import { contextoSerproAtual } from '../application/fiscal/serpro/serproCallContext.js';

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
export async function conferirDisponibilidadePgdas(circular, company, competencia, ler = lerDownloadDocumentoPgdas, { autorId = contextoSerproAtual().userId, db } = {}) {
  // Shared boundary also covers indirect callers. Missing authenticated context
  // in structured mode is a denial, never permission to use the legacy reader.
  const { lerDocumentoCustodiadoSn, autorizarHistoricoSn } = await import('./custodiaSn.js');
  const acesso = { portalClientId: company?.id, competencia, autorId, numeroDeclaracao: circular?.pgdasNumeroDeclaracao };
  const prova = await autorizarHistoricoSn(acesso, db);
  const disponibilidade = {};
  for (const tipo of ['declaracao', 'recibo']) {
    const fonte = fonteDocumentoPgdas(circular, company, competencia, tipo);
    const r = await lerDocumentoCustodiadoSn(acesso, fonte, tipo, ler, db);
    disponibilidade[tipo] = { ok: !r.erro, erro: r.erro, meio: r.meio,
      versao: versaoPgdas(circular, company?.id, competencia)?.id || null,
      hash: r.erro ? null : (r.buffer ? hash(r.buffer) : null) };
  }
  if (prova && JSON.stringify(await autorizarHistoricoSn(acesso, db)) !== JSON.stringify(prova)) {
    const { negarLeituraSn } = await import('../modules/fiscal/infrastructure/prisma/custodiaSn.js');
    negarLeituraSn();
  }
  return disponibilidade;
}
export async function consultarDisponibilidadePgdas(circular, guide, company, competencia) {
  return documentosPgdas(circular, guide, await conferirDisponibilidadePgdas(circular, company, competencia));
}

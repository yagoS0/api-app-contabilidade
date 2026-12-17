import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { createHash } from 'node:crypto';
const hash = value => createHash('sha256').update(value).digest('hex');
const dinheiro = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
// Keep only independently authorized local facts when consolidated custody fails.
export function restringirEntregaPgdas(item) {
  const local = {};
  for (const campo of ['portalClientId', 'razao', 'cnpj', 'regime', 'totalNotas', 'receitaEmitida',
    'comprasRecebidas', 'nfeCount', 'nfseCount', 'pendenciasAbertas', 'dfeLastSyncAt', 'adnLastSyncAt'])
    if (Object.hasOwn(item, campo)) local[campo] = item[campo];
  return { ...local, estado: 'indisponivel', dasCalculado: null, dasSimulado: null,
    dasTransmitido: null, numeroDeclaracao: null, rbt12: null, fatorR: null, fechadaEm: null,
    entregaPgdas: { temPdfDaDeclaracao: false, temRecibo: false, dasDispensado: false,
      erro: 'ENTREGA_CONSOLIDADA_INDISPONIVEL' } };
}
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
import { documentosPgdas, identidadeDocumentoPgdasConfere } from '../modules/fiscal/publicPgdas.js';
import { contextoSerproAtual } from '../application/fiscal/serpro/serproCallContext.js';

export const criarLeitorDocumentoPgdas = (downloadBuffer, parsePdfImpl = pdfParse) => criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf: parsePdfImpl });
export const criarLeitorDownloadDocumentoPgdas = (downloadBuffer, parsePdfImpl = pdfParse) => criarLeituraDocumentoPgdas({ downloadBuffer, parsePdf: parsePdfImpl, finalidade: 'DOWNLOAD' });
export const lerDownloadDocumentoPgdas = criarLeitorDownloadDocumentoPgdas(entrada => GuideStorageService.create().downloadBuffer(entrada));
export const lerDocumentoPgdas = criarLeituraDocumentoPgdas({
  downloadBuffer: entrada => GuideStorageService.create().downloadBuffer(entrada), parsePdf: pdfParse,
});
export async function lerFolhaDocumentalCustodiadaPgdas(entrada, fonte, opcoes, ler = lerDocumentoPgdas) {
  if (!fonte.numeroDeclaracao || fonte.portalClientId !== entrada.portalClientId)
    throw new Error('VERSAO_FISCAL_NAO_COMPROVADA');
  const { autorizarHistoricoSn, lerDocumentoCustodiadoSn } = await import('./custodiaSn.js');
  const acesso = { portalClientId: entrada.portalClientId, competencia: fonte.competencia,
    numeroDeclaracao: fonte.numeroDeclaracao, autorId: entrada.autorId };
  const prova = await autorizarHistoricoSn(acesso);
  const resultado = await lerDocumentoCustodiadoSn(acesso,
    prova ? { ...fonte, rawText: null, metadata: null } : fonte,
    'declaracao', (f, tipo) => ler(f, { ...opcoes, ...tipo }));
  if (JSON.stringify(await autorizarHistoricoSn(acesso)) !== JSON.stringify(prova))
    throw new Error('SN_CUSTODIA_INCOMPATIVEL');
  return resultado;
}
export const fonteDocumentoPgdas = (circular, company, competencia, tipo = 'declaracao') => ({
  contextoIncompativel: Boolean((circular?.portalClientId && circular.portalClientId !== company?.id)
    || (circular?.competencia && circular.competencia !== competencia)),
  portalClientId: company?.id, cnpj: company?.cnpj, competencia,
  numeroDeclaracao: circular?.pgdasNumeroDeclaracao, metadata: circular?.metadata,
  storageKey: tipo === 'recibo' ? circular?.pgdasReciboFileId : circular?.pgdasDeclaracaoFileId,
});
export async function conferirDisponibilidadePgdas(circular, company, competencia, ler = lerDownloadDocumentoPgdas, { autorId = contextoSerproAtual().userId, db } = {}) {
  if (!circular?.pgdasNumeroDeclaracao) return {
    declaracao: { ok: null, erro: 'VERSAO_FISCAL_NAO_COMPROVADA', versao: null, hash: null },
    recibo: { ok: null, erro: 'VERSAO_FISCAL_NAO_COMPROVADA', versao: null, hash: null },
  };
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
export async function consultarDisponibilidadePgdas(circular, guide, company, competencia, opcoes = {}) {
  const disponibilidade = await conferirDisponibilidadePgdas(circular, company, competencia);
  // R16: manual validado satisfaz a mesma necessidade sem uma nova emissão.
  // A prova é obtida dos bytes persistidos; origem LOCAL sozinha não é prova.
  if (['LOCAL','UPLOAD'].includes(guide?.source) && guide.status === 'PROCESSED' && guide.tipo === 'SIMPLES'
    && !guide.parcelamentoId && !guide.parcelaId && guide.portalClientId === company?.id
    && guide.competencia === competencia && circular?.portalClientId === company?.id
    && circular.competencia === competencia && circular.pgdasNumeroDeclaracao
    && guide.pdfBytes?.length && guide.pdfBytes.length <= 8 * 1024 * 1024) {
    const buffer = Buffer.from(guide.pdfBytes);
    if (hash(buffer) === guide.hash) {
      try {
        const pdf = await pdfParse(new Uint8Array(buffer), { max: 50 });
        const entrada = { portalClientId:company.id, cnpj:company.cnpj, competencia,
          numeroDeclaracao:String(circular.pgdasNumeroDeclaracao), autorId:contextoSerproAtual().userId };
        if (pdf.numpages <= 50 && pdf.text?.length <= 2 * 1024 * 1024 && identidadeDocumentoPgdasConfere(pdf.text, entrada)) {
          const { autorizarHistoricoSn } = await import('./custodiaSn.js');
          const prova = await autorizarHistoricoSn(entrada);
          if (!prova || prova.documentos.some(d => d.tipo === 'DAS' && d.hash === guide.hash
            && d.storageKey === 'database:Guide:' + guide.id + ':' + guide.hash))
            disponibilidade.dasManual = { guiaId:guide.id, hash:guide.hash, numeroDeclaracao:entrada.numeroDeclaracao };
        }
      } catch { /* Conteúdo ou autorização não comprovados: permanece pendente. */ }
    }
  }
  return documentosPgdas(circular, guide, disponibilidade, opcoes);
}

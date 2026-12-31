import { preparados, falha, hashFontesFs12, registrosMateriaisFs12, chaveFontesFs12, comFontesFs12, lerRegistrosFontesFs12 } from '../modules/fiscal/infrastructure/prisma/fontesFs12.js';
export { comFontesFs12, revalidarFontesFs12 } from '../modules/fiscal/infrastructure/prisma/fontesFs12.js';
import { createHash } from 'node:crypto';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { baixarBuffer } from '../application/companies/CompanyDocumentsService.js';
import { conferirFontesFs12 } from '../modules/fiscal/domain/conferenciaFontesFs12.js';
import { criarPersistenciaFs12 } from '../modules/fiscal/infrastructure/prisma/fs12DaApuracao.js';
import { prisma } from '../infrastructure/db/prisma.js';
import { consultarFolhaDocumentalPgdas } from '../modules/fiscal/publicPgdas.js';
import { criarLeitorDocumentoPgdas } from './documentosPgdas.js';
import { GuideStorageService } from '../application/guides/GuideStorageService.js';
import { parseTributosPgdas } from '../application/fiscal/serpro/parseTributosPgdas.js';

// Leitura de conteúdo fora da transação. Não extrai folha, encargos ou pagamento:
// essas relações continuam explicitamente conferidas pelo contador.
export async function prepararFontesFs12(db, entrada, selecao, meses, { baixar = baixarBuffer, parsePdf = pdfParse } = {}) {
  if (typeof db.$transaction !== 'function' || !preparados.getStore()) throw falha();
  const registros = await lerRegistrosFontesFs12(db, entrada, selecao, meses), documentos = [];
  for (const d of registros.documentos) {
    // Metadata conhecida permite recusa antes do download; não substitui o limite
    // conferido no buffer nem declara leitura limitada quando o tamanho é ausente.
    if (Number.isSafeInteger(d.bytes) && d.bytes > 5 * 1024 * 1024) throw falha();
    let doc = d, buffer;
    if (!d.id.includes(':')) ({ doc, buffer } = await baixar({ portalClientId: entrada.portalClientId, documentId: d.id, maxBytes: 5 * 1024 * 1024 }));
    else if (d.buffer?.length) {
      if (d.buffer.length > 5 * 1024 * 1024) throw falha();
      buffer = Buffer.from(d.buffer);
      if (d.arquivoHash && createHash('sha256').update(buffer).digest('hex') !== d.arquivoHash) throw falha();
    } else {
      if (typeof d.fileKey !== 'string' || !d.fileKey || d.fileKey.includes('..') || d.fileKey.includes('\\') || d.fileKey.startsWith('/')) throw falha();
      buffer = await GuideStorageService.create().downloadBuffer({ key: d.fileKey, maxBytes: 5 * 1024 * 1024 });
    }
    if (hashFontesFs12(doc) !== hashFontesFs12(d) || !Buffer.isBuffer(buffer) || !buffer.length
      || buffer.length > 5 * 1024 * 1024 || buffer.subarray(0, 5).toString() !== '%PDF-') throw falha();
    const pdf = await parsePdf(new Uint8Array(buffer), { max: 50 });
    if (pdf?.numpages > 50 || !pdf?.text || pdf.text.length > 2 * 1024 * 1024) throw falha();
    const raw = pdf.text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const cnpjs = [...new Set([...raw.matchAll(/CNPJ(?:\s+(?:da\s+)?Matriz)?\s*:?\s*([\d./-]{14,18})(?!\d)/gi)].map(m => m[1].replace(/\D/g, '')))];
    if (cnpjs.length !== 1 || cnpjs[0] !== String(registros.cnpj).replace(/\D/g, '')) throw falha();
    // Apenas referências mensais explicitamente presentes, sem inferir continuidade.
    const periodos = [...new Set([...raw.matchAll(/\b(0[1-9]|1[0-2])\/(20\d{2})\b/g)].map(m => `${m[2]}-${m[1]}`))];
    documentos.push({ id: d.id, portalClientId: entrada.portalClientId, nome: d.nome,
      disponivel: true, identidadeConferida: true, meses: periodos,
      versao: hashFontesFs12(d), conteudoHash: createHash('sha256').update(buffer).digest('hex') });
  }
  const documental = await consultarFolhaDocumentalPgdas({ ...entrada, meses }, {
    lerFontes: async () => registros.declaracoes, lerDocumento: async (f, opcoes) => {
      const d = await criarLeitorDocumentoPgdas(e => GuideStorageService.create().downloadBuffer({ ...e, maxBytes: 5 * 1024 * 1024 }))(f, opcoes);
      return d.erro ? d : { ...d, tributos: parseTributosPgdas(d.rawText) };
    },
  });
  const fonte = { ...registros, documentos, documental: documental.meses, tributosDeclarados: documental.tributosDeclarados };
  const resultado = conferirFontesFs12({ portalClientId: entrada.portalClientId, meses, selecao, fontes: fonte });
  const prova = { versao: 1, origem: 'CONFERENCIA_HUMANA_DOCUMENTAL', portalClientId: entrada.portalClientId,
    competencia: entrada.competencia, meses, selecao, registrosHash: hashFontesFs12(registrosMateriaisFs12(registros)),
    documentos, resultado, fontesHash: hashFontesFs12({ registros: registrosMateriaisFs12(registros), documentos }) };
  preparados.getStore().set(hashFontesFs12([entrada.portalClientId, entrada.competencia, selecao, meses]), prova);
  return prova;
}

export const comFontesDaRevisaoFs12 = (entrada, { db = prisma, tx, consulta = false } = {}, run) => comFontesFs12(async () => {
  if (entrada.competencia < '2026-11') return run();
  // A transação recebida jamais abre arquivo. Seu chamador prepara a revisão antes.
  if (!tx && typeof db.$transaction === 'function') {
    const revisao = await db.apuracaoFs12Revisao.findFirst({ where: { portalClientId: entrada.portalClientId, competencia: entrada.competencia }, orderBy: { revisao: 'desc' } });
    const auditoria = revisao && await db.appSetting.findUnique({ where: { key: chaveFontesFs12(revisao.id) } });
    if (auditoria) {
      await criarPersistenciaFs12(db).transacionar(p => p.autorizar(entrada), { escrita: false });
      const prova = auditoria.value;
      if (prova.revisaoFs12Id !== revisao.id || prova.portalClientId !== entrada.portalClientId || prova.competencia !== entrada.competencia) throw falha();
      const chave = hashFontesFs12([entrada.portalClientId, entrada.competencia, prova.selecao, prova.meses]);
      if (!preparados.getStore().has(chave)) {
        try { await prepararFontesFs12(db, entrada, prova.selecao, prova.meses); }
        catch (e) {
          // Só a consulta pode continuar sem prova preparada. A porta revalida sob
          // autorização e devolve a pendência, preservando histórico e nova revisão.
          // Falhas de ACL, banco e erros não classificados continuam propagando.
          if (!consulta || !['FS12_FONTES_ALTERADAS', 'FS12_FONTES_NAO_COMPROVADAS',
            'documento_nao_encontrado', 'documento_indisponivel', 'arquivo_grande',
            'GUIDE_STORAGE_MAX_BYTES_EXCEEDED', 'ENOENT'].includes(e.code)) throw e;
          preparados.getStore().delete(chave);
        }
      }
    }
  }
  return run();
});
export const comFontesDasRevisoesFs12 = (db, companyIds, competencia, autorId, run, { consulta = false } = {}) => comFontesFs12(async () => {
  for (const portalClientId of companyIds) await comFontesDaRevisaoFs12({ portalClientId, competencia, autorId }, { db, consulta }, async () => {});
  return run();
});

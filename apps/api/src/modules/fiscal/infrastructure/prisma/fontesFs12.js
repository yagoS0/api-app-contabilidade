import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lerFatosFolhaFiscal } from '../../../accounting/public.js';
import { lerRecolhimentosFolhaFiscal } from '../../../guides/public.js';
import { erroFs12 } from '../../domain/serieManualFs12.js';
import { lerFontesRbt12 } from './leituraFontesRbt12.js';
export const preparados = new AsyncLocalStorage();
const canonical = v => Buffer.isBuffer(v) || v instanceof Uint8Array ? { sha256: createHash('sha256').update(v).digest('hex'), bytes: v.length }
  : Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' && !(v instanceof Date)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
export const hashFontesFs12 = v => createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
// O texto identifica a entrada para o contador, mas não modifica o fato fiscal.
// updatedAt também muda em edição textual: a versão material mantém todos os
// valores, identidades, estados e vínculos, inclusive entradas novas na cobertura.
export const registrosMateriaisFs12 = registros => ({ ...registros, contabilidade: {
  ...registros.contabilidade,
  candidatos: (registros.contabilidade?.candidatos || []).map(({ historico, descricaoImportacao, versao, ...c }) => ({
    ...c, baixas: (c.baixas || []).map(({ versao, ...baixa }) => baixa),
  })),
} });
export const chaveFontesFs12 = id => `fs12_fontes_revisao:${id}`;
export const comFontesFs12 = run => preparados.getStore() ? run() : preparados.run(new Map(), run);
export const falha = () => erroFs12('FS12_FONTES_ALTERADAS', 'As fontes da folha mudaram ou não puderam ser conferidas. Recarregue e confira novamente.', 409);
const idsDocumentos = selecao => [...new Set([...(selecao?.itens || []).flatMap(i => [i.declaracaoId, i.pagamentoId]),
  ...(selecao?.cobertura || []).map(c => c.documentoId)].filter(Boolean))].sort();

export async function lerRegistrosFontesFs12(db, entrada, selecao, meses) {
  const ids = idsDocumentos(selecao);
  if (ids.length > 24 || ids.some(id => typeof id !== 'string' || id.length > 100)) throw falha();
  const guiasIds = ids.filter(id => /^(guia|comprovante):/.test(id)).map(id => id.slice(id.indexOf(':') + 1));
  const entregasIds = ids.filter(id => id.startsWith('entrega:')).map(id => id.slice(8));
  const [portal, documentosEmpresa, contabilidade, recolhimentos, declaracoes, guias, entregas] = await Promise.all([
    db.portalClient.findUnique({ where: { id: entrada.portalClientId }, select: { id: true, cnpj: true } }),
    db.companyDocument.findMany({ where: { portalClientId: entrada.portalClientId, id: { in: ids.filter(id => !id.includes(':')) } }, orderBy: { id: 'asc' } }),
    lerFatosFolhaFiscal(db, { ...entrada, meses }), lerRecolhimentosFolhaFiscal(db, { ...entrada, meses }),
    lerFontesRbt12(db, entrada),
    guiasIds.length ? db.guide.findMany({ where: { portalClientId: entrada.portalClientId, id: { in: guiasIds } }, orderBy: { id: 'asc' } }) : [],
    entregasIds.length ? db.entregaObrigacaoArquivo.findMany({ where: { portalClientId: entrada.portalClientId, id: { in: entregasIds } }, orderBy: { id: 'asc' } }) : [],
  ]);
  const documentos = [...documentosEmpresa,
    ...guias.flatMap(g => [
      ...(ids.includes(`guia:${g.id}`) ? [{ id: `guia:${g.id}`, portalClientId: g.portalClientId, nome: `${g.tipo} ${g.competencia}`, versao: g.updatedAt,
        arquivoHash: g.hash, buffer: g.pdfBytes, fileKey: g.storageKey, competencia: g.competencia }] : []),
      ...(ids.includes(`comprovante:${g.id}`) ? [{ id: `comprovante:${g.id}`, portalClientId: g.portalClientId, nome: `Comprovante ${g.tipo} ${g.competencia}`, versao: g.updatedAt,
        fileKey: g.comprovantePdfFileId, comprovante: g.extracted?.comprovante || null, paymentStatus: g.paymentStatus }] : []),
    ]), ...entregas.map(e => ({ id: `entrega:${e.id}`, portalClientId: e.portalClientId, nome: `${e.tipo} ${e.competencia}`,
      versao: e.updatedAt, fileKey: e.arquivoFileId, competencia: e.competencia, reciboFileId: e.reciboFileId }))].sort((a, b) => a.id.localeCompare(b.id));
  if (!portal || documentos.length !== ids.length || documentos.some(d => d.portalClientId !== portal.id)) throw falha();
  return { portalClientId: portal.id, cnpj: portal.cnpj, documentos, contabilidade, recolhimentos, declaracoes,
    limitado: contabilidade.limitado || recolhimentos.limitado };
}

export async function revalidarFontesFs12(tx, entrada, selecao, meses) {
  const prova = preparados.getStore()?.get(hashFontesFs12([entrada.portalClientId, entrada.competencia, selecao, meses]));
  if (!prova || prova.registrosHash !== hashFontesFs12(registrosMateriaisFs12(await lerRegistrosFontesFs12(tx, entrada, selecao, meses)))) throw falha();
  return prova;
}


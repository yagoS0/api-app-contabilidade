import { projetarFatosFolhaFiscal } from '../../domain/fatosFolhaFiscal.js';

const linhas = { orderBy: { id: 'asc' }, select: { id: true, tipo: true, conta: true, valor: true, tipoLinha: true, codigoTributo: true } };
const campos = { id: true, portalClientId: true, competencia: true, data: true, updatedAt: true, historico: true, descricaoImportacao: true,
  tipo: true, subtipo: true, status: true, statusPagamento: true, tipoLinha: true,
  sourceGuideId: true, openEntryId: true, estornoDeEntryId: true, loteImportacao: true, lines: linhas };

// Porta pública somente de leitura. Autorização pertence ao caso de uso chamador;
// a projeção nunca aceita IDs de lançamentos fornecidos pelo navegador.
export async function lerFatosFolhaFiscal(db, { portalClientId, meses }) {
  if (typeof portalClientId !== 'string' || !portalClientId.trim() || !Array.isArray(meses)
    || !meses.length || meses.some(m => !/^\d{4}-(0[1-9]|1[0-2])$/.test(m))) throw new Error('Contexto contábil inválido.');
  const periodo = { in: meses };
  const lancamentos = await db.accountingEntry.findMany({
    where: { portalClientId, tipo: 'FOLHA', OR: [
      { competencia: periodo },
      { baixas: { some: { portalClientId, competencia: periodo } } },
    ] },
    select: { ...campos, baixas: { where: { portalClientId }, orderBy: { id: 'asc' }, take: 101, select: campos } },
    orderBy: { id: 'asc' }, take: 501,
  });
  return projetarFatosFolhaFiscal({ portalClientId, lancamentos: lancamentos.slice(0, 500),
    limitado: lancamentos.length > 500 || lancamentos.some(e => e.baixas?.length > 100) });
}

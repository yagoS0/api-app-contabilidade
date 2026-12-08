import { dataDoComprovante } from '../../../../application/guides/lib/comprovantePagamento.js';

// Projeção de Guias: SELECT escopado, sem baixa, consulta externa ou confirmação.
// Não promove PAID heurístico/relato do cliente a prova bancária.
export async function lerRecolhimentosFolhaFiscal(db, { portalClientId, meses }) {
  if (typeof portalClientId !== 'string' || !portalClientId || !Array.isArray(meses) || meses.some(m=>!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))) throw new Error('Contexto de recolhimentos inválido.');
  const guias = await db.guide.findMany({ where: { portalClientId, tipo: { in: ['SIMPLES','INSS','FGTS'] }, paymentStatus: 'PAID' },
    select: { id: true, portalClientId: true, tipo: true, competencia: true, valor: true, valorOriginal: true,
      updatedAt: true, paymentStatusSource: true, serproLastCheckResult: true, comprovantePdfFileId: true, extracted: true, parcelamentoId: true },
    orderBy: { id: 'asc' }, take: 501 });
  const componentes = [], pendencias = [];
  for (const guia of guias.slice(0,500)) {
    if (guia.portalClientId !== portalClientId) throw new Error('Identidade da guia incompatível.');
    const comprovante = guia.extracted?.comprovante;
    const data = dataDoComprovante(comprovante), mes = data?.toISOString().slice(0,7);
    if (!mes) {
      // A competência da guia localiza a lacuna; nunca substitui a data efetiva.
      if (meses.includes(guia.competencia)) pendencias.push({ guiaId: guia.id, competenciaGuia: guia.competencia,
        tipo: guia.tipo, mes: null, dataPagamento: null, motivo: 'DATA_EFETIVA_RECOLHIMENTO_NAO_COMPROVADA' });
      continue;
    }
    if (!meses.includes(mes)) continue;
    const prova = comprovante?.confiavel === true && guia.comprovantePdfFileId
      && guia.paymentStatusSource === 'SERPRO' && guia.serproLastCheckResult === 'COMPROVANTE_FOUND';
    const principal = comprovante?.principal == null ? null : Math.round(Number(comprovante.principal)*100);
    const valorGuia = guia.valorOriginal ?? guia.valor;
    const integral = valorGuia != null && Number.isSafeInteger(principal) && principal >= 0 && principal === Math.round(Number(valorGuia)*100);
    const referencia = { mes, guiaId: guia.id, competenciaGuia: guia.competencia, tipo: guia.tipo,
      dataPagamento: data.toISOString().slice(0,10), origem: guia.paymentStatusSource,
      versao: guia.updatedAt.toISOString(), comprovanteId: guia.comprovantePdfFileId,
      principalInformadoCentavos: principal, cppPagaCentavos: null };
    if (!prova || !integral || guia.parcelamentoId) {
      pendencias.push({ ...referencia, motivo: 'RECOLHIMENTO_OU_COMPOSICAO_NAO_COMPROVADO' }); continue;
    }
    // INSS inclui contribuições que não são patronais; DAS exige vínculo com sua repartição.
    if (guia.tipo !== 'FGTS') { pendencias.push({ ...referencia, motivo: 'CPP_COMPOSICAO_E_VINCULO_NECESSARIOS', principalCentavos: principal }); continue; }
    componentes.push({ empresaId: portalClientId, mes, tipo: 'FGTS', valorCentavos: principal,
      situacao: 'PAGO_COMPROVADO', evidenciaId: guia.comprovantePdfFileId,
      versao: guia.updatedAt.toISOString(), dataPagamento: data.toISOString().slice(0,10), guiaId: guia.id });
  }
  return { componentes, cobertura: [], pendencias, limitado: guias.length > 500 };
}

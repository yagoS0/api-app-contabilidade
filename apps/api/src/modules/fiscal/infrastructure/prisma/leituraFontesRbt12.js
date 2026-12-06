import { janelaRbt12 } from '../../domain/composicaoHistoricaRbt12.js';

// Somente SELECTs. IDs do histórico e chaves documentais nunca vêm da requisição.
export async function lerFontesRbt12(db, { portalClientId, competencia }) {
  const janela = janelaRbt12(competencia);
  const portal = await db.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, companyId: true } });
  if (!portal || portal.id !== portalClientId) return null;
  const company = portal.companyId ? await db.company.findUnique({ where: { id: portal.companyId }, select: { id: true, dataAbertura: true } }) : null;
  const periodo = { gte: janela[0], lte: competencia };
  const [circulares, snapshots, historico, notas] = await Promise.all([
    db.companyMonthlyCircular.findMany({ where: { portalClientId, competencia: periodo }, orderBy: { competencia: 'desc' },
      select: { id: true, competencia: true, pgdasNumeroDeclaracao: true, pgdasDeclaracaoFileId: true, serproSyncStatus: true, metadata: true } }),
    db.apuracaoSnapshot.findMany({ where: { portalClientId, competencia: periodo },
      select: { competencia: true, estado: true, numeroDeclaracao: true } }),
    db.appSetting.findMany({ where: { OR: [...janela, competencia].map(pa => ({ key: { startsWith: `pgdas_historico:${portalClientId}:${pa}:` } })) },
      orderBy: { key: 'asc' }, take: 501, select: { key: true, value: true } }),
    db.portalInvoice.findMany({ where: { clientId: portalClientId, papel: 'EMIT', statusEfetivo: 'autorizada',
      competencia: { gte: new Date(`${janela[0]}-01T00:00:00Z`), lt: new Date(`${competencia}-01T00:00:00Z`) } },
      select: { id: true, competencia: true, total: true }, orderBy: { id: 'asc' }, take: 10001 }),
  ]);
  const fontes = [];
  for (const c of circulares) {
    if (!c.pgdasNumeroDeclaracao) continue;
    const snap = snapshots.find(s => s.competencia === c.competencia);
    const idAtual = c.metadata?.pgdasHistoricoId;
    const registros = historico.slice(0, 500).filter(r => r.value?.companyId === portalClientId && r.value?.competencia === c.competencia
      && r.key === `pgdas_historico:${portalClientId}:${c.competencia}:${r.value.id}`).map(r => r.value);
    const atualHistorico = registros.find(r => r.id === idAtual && String(r.numeroDeclaracao) === String(c.pgdasNumeroDeclaracao));
    const numeroTexto = c.metadata?.dados?.numeroDeclaracao;
    const inconclusiva = c.serproSyncStatus !== 'SUCCESS' || ['transmitindo', 'erro_transmissao'].includes(snap?.estado)
      || (snap?.numeroDeclaracao && String(snap.numeroDeclaracao) !== String(c.pgdasNumeroDeclaracao))
      || (numeroTexto && String(numeroTexto) !== String(c.pgdasNumeroDeclaracao));
    fontes.push({ id: idAtual || c.id, competencia: c.competencia, numeroDeclaracao: String(c.pgdasNumeroDeclaracao),
      situacao: inconclusiva ? 'INCONCLUSIVA' : 'VIGENTE', portalClientId,
      rawText: c.metadata?.parsedPgdas?.rawText || null,
      storageKey: c.pgdasDeclaracaoFileId || atualHistorico?.declaracaoFileId || null });
    for (const r of registros) {
      if (r.id === idAtual) continue;
      fontes.push({ id: r.id, competencia: c.competencia, numeroDeclaracao: String(r.numeroDeclaracao || ''), situacao: 'SUBSTITUIDA' });
    }
  }
  // Histórico órfão não comprova vigência; permanece consultável sem promover totais agregados.
  for (const r of historico.slice(0, 500)) {
    const v = r.value;
    if (v?.companyId !== portalClientId || ![...janela, competencia].includes(v.competencia)
      || r.key !== `pgdas_historico:${portalClientId}:${v.competencia}:${v.id}` || fontes.some(f => f.id === v.id)) continue;
    fontes.push({ id: v.id, competencia: v.competencia, numeroDeclaracao: String(v.numeroDeclaracao || ''), situacao: 'INCONCLUSIVA' });
  }
  const abertura = company?.id === portal.companyId && company.dataAbertura && !Number.isNaN(new Date(company.dataAbertura).getTime())
    ? new Date(company.dataAbertura).toISOString().slice(0, 10) : null;
  return { fontes, abertura, limitado: historico.length > 500, notasLimitadas: notas.length > 10000,
    notas: notas.slice(0, 10000).map(n => ({ id: n.id, pa: new Date(n.competencia).toISOString().slice(0, 7), total: n.total == null ? null : Number(n.total) })) };
}

// Apenas SELECTs. O cadastro e o histórico mantêm seus IDs e seus escritores existentes.
export async function lerConferenciaRegimeCompetencia(db, { companyId, competencia }) {
  const portal = await db.portalClient.findUnique({ where: { id: companyId }, select: { id: true, companyId: true, cnpj: true } });
  if (!portal) return null;
  const [company, historico, cadastro, circulares, registros] = await Promise.all([
    portal.companyId ? db.company.findUnique({ where: { id: portal.companyId }, select: { id: true, updatedAt: true, regimeTributario: true, dataAbertura: true } }) : null,
    portal.companyId ? db.regimeHistorico.findMany({ where: { companyId: portal.companyId }, orderBy: [{ vigenciaInicio: 'asc' }, { id: 'asc' }] }) : [],
    db.cadastroFiscal.findUnique({ where: { portalClientId: companyId } }),
    db.companyMonthlyCircular.findMany({ where: { portalClientId: companyId, competencia: { lte: competencia } }, orderBy: { competencia: 'desc' }, take: 25,
      select: { id: true, portalClientId: true, competencia: true, pgdasNumeroDeclaracao: true, pgdasDeclaracaoFileId: true, metadata: true, serproSyncStatus: true } }),
    db.appSetting.findMany({ where: { key: { startsWith: `pgdas_historico:${companyId}:` } }, orderBy: { key: 'desc' }, take: 201, select: { key: true, value: true } }),
  ]);
  const documentos = circulares.slice(0, 24).filter(c => c.pgdasNumeroDeclaracao).map(c => ({
    id: c.metadata?.pgdasHistoricoId || c.id, competencia: c.competencia, numeroDeclaracao: String(c.pgdasNumeroDeclaracao),
    portalClientId: c.portalClientId, metadata: c.metadata, storageKey: c.pgdasDeclaracaoFileId,
    atual: true, origem: 'REGISTRO_MENSAL', status: c.serproSyncStatus,
  }));
  let rejeitados = 0;
  for (const r of registros.slice(0, 200)) {
    const v = r.value;
    if (!v || v.companyId !== companyId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v.competencia || '')
      || !/^[a-f0-9]{64}$/.test(v.id || '') || r.key !== `pgdas_historico:${companyId}:${v.competencia}:${v.id}`) { rejeitados++; continue; }
    if (v.competencia > competencia || documentos.some(d => d.id === v.id && d.competencia === v.competencia)) continue;
    documentos.push({ id: v.id, competencia: v.competencia, numeroDeclaracao: v.numeroDeclaracao,
      portalClientId: companyId, storageKey: v.declaracaoFileId, atual: false, origem: 'HISTORICO' });
  }
  return { portal, company, historico, cadastro, documentos, rejeitados, limitado: circulares.length > 24 || registros.length > 200 };
}

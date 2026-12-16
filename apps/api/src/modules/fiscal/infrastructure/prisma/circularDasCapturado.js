import { prisma } from "../../../../infrastructure/db/prisma.js";
import { gravarAcrescimoCircular } from "../../../../application/fiscal/circularAcrescimos.js";

export function lerCircularDasCapturado({ portalClientId, competencia }) {
  return prisma.companyMonthlyCircular.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
  });
}

export async function gravarCircularDasCapturado({
  portalClient, normalizedCompetencia, mapped, resolvedServiceId, procuradorCnpj, now,
}) {
  const where = { portalClientId_competencia: { portalClientId: portalClient.id, competencia: normalizedCompetencia } };
  const atual = await prisma.companyMonthlyCircular.findUnique({ where });
  // Uma declaração já persistida é a fonte do principal. Captura documental não
  // substitui suas receitas/metadata pelo total da guia (que inclui acréscimos).
  if (atual?.pgdasNumeroDeclaracao) {
    return atual;
  }
  const escrita = {
    where: {
      portalClientId_competencia: {
        portalClientId: portalClient.id,
        competencia: normalizedCompetencia,
      },
    },
    create: {
      portalClientId: portalClient.id,
      competencia: normalizedCompetencia,
      receitaBruta: mapped.parsed.receitaBruta != null ? mapped.parsed.receitaBruta : null,
      dasTotal: mapped.parsed.valor != null ? mapped.parsed.valor : null,
      inssTotal: mapped.parsed.inssTotal != null ? mapped.parsed.inssTotal : null,
      metadata: {
        integrationSource: "SERPRO_PGDASD",
        sistema: "PGDASD",
        servico: resolvedServiceId,
        numeroDocumento: mapped.numeroDocumento,
        contratanteCnpj: procuradorCnpj,
        contribuinteCnpj: portalClient.cnpj,
        referencia: normalizedCompetencia,
        rawPayload: mapped.rawPayload,
        capturedAt: now.toISOString(),
      },
    },
    update: {
      ...(mapped.parsed.receitaBruta != null ? { receitaBruta: mapped.parsed.receitaBruta } : {}),
      ...(mapped.parsed.valor != null ? { dasTotal: mapped.parsed.valor } : {}),
      ...(mapped.parsed.inssTotal != null ? { inssTotal: mapped.parsed.inssTotal } : {}),
      metadata: {
        integrationSource: "SERPRO_PGDASD",
        sistema: "PGDASD",
        servico: resolvedServiceId,
        numeroDocumento: mapped.numeroDocumento,
        contratanteCnpj: procuradorCnpj,
        contribuinteCnpj: portalClient.cnpj,
        referencia: normalizedCompetencia,
        rawPayload: mapped.rawPayload,
        capturedAt: now.toISOString(),
      },
    },
  };
  if (!atual) {
    // Não sobrescrever uma circular criada entre a leitura e a criação.
    return prisma.companyMonthlyCircular.upsert({ where, create: escrita.create, update: {} });
  }
  const gravada = await prisma.companyMonthlyCircular.updateMany({
    where: { id: atual.id, updatedAt: atual.updatedAt,
      pgdasNumeroDeclaracao: atual.pgdasNumeroDeclaracao,
      pgdasDeclaracaoFileId: atual.pgdasDeclaracaoFileId, serproSyncStatus: atual.serproSyncStatus },
    data: escrita.update,
  });
  if (gravada.count !== 1) throw Object.assign(new Error("Circular alterada durante captura do DAS."), { code: "DAS_CIRCULAR_CONFLITO" });
  return prisma.companyMonthlyCircular.findUnique({ where });
}

// Campos fiscais capturados; a composição fornece esta capacidade à coordenação contábil.
export function gravarAcrescimosDasCapturado({ portalClientId, competencia, valores, versaoFiscal }) {
  if (!versaoFiscal) return gravarAcrescimoCircular({ client: prisma, portalClientId, competencia, valores });
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM company_monthly_circulars WHERE "portalClientId"=${portalClientId} AND competencia=${competencia} FOR UPDATE`;
    const atual=await tx.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}});
    if(!atual?.pgdasDeclaracaoFileId || atual.pgdasDeclaracaoFileId!==versaoFiscal.pgdasDeclaracaoFileId
      || String(atual.pgdasNumeroDeclaracao)!==versaoFiscal.numeroDeclaracao)
      throw Object.assign(new Error('Versão fiscal alterada antes da composição.'),{code:'DAS_CIRCULAR_CONFLITO'});
    return gravarAcrescimoCircular({client:tx,portalClientId,competencia,valores});
  },{isolationLevel:'Serializable'});
}

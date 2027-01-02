import { exigirDocumentoInss } from '../../../modules/guides/public.js';
import { prisma } from "../../../infrastructure/db/prisma.js";
import { toGuideResponse, PUBLICO } from "../../guides/GuideService.js";
import { whereDasSalvo } from "./pgdasDocumentos.js";
export async function reutilizarGuia({ portalClientId, competencia, tipo, cnpj }, client = prisma) {
  const guide = await client.guide.findFirst({ where: tipo === "SIMPLES" ? whereDasSalvo(portalClientId, competencia) : { portalClientId, competencia, tipo, source: "SERPRO", status: "PROCESSED", parcelamentoId: null }, orderBy: { updatedAt: "desc" } });
  if (!guide) return null;
  if (tipo === 'INSS') {
    const atual = await exigirDocumentoInss(guide, client, {lerStorage:true});
    if (!atual || atual !== cnpj || guide.portalClientId !== portalClientId || guide.competencia !== competencia)
      throw Object.assign(new Error('Empresa alterada.'), { code: 'GUIA_ALTERADA', status: 409 });
  } else if (!guide.pdfBytes?.length) return null;
  const circular = await client.companyMonthlyCircular.findFirst({ where: { portalClientId, competencia } });
  return { guide: toGuideResponse(guide, { publico: PUBLICO.ESCRITORIO }), circular,
    accounting: { ok: true, generatedEntries: [] }, reutilizado: true,
    integration: { origem: "ARQUIVO_SALVO", chamadaSerpro: false } };
}

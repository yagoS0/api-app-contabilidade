import { lerConsultaIndicePgdas } from '../modules/fiscal/infrastructure/prisma/estadoDocumentalPgdas.js';
import { avaliarAcessoEmpresaEscritorio } from '../modules/identity/public.js';
import { randomUUID } from 'node:crypto';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { prisma } from '../infrastructure/db/prisma.js';
import { disponibilidadeEnvioDas, referenciaDeclaratoriaDas, revisaoConferenciaDas, dasMensal } from '../modules/fiscal/publicPgdas.js';

export async function conferirDasManual({ guideId, portalClientId, autorId, user, revisao, hash, confirmado }, db = prisma) {
  const negar = () => { throw Object.assign(new Error('Confira o PDF e a revisão atual do DAS.'), { code: 'SN_DAS_CONFERENCIA_PENDENTE', status: 409 }); };
  if (!user || user.id !== autorId || user.accountType !== 'FIRM') throw Object.assign(new Error('Acesso não autorizado.'), { code: 'forbidden', status: 403 });
  if (!autorId || confirmado !== true || !revisao || !hash) negar();
  const original = await db.guide.findUnique({ where: { id: guideId } });
  if (!original || original.portalClientId !== portalClientId || !dasMensal(original)
    || !['LOCAL', 'UPLOAD', 'MANUAL'].includes(original.source) || original.status !== 'PROCESSED'
    || original.hash !== hash || new Date(original.updatedAt).toISOString() !== revisao
    || !original.pdfBytes?.length || original.pdfBytes.length > 8 * 1024 * 1024) negar();
  try { const pdf = await pdfParse(new Uint8Array(original.pdfBytes), { max: 50 }); if (pdf.numpages > 50) negar(); } catch { negar(); }
  return db.$transaction(async tx => {
    const link = await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: portalClientId, userId: autorId } }, select: { role: true, status: true, scopes: true } });
    const vigente = await tx.user.findUnique({where:{id:autorId}});
    if (vigente?.status !== 'active' || vigente.accountType !== 'FIRM' || !['admin','contador'].includes(vigente.role))
      throw Object.assign(new Error('Acesso não autorizado.'), { code: 'forbidden', status: 403 });
    const acesso = avaliarAcessoEmpresaEscritorio({ user:vigente, link, minRole: 'ACCOUNTANT' });
    if (acesso.error) throw Object.assign(new Error('Acesso não autorizado.'), { code: acesso.error, status: acesso.status });
    const guia = await tx.guide.findUnique({ where: { id: guideId } });
    if (!guia || guia.hash !== hash || guia.portalClientId !== portalClientId || new Date(guia.updatedAt).toISOString() !== revisao
      || !Buffer.from(guia.pdfBytes || []).equals(Buffer.from(original.pdfBytes))) negar();
    const where = { portalClientId_competencia: { portalClientId, competencia: guia.competencia } };
    const [circular, snapshot] = await Promise.all([tx.companyMonthlyCircular.findUnique({ where }), tx.apuracaoSnapshot.findUnique({ where })]);
    const company = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, cnpj: true } });
    const consulta = await lerConsultaIndicePgdas(tx, guia, company, circular, snapshot);
    const prova = { autorId, conferidaEm: new Date().toISOString(), revisao: revisaoConferenciaDas(guia),
      numeroDeclaracao: referenciaDeclaratoriaDas({ snapshot, circular, consulta }) };
    const extracted = { ...(guia.extracted || {}), conferenciaManualDas: prova };
    const envio = disponibilidadeEnvioDas({ ...guia, extracted }, { circular, snapshot, consulta });
    if (envio.estado !== 'ENVIAR') negar();
    const updated = await tx.guide.updateMany({ where: { id: guideId, portalClientId, hash, updatedAt: guia.updatedAt },
      data: { extracted, reviewedByUserId: autorId, reviewedAt: new Date(prova.conferidaEm) } });
    if (updated.count !== 1) negar();
    await tx.appSetting.create({ data: { key: `das_conferencia:${randomUUID()}`, value: { evento: 'DAS_MANUAL_CONFERIDO',
      guideId, portalClientId, competencia: guia.competencia, hash, anterior: guia.extracted?.conferenciaManualDas || null, ...prova } } });
    return { ok: true, envio, guiaId: guideId };
  }, { isolationLevel: 'Serializable' });
}

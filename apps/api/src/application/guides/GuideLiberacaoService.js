// Portal Cliente (#3.1): "liberar guias ao cliente".
// O app do cliente só mostra guias com liberadaCliente=true. Aqui o contador libera (ou revoga)
// todas as guias PROCESSED de uma competência. Ao liberar, dispara o e-mail (decisão do dono).

import { exigirAcessoEnvioManual } from '../../composition/envioDas.js';
import { getGuidePdfBuffer, exigirDocumentoInss, inssSerproMensal } from '../../modules/guides/public.js';
import { prisma } from "../../infrastructure/db/prisma.js";
import { sendCompanyGuidesEmail } from "./GuideCompanyEmailService.js";
import { conferirParcelasParaEnvio } from "./GuiaParcelaEnvioGuard.js";

import { validarLiberacaoCliente as validar } from '../../modules/guides/domain/liberacaoCliente.js';

const mudou = () => Object.assign(new Error('Uma guia mudou durante a conferência. Atualize a lista antes de liberar.'),
  { code:'CONFERENCIA_DIVERGENTE', status:409 });

async function conferirDocumento(guia) {
  if (!guia.hash || guia.extracted?.ordemDeclaracaoLpPendente || guia.extracted?.conferenciaDocumentoPendente) throw mudou();
  if (guia.sourceFileId?.startsWith('serpro:dctfweb:lp:') && !(await getGuidePdfBuffer(guia))?.length) throw mudou();
  return inssSerproMensal(guia) ? exigirDocumentoInss(guia, prisma, {lerStorage:true}) : null;
}

async function gravarLiberacao(tx, guia, cnpj, userId) {
  const autor = String(userId || '');
  await exigirAcessoEnvioManual(tx, autor, guia.portalClientId);
  const { id, portalClientId, competencia, tipo, hash, updatedAt } = guia;
  const r = await tx.guide.updateMany({
    where: { id, portalClientId, competencia, tipo, hash, updatedAt, status:'PROCESSED', liberadaCliente:false,
      ...(cnpj ? { portalClient:{is:{cnpj}} } : {}) },
    data: { liberadaCliente:true, liberadaEm:new Date(), liberadaPor:autor },
  });
  if (r.count !== 1) throw mudou();
  return r.count;
}

// Libera todas as guias PROCESSED da competência + dispara o e-mail de guias ao cliente.
export async function liberarGuiasCliente({ portalClientId, competencia, userId }) {
  const { cid, comp } = validar({ portalClientId, competencia });
  const guias = await prisma.guide.findMany({ where: { portalClientId: cid, competencia: comp, status: "PROCESSED" } });
  await conferirParcelasParaEnvio(guias);
  const empresas = new Map();
  for (const g of guias.filter(g => !g.liberadaCliente)) {
    empresas.set(g.id, await conferirDocumento(g));
  }
  const upd = await prisma.$transaction(async tx => {
    let count = 0;
    for (const guide of guias.filter(g => !g.liberadaCliente)) {
      if (guide.portalClientId !== cid || guide.competencia !== comp) throw mudou();
      count += await gravarLiberacao(tx, guide, empresas.get(guide.id), userId);
    }
    return { count };
  });
  // Decisão do dono: liberar dispara o e-mail. Falha de e-mail não desfaz a liberação.
  let emailResult = null;
  try {
    await exigirAcessoEnvioManual(prisma, String(userId || ''), cid);
    emailResult = await sendCompanyGuidesEmail({ portalClientId: cid, competencia: comp });
  } catch (err) {
    emailResult = { ok: false, error: err?.code || "GUIDE_EMAIL_SEND_FAILED", message: err?.message };
  }
  return { liberadas: upd.count, emailResult };
}

// Libera UMA guia PROCESSED ao cliente (página da empresa, guia selecionada). Só marca a flag;
// o e-mail dessa única guia é disparado pela rota via worker por-guia — NÃO empacota DAS+INSS
// como o envio em lote da página principal. No-op (count 0) se já liberada ou não PROCESSED.
export async function liberarGuiaCliente({ guideId, userId, selecionada }) {
  const gid = String(guideId || "").trim();
  if (!gid) {
    const err = new Error("guideId inválido");
    err.code = "INVALID_INPUT";
    throw err;
  }
  const guide = await prisma.guide.findUnique({ where: { id: gid } });
  if (selecionada && (!guide || ['id','portalClientId','competencia','tipo','hash'].some(k => selecionada[k] !== guide[k])
      || Number(selecionada.updatedAt) !== Number(guide.updatedAt) || guide.status !== 'PROCESSED')) throw mudou();
  await conferirParcelasParaEnvio(guide ? [guide] : []);
  if (!guide || guide.status !== 'PROCESSED' || guide.liberadaCliente) return { liberadas:0 };
  const cnpj = await conferirDocumento(guide);
  const liberadas = await prisma.$transaction(tx => gravarLiberacao(tx, guide, cnpj, userId));
  return { liberadas };
}

// Revoga a liberação da competência (o cliente para de ver as guias). Não dispara e-mail.
export async function revogarLiberacaoCliente({ portalClientId, competencia, userId }) {
  const { cid, comp } = validar({ portalClientId, competencia });
  await exigirAcessoEnvioManual(prisma, String(userId || ''), cid);
  const upd = await prisma.guide.updateMany({
    where: { portalClientId: cid, competencia: comp, liberadaCliente: true },
    data: { liberadaCliente: false, liberadaEm: null, liberadaPor: null },
  });
  return { revogadas: upd.count };
}

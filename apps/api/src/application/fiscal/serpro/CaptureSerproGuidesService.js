import { consultarDisponibilidadePgdas } from '../../../composition/documentosPgdas.js';
import { whereDasSalvo, selecionarDasDisponivel } from './pgdasDocumentos.js';
import { custodiaDasConfere } from '../../../modules/fiscal/publicPgdas.js';
import { concluirChamada, reservaDocumentoDas } from './SerproCallGuard.js';
import { registrarCustodiaDasPgdas } from '../../../composition/custodiaSn.js';
import { validarDasDocumentalPgdas } from '../../../modules/fiscal/publicPgdas.js';
import { contabilizarDasCapturadoComLegado } from "../../../composition/contabilidadeDasCapturado.js";
import { persistirDocumentoDasComGuias } from "../../../composition/persistenciaDocumentoDas.js";
import { interpretarRespostaDasComPdf } from "../../../composition/interpretacaoRespostaDas.js";
export { extractDocumentNumber, parsePossibleDate } from "../../../modules/fiscal/public.js";
import { prisma } from "../../../infrastructure/db/prisma.js";
import {
  toGuideResponse, autorizarNovaReferenciaGuia,
  PUBLICO,
} from "../../guides/GuideService.js";
import { normalizeCompetencia } from "../../guides/guideContract.js";
import { getResolvedSerproCredentials } from "./SerproRuntimeSettings.js";
import { comContextoSerpro, contextoSerproAtual } from "./serproCallContext.js";
import {
  SerproPgdasdService,
  SERPRO_PGDASD_SERVICE_COBRANCA,
  SERPRO_PGDASD_SERVICE_NORMAL,
} from "./SerproPgdasdService.js";

function getCompetenciaDueDate(competencia) {
  const normalized = normalizeCompetencia(competencia);
  if (!normalized) return null;
  const match = normalized.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (!Number.isInteger(year) || !Number.isInteger(monthIndex)) return null;
  return new Date(Date.UTC(year, monthIndex + 1, 20, 23, 59, 59, 999));
}

function resolvePgdasdServiceId({ competencia, serviceId, now = new Date() }) {
  const explicit = String(serviceId || "").trim().toUpperCase();
  if (explicit) return explicit;
  const dueDate = getCompetenciaDueDate(competencia);
  if (dueDate && now.getTime() > dueDate.getTime()) {
    return SERPRO_PGDASD_SERVICE_COBRANCA;
  }
  return SERPRO_PGDASD_SERVICE_NORMAL;
}

function onlyDigits(value) {
  return String(value || "").replace(/\D+/g, "");
}

function buildGuideSourceFileId({ cnpj, competencia, numeroDocumento, serviceId }) {
  const doc = String(numeroDocumento || "sem-documento").replace(/[^a-zA-Z0-9_-]+/g, "");
  const service = String(serviceId || "sem-servico").replace(/[^a-zA-Z0-9_-]+/g, "");
  return `serpro:pgdasd:${service}:${onlyDigits(cnpj)}:${competencia}:${doc}`;
}

function mapGuideLabels(serviceId) {
  if (serviceId === SERPRO_PGDASD_SERVICE_COBRANCA) {
    return {
      sourcePath: "SERPRO PGDAS-D COBRANCA",
      checkResult: "FOUND_COBRANCA",
    };
  }
  return {
    sourcePath: "SERPRO PGDAS-D",
    checkResult: "FOUND_NORMAL",
  };
}

export async function capturePgdasGuideForCompany({
  portalClientId,
  competencia,
  contratanteCnpj,
  existingGuideId = null,
  autorIdRecuperacao,
  serviceId = null,
  dataConsolidacao,
  emailStatusOverride, // "PRESERVE" | "PENDING" | undefined (default = comportamento legado)
  atualizar = false,
  somenteDocumentos = false,
  validacaoDocumental = null,
}) {
  if ((atualizar || existingGuideId || dataConsolidacao) && !contextoSerproAtual().atualizar) {
    return comContextoSerpro({ ...contextoSerproAtual(), atualizar: true }, () => capturePgdasGuideForCompany({ portalClientId, competencia, contratanteCnpj, existingGuideId, autorIdRecuperacao, serviceId, dataConsolidacao, emailStatusOverride, atualizar, somenteDocumentos, validacaoDocumental }));
  }
  const normalizedCompanyId = String(portalClientId || "").trim();
  const normalizedCompetencia = normalizeCompetencia(competencia);
  if (!normalizedCompanyId) {
    const err = new Error("portal_company_id_required");
    err.code = "PORTAL_COMPANY_ID_REQUIRED";
    throw err;
  }
  if (!normalizedCompetencia) {
    const err = new Error("competencia_required");
    err.code = "SERPRO_INVALID_COMPETENCIA";
    throw err;
  }

  const portalClient = await prisma.portalClient.findUnique({
    where: { id: normalizedCompanyId },
    select: { id: true, cnpj: true, razao: true, companyId: true },
  });
  if (!portalClient) {
    const err = new Error("portal_company_not_found");
    err.code = "PORTAL_COMPANY_NOT_FOUND";
    throw err;
  }

  // Cancelamento terminal não autoriza captura automática nem consulta paga.
  const autorNovaReferencia = autorIdRecuperacao || (contextoSerproAtual().origem === 'firm_captura_das' ? contextoSerproAtual().userId : undefined);
  if (existingGuideId) {
    const anterior=await prisma.guide.findUnique({where:{id:existingGuideId}});
    if(anterior?.status==='CANCELLED' || anterior?.extracted?.cancelamentoGuia)
      throw Object.assign(new Error('A referência da guia foi cancelada.'),{code:'GUIA_CANCELADA',status:409});
  }
  const cancelada=await prisma.guide.findFirst({where:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia,tipo:'SIMPLES',parcelamentoId:null,numeroParcela:null,parcela:null,status:'CANCELLED'},orderBy:{updatedAt:'desc'}});

  if (!validacaoDocumental) {
    const circular = await prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia}}});
    const numeroDeclaracao = String(circular?.pgdasNumeroDeclaracao || '').trim();
    if(!numeroDeclaracao) throw Object.assign(new Error('DAS sem identidade declaratória comprovada.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
    validacaoDocumental = {numeroDeclaracao,autorizar:async()=>{
      const atual=await prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia}}});
      const empresa=await prisma.portalClient.findUnique({where:{id:normalizedCompanyId},select:{cnpj:true}});
      if(String(atual?.pgdasNumeroDeclaracao || '')!==numeroDeclaracao || onlyDigits(empresa?.cnpj)!==onlyDigits(portalClient.cnpj))
        throw Object.assign(new Error('A versão fiscal mudou durante a recuperação.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
    }};
  }
  if(!String(validacaoDocumental.numeroDeclaracao || '').trim() || typeof validacaoDocumental.autorizar !== 'function')
    throw Object.assign(new Error('DAS sem identidade declaratória comprovada.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
  await validacaoDocumental.autorizar();
  const salva = await prisma.guide.findFirst({where:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia,
    tipo:'SIMPLES',source:'SERPRO',parcelamentoId:null,status:{in:['PENDING','PROCESSED']}},orderBy:{updatedAt:'desc'}});
  const pendente = await prisma.serproChamada.findFirst({where:{cnpj:onlyDigits(portalClient.cnpj),competencia:normalizedCompetencia,
    idSistema:'PGDASD',idServico:{in:[SERPRO_PGDASD_SERVICE_NORMAL,SERPRO_PGDASD_SERVICE_COBRANCA]},status:{in:['reservada','incerta']}}});
  if(!contextoSerproAtual().atualizar && !pendente && custodiaDasConfere(salva,validacaoDocumental.numeroDeclaracao)) {
    await validacaoDocumental.autorizar();
    return {company:portalClient,guide:toGuideResponse(salva,{publico:PUBLICO.ESCRITORIO}),
      circular:await prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia}}}),
      accounting:{ok:true,generatedEntries:[]},reutilizado:true,integration:{origem:'ARQUIVO_SALVO',chamadaSerpro:false}};
  }
  if (!pendente && !atualizar && !existingGuideId && !dataConsolidacao) {
    const circular=await prisma.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia}}});
    const {guide:manual,disponibilidade}=await selecionarDasDisponivel({db:prisma,circular,company:portalClient,competencia:normalizedCompetencia,sources:['LOCAL','UPLOAD'],apenasGuia:true,disponibilidade:consultarDisponibilidadePgdas});
    if(manual && disponibilidade.das){
      await validacaoDocumental.autorizar();
      return {company:portalClient,guide:toGuideResponse(manual,{publico:PUBLICO.ESCRITORIO}),circular,
        accounting:{ok:true,generatedEntries:[]},reutilizado:true,integration:{origem:'ARQUIVO_SALVO',chamadaSerpro:false}};
    }
  }
  if(cancelada) await autorizarNovaReferenciaGuia(prisma,normalizedCompanyId,autorNovaReferencia);
  const recuperacaoLocal = Boolean(salva?.extracted?.rawPayload && String(salva.extracted.pgdasNumeroDeclaracao || '')===String(validacaoDocumental.numeroDeclaracao)
    && (salva.extracted.preparacaoCustodiaDas || pendente));
  const runtime = recuperacaoLocal ? {certificate:{document:salva.extracted.contratanteCnpj}} : await getResolvedSerproCredentials();
  const procuradorCnpj = onlyDigits(recuperacaoLocal ? runtime.certificate.document : contratanteCnpj || runtime.certificate.document);
  if (!procuradorCnpj || procuradorCnpj.length !== 14) {
    const err = new Error("serpro_procurador_cnpj_not_configured");
    err.code = "SERPRO_PROCURADOR_CNPJ_NOT_CONFIGURED";
    throw err;
  }

  const service = new SerproPgdasdService();
  const resolvedServiceId = recuperacaoLocal ? salva.serproService : resolvePgdasdServiceId({
    competencia: normalizedCompetencia,
    serviceId,
  });
  const concluirDocumento = async (response, operacaoDas = null) => {
  const mapped = await interpretarRespostaDasComPdf({
    response,
    contribuinteCnpj: portalClient.cnpj,
    competencia: normalizedCompetencia,
  });

  if (validacaoDocumental) {
    validarDasDocumentalPgdas(response, mapped, { ...validacaoDocumental, cnpj: portalClient.cnpj, competencia: normalizedCompetencia });
    await validacaoDocumental.autorizar();
    // Identidade recebida da consulta oficial autenticada, nunca do corpo HTTP.
    mapped.pgdasNumeroDeclaracao = validacaoDocumental.numeroDeclaracao;
    mapped.operacaoDas = operacaoDas;
  }

  const sourceFileId = buildGuideSourceFileId({
    cnpj: portalClient.cnpj,
    competencia: normalizedCompetencia,
    numeroDocumento: mapped.numeroDocumento,
    serviceId: resolvedServiceId,
  });

  const labels = mapGuideLabels(resolvedServiceId);

  const { guide: preparada, now } = await persistirDocumentoDasComGuias({
    existingGuideId,
    autorIdRecuperacao: autorNovaReferencia,
    portalClient,
    mapped,
    sourceFileId,
    labels,
    normalizedCompetencia,
    emailStatusOverride,
    resolvedServiceId,
    procuradorCnpj,
  });

  await validacaoDocumental.autorizar();
  await registrarCustodiaDasPgdas({portalClientId:normalizedCompanyId,competencia:normalizedCompetencia,
    numeroDeclaracao:validacaoDocumental.numeroDeclaracao,cnpj:portalClient.cnpj,autorId:contextoSerproAtual().userId},preparada);
  const guide=await prisma.guide.findUnique({where:{id:preparada.id}});
  const { circular, accounting } = await contabilizarDasCapturadoComLegado({
    portalClient,
    normalizedCompetencia,
    mapped,
    resolvedServiceId,
    procuradorCnpj,
    now,
    somenteDocumentos,
  });


  return {
    company: {
      id: portalClient.id,
      razao: portalClient.razao,
      cnpj: portalClient.cnpj,
    },
    // ⚠ Resposta do ESCRITÓRIO — o aviso de recálculo dele nomeia o custo da chamada.
    guide: toGuideResponse(guide, { publico: PUBLICO.ESCRITORIO }),
    circular,
    accounting,
    integration: {
      sistema: "PGDASD",
      servico: resolvedServiceId,
      contratanteCnpj: procuradorCnpj,
      numeroDocumento: mapped.numeroDocumento,
    },
  };
  };
  // Complete saved preparation, accounting and its exact reservation locally.
  if(salva?.extracted?.rawPayload && String(salva.extracted.pgdasNumeroDeclaracao || '')===String(validacaoDocumental.numeroDeclaracao)
    && (salva.extracted.preparacaoCustodiaDas || pendente)) {
    const operacao=salva.extracted.operacaoDas;
    if(pendente && (!operacao?.reservaId || operacao.reservaId!==pendente.id))
      throw Object.assign(new Error('Preparação não vinculada à reserva pendente.'),{code:'SERPRO_CHAMADA_EM_ANDAMENTO'});
    if(pendente) {
      const vinculada=await reservaDocumentoDas(operacao.payload,operacao.rota);
      if(!vinculada || vinculada.id!==pendente.id)throw Object.assign(new Error('Resposta local não corresponde à reserva original.'),{code:'SERPRO_REGISTRO_INDETERMINADO'});
    }
    existingGuideId=salva.id;
    const resultado=await concluirDocumento(salva.extracted.rawPayload,operacao);
    if(pendente) {
      const reserva=await reservaDocumentoDas(operacao.payload,operacao.rota);
      if(!reserva || reserva.id!==operacao.reservaId)throw Object.assign(new Error('A reserva documental mudou.'),{code:'SERPRO_REGISTRO_INDETERMINADO'});
      await concluirChamada(reserva,{httpStatus:200,recuperada:true});
    }
    return {...resultado,reutilizado:true};
  }
  const params={contratanteCnpj:procuradorCnpj,contribuinteCnpj:portalClient.cnpj,periodoApuracao:normalizedCompetencia,
    dataConsolidacao,validarDocumento:concluirDocumento};
  return resolvedServiceId === SERPRO_PGDASD_SERVICE_COBRANCA ? service.emitirDasCobranca(params) : service.emitirDasNormal(params);

}

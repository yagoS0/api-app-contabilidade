import { protegerRecalculo } from '../../guides/protegerRecalculo.js';
import { consultarDisponibilidadePgdas } from '../../../composition/documentosPgdas.js';
import { whereDasSalvo, selecionarDasDisponivel } from './pgdasDocumentos.js';
import { custodiaDasConfere } from '../../../modules/fiscal/publicPgdas.js';
import { impedimentoFiscalDas } from '../../../modules/fiscal/domain/referenciaDeclaratoriaDas.js';
import { execucaoDasAutomaticaAtual } from '../automacaoCicloFiscalContext.js';
import { concluirChamada, reservaDocumentoDas } from './SerproCallGuard.js';
import { registrarCustodiaDasPgdas, prepararCustodiaDasSistema, validarIdentidadeDasPgdas } from '../../../composition/custodiaSn.js';
import { createHash } from 'node:crypto';
import { validarDasDocumentalPgdas } from '../../../modules/fiscal/publicPgdas.js';
import { contabilizarDasCapturadoComLegado } from "../../../composition/contabilidadeDasCapturado.js";
import { persistirDocumentoDasComGuias } from "../../../composition/persistenciaDocumentoDas.js";
import { interpretarRespostaDasComPdf } from "../../../composition/interpretacaoRespostaDas.js";
export { extractDocumentNumber, parsePossibleDate } from "../../../modules/fiscal/public.js";
import { prisma } from "../../../infrastructure/db/prisma.js";
import {
  toGuideResponse, lerDasMensalParaInclusao, MENSAGEM_DAS_EXISTENTE,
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
  recalculo,
  autorIdRecuperacao,
  serviceId = null,
  dataConsolidacao,
  emailStatusOverride, // "PRESERVE" | "PENDING" | undefined (default = comportamento legado)
  atualizar = false,
  somenteDocumentos = false,
  somenteRecuperacaoLocal = false,
  validacaoDocumental = null,
}) {
  if ((atualizar || existingGuideId || dataConsolidacao) && !contextoSerproAtual().atualizar) {
    return comContextoSerpro({ ...contextoSerproAtual(), atualizar: true }, () => capturePgdasGuideForCompany({ portalClientId, competencia, contratanteCnpj, existingGuideId, recalculo, autorIdRecuperacao, serviceId, dataConsolidacao, emailStatusOverride, atualizar, somenteDocumentos, somenteRecuperacaoLocal, validacaoDocumental }));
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

  // A exclusão encerra a referência, sem alterar a autorização de nova recuperação.
  const autorInclusao = autorIdRecuperacao || contextoSerproAtual().userId;
  const acaoId = contextoSerproAtual().acaoId;
  let referenciaAtual = null;
  if (existingGuideId) {
    const anterior=await prisma.guide.findUnique({where:{id:existingGuideId}});
    if(anterior?.status==='CANCELLED' || anterior?.extracted?.cancelamentoGuia)
      throw Object.assign(new Error('A referência da guia foi cancelada.'),{code:'GUIA_CANCELADA',status:409});
    if (!anterior || anterior.portalClientId !== normalizedCompanyId || anterior.competencia !== normalizedCompetencia
      || anterior.tipo !== 'SIMPLES' || anterior.parcelamentoId || anterior.numeroParcela)
      throw Object.assign(new Error('Referência de recálculo incompatível.'), { code: 'GUIDE_CNPJ_MISMATCH', status: 409 });
    if (recalculo) await protegerRecalculo(prisma, anterior, recalculo);
    referenciaAtual = anterior;
  }
  const cancelada=await prisma.guide.findFirst({where:{portalClientId:normalizedCompanyId,competencia:normalizedCompetencia,tipo:'SIMPLES',parcelamentoId:null,numeroParcela:null,parcela:null,status:'CANCELLED'},orderBy:{updatedAt:'desc'}});
  if (acaoId && cancelada?.extracted?.acaoInclusaoDas === acaoId)
    throw Object.assign(new Error('A referência da guia foi cancelada.'), { code: 'GUIA_CANCELADA', status: 409 });
  // Consulta local já autorizada pelo consumidor não é uma nova inclusão.
  // O seletor confere documento/versão; não substitui a ACL do consumidor.
  if (!atualizar && !existingGuideId && !dataConsolidacao) {
    const chave = { portalClientId_competencia: { portalClientId: normalizedCompanyId, competencia: normalizedCompetencia } };
    const ler = async () => ({
      circular: await prisma.companyMonthlyCircular.findUnique({ where: chave }),
      snapshot: await prisma.apuracaoSnapshot.findUnique({ where: chave }),
      company: await prisma.portalClient.findUnique({ where: { id: normalizedCompanyId }, select: { id: true, cnpj: true, razao: true, companyId: true } }),
      pendente: await prisma.serproChamada.findFirst({ where: { cnpj: onlyDigits(portalClient.cnpj), competencia: normalizedCompetencia,
        idSistema: 'PGDASD', idServico: { in: [SERPRO_PGDASD_SERVICE_NORMAL, SERPRO_PGDASD_SERVICE_COBRANCA] }, status: { in: ['reservada', 'incerta'] } } }),
    });
    const antes = await ler();
    if (!antes.pendente && antes.company?.cnpj === portalClient.cnpj) {
      const selecionar = () => selecionarDasDisponivel({ db: prisma, circular: antes.circular, company: portalClient,
        competencia: normalizedCompetencia, sources: ['LOCAL', 'UPLOAD'], apenasGuia: true, disponibilidade: consultarDisponibilidadePgdas });
      const local = await selecionar();
      if (local.guide && local.disponibilidade.das
        && (!validacaoDocumental || String(validacaoDocumental.numeroDeclaracao) === String(antes.circular?.pgdasNumeroDeclaracao))) {
        if (validacaoDocumental) await validacaoDocumental.autorizar();
        // Reaplica inclusive consulta/índice documental, além das versões locais.
        const confirmado = await selecionar(), depois = await ler();
        if (confirmado.disponibilidade.das && JSON.stringify(confirmado.guide) === JSON.stringify(local.guide)
          && JSON.stringify(antes) === JSON.stringify(depois))
          return { company: portalClient, guide: toGuideResponse(local.guide, { publico: PUBLICO.ESCRITORIO }), circular: antes.circular,
            accounting: { ok: true, generatedEntries: [] }, reutilizado: true, integration: { origem: 'ARQUIVO_SALVO', chamadaSerpro: false } };
        throw Object.assign(new Error('A versão documental mudou durante a leitura do DAS.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 });
      }
    }
  }
  const ativa = referenciaAtual || await lerDasMensalParaInclusao(prisma, { portalClientId: normalizedCompanyId,
    competencia: normalizedCompetencia, autorId: autorInclusao });
  const replay = Boolean(acaoId && ativa?.extracted?.acaoInclusaoDas === acaoId);
  const retomadaLocal = Boolean(ativa?.source === 'SERPRO' && ativa.extracted?.preparacaoCustodiaDas && ativa.extracted?.operacaoDas?.reservaId);
  if (ativa && existingGuideId === ativa.id && ativa.source !== 'SERPRO')
    throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
  if (ativa && !replay && !retomadaLocal && existingGuideId !== ativa.id)
    throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });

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
  const autorizarDocumento = validacaoDocumental.autorizar;
  validacaoDocumental = { ...validacaoDocumental, autorizar: async () => {
    const where = { portalClientId_competencia: { portalClientId: normalizedCompanyId, competencia: normalizedCompetencia } };
    const [snapshot, circular] = await Promise.all([
      prisma.apuracaoSnapshot.findUnique({ where }), prisma.companyMonthlyCircular.findUnique({ where }),
    ]);
    const impedimento = impedimentoFiscalDas({ portalClientId: normalizedCompanyId, competencia: normalizedCompetencia }, { snapshot, circular });
    if (impedimento) throw Object.assign(new Error('Confirme a versão fiscal antes de recuperar o DAS.'), { code: impedimento.motivo, status: 409 });
    await autorizarDocumento();
  } };
  await validacaoDocumental.autorizar();
  if (ativa?.extracted?.pgdasNumeroDeclaracao && ativa.extracted.pgdasNumeroDeclaracao !== validacaoDocumental.numeroDeclaracao)
    throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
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
  const recuperacaoLocal = Boolean(salva?.extracted?.rawPayload && String(salva.extracted.pgdasNumeroDeclaracao || '')===String(validacaoDocumental.numeroDeclaracao)
    && (salva.extracted.preparacaoCustodiaDas || pendente));
  if (somenteRecuperacaoLocal && !recuperacaoLocal)
    throw Object.assign(new Error('Não há resposta local comprovada para concluir esta recuperação.'), { code: 'SERPRO_CHAMADA_EM_ANDAMENTO', status: 409 });
  if (ativa && !recuperacaoLocal)
    throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
  await prepararCustodiaDasSistema({ portalClientId: normalizedCompanyId,
    competencia: normalizedCompetencia, autorId: contextoSerproAtual().userId });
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
    const validarPdf = () => validarIdentidadeDasPgdas({ portalClientId: normalizedCompanyId, competencia: normalizedCompetencia,
      numeroDeclaracao: validacaoDocumental.numeroDeclaracao, cnpj: portalClient.cnpj }, {
      portalClientId: normalizedCompanyId, competencia: normalizedCompetencia, tipo: mapped.parsed.tipo,
      pdfBytes: mapped.pdfBuffer, hash: createHash('sha256').update(mapped.pdfBuffer).digest('hex'),
    }, { antesDaPreparacao: true });
    try {
      validarDasDocumentalPgdas(response, mapped, { ...validacaoDocumental, cnpj: portalClient.cnpj, competencia: normalizedCompetencia });
    } catch (error) {
      // Preserve existing business errors before parsing. A conflicting JSON declaration
      // never permits a fresh request unless the actual PDF proves another declaration.
      if (error?.code === 'PGDAS_DECLARACAO_DIVERGENTE') await validarPdf();
      throw error;
    }
    await validarPdf();
    await validacaoDocumental.autorizar();
    // Identidade recebida da consulta oficial autenticada, nunca do corpo HTTP.
    mapped.pgdasNumeroDeclaracao = validacaoDocumental.numeroDeclaracao;
    mapped.operacaoDas = operacaoDas;
    mapped.acaoInclusaoDas = acaoId;
    const execucao = execucaoDasAutomaticaAtual();
    if (!contextoSerproAtual().userId && execucao)
      mapped.execucaoSistema = recuperacaoLocal ? salva.extracted.execucaoSistema : operacaoDas?.execucaoSistema || {
        executor: 'SISTEMA', rotina: 'das', claimKey: execucao.key, owner: execucao.owner,
      };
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
    ...(recalculo && { snapshotEsperado: referenciaAtual, autorizarEscrita: (tx, guia) => protegerRecalculo(tx, guia, recalculo) }),
    autorIdRecuperacao: autorInclusao,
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
  if (recalculo) {
    if (!guide?.hash || guide.hash !== preparada.hash || guide.id !== referenciaAtual.id)
      throw Object.assign(new Error('A guia mudou durante o recálculo.'), { code: 'GUIA_ALTERADA', status: 409 });
    recalculo.emitida = guide;
  }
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
  // Internal intent, never serialized into the provider payload. The dispatch
  // guard compares it with the fiscal state again after authentication.
  return comContextoSerpro({ referenciaDas: Object.freeze({ portalClientId: normalizedCompanyId,
    competencia: normalizedCompetencia, cnpj: onlyDigits(portalClient.cnpj),
    numeroDeclaracao: String(validacaoDocumental.numeroDeclaracao).trim() }) },
  () => resolvedServiceId === SERPRO_PGDASD_SERVICE_COBRANCA ? service.emitirDasCobranca(params) : service.emitirDasNormal(params));

}

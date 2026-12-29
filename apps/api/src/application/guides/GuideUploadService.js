import { exigirGuiaArrecadatoria } from './lib/documentoNaoArrecadatorio.js';
import { randomUUID } from "node:crypto";
import { autorizarEscritaUpload } from './autorizarEscritaUpload.js';
import { avisosCompetenciaEncerrada } from '../accounting/fechamentoContabil.js';
import { prepararParcelamentoDaGuia, vincularGuiaParcelamentoTx } from "../accounting/parcelamento/GuiaAvulsaParcelamentoService.js";
import { prisma } from "../../infrastructure/db/prisma.js";
import { GuideParserClient } from "./GuideParserClient.js";
import { getGuideRuntimeSettings } from "./GuideRuntimeSettings.js";
import {
  buildUploadSourceFileId,
  createOrUpdateGuideFromProcessing,
  exigirIdentidadeDaReferenciaDas,
  findPortalClientByCnpj,
  getFriendlyGuideMessage,
  hashPdf,
  MENSAGEM_DAS_EXISTENTE,
  toUnidentifiedGuideResponse,
} from "./GuideService.js";

function hasRequiredParsedData(parsed) {
  return Boolean(parsed?.cnpj && parsed?.competencia && Number.isFinite(Number(parsed?.valor)));
}

function normalizeUploadFiles(files) {
  if (!Array.isArray(files)) return [];
  return files.filter((file) => file?.buffer && Buffer.isBuffer(file.buffer));
}

function buildErrorEntry({ code, reason, message }) {
  return {
    code: code || "GUIDE_PROCESSING_ERROR",
    reason: reason || "unknown_error",
    message: message || getFriendlyGuideMessage({ code, reason }),
  };
}

function buildExtractedPayload({ parsed, hash, fileName, parserError = null }) {
  const base = parsed && typeof parsed === "object" ? parsed : {};
  // Promove composicao e quotas (vindos de parsed.fields para DARFs) ao topo
  // para que a Circular consuma direto via guide.extracted.composicao / .quotas
  // sem precisar navegar pelo subobjeto fields.
  const subFields = base.fields && typeof base.fields === "object" ? base.fields : {};
  const composicao = Array.isArray(subFields.composicao) ? subFields.composicao : null;
  const quotas = Array.isArray(subFields.quotas) ? subFields.quotas : null;
  // ⚠⚠ O `numeroDocumento` SOBE AO TOPO PORQUE É LÁ QUE TODO MUNDO O PROCURA — e "todo mundo" é
  // literal: `getGuideNumeroDocumento` (worker), `guiaDaParcelaParaTela` (a linha da parcela) e a
  // rota `POST /firm/guides/:id/buscar-pagamento` leem `extracted.numeroDocumento`. Deixá-lo dentro
  // de `fields` seria escrevê-lo num lugar que ninguém lê — o botão continuaria desabilitado com o
  // motivo "guia sem número de documento", exatamente como antes.
  //
  // ⚠ SÓ DÍGITOS, e o `pdf-reader` já garante isso. Não normalize de novo aqui: o PAGTOWEB recebe o
  // valor por `buildPagtoWebPayload`, que faz o seu próprio `replace(/\D+/g, "")`. Uma segunda
  // limpeza neste ponto seria a segunda regra sobre o mesmo dado — e é assim que dois lugares
  // passam a discordar sobre qual documento consultar.
  //
  // ⚠ AUSÊNCIA É RESPOSTA. O `pdf-reader` devolve `null` quando a leitura não é inequívoca (duas
  // ocorrências divergentes no documento, ou número que não confere com o código de barras dele),
  // e o motivo viaja nos `warnings`. Número errado faria o PAGTOWEB consultar o documento de OUTRO
  // contribuinte — o aviso de `CaptureSerproGuidesService.extractDocumentNumber`, que já custou uma
  // carteira inteira de guias com o CNPJ do escritório gravado como número.
  const numeroDocumento = String(subFields.numeroDocumento || "").trim() || null;
  return {
    ...base,
    ...(composicao ? { composicao } : {}),
    ...(quotas ? { quotas } : {}),
    ...(numeroDocumento ? { numeroDocumento } : {}),
    uploadHash: hash,
    sourceFileName: fileName || null,
    // ⚠ SÓ APARECE QUANDO O PARSER FALHOU — ausência continua significando "extraiu normalmente",
    // e nenhum `extracted` já gravado ganha campo novo. É o rastro que faltava para distinguir
    // "este documento não tem composição" de "o parser não rodou nesta guia".
    ...(parserError ? { parserError } : {}),
  };
}

async function createTaxDocumentAudit({
  requestId,
  hash,
  fileName,
  parserSource,
  success,
  parsedData,
  parseError,
}) {
  const metadata =
    parseError && !success
      ? {
          code: parseError.code,
          message: String(parseError.message || ""),
        }
      : {};
  return prisma.taxDocument.create({
    data: {
      requestId,
      contentHash: hash,
      sourceFileName: fileName,
      extractions: {
        create: {
          success,
          parserSource,
          documentType: parsedData?.tipo ?? null,
          payload: success && parsedData ? { ...parsedData } : {},
          confidence: parsedData?.confidence ?? null,
          warnings: [],
          rawText: parsedData?.rawTextSample ?? null,
        },
      },
      logs: {
        create: [
          {
            step: "EXTRACT",
            message: success ? "success" : "failed",
            metadata,
          },
          {
            step: "ROUTING",
            message: "evaluating",
            metadata: {},
          },
        ],
      },
    },
  });
}

async function finalizeTaxDocumentLinks(documentId, { guideId, portalClientId }, client = prisma) {
  const data = {};
  if (guideId != null) data.guideId = guideId;
  if (portalClientId != null) data.portalClientId = portalClientId;
  if (Object.keys(data).length > 0) {
    await client.taxDocument.update({
      where: { id: documentId },
      data,
    });
  }
  await client.taxDocumentProcessingLog.create({
    data: {
      documentId,
      step: "GUIDE",
      message: "linked",
      metadata: {
        guideId: guideId ?? null,
        portalClientId: portalClientId ?? null,
      },
    },
  });
}

async function savePendingGuide({
  autorId, empresaIdentificada = null,
  existingGuideId,
  fileName,
  parsed,
  hash,
  errorEntry,
}) {
  const anterior = existingGuideId ? await prisma.guide.findUnique({where:{id:existingGuideId}}) : null;
  // Legado sem prova não ganha autoria por reupload; outro ator não assume o documento.
  const uploadAutorId = anterior ? anterior.extracted?.uploadAutorId : autorId;
  if (anterior && uploadAutorId !== autorId) throw Object.assign(new Error('Autoria do upload não comprovada.'), {code:'forbidden',status:403});
  if (anterior?.portalClientId) throw Object.assign(new Error('A guia já está vinculada. Exclua e importe novamente.'), {code:'GUIA_EMPRESA_IMUTAVEL',status:409});
  const guide = await createOrUpdateGuideFromProcessing({
    existingGuideId,
    snapshotEsperado: anterior,
    autorizarEscrita: (db,atual) => autorizarEscritaUpload(db, atual, autorId, empresaIdentificada),
    portalClientId: null,
    legacyCompanyId: null,
    parsed: parsed.data,
    source: "UPLOAD",
    sourceFileId: buildUploadSourceFileId(hash),
    sourcePath: fileName,
    driveInboxFolderId: null,
    driveFinalFolderId: null,
    driveFinalFileId: null,
    pdfBytes: parsed.buffer,
    hash: null,
    status: "ERROR",
    errors: [errorEntry],
    extracted: { ...buildExtractedPayload({
      parsed: parsed.data,
      hash,
      fileName,
    }), identificacaoTipoPendente: !parsed.data?.tipo, ...(uploadAutorId ? {uploadAutorId} : {}) },
  });
  return guide;
}

async function processUploadedFile({ file, parserClient, requestId: headerRequestId, autorId }) {
  const fileName = String(file.originalname || file.name || "guia.pdf");
  const fileBuffer = file.buffer;
  const hash = hashPdf(fileBuffer);
  const sourceFileId = buildUploadSourceFileId(hash);
  await autorizarEscritaUpload(prisma, null, autorId, null);
  const anterior = await prisma.guide.findFirst({ where: { hash } });
  if (anterior) await autorizarEscritaUpload(prisma, anterior, autorId, anterior.portalClientId);
  exigirGuiaArrecadatoria(anterior);
  const requestId = randomUUID();
  const parseTraceId = headerRequestId || requestId;

  const duplicate = await prisma.guide.findFirst({
    where: { hash, status: "PROCESSED" },
    select: { id: true, portalClientId: true, tipo: true, parcelamentoId: true, numeroParcela: true, parcela: { select: { id: true } } },
  });
  if (duplicate) {
    if (duplicate.id !== anterior?.id || duplicate.portalClientId !== anterior?.portalClientId)
      await autorizarEscritaUpload(prisma, duplicate, autorId, duplicate.portalClientId);
    if (duplicate.tipo === 'SIMPLES' && !duplicate.parcelamentoId && !duplicate.numeroParcela && !duplicate.parcela)
      throw Object.assign(new Error(MENSAGEM_DAS_EXISTENTE), { code: 'GUIDE_DUPLICATE_OPERATION', status: 409 });
    const code = "GUIDE_DUPLICATE_HASH";
    const reason = "duplicate_hash";
    return {
      status: "SKIPPED",
      code,
      reason,
      message: getFriendlyGuideMessage({ code, reason }),
      fileName,
      extracted: { uploadHash: hash },
    };
  }

  let parsedData;
  try {
    parsedData = await parserClient.parsePdf({
      buffer: fileBuffer,
      filename: fileName,
      requestId: parseTraceId,
    });
  } catch (parseErr) {
    const errorEntry = buildErrorEntry({
      code: parseErr?.code || "GUIDE_PROCESSING_ERROR",
      reason: parseErr?.message || "guide_processing_error",
    });
    const taxDoc = await createTaxDocumentAudit({
      requestId,
      hash,
      fileName,
      parserSource: parserClient.getParserSource(),
      success: false,
      parsedData: null,
      parseError: parseErr,
    });
    const existingGuideErr = sourceFileId
      ? await prisma.guide.findFirst({
          where: { sourceFileId },
          select: { id: true },
        })
      : null;
    const pendingGuide = await savePendingGuide({ autorId,
      existingGuideId: existingGuideErr?.id || null,
      fileName,
      parsed: { data: {}, buffer: fileBuffer },
      hash,
      errorEntry,
    });
    await finalizeTaxDocumentLinks(taxDoc.id, {
      guideId: pendingGuide.id,
      portalClientId: null,
    });
    return {
      status: "ERROR",
      guideId: pendingGuide.id,
      code: errorEntry.code,
      reason: errorEntry.reason,
      message: errorEntry.message,
      fileName,
      extracted: { uploadHash: hash },
    };
  }

  const taxDoc = await createTaxDocumentAudit({
    requestId,
    hash,
    fileName,
    parserSource: parserClient.getParserSource(),
    success: true,
    parsedData,
    parseError: null,
  });

  const parsed = {
    data: parsedData,
    buffer: fileBuffer,
  };
  const portalClient = await findPortalClientByCnpj(parsedData.cnpj);
  const hasRequired = hasRequiredParsedData(parsedData);
  const existingGuide = sourceFileId
    ? await prisma.guide.findFirst({
        where: { sourceFileId },
      })
    : null;

  if (!hasRequired || !portalClient) {
    const reasons = [
      ...(!portalClient ? ["company_not_found_by_cnpj"] : []),
      ...(!hasRequired ? ["missing_required_parsed_fields"] : []),
    ];
    const reason = reasons.join(",");
    const code = "GUIDE_NOT_PROCESSED";
    const errorEntry = buildErrorEntry({ code, reason });
    const pendingGuide = await savePendingGuide({ autorId, empresaIdentificada: portalClient?.id,
      existingGuideId: existingGuide?.id || null,
      fileName,
      parsed,
      hash,
      errorEntry,
    });
    await finalizeTaxDocumentLinks(taxDoc.id, {
      guideId: pendingGuide.id,
      portalClientId: null,
    });
    return {
      status: "ERROR",
      guideId: pendingGuide.id,
      code,
      reason,
      message: errorEntry.message,
      fileName,
      extracted: buildExtractedPayload({ parsed: parsedData, hash, fileName }),
    };
  }

  const guide = await prisma.$transaction(async tx => {
    await autorizarEscritaUpload(tx, existingGuide, autorId, portalClient.id);
    const guide = await createOrUpdateGuideFromProcessing({
    transactionClient: tx,
    autorIdRecuperacao: autorId,
    existingGuideId: existingGuide?.id || null,
    snapshotEsperado: existingGuide,
    autorizarEscrita: (db,atual)=>autorizarEscritaUpload(db,atual,autorId,portalClient.id,parsedData.cnpj),
    portalClientId: portalClient.id,
    legacyCompanyId: portalClient.companyId || null,
    parsed: parsedData,
    source: "UPLOAD",
    sourceFileId,
    sourcePath: fileName,
    driveInboxFolderId: null,
    driveFinalFolderId: null,
    driveFinalFileId: null,
    pdfBytes: fileBuffer,
    hash,
    status: "PROCESSED",
    errors: [],
    extracted: {...buildExtractedPayload({ parsed: parsedData, hash, fileName }), uploadAutorId:autorId},
  });

  // A importação não exclui outras referências da empresa/competência.

  await finalizeTaxDocumentLinks(taxDoc.id, {
    guideId: guide.id,
    portalClientId: portalClient.id,
  }, tx);
    return guide;
  }, { isolationLevel: 'Serializable' });

  return {
    status: guide.status,
    ...(guide.status !== "PROCESSED" ? {code:"GUIA_DOCUMENTO_INVALIDO"} : {}),
    guideId: guide.id,
    companyId: portalClient.id,
    competencia: guide.competencia,
    warnings: avisosCompetenciaEncerrada(guide),
    fileName,
    message: guide.status === "PROCESSED" ? "Guia processada e salva com sucesso." : "A guia foi guardada para revisão, mas o PDF não pôde ser validado.",
    extracted: buildExtractedPayload({ parsed: parsedData, hash, fileName }),
  };
}

export async function processUploadedGuides({ files, requestId: uploadRequestId, autorId }) {
  const normalizedFiles = normalizeUploadFiles(files);
  const runtime = await getGuideRuntimeSettings();
  if (!runtime.pdfReaderUrl) {
    const err = new Error("pdf_reader_not_configured");
    err.code = "PDF_READER_NOT_CONFIGURED";
    throw err;
  }
  const parserClient = GuideParserClient.create({
    pdfReaderUrl: runtime.pdfReaderUrl,
  });
  const results = [];

  for (const file of normalizedFiles) {
    try {
      // eslint-disable-next-line no-await-in-loop
      results.push(
        await processUploadedFile({
          file,
          parserClient,
          requestId: uploadRequestId,
          autorId,
        })
      );
    } catch (err) {
      const fileName = String(file.originalname || file.name || "guia.pdf");
      if (['GUIDE_CNPJ_MISMATCH','forbidden','GUIA_IDENTIDADE_IMUTAVEL','GUIA_EMPRESA_IMUTAVEL','GUIA_ALTERADA','GUIDE_DUPLICATE_OPERATION', 'DAS_VINCULO_FISCAL_NECESSARIO', 'GRUPO_ACESSO_NEGADO'].includes(err?.code) || err?.dasMensalConflito) {
        results.push({ status: 'ERROR', code: err.code, reason: err.message, message: err.message, fileName });
        continue;
      }
      const code = err?.code || "GUIDE_PROCESSING_ERROR";
      const reason = err?.message || "guide_processing_error";
      const errorEntry = buildErrorEntry({ code, reason });
      const hash = hashPdf(file.buffer);
      const existingGuide = await prisma.guide.findFirst({
        where: { sourceFileId: buildUploadSourceFileId(hash) },
        select: { id: true },
      });
      const pendingGuide = await savePendingGuide({ autorId,
        existingGuideId: existingGuide?.id || null,
        fileName,
        parsed: {
          data: {},
          buffer: file.buffer,
        },
        hash,
        errorEntry,
      });
      results.push({
        status: "ERROR",
        guideId: pendingGuide.id,
        code,
        reason,
        message: errorEntry.message,
        fileName,
        extracted: {
          uploadHash: hash,
        },
      });
    }
  }

  const processedGuideIds = results
    .filter((item) => item.status === "PROCESSED" && item.guideId)
    .map((item) => String(item.guideId));

  return {
    total: normalizedFiles.length,
    processed: results.filter((item) => item.status === "PROCESSED").length,
    errors: results.filter((item) => item.status === "ERROR").length,
    skipped: results.filter((item) => item.status === "SKIPPED").length,
    processedGuideIds,
    warnings: results.flatMap(item => item.warnings || []),
    results,
  };
}

function normalizeCnpj(cnpj) {
  return String(cnpj || "").replace(/\D+/g, "");
}

export async function uploadGuideForPortalClient({ portalClientId, fileBuffer, fileName, metadata, autorId }) {
  const portalClient = await prisma.portalClient.findUnique({
    where: { id: String(portalClientId) },
    select: { id: true, cnpj: true, razao: true, companyId: true },
  });
  if (!portalClient) {
    const err = new Error("portal_company_not_found");
    err.code = "PORTAL_COMPANY_NOT_FOUND";
    throw err;
  }

  await autorizarEscritaUpload(prisma, null, autorId, portalClient.id);
  const runtime = await getGuideRuntimeSettings();
  let parsedData = {};
  // ⚠ ESTE `catch` ERA MUDO, E FOI ELE QUE FEZ A COMPOSIÇÃO DO DAS SUMIR (medido em 20/08/2026).
  //
  // Diferente do upload em lote — que RECUSA quando o `pdf-reader` não está configurado —, aqui a
  // falha do parser é tolerada de propósito: o contador informa `metadata` (tipo/competência/valor)
  // e a guia é criada mesmo assim. O problema nunca foi tolerar; foi tolerar EM SILÊNCIO.
  //
  // Com `parsedData = {}`, o `extracted` da guia nasce com exatamente
  // `{tipo, competencia, valor, vencimento, uploadHash, sourceFileName}` — a assinatura literal da
  // guia da parcela 7/19 do PARCSN da ALESSANDRO NIGRO, sem `cnpj`, sem `fields` e, sobretudo, sem
  // `composicao`. Dali para a frente `TributoParcela` nasce vazia e a baixa da parcela só existe
  // pela declaração manual do contador — tudo isso a partir de uma exceção que ninguém registrou.
  //
  // O motivo da falha vai para o LOG e para o próprio `extracted` (`parserError`): sem ele, a única
  // forma de descobrir que o parser não rodou é comparar as chaves do JSON de uma guia com as de
  // outra.
  let parserError = null;
  if (runtime.pdfReaderUrl) {
    const parserClient = GuideParserClient.create({ pdfReaderUrl: runtime.pdfReaderUrl });
    try {
      parsedData = await parserClient.parsePdf({
        buffer: fileBuffer,
        filename: fileName || "guia.pdf",
        requestId: randomUUID(),
      });
    } catch (parseErr) {
      parserError = { code: parseErr?.code || "GUIDE_PROCESSING_ERROR", message: String(parseErr?.message || "") };
      // `log` do pino não alcança este módulo (ele é service, não rota); mesmo fallback de
      // `SerproPgdasDeclaracaoService` e de `GuideService`.
      console.warn(
        "[GuideUpload] pdf-reader falhou no upload por empresa — a guia segue com os metadados informados, SEM composição",
        { code: parserError.code, message: parserError.message, fileName, portalClientId: portalClient.id },
      );
    }
  } else {
    parserError = { code: "PDF_READER_NOT_CONFIGURED", message: "PDF_READER_URL ausente" };
    console.warn(
      "[GuideUpload] pdf-reader não configurado — upload por empresa segue sem extração",
      { fileName, portalClientId: portalClient.id },
    );
  }

  const merged = {
    tipo: String(metadata?.tipo || parsedData?.tipo || "").trim().toUpperCase() || null,
    competencia: String(metadata?.competencia || parsedData?.competencia || "").trim() || null,
    // O total lido do documento prevalece sobre o formulário: um valor informado
    // sem centavos não pode apagar os centavos comprovados pelo PDF.
    valor: parsedData?.valor != null && Number.isFinite(Number(parsedData.valor)) && Number(parsedData.valor) > 0
      ? Number(parsedData.valor)
      : (metadata?.valor != null ? Number(metadata.valor) : null),
    vencimento: metadata?.vencimento || parsedData?.vencimento || null,
  };

  if (!merged.tipo || !merged.competencia) {
    return { needsMetadata: true, parsed: merged, extractedCnpj: parsedData?.cnpj, extractedRazaoSocial: parsedData?.razaoSocial };
  }

  // Validate CNPJ match if extracted from PDF
  const extractedCnpj = parsedData?.cnpj ? normalizeCnpj(parsedData.cnpj) : null;
  const companyCnpj = normalizeCnpj(portalClient.cnpj);

  if (extractedCnpj && extractedCnpj !== companyCnpj) {
    const err = new Error(`CNPJ da guia (${extractedCnpj}) não corresponde ao CNPJ da empresa (${companyCnpj})`);
    err.code = "GUIDE_CNPJ_MISMATCH";
    throw err;
  }

  const hash = hashPdf(fileBuffer);
  const sourceFileId = buildUploadSourceFileId(hash);
  exigirGuiaArrecadatoria(await prisma.guide.findFirst({ where: { hash } }));
  const existingGuide = await prisma.guide.findFirst({
    where: { sourceFileId },
    include: { parcela: true },
  });

  if (existingGuide?.portalClientId && existingGuide.portalClientId !== portalClient.id) throw Object.assign(new Error("Este documento pertence a outra empresa."), { code: "GUIDE_CNPJ_MISMATCH" });
  // Refuse monthly-reference reclassification before a parcelamento helper
  // can create anything. The shared writer repeats this check against its CAS read.
  exigirIdentidadeDaReferenciaDas(existingGuide, { tipo: merged.tipo, competencia: merged.competencia,
    portalClientId: portalClient.id, source: 'UPLOAD', numeroParcela: metadata?.numeroParcela,
    parcelamentoId: metadata?.parcelamentoId, parcela: metadata?.isParcelamento === true });
  return prisma.$transaction(async tx => {
  await autorizarEscritaUpload(tx, existingGuide, autorId, portalClient.id, parsedData.cnpj);
  const contratoGuia = await prepararParcelamentoDaGuia({ portalClientId: portalClient.id, metadata, guiaExistente: existingGuide, client: tx });

  const guide = await createOrUpdateGuideFromProcessing({
    transactionClient: tx,
    conferenciaManual: true,
    snapshotEsperado: existingGuide,
    autorizarEscrita: (db, atual) => autorizarEscritaUpload(db, atual, autorId, portalClient.id, parsedData.cnpj),
    autorIdRecuperacao: autorId,
    existingGuideId: existingGuide?.id || null,
    ...(contratoGuia ? { parcelamentoId: contratoGuia.id } : {}),
    portalClientId: portalClient.id,
    legacyCompanyId: portalClient.companyId || null,
    parsed: {
      cnpj: parsedData?.cnpj || null,
      razaoSocial: parsedData?.razaoSocial || portalClient.razao,
      competencia: merged.competencia,
      tipo: merged.tipo,
      valor: Number.isFinite(merged.valor) ? merged.valor : null,
      vencimento: merged.vencimento,
    },
    source: "UPLOAD",
    sourceFileId,
    sourcePath: fileName || "guia.pdf",
    driveInboxFolderId: null,
    driveFinalFolderId: null,
    driveFinalFileId: null,
    pdfBytes: fileBuffer,
    hash,
    status: "PROCESSED",
    errors: [],
    extracted: buildExtractedPayload({
      parsed: { ...parsedData, ...merged, uploadAutorId:autorId, ...(contratoGuia ? { isParcelamento: true, parcelamentoAvulso: contratoGuia.origem === "GUIA_AVULSA", indicacaoParcelamentoId: metadata.indicacaoId || null } : {}) }, hash, fileName: fileName || "guia.pdf", parserError,
    }),
  });

  if (contratoGuia) {
    await vincularGuiaParcelamentoTx(tx, { portalClientId: portalClient.id, guideId: guide.id, parcelamentoId: contratoGuia.id, numeroParcela: metadata.numeroParcela });
    guide.parcelamentoId = contratoGuia.id;
    guide.parcelamento = contratoGuia;
    guide.numeroParcela = metadata.numeroParcela == null ? guide.numeroParcela : Number(metadata.numeroParcela);
  }

  return { needsMetadata: false, guide, guideId: guide.id, warnings: avisosCompetenciaEncerrada(guide) };
  }, { isolationLevel: 'Serializable' });
}

export async function listUnidentifiedGuides({ page = 1, limit = 25, autorId }) {
  await autorizarEscritaUpload(prisma, null, autorId, null);
  const take = Math.min(Math.max(Number(limit) || 25, 1), 200);
  const pageNum = Math.max(Number(page) || 1, 1);
  const skip = (pageNum - 1) * take;
  const where = {
    source: "UPLOAD",
    status: "ERROR",
    portalClientId: null,
    extracted: { path: ["uploadAutorId"], equals: autorId },
  };
  const [items, total] = await prisma.$transaction([
    prisma.guide.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      skip,
      take,
    }),
    prisma.guide.count({ where }),
  ]);

  return {
    items: items.map(toUnidentifiedGuideResponse),
    total,
    page: pageNum,
    limit: take,
  };
}

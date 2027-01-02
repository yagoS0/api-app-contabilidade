import { lerConsultaIndicePgdas } from '../modules/fiscal/infrastructure/prisma/estadoDocumentalPgdas.js';
import { contextoSerproAtual } from '../application/fiscal/serpro/serproCallContext.js';
import { exigirCustodiaDas, custodiaDasConfere, disponibilidadeEnvioDas, dasMensal, conferenciaManualDasValida, revisaoConferenciaDas, referenciaDeclaratoriaDas } from '../modules/fiscal/publicPgdas.js';
import { createHash } from 'node:crypto';
import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva, transacaoSn } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { custodiarDocumentosSn, autorizarLeituraCustodiaSn, autorizarGuiaCustodiadaSn, negarLeituraSn } from '../modules/fiscal/infrastructure/prisma/custodiaSn.js';
import { lerDownloadDocumentoPgdas, validarDasManualPgdas } from './documentosPgdas.js';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { identidadeDocumentoPgdasConfere, numeroDeclaracaoDocumentoPgdas } from '../modules/fiscal/domain/identidadeDocumentoPgdas.js';
import { contextoInclusaoDasMensal } from './grupoEstabelecimentosPgdas.js';

// Capacidade local antes do transporte; não muda o perfil nem concede autoria.
export async function prepararCustodiaDasSistema(entrada, db = prisma) {
  if (!persistenciaSnAtiva() || entrada.autorId) return null;
  return transacaoSn(db, async tx => {
    const contexto = await contextoInclusaoDasMensal(entrada, tx);
    const [capacidade] = await tx.$queryRaw`SELECT coalesce(has_function_privilege(current_user,
      to_regprocedure('public.sn_custodiar_documento(text,text,date,text,text,text,text,text,jsonb)'), 'EXECUTE'), false) AS permitido`;
    if (contexto.executor !== 'SISTEMA' || !capacidade?.permitido)
      throw Object.assign(new Error('A custódia estruturada do DAS automático não está disponível nesta instalação.'), {
        code: 'SN_DAS_AUTORIA_SISTEMA_PENDENTE', status: 409,
      });
    return { executor: 'SISTEMA', rotina: 'das', claimKey: contexto.execucaoChave, owner: contexto.execucaoOwner };
  });
}

export async function autorizarHistoricoSn(entrada, db = prisma) {
  if (!persistenciaSnAtiva()) return null;
  return autorizarLeituraCustodiaSn(db, entrada);
}

export async function lerDocumentoCustodiadoSn(entrada, fonte, tipo, ler = lerDownloadDocumentoPgdas, db = prisma) {
  const prova = await autorizarHistoricoSn(entrada, db);
  if (!prova) return ler(fonte, { tipo });
  if (!['recibo', 'declaracao'].includes(tipo) || fonte.contextoIncompativel || fonte.portalClientId !== entrada.portalClientId
    || fonte.competencia !== entrada.competencia || String(fonte.numeroDeclaracao) !== String(entrada.numeroDeclaracao)) negarLeituraSn();
  if (!fonte.storageKey) return { erro: 'PDF_AUSENTE' };
  const documentos = prova.documentos.filter(d => d.tipo === (tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO') && d.storageKey === fonte.storageKey);
  if (documentos.length !== 1) negarLeituraSn();
  const documento = documentos[0];
  // Never recover another PDF from circular metadata after custody validation.
  const resultado = await ler({ ...fonte, metadata: null }, { tipo });
  const atual = await autorizarHistoricoSn(entrada, db);
  if (JSON.stringify(atual) !== JSON.stringify(prova)) negarLeituraSn();
  if (resultado.erro) return resultado;
  if (!Buffer.isBuffer(resultado.buffer) || createHash('sha256').update(resultado.buffer).digest('hex') !== documento.hash) negarLeituraSn();
  return resultado;
}

// A guide without exact declaration identity is a pending custody item, never
// silently attached to the latest declaration of the period.
export async function validarIdentidadeDasPgdas(entrada, guia, { antesDaPreparacao = false } = {}) {
  const buffer = guia?.pdfBytes ? Buffer.from(guia.pdfBytes) : null;
  const negar = () => { throw Object.assign(new Error('DAS sem prova da versão fiscal exata.'), { code: 'SN_DAS_CUSTODIA_PENDENTE' }); };
  if (!buffer?.length || buffer.length > 8 * 1024 * 1024 || !entrada.numeroDeclaracao
    || guia.portalClientId !== entrada.portalClientId || guia.competencia !== entrada.competencia
    || guia.tipo !== 'SIMPLES' || guia.parcelamentoId || guia.parcelaId
    || createHash('sha256').update(buffer).digest('hex') !== guia.hash) negar();
  const pdf = await pdfParse(new Uint8Array(buffer), { max: 50 });
  if (pdf.numpages > 50 || pdf.text?.length > 2 * 1024 * 1024) negar();
  if (!identidadeDocumentoPgdasConfere(pdf.text, entrada)) {
    const numeroRecebido = numeroDeclaracaoDocumentoPgdas(pdf.text);
    // Only a valid PDF of another declaration can make a completed cache obsolete.
    // Malformed bytes, another taxpayer/period and failures after writing cannot do so.
    if (antesDaPreparacao && numeroRecebido
      && identidadeDocumentoPgdasConfere(pdf.text, { ...entrada, numeroDeclaracao: numeroRecebido }))
      throw Object.assign(new Error('O DAS salvo pertence a outra declaração confirmada.'), {
        code: 'PGDAS_DECLARACAO_DIVERGENTE', cacheDasDeclaracaoIncompativel: true, status: 409,
      });
    negar();
  }
  return buffer;
}

export async function registrarCustodiaDasPgdas(entrada, guia, db = prisma) {
  const buffer = await validarIdentidadeDasPgdas(entrada, guia);
  const negar = () => { throw Object.assign(new Error('DAS sem prova da versão fiscal exata.'), { code: 'SN_DAS_CUSTODIA_PENDENTE' }); };
  return transacaoSn(db, async tx => {
    const atual = await tx.guide.findUnique({where:{id:guia.id}});
    const circular = await tx.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:entrada.portalClientId,competencia:entrada.competencia}}});
    if (!atual || atual.hash !== guia.hash || !guia.updatedAt || new Date(atual.updatedAt).getTime() !== new Date(guia.updatedAt).getTime()
      || !Buffer.from(atual.pdfBytes || []).equals(buffer)
      || String(circular?.pgdasNumeroDeclaracao || '') !== String(entrada.numeroDeclaracao)) negar();
    const execucaoSistema = await prepararCustodiaDasSistema(entrada, tx);
    const ids = persistenciaSnAtiva() ? await custodiarDocumentosSn(tx, { ...entrada, execucaoSistema }, [{ tipo:'DAS',guiaId:guia.id,
      buffer,hash:guia.hash,storageKey:`database:Guide:${guia.id}:${guia.hash}` }]) : [];
    const custodiaDas = {numeroDeclaracao:String(entrada.numeroDeclaracao),portalClientId:entrada.portalClientId,
      competencia:entrada.competencia,hash:guia.hash,modo:persistenciaSnAtiva()?'estruturada':'legado'};
    const preparacao = atual.extracted?.preparacaoCustodiaDas === true;
    const emailStatus = atual.extracted?.cancelamentoEnvioDas ? (atual.emailStatus==='SENT'?'SENT':'CANCELLED') : atual.extracted?.novaReferenciaGuia ? atual.emailStatus : preparacao ? (atual.extracted?.emailStatusAposCustodia === 'PRESERVE' ? atual.extracted?.emailStatusAnteriorCustodia || null : 'PENDING') : atual.emailStatus;
    const r = await tx.guide.updateMany({where:{id:guia.id,hash:guia.hash,updatedAt:atual.updatedAt,pdfBytes:buffer},
      data:{status:'PROCESSED',emailStatus,extracted:{...(atual.extracted || {}),preparacaoCustodiaDas:false,custodiaDas}}});
    if(r.count !== 1) negar();
    return ids;
  });
}

export async function registrarCustodiaPgdas(entrada, arquivos, db = prisma) {
  if (!persistenciaSnAtiva()) return null;
  const documentos = [];
  for (const [tipo, arquivo] of Object.entries(arquivos)) {
    if (!arquivo) continue;
    const r = await lerDownloadDocumentoPgdas({ portalClientId: entrada.portalClientId,
      cnpj: entrada.cnpj, competencia: entrada.competencia, numeroDeclaracao: String(entrada.numeroDeclaracao),
      storageKey: arquivo.storageKey }, { tipo });
    if (r.erro || !Buffer.isBuffer(r.buffer) || !r.buffer.equals(arquivo.buffer)) {
      throw Object.assign(new Error('Documento sem prova de identidade, versão ou conteúdo.'), { code: 'SN_CUSTODIA_INCOMPATIVEL' });
    }
    documentos.push({ tipo: tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO', storageKey: arquivo.storageKey,
      buffer: r.buffer, hash: createHash('sha256').update(r.buffer).digest('hex') });
  }
  return custodiarDocumentosSn(db, entrada, documentos);
}

// Downloads may read a valid historical version. Dispatch must use the current
// declaration and re-read the exact bytes after any preparatory reservation.
export async function exigirCustodiaDasVigente(guia, db = prisma) {
  const esperada = guia;
  if (guia?.id && (!guia.source || !guia.tipo || guia.pdfBytes === undefined)) {
    guia = await db.guide.findUnique({ where: { id: guia.id } });
    if (guia && ['id', 'portalClientId', 'competencia', 'tipo', 'source', 'hash'].some(campo => esperada[campo] != null && esperada[campo] !== guia[campo]))
      throw Object.assign(new Error('A identidade do documento mudou.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 });
  }
  if (!guia?.source || !guia?.tipo) throw Object.assign(new Error('Identidade documental não comprovada para envio.'), { code: 'GUIA_CONTEXTO_INCOMPLETO' });
  if (!dasMensal(guia)) return;
  if (!guia.pdfBytes?.length) throw Object.assign(new Error('A guia não possui PDF disponível.'), { code: 'GUIA_SEM_PDF', status: 409 });
  const revisaoValida = valor => valor != null && Number.isFinite(new Date(valor).getTime());
  if (!revisaoValida(guia.updatedAt)) throw Object.assign(new Error('A revisão documental não foi comprovada.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 });
  const chave = { portalClientId_competencia: { portalClientId: guia.portalClientId, competencia: guia.competencia } };
  const ler = async () => {
    const [atual, circular, snapshot, company] = await Promise.all([
      db.guide.findUnique({ where: { id: guia.id } }), db.companyMonthlyCircular.findUnique({ where: chave }),
      db.apuracaoSnapshot.findUnique({ where: chave }),
      db.portalClient.findUnique({ where: { id: guia.portalClientId }, select: { id: true, cnpj: true } }),
    ]);
    const consulta = await lerConsultaIndicePgdas(db, guia, company, circular, snapshot);
    return { atual, circular, snapshot, consulta };
  };
  const validar = ({ atual, ...estado }) => {
    if (atual && !atual.pdfBytes?.length) throw Object.assign(new Error('A guia não possui PDF disponível.'), { code: 'GUIA_SEM_PDF', status: 409 });
    if (!atual || !revisaoValida(atual.updatedAt) || atual.id !== guia.id || atual.hash !== guia.hash || atual.portalClientId !== guia.portalClientId
      || atual.competencia !== guia.competencia || atual.source !== guia.source || atual.tipo !== guia.tipo
      || !Buffer.from(atual.pdfBytes || []).equals(Buffer.from(guia.pdfBytes || [])))
      throw Object.assign(new Error('O documento mudou. Confira o DAS antes de enviar.'), { code: 'SN_DAS_CUSTODIA_PENDENTE' });
    if ([estado.circular, estado.snapshot].some(row => row && !revisaoValida(row.updatedAt)))
      throw Object.assign(new Error('A revisão fiscal não foi comprovada.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 });
    const envio = disponibilidadeEnvioDas(atual, estado);
    if (envio.estado !== 'ENVIAR') throw Object.assign(new Error(envio.estado === 'RETIFICACAO_PENDENTE' ? 'Retificação pendente.' : 'Atualizar DAS.'), { code: envio.motivo, status: 409 });
  };
  const antes = await ler(); validar(antes);
  const depois = await ler(); validar(depois);
  if (JSON.stringify(antes) !== JSON.stringify(depois)) throw Object.assign(new Error('A revisão do DAS mudou antes do envio.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 });
}

// Called only under the existing fiscal/guide reservation locks. Preserve a validated
// legacy review before transport bookkeeping changes updatedAt; never infer a review.
export async function preservarConferenciaManualNaReserva(guia, tx) {
  if (guia.extracted?.conferenciaManualDas || !conferenciaManualDasValida(guia)) return;
  await exigirCustodiaDasVigente(guia, tx);
  const chave = { portalClientId_competencia: { portalClientId: guia.portalClientId, competencia: guia.competencia } };
  const [circular, snapshot, company] = await Promise.all([
    tx.companyMonthlyCircular.findUnique({where:chave}), tx.apuracaoSnapshot.findUnique({where:chave}),
    tx.portalClient.findUnique({where:{id:guia.portalClientId}}),
  ]);
  const consulta = await lerConsultaIndicePgdas(tx, guia, company, circular, snapshot);
  if (disponibilidadeEnvioDas(guia,{circular,snapshot,consulta}).estado !== 'ENVIAR')
    throw Object.assign(new Error('A conferência fiscal mudou.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
  const result = await tx.guide.updateMany({where:{id:guia.id,portalClientId:guia.portalClientId,updatedAt:guia.updatedAt,hash:guia.hash},data:{
    updatedAt:guia.updatedAt,
    extracted:{...(guia.extracted || {}),conferenciaManualDas:{autorId:guia.reviewedByUserId,conferidaEm:new Date(guia.reviewedAt).toISOString(),
      numeroDeclaracao:referenciaDeclaratoriaDas({circular,snapshot,consulta}),revisao:revisaoConferenciaDas(guia)}},
  }});
  if (result.count !== 1) throw Object.assign(new Error('O documento mudou durante a reserva.'),{code:'GUIA_ALTERADA'});
}

// Historical download only: retain the original immutable declaration proof.
export async function autorizarDownloadDasHistorico(guia, autorId, db = prisma) {
  const recusarDownload = () => { throw Object.assign(new Error('DAS sem custódia da versão fiscal exata.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 }); };
  if (!persistenciaSnAtiva() || Object.hasOwn(guia?.extracted || {}, 'custodiaDas')) recusarDownload();
  const bytes = Buffer.from(guia?.pdfBytes || []);
  if (!autorId || !guia?.id || guia.status !== 'PROCESSED' || !bytes.length || bytes.length > 8 * 1024 * 1024
    || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))
    || createHash('sha256').update(bytes).digest('hex') !== guia.hash) recusarDownload();
  await autorizarGuiaCustodiadaSn(db, { autorId, portalClientId: guia.portalClientId, competencia: guia.competencia }, guia);
}

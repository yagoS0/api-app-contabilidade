import { createHash } from "node:crypto";
import { prisma } from "../../../infrastructure/db/prisma.js";
import { contextoSerproAtual } from "./serproCallContext.js";
import { registrarCustodiaPgdas, autorizarHistoricoSn, lerDocumentoCustodiadoSn } from '../../../composition/custodiaSn.js';
import { conferirDisponibilidadePgdas, fonteDocumentoPgdas, lerDownloadDocumentoPgdas, versaoPgdas } from '../../../composition/documentosPgdas.js';

const prefixo = (companyId, competencia) => `pgdas_historico:${companyId}:${competencia}:`;
const hash = value => createHash("sha256").update(value).digest("hex");
export { versaoPgdas } from '../../../composition/documentosPgdas.js';

export async function registrarVersaoPgdas({ circular, companyId, competencia, hashes = null, legado = false, arquivos = null, cnpj = null }, db = prisma) {
  const versao = versaoPgdas(circular, companyId, competencia, hashes);
  if (!versao) return null;
  // A versão já referenciada foi persistida antes da atualização da circular.
  if (!hashes && circular.metadata?.pgdasHistoricoId === versao.id) return versao.id;
  const ctx = contextoSerproAtual();
  if (arquivos && !legado) await registrarCustodiaPgdas({ portalClientId: companyId, competencia,
    autorId: ctx.userId, cnpj, numeroDeclaracao: versao.numeroDeclaracao }, arquivos, db);
  const value = { ...versao, companyId, competencia, legado, hashes,
    observadaEm: new Date().toISOString(), consultadaEm: circular.serproLastSyncAt ? new Date(circular.serproLastSyncAt).toISOString() : null,
    origem: legado ? "REGISTRO_ANTERIOR" : (ctx.origem || "CONSULTA_PGDAS"), userId: legado ? null : (ctx.userId || null) };
  // Chave única por conteúdo: concorrência/repetição não sobrescreve a evidência anterior.
  await db.appSetting.upsert({ where: { key: prefixo(companyId, competencia) + versao.id },
    create: { key: prefixo(companyId, competencia) + versao.id, value }, update: {} });
  return versao.id;
}

export const hashDocumentoPgdas = buffer => buffer ? hash(buffer) : null;

export async function listarHistoricoPgdas(companyId, competencia, db = prisma, { verificarDisponibilidade = true, autorId } = {}) {
  const acesso = { portalClientId: companyId, competencia, autorId };
  await autorizarHistoricoSn(acesso, db);
  const [registros, circular, snapshot] = await Promise.all([
    db.appSetting.findMany({ where: { key: { startsWith: prefixo(companyId, competencia) } }, orderBy: [{ createdAt: "desc" }, { key: "desc" }], select: { value: true }, take: 501 }),
    db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } }),
    db.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } }, select: { estado: true, numeroDeclaracao: true } }),
  ]);
  let atual = versaoPgdas(circular, companyId, competencia);
  let versoes = registros.slice(0, 500).reverse().map(r => r.value).filter(v => v?.companyId === companyId && v?.competencia === competencia);
  if (atual && !versoes.some(v => v.id === atual.id)) versoes.push({ ...atual, legado: true, observadaEm: null, consultadaEm: circular.serproLastSyncAt || null, origem: "REGISTRO_ATUAL" });
  const custodias = new Map();
  let versoesSemProva = false;
  for (const v of versoes) {
    try { custodias.set(v.id, await autorizarHistoricoSn({ ...acesso, numeroDeclaracao: v.numeroDeclaracao }, db)); }
    catch (error) {
      if (error.code !== 'SN_LEITURA_SEM_PROVA') throw error;
      versoesSemProva = true;
    }
  }
  versoes = versoes.filter(v => custodias.has(v.id));
  if (atual && !custodias.has(atual.id)) atual = null;
  const podeAbrir = (v, tipo) => {
    const custodia = custodias.get(v.id);
    const key = tipo === 'recibo' ? v.reciboFileId : v.declaracaoFileId;
    return custodia ? custodia.documentos.some(d => d.tipo === (tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO') && d.storageKey === key)
      : Boolean(key || (v.id === atual?.id && (circular?.metadata?.dados || circular?.metadata?.rawPayload)));
  };
  let snapshotAutorizado = snapshot;
  if (snapshot?.numeroDeclaracao) {
    try { await autorizarHistoricoSn({ ...acesso, numeroDeclaracao: snapshot.numeroDeclaracao }, db); }
    catch (error) {
      if (error.code !== 'SN_LEITURA_SEM_PROVA') throw error;
      snapshotAutorizado = null;
      versoesSemProva = true;
    }
  }
  const numeros = [...new Set(versoes.map(v => v.numeroDeclaracao))];
  const company = await db.portalClient.findUnique({ where: { id: companyId }, select: { id: true, cnpj: true } });
  const disponibilidade = new Map();
  // A listagem não varre centenas de PDFs; versões antigas continuam abrindo sob demanda.
  for (const v of verificarDisponibilidade ? versoes.slice(-12) : []) {
    disponibilidade.set(v.id, await conferirDisponibilidadePgdas({
      portalClientId: companyId, competencia, pgdasNumeroDeclaracao: v.numeroDeclaracao,
      pgdasDeclaracaoFileId: v.declaracaoFileId, pgdasReciboFileId: v.reciboFileId,
      metadata: v.id === atual?.id && String(v.numeroDeclaracao) === String(circular?.pgdasNumeroDeclaracao) ? circular.metadata : null,
    }, company, competencia, lerDownloadDocumentoPgdas, { autorId, db }));
  }
  await autorizarHistoricoSn(acesso, db);
  for (const v of versoes) {
    const prova = await autorizarHistoricoSn({ ...acesso, numeroDeclaracao: v.numeroDeclaracao }, db);
    if (JSON.stringify(prova) !== JSON.stringify(custodias.get(v.id))) {
      throw Object.assign(new Error('Acesso documental alterado.'), { status: 403, code: 'GRUPO_ACESSO_NEGADO' });
    }
  }
  if (snapshotAutorizado?.numeroDeclaracao) await autorizarHistoricoSn({ ...acesso, numeroDeclaracao: snapshotAutorizado.numeroDeclaracao }, db);
  return { competencia, atualId: atual?.id || null, mudancaDetectada: numeros.length > 1,
    versoesSemProva,
    estadoInterno: snapshotAutorizado?.estado || (versoesSemProva ? null : "aberta"), numeroDeclaracaoInterna: snapshotAutorizado?.numeroDeclaracao || null,
    entregaSemTransmissaoInterna: !!atual && !snapshot?.numeroDeclaracao,
    declaracaoDiferenteDaInterna: !!atual && !!snapshotAutorizado?.numeroDeclaracao && String(snapshotAutorizado.numeroDeclaracao) !== atual.numeroDeclaracao,
    ultimaConsultaEm: atual ? circular?.serproLastSyncAt || null : null, ultimaConsultaStatus: atual ? circular?.serproSyncStatus || null : null,
    limitado: registros.length > 500,
    versoes: versoes.map(v => ({ id: v.id, numeroDeclaracao: v.numeroDeclaracao, receitaBruta: v.receitaBruta, dasTotal: v.dasTotal,
      observadaEm: v.observadaEm, consultadaEm: v.consultadaEm, legado: v.legado, origem: v.origem,
      temDeclaracao: disponibilidade.has(v.id) ? disponibilidade.get(v.id).declaracao.ok : null,
      podeAbrirDeclaracao: disponibilidade.has(v.id) ? disponibilidade.get(v.id).declaracao.ok : podeAbrir(v, 'declaracao'),
      temRecibo: disponibilidade.has(v.id) ? disponibilidade.get(v.id).recibo.ok : null,
      podeAbrirRecibo: disponibilidade.has(v.id) ? disponibilidade.get(v.id).recibo.ok : podeAbrir(v, 'recibo'),
      disponibilidade: disponibilidade.get(v.id) || { erro: 'NAO_VERIFICADO' }, atual: v.id === atual?.id })).reverse() };
}

export async function baixarArquivoHistoricoPgdas(companyId, competencia, id, tipo, db = prisma, ler = lerDownloadDocumentoPgdas, { autorId } = {}) {
  if (!/^[a-f0-9]{64}$/.test(id) || !['declaracao', 'recibo'].includes(tipo)) return { erro: 'VINCULO_DOCUMENTAL_INVALIDO' };
  const acesso = { portalClientId: companyId, competencia, autorId };
  await autorizarHistoricoSn(acesso, db);
  const [registro, circular, company] = await Promise.all([
    db.appSetting.findUnique({ where: { key: prefixo(companyId, competencia) + id } }),
    db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } }),
    db.portalClient.findUnique({ where: { id: companyId }, select: { id: true, cnpj: true } }),
  ]);
  const atual = versaoPgdas(circular, companyId, competencia);
  const versao = registro?.value || (atual?.id === id ? { ...atual, companyId, competencia } : null);
  if (versao?.companyId !== companyId || versao?.competencia !== competencia) return { erro: 'VINCULO_DOCUMENTAL_INVALIDO' };
  const fonte = fonteDocumentoPgdas({ pgdasNumeroDeclaracao: versao.numeroDeclaracao,
    pgdasDeclaracaoFileId: versao.declaracaoFileId, pgdasReciboFileId: versao.reciboFileId,
    metadata: atual?.id === id && String(versao.numeroDeclaracao) === String(circular?.pgdasNumeroDeclaracao) ? circular.metadata : null,
  }, company, competencia, tipo);
  const resultado = await lerDocumentoCustodiadoSn({ ...acesso, numeroDeclaracao: versao.numeroDeclaracao }, fonte, tipo, ler, db);
  const esperado = Array.isArray(versao.hashes) ? versao.hashes[tipo === 'recibo' ? 1 : 0] : versao.hashes?.[tipo];
  if (!resultado.erro && esperado && hashDocumentoPgdas(resultado.buffer) !== esperado) return { erro: 'VINCULO_DOCUMENTAL_INVALIDO' };
  return { ...resultado, revisaoDocumental: hash(JSON.stringify(fonte)) };
}

export async function arquivoHistoricoPgdas(companyId, competencia, id, tipo, db = prisma, { autorId } = {}) {
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const acesso = { portalClientId: companyId, competencia, autorId };
  await autorizarHistoricoSn(acesso, db);
  const registro = await db.appSetting.findUnique({ where: { key: prefixo(companyId, competencia) + id } });
  let versao = registro?.value;
  if (!versao) {
    const circular = await db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId: companyId, competencia } } });
    const atual = versaoPgdas(circular, companyId, competencia);
    if (atual?.id === id) versao = { ...atual, companyId, competencia };
  }
  if (versao?.companyId !== companyId || versao?.competencia !== competencia) return null;
  const custodia = await autorizarHistoricoSn({ ...acesso, numeroDeclaracao: versao.numeroDeclaracao }, db);
  const key = tipo === "recibo" ? versao.reciboFileId : versao.declaracaoFileId;
  if (custodia && (!['recibo', 'declaracao'].includes(tipo) || !custodia.documentos.some(
    d => d.storageKey === key && d.tipo === (tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO')))) return null;
  return key;
}

import { createHash } from 'node:crypto';
import { hashSnapshot } from './AuditoriaContabilService.js';
import { exigirRegimeLp } from '../fiscal/lp/exigirRegimeLp.js';
import { encargosSalvosLp, gravarCircularLp, avisosDiferencaLp } from '../fiscal/lp/circularDeclaracaoLp.js';
import { conferirDeclaracaoLp, composicaoProvisaoLp, TRIBUTOS_PROVISAO_LP as tributosLp, erroDeclaracaoLp } from '../fiscal/lp/provaDeclaracaoLp.js';
import { bloquearFechamentoContabil, isMonthClosed } from './fechamentoContabil.js';
import { travarGuiaArrecadatoria } from '../guides/lib/documentoNaoArrecadatorio.js';
// Gera AccountingEntry (tipo=PROVISAO) a partir de uma Guide processada.
// Decisões alinhadas com o usuário:
//  - INSS continua manual (skip).
//  - SIMPLES tem fluxo próprio via PGDAS (skip).
//  - DARF com composição (PIS+COFINS etc): cria N entries (1 por tributo), idempotente
//    por (sourceGuideId, eventType). Cada entry com eventType específico permite memorizar
//    D/C por tributo via AccountingHistorico.
//  - DARF simples (sem composição) ou tipos específicos (PIS, COFINS, IRPJ, CSLL, ISS): 1 entry.

import { prisma } from "../../infrastructure/db/prisma.js";
import { lookupAccountsFromHistorico } from "./AccountingEntryGeneratorService.js";
import { pagamentoAlcancaOContabil } from "../guides/lib/procedenciaDoPagamento.js";

// Mapeia o tipo do Guide (campo guide.tipo) para o eventType padrão quando não há composição.
const TIPO_GUIDE_TO_EVENT = Object.freeze({
  DARF: "DARF_OUTROS",
  PIS: "DARF_PIS",
  COFINS: "DARF_COFINS",
  IRPJ: "DARF_IRPJ",
  CSLL: "DARF_CSLL",
  ISS: "DARF_ISS",
});

// Códigos de receita federal (DARF) → eventType específico
export const CODIGO_RECEITA_TO_EVENT = Object.freeze({
  "2089": "DARF_IRPJ", "2362": "DARF_IRPJ", "2456": "DARF_IRPJ", "0220": "DARF_IRPJ",
  "2372": "DARF_CSLL", "2484": "DARF_CSLL", "6012": "DARF_CSLL",
  "8109": "DARF_PIS",
  "2172": "DARF_COFINS",
  // IRRF — retenção na fonte. Confirmado no relatório oficial da DCTFWeb:
  // "3208-06 IRRF - ALUG E ROYALTIES PAGOS A PF".
  //
  // ⚠ Sem esta linha o 3208 caía no fallback `DARF_OUTROS`, e o estrago não parava na etiqueta: a
  // conta contábil é memorizada POR eventType, então o IRRF herdava a conta de qualquer outro
  // tributo que já tivesse passado por `DARF_OUTROS` — foi assim que ele saiu debitando
  // "240 INSS A PAGAR". Classificação errada não fica só na tela; ela contamina o lançamento.
  //
  // ⚠ SÓ O 3208 ENTRA. Existem outros códigos de IRRF (por natureza do rendimento), mas nenhum
  // deles está confirmado por fonte oficial aqui — e chutar código de receita é exatamente o que a
  // regra 1 proíbe. O que não estiver comprovado continua em OUTROS_TRIBUTOS, que é visível e
  // conferível, em vez de virar um IRRF inventado.
  "3208": "DARF_IRRF",
});

// Mapeia eventType DARF_* → subtipo da matriz Circular
//
// ⚠ PIS E COFINS SÃO LINHAS SEPARADAS — e já foram uma só.
//
// O DARF do Lucro Presumido é UM documento com até quatro tributos, e agrupar PIS com COFINS aqui
// parecia coerente com isso. Não era: o `subtipo` é a chave da matriz da Circular
// (`${subtipo}__${competencia}`), então as DUAS provisões caíam na MESMA célula e uma delas era
// simplesmente descartada na exibição. A célula mostrava o valor de um tributo enquanto a coluna
// "Total em aberto" somava os dois — a mesma tela se contradizendo —, e a baixa pela célula atingia
// só a provisão exibida, deixando a outra aberta e invisível.
//
// A fronteira certa é: **envio agrupado, baixa separada.**
//   • `guideCompliance` CONTINUA agrupando PIS+COFINS no nó `PIS_COFINS`: ali a pergunta é "o que
//     falta entregar?", e o que se entrega é um DARF só. Separar lá faria a listagem cobrar duas
//     guias que não existem.
//   • Aqui a pergunta é "o que falta BAIXAR?", e são dois lançamentos, em contas diferentes.
//
// Lançamentos antigos gravados com `subtipo: "PIS_COFINS"` são convertidos por
// `scripts/separar-subtipo-pis-cofins.mjs` — o `eventType` já distingue os dois, então a conversão
// é determinística, sem inferência.
export const EVENT_TO_SUBTIPO = Object.freeze({
  DARF_PIS: "PIS",
  DARF_COFINS: "COFINS",
  DARF_IRPJ: "IRPJ",
  DARF_CSLL: "CSLL",
  DARF_ISS: "ISS",
  // A linha "IRRF" já existe na Circular (`renderCircularTab`, regimes: "all") e ficava sempre
  // vazia — não por falta de IRRF, mas porque ele era despejado em "Outros Tributos".
  DARF_IRRF: "IRRF",
  DARF_OUTROS: "OUTROS_TRIBUTOS",
});

// O NOME do tributo, para o histórico do lançamento.
//
// Continua existindo separado do `EVENT_TO_SUBTIPO` mesmo agora que os dois coincidem para PIS e
// COFINS: são perguntas diferentes (um é a LINHA da matriz, o outro é o texto que o contador lê), e
// `OUTROS_TRIBUTOS` mostra que elas podem voltar a divergir. Fundi-los economizaria seis linhas e
// amarraria o rótulo da tela à chave de agrupamento.
export const EVENT_TO_TRIBUTO = Object.freeze({
  DARF_PIS: "PIS",
  DARF_COFINS: "COFINS",
  DARF_IRPJ: "IRPJ",
  DARF_CSLL: "CSLL",
  DARF_ISS: "ISS",
  DARF_IRRF: "IRRF",
  DARF_OUTROS: "OUTROS_TRIBUTOS",
});

// Nome do tributo (do extrato DCTFWeb) → eventType. Fonte confiável p/ Lucro Presumido, cujo
// código de receita pode variar (antes tudo caía em DARF_OUTROS e PIS/COFINS/CSLL/IRPJ ficavam
// indiferenciados no lançamento).
const NOME_TRIBUTO_TO_EVENT = Object.freeze({
  PIS: "DARF_PIS",
  COFINS: "DARF_COFINS",
  IRPJ: "DARF_IRPJ",
  CSLL: "DARF_CSLL",
  ISS: "DARF_ISS",
  IRRF: "DARF_IRRF",
});

function pickEventType(tipoUpper, codigo, tributo) {
  if (codigo && CODIGO_RECEITA_TO_EVENT[codigo]) return CODIGO_RECEITA_TO_EVENT[codigo];
  const nome = String(tributo || "").toUpperCase();
  if (nome && NOME_TRIBUTO_TO_EVENT[nome]) return NOME_TRIBUTO_TO_EVENT[nome];
  return TIPO_GUIDE_TO_EVENT[tipoUpper] || "DARF_OUTROS";
}

/**
 * Em quais LINHAS da matriz Circular (subtipo) esta guia aparece.
 *
 * Existe porque a provisão do DAS/Simples é criada pelo caminho do PGDAS (extrato), NÃO a partir
 * da guia — então ela nasce **sem `sourceGuideId`**. Quem precisa casar guia ↔ provisão (ex.: a
 * confirmação de pagamento, pra pintar a Circular) não consegue usar o id e precisa cair pra
 * competência + subtipo. Fica aqui pra não haver um segundo vocabulário de tipos no projeto.
 *
 * @returns {string[]} subtipos (chaves de SUBTIPO_ROWS_ALL na aba Circular)
 */
export function subtiposDaGuiaNaCircular(guide) {
  const tipoUpper = String(guide?.tipo || "").toUpperCase();
  // Simples: a provisão vem do extrato PGDAS com subtipo "DAS" (eventType DAS_SIMPLES).
  if (tipoUpper === "SIMPLES") return ["DAS"];
  if (tipoUpper === "INSS") return ["INSS"];

  const composicao = Array.isArray(guide?.extracted?.composicao) ? guide.extracted.composicao : [];
  const eventos = composicao.length > 0
    ? composicao.filter((c) => Number(c?.total) > 0).map((c) => pickEventType(tipoUpper, c.codigo, c.tributo))
    : [pickEventType(tipoUpper, null, null)];

  return [...new Set(eventos.map((e) => EVENT_TO_SUBTIPO[e]).filter(Boolean))];
}

const eventosLp = tributosLp.map(t => NOME_TRIBUTO_TO_EVENT[t]);
const incluirPartidas = { baixas:{select:{id:true},take:1}, lines:{orderBy:{ordem:'asc'}} };
const chaveLp = (id, mes) => 'lp:provisao:' + encodeURIComponent(id) + ':' + mes;
const centavos = valor => Math.round(Number(valor)*100);
const principalEntry = e => e.lines.reduce((s,l) => s + (l.tipo === 'D' ? centavos(l.valor) : 0),0);
const principaisLp = linhas => Object.fromEntries(tributosLp.map(t => [t,linhas.find(l => l.eventType === NOME_TRIBUTO_TO_EVENT[t])?.valor || 0]));

// O hash cobre os valores, contas, descrição e identidade das partidas emitidas.
// Pagamento e exportação são fatos separados, verificados a cada operação.
function assinaturaLp(e) {
  const {updatedAt, statusPagamento, status, sourceGuideId, baixas, ...partida} = e;
  return hashSnapshot(partida);
}

function pertenceLp(prova, guia) {
  return prova?.guia === guia.id && prova.empresa === guia.portalClientId &&
    prova.cnpj === guia.cnpj && prova.competencia === guia.competencia;
}

function partidasDoPeriodo(id, meses) {
  return { portalClientId:id, competencia:{in:meses}, tipo:'PROVISAO',
    OR:[{eventType:{in:eventosLp}}, {subtipo:{in:tributosLp}}] };
}

async function guardarProvaLp(ctx, guia, linhas, protecao, acoes) {
  const key = chaveLp(guia.portalClientId, guia.competencia);
  const assinaturas = {...protecao.assinaturas};
  const geradas = acoes.filter(a => a.action === 'created' || a.action === 'updated');
  if (geradas.length) {
    const registros = await ctx.accountingEntry.findMany({
      where:{id:{in:geradas.map(x=>x.entryId)},sourceGuideId:guia.id,portalClientId:guia.portalClientId},
      include:incluirPartidas,
    });
    if (registros.length !== geradas.length) throw erroDeclaracaoLp();
    for (const e of registros) assinaturas[e.eventType] = {id:e.id,hash:assinaturaLp(e)};
  }
  for (const a of acoes) if (a.action === 'removed_orphan') delete assinaturas[a.eventType];
  const value = {empresa:guia.portalClientId, competencia:guia.competencia, guia:guia.id, cnpj:guia.cnpj,
    recibo:guia.extracted.numeroRecibo, digest:guia.extracted.declaracaoLp.sha256,
    principais:principaisLp(linhas), assinaturas};
  if (hashSnapshot(protecao.prova) !== hashSnapshot(value)) {
    await ctx.appSetting.upsert({where:{key},create:{key,value},update:{value}});
  }
}

// A exclusão documental move as mesmas partidas. Não certificar outra vez uma
// linha que possa ter sido alterada pelo contador desde a provisão.
export async function transferirProvaContabilLp(tx, anterior, nova) {
  const key = chaveLp(anterior.portalClientId, anterior.competencia);
  const prova = (await tx.appSetting.findUnique({where:{key}}))?.value;
  if (!prova) return;
  if (!pertenceLp(prova, anterior) || nova.portalClientId !== anterior.portalClientId ||
      nova.cnpj !== anterior.cnpj || nova.competencia !== anterior.competencia ||
      nova.extracted?.declaracaoLp?.sha256 !== prova.digest) throw erroDeclaracaoLp();
  await tx.appSetting.update({where:{key},data:{value:{...prova,guia:nova.id}}});
}

function protecoesLp(anteriores, linhas, guide, prova, leitura = false) {
  const assinaturas = pertenceLp(prova,guide) ? prova.assinaturas || {} : {};
  const entradasLpAnteriores = [];
  const avisos = new Set(), protegidos = new Set(), encontrados = new Set();
  const referencia = guide.extracted.referenciaPagamentoLp;
  const anterioresPagos = new Map((referencia || []).map(l => [NOME_TRIBUTO_TO_EVENT[l.tributo],centavos(l.total)]));
  const valores = new Map(linhas.map(l => [l.eventType, centavos(l.valor)]));
  if (referencia && (valores.size !== anterioresPagos.size || [...valores].some(([k,v])=>anterioresPagos.get(k)!==v))) {
    avisos.add('LP_DIFERENCA_PAGAMENTO');
  }
  for (const e of anteriores) {
    const evento = eventosLp.includes(e.eventType) ? e.eventType : NOME_TRIBUTO_TO_EVENT[e.subtipo];
    if (!eventosLp.includes(evento) || e.tipo === 'BAIXA') continue;
    const mesmaGuia = e.sourceGuideId === guide.id && e.portalClientId === guide.portalClientId && e.competencia === guide.competencia;
    const esperada = assinaturas[evento];
    const vinculada = mesmaGuia && esperada?.id === e.id;
    const manual = e.origem === 'MANUAL' || e.status === 'CONFIRMADO' ||
      (vinculada && esperada.hash !== assinaturaLp(e));
    const pago = anterioresPagos.has(evento) || ['PAGO','PARCIAL'].includes(e.statusPagamento) || e.baixas.length > 0;
    const exportado = e.status === 'EXPORTADO';
    if (vinculada) entradasLpAnteriores.push(evento);
    if (!vinculada || manual || pago || exportado || e.status !== 'RASCUNHO') {
      // Uma partida avulsa é preservada e avisada, mas não impede a
      // atualização de outra provisão automática com vínculo comprovado.
      const outraAutomatica = !mesmaGuia && esperada && anteriores.some(outra =>
        outra.id === esperada.id && outra.sourceGuideId === guide.id &&
        outra.eventType === evento && outra.tipo === 'PROVISAO');
      if (!outraAutomatica) protegidos.add(evento);
      if (!vinculada) avisos.add('LP_VINCULO_NAO_COMPROVADO');
      if (manual) avisos.add('LP_LANCAMENTO_MANUAL');
      if (principalEntry(e) !== valores.get(evento)) {
        if (pago) avisos.add('LP_DIFERENCA_PAGAMENTO');
        if (exportado) avisos.add('LP_DIFERENCA_EXPORTACAO');
      }
    }
    if (leitura && (encontrados.has(evento) || principalEntry(e) !== valores.get(evento))) avisos.add('LP_DIVERGENCIA_CONTABIL');
    encontrados.add(evento);
  }
  for (const [evento,registro] of Object.entries(assinaturas)) {
    if (!anteriores.some(e=>e.id === registro.id && e.eventType === evento && e.tipo === 'PROVISAO')) {
      protegidos.add(evento);
      avisos.add('LP_VINCULO_NAO_COMPROVADO');
    }
  }
  if (leitura && [...valores.keys()].some(k=>!encontrados.has(k))) avisos.add('LP_DIVERGENCIA_CONTABIL');
  return { protegidos, entradasLpAnteriores, assinaturas, prova, avisos:[...avisos] };
}

// Leitura anual batelada. Apenas totais e avisos saem deste domínio.
// A composição foi conferida na escrita, vinculada ao recibo e ao PDF por digest.
export async function diagnosticarCircularesLp(client, {portalClientId, competencias}) {
  if (!portalClientId || !competencias?.length) return {};
  const guias = await client.guide.findMany({
    where:{portalClientId,competencia:{in:competencias},status:{in:['PENDING','PROCESSED']},
      tipo:'OUTRA', source:'SERPRO',sourceFileId:{startsWith:'serpro:dctfweb:lp:'}},
    select:{id:true,portalClientId:true,competencia:true,cnpj:true,sourceFileId:true,extracted:true},
  });
  if (!guias.length) return {};
  let empresa;
  try { empresa = await exigirRegimeLp(client, portalClientId); }
  catch (e) {
    if (e.code === 'REGIME_INVALIDO_LP' || e.code === 'PORTAL_COMPANY_NOT_FOUND') return {};
    throw e;
  }
  const cnpj = String(empresa?.cnpj || '').replace(/\D/g,'');
  const meses = guias.map(g=>g.competencia);
  const provas = await client.appSetting.findMany({where:{key:{in:meses.map(m=>chaveLp(portalClientId,m))}}});
  const partidas = await client.accountingEntry.findMany({where:partidasDoPeriodo(portalClientId,meses),include:incluirPartidas});
  const mapa = {};
  for (const g of guias) {
    const mes = g.competencia;
    const prova = provas.find(p=>p.key === chaveLp(portalClientId,mes))?.value;
    const pdf = g.extracted?.declaracaoLp;
    const bytes = typeof pdf?.pdfBase64 === 'string' ? Buffer.from(pdf.pdfBase64,'base64') : null;
    if (!/^\d{14}$/.test(cnpj) || mapa[mes] || g.cnpj !== cnpj || g.sourceFileId !== 'serpro:dctfweb:lp:'+cnpj+':'+mes ||
        !pertenceLp(prova,g) || prova.recibo !== g.extracted?.numeroRecibo || !prova.principais ||
        tributosLp.some(t=>!Number.isFinite(prova.principais[t]) || prova.principais[t]<0) ||
        !bytes?.length || bytes.toString('base64') !== pdf.pdfBase64 || pdf.sha256 !== prova.digest ||
        createHash('sha256').update(bytes).digest('hex') !== prova.digest) {
      mapa[mes] = {principais:null,warnings:avisosDiferencaLp(g,['LP_DECLARACAO_NAO_COMPROVADA'])};
      continue;
    }
    const linhas = tributosLp.filter(t=>prova.principais[t]>0).map(t=>({eventType:NOME_TRIBUTO_TO_EVENT[t],valor:prova.principais[t]}));
    const {avisos} = protecoesLp(partidas.filter(e=>e.competencia===mes),linhas,g,prova,true);
    if (g.extracted.ordemDeclaracaoLpPendente) avisos.push('LP_ORDEM_DECLARACAO_INDEFINIDA');
    if (g.extracted.contabilizacaoPendente?.motivo === 'MES_FECHADO') avisos.push('MES_FECHADO');
    mapa[mes] = {principais:principaisLp(linhas),warnings:avisosDiferencaLp(g,avisos)};
  }
  return mapa;
}

/**
 * Gera AccountingEntry(s) a partir de uma Guide.
 * Idempotente: usa upsert por unique (sourceGuideId, eventType).
 * Best-effort: chamadores devem envolver com try/catch (não derrubar fluxo principal).
 */
export async function generateProvisionsFromGuide({ guideId, tx = null, autorizarEscrita, tributosAnterioresLp = [] }) {
  const client = tx || prisma;
  const guide = await client.guide.findUnique({ where: { id: String(guideId) } });
  if (!guide) return { ok: false, reason: "guide_not_found" };
  let declaracaoLp = null, encargosLp;
  if (guide.extracted?.declaracaoLp || String(guide.sourceFileId || '').startsWith('serpro:dctfweb:lp:')) {
    if (guide.source !== 'SERPRO' || guide.tipo !== 'OUTRA' || guide.parcelamentoId
        || guide.sourceFileId !== `serpro:dctfweb:lp:${guide.cnpj}:${guide.competencia}`) throw erroDeclaracaoLp();
    if (!['PENDING','PROCESSED'].includes(guide.status)) return {ok:false,reason:'not_processed'};
    if (guide.extracted?.ordemDeclaracaoLpPendente) {
      throw Object.assign(new Error('Não foi possível identificar a declaração vigente.'),{code:'LP_ORDEM_DECLARACAO_INDEFINIDA',status:409});
    }
    declaracaoLp = await conferirDeclaracaoLp(guide.extracted?.declaracaoLp, guide);
    if (guide.extracted.numeroRecibo !== declaracaoLp.cabecalho.numeroRecibo) throw erroDeclaracaoLp();
    encargosLp = await encargosSalvosLp(guide, declaracaoLp.debitos);
  }
  if (guide.status !== 'PROCESSED' && !declaracaoLp) return { ok: false, reason: 'not_processed' };
  if (!guide.portalClientId) return { ok: false, reason: "no_company" };
  if (!guide.competencia) return { ok: false, reason: "no_competencia" };

  // Q11.3: guia linkada a um parcelamento NÃO gera provisão nova — o parcelamento já provisionou
  // todas as N parcelas na origem (createParcelamento). Guia mensal só é registrada via linking.
  if (guide.parcelamentoId) {
    return { ok: true, skipped: "linked_to_parcelamento", entries: [] };
  }

  const tipoUpper = String(guide.tipo || "").toUpperCase();

  // Decisões do usuário: INSS manual + SIMPLES via PGDAS
  if (tipoUpper === "INSS") return { ok: true, skipped: "inss_manual_rule", entries: [] };
  if (tipoUpper === "SIMPLES") return { ok: true, skipped: "simples_via_pgdas", entries: [] };

  const composicao = declaracaoLp ? composicaoProvisaoLp(declaracaoLp.debitos) : (Array.isArray(guide.extracted?.composicao) ? guide.extracted.composicao : []);

  const linhas = composicao.length > 0
    ? composicao
        .filter((c) => Number(c?.total) > 0)
        .map((c) => ({
          eventType: declaracaoLp ? NOME_TRIBUTO_TO_EVENT[c.tributo] : pickEventType(tipoUpper, c.codigo, c.tributo),
          valor: Number(c.total),
          codigo: c.codigo || null,
          denominacao: c.denominacao || c.tributo || null,
        }))
    : (!declaracaoLp && Number(guide.valor) > 0 ? [{
        eventType: pickEventType(tipoUpper, null),
        valor: Number(guide.valor),
        codigo: null,
        denominacao: null,
      }] : []);

  // Na retificação LP o conjunto vazio também precisa passar pelo fechamento e remover os eventos órfãos.
  if (!declaracaoLp && linhas.length === 0) return { ok: true, skipped: "no_value", entries: [] };

  // Q11.3: data de provisão = último dia do mês ANTERIOR ao vencimento.
  // Ex: guia vence 03/06/2026 → provisão lançada 31/05/2026.
  // Fallback (sem vencimento): último dia da competência.
  const defaultDate = (() => {
    if (guide.vencimento && !declaracaoLp) {
      const d = new Date(guide.vencimento);
      if (!Number.isNaN(d.getTime())) {
        return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0, 23, 59, 59, 999));
      }
    }
    const [yyyy, mm] = String(guide.competencia).split("-").map(Number);
    return new Date(Date.UTC(yyyy, mm, 0, 23, 59, 59, 999));
  })();

  // ⚠⚠ NÃO É MAIS `paymentStatus === "PAID"` — E A DIFERENÇA É O RAZÃO.
  //
  // Esta linha decide se a PROVISÃO CONTÁBIL nasce (ou vira) `statusPagamento: "PAGO"`. Desde
  // 27/08/2026 o CLIENTE pode confirmar pagamento pelo portal, e a decisão do dono é que essa
  // confirmação *"seja como a confirmação da consulta de pagamento"*: marca a guia e para aí. Sem
  // esta guarda, o cliente passaria a marcar lançamento contábil como pago — sem baixa lançada, sem
  // contrapartida, e sem ninguém do escritório ter decidido isso.
  //
  // ⚠ SERPRO e MANUAL seguem exatamente como antes. Procedência AUSENTE também: há guias pagas
  // anteriores à coluna, e tratá-las como "cliente" mudaria contabilidade já fechada.
  const isPaid = !declaracaoLp && pagamentoAlcancaOContabil(guide);
  let protecao;
  const origem = String(guide.source || "").toUpperCase() === "SERPRO" ? "SERPRO" : "UPLOAD";
  const loteImportacao = `GUIDE-${String(guide.id).slice(0, 8)}`;

  // Executa em transação (se chamador não passou tx)
  async function run(ctx) {
    await bloquearFechamentoContabil(ctx, guide.portalClientId);
    await autorizarEscrita?.(ctx, guide);
    if (declaracaoLp) {
      const empresa = await exigirRegimeLp(ctx, guide.portalClientId);
      if (String(empresa?.cnpj || '').replace(/\D/g, '') !== guide.cnpj) throw erroDeclaracaoLp();
    }
    if (declaracaoLp) {
      // Trave antes de comparar as partidas. Uma edição ou baixa simultânea
      // não pode entrar entre a conferência e a atualização do principal.
      await ctx.$queryRaw`SELECT id FROM "accounting_entries"
        WHERE "sourceGuideId" = ${guide.id} ORDER BY id FOR UPDATE`;
    }
    const anteriores = await ctx.accountingEntry.findMany({
      where:{sourceGuideId:guide.id}, ...(declaracaoLp ? {include:incluirPartidas} : {select:{competencia:true,data:true}}),
    });
    if (declaracaoLp) {
      const externas = await ctx.accountingEntry.findMany({
        where:{...partidasDoPeriodo(guide.portalClientId,[guide.competencia]),
          AND:[{OR:[{sourceGuideId:null},{sourceGuideId:{not:guide.id}}]}]}, include:incluirPartidas,
      });
      const prova = await ctx.appSetting.findUnique({where:{key:chaveLp(guide.portalClientId,guide.competencia)}});
      protecao = protecoesLp([...anteriores,...externas], linhas, guide, prova?.value);
    }
    const competencias = new Set([guide.competencia, defaultDate.toISOString().slice(0,7), ...anteriores.flatMap(e=>[e.competencia,e.data && new Date(e.data).toISOString().slice(0,7)])].filter(Boolean));
    const encerradas = [];
    for (const competencia of competencias) if (await isMonthClosed(guide.portalClientId, competencia, ctx)) encerradas.push(competencia);
    if (encerradas.length) {
      const atual = await ctx.guide.findUnique({where:{id:guide.id}});
      const marcada = await ctx.guide.updateMany({where:{id:guide.id,portalClientId:guide.portalClientId,updatedAt:guide.updatedAt},
        data:{extracted:{...atual.extracted,contabilizacaoPendente:{motivo:'MES_FECHADO',competencias:encerradas,em:new Date().toISOString()}}}});
      if (marcada.count !== 1) throw Object.assign(new Error('Guia alterada.'),{code:'GUIA_ALTERADA',status:409});
      if (declaracaoLp) await guardarProvaLp(ctx,guide,linhas,protecao,[]);
      return null;
    }
    const atual = await travarGuiaArrecadatoria(ctx, guide.id, guide.portalClientId);
    if (Number(new Date(atual.updatedAt)) !== Number(new Date(guide.updatedAt))) throw Object.assign(new Error("Guia alterada."), { code: "GUIA_ALTERADA", status: 409 });
    const created = [];
    for (const l of linhas) {
      if (protecao?.protegidos.has(l.eventType)) continue;
      const subtipo = EVENT_TO_SUBTIPO[l.eventType] || "OUTROS_TRIBUTOS";
      // ⚠ O histórico usa o TRIBUTO; o subtipo continua sendo a linha da Circular. Antes o texto
      // saía do subtipo, e PIS e COFINS — que compartilham a linha de propósito — apareciam os dois
      // como "PIS_COFINS", diferenciados só pelo código entre parênteses. Duas linhas de imposto
      // distintas com o mesmo nome na tela de lançamentos.
      const nomeTributo = EVENT_TO_TRIBUTO[l.eventType] || subtipo;
      const historico = l.codigo
        ? `${nomeTributo} - ${guide.competencia} (cód ${l.codigo})`
        : `${nomeTributo} - ${guide.competencia}`;

      // Lookup contas memorizadas (vazio se nunca foi preenchido)
      const memorized = await lookupAccountsFromHistorico(ctx, {
        portalClientId: guide.portalClientId,
        eventType: l.eventType,
      });
      const debitConta = memorized.debitAccountCode || "";
      const creditConta = memorized.creditAccountCode || "";

      // Tenta encontrar entry existente (idempotência por sourceGuideId+eventType).
      const existing = await ctx.accountingEntry.findUnique({
        where: { uniq_entry_per_guide_event: { sourceGuideId: guide.id, eventType: l.eventType } },
        include: { lines: true },
      });

      if (!existing) {
        const entry = await ctx.accountingEntry.create({
          data: {
            portalClientId: guide.portalClientId,
            sourceGuideId: guide.id,
            eventType: l.eventType,
            data: defaultDate,
            competencia: guide.competencia,
            historico,
            tipo: "PROVISAO",
            subtipo,
            origem,
            loteImportacao,
            status: "RASCUNHO",
            statusPagamento: isPaid ? "PAGO" : "ABERTO",
            lines: {
              createMany: {
                data: [
                  { conta: debitConta, tipo: "D", valor: l.valor, ordem: 0 },
                  { conta: creditConta, tipo: "C", valor: l.valor, ordem: 1 },
                ],
              },
            },
          },
          include: { lines: true },
        });
        created.push({ entryId: entry.id, eventType: l.eventType, valor: l.valor, action: "created" });
        continue;
      }

      // Existente: só atualiza valor/lines se ainda RASCUNHO e o valor mudou.
      if (existing.status === "EXPORTADO") {
        created.push({ entryId: existing.id, eventType: l.eventType, valor: l.valor, action: "skipped_exported" });
        continue;
      }

      const prevD = existing.lines.find((ln) => ln.tipo === "D");
      const prevC = existing.lines.find((ln) => ln.tipo === "C");
      const prevValor = Number(prevD?.valor || 0);
      const valorChanged = declaracaoLp
        ? Math.round(prevValor * 100) !== Math.round(l.valor * 100)
        : Math.abs(prevValor - l.valor) > 0.01;

      if (valorChanged) {
        // Preserva contas já preenchidas; senão usa memorizadas (debitConta/creditConta acima).
        const finalDebit = (prevD?.conta && String(prevD.conta).trim()) ? prevD.conta : debitConta;
        const finalCredit = (prevC?.conta && String(prevC.conta).trim()) ? prevC.conta : creditConta;

        await ctx.accountingEntryLine.deleteMany({ where: { entryId: existing.id } });
        await ctx.accountingEntryLine.createMany({
          data: [
            { entryId: existing.id, conta: finalDebit, tipo: "D", valor: l.valor, ordem: 0 },
            { entryId: existing.id, conta: finalCredit, tipo: "C", valor: l.valor, ordem: 1 },
          ],
        });
        await ctx.accountingEntry.update({
          where: { id: existing.id },
          data: {
            data: defaultDate,
            competencia: guide.competencia,
            recalculatedAt: new Date(),
            recalculatedFromValor: prevValor,
            recalculatedToValor: l.valor,
            recalculatedNotes: "Guia atualizada — valor recalculado.",
            statusPagamento: isPaid ? "PAGO" : existing.statusPagamento,
          },
        });
        created.push({ entryId: existing.id, eventType: l.eventType, valor: l.valor, action: "updated" });
      } else {
        // Mantém o paymentStatus em sincronia
        if (isPaid && existing.statusPagamento !== "PAGO") {
          await ctx.accountingEntry.update({
            where: { id: existing.id },
            data: { statusPagamento: "PAGO" },
          });
        }
        created.push({ entryId: existing.id, eventType: l.eventType, valor: l.valor, action: "noop" });
      }
    }

    // Reconciliação: remove provisões ÓRFÃS deste guide cujo eventType saiu do conjunto atual
    // (ex.: LP antes vinha lumpado como DARF_OUTROS; agora diferenciado em DARF_PIS/COFINS/...).
    // Sem isso, uma re-captura deixaria a provisão antiga órfã e dobraria o valor. Só remove as
    // SEGURAS: não exportadas, não pagas e sem baixa vinculada (nunca mexe em algo já contabilizado).
    const eventTypesAtuais = [...linhas.map(l => l.eventType), ...(protecao?.protegidos || [])];
    const orfas = await ctx.accountingEntry.findMany({
      where: {
        sourceGuideId: guide.id,
        tipo: "PROVISAO",
        eventType: { notIn: eventTypesAtuais, ...(declaracaoLp ? {in:eventosLp} : {}) },
        ...(declaracaoLp ? { id:{in:Object.values(protecao.assinaturas).map(x=>x.id)} } : {}),
        status: { not: "EXPORTADO" },
        statusPagamento: { not: "PAGO" },
        baixas: { none: {} },
      },
      select: { id: true, eventType: true },
    });
    for (const o of orfas) {
      await ctx.accountingEntryLine.deleteMany({ where: { entryId: o.id } });
      await ctx.accountingEntry.delete({ where: { id: o.id } });
      created.push({ entryId: o.id, eventType: o.eventType, action: "removed_orphan" });
    }
    if (declaracaoLp) {
      const anterioresLp = protecao.entradasLpAnteriores.map(evento => evento.slice(5));
      await gravarCircularLp(ctx, guide.portalClientId, guide.competencia, declaracaoLp.debitos,
        encargosLp, [...anterioresLp,...tributosAnterioresLp]);
      await guardarProvaLp(ctx,guide,linhas,protecao,created);
    }
    return created;
  }

  const entries = tx ? await run(tx) : await prisma.$transaction((t) => run(t));
  const result = entries === null ? {ok:true, skipped:"MES_FECHADO", entries:[]} : { ok: true, entries };
  if (protecao?.avisos.length) result.warnings = avisosDiferencaLp(guide, protecao.avisos);
  return result;
}

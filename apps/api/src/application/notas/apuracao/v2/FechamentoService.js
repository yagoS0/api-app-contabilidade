import { exigirSemEnvioDasPendente } from '../../../../composition/envioDas.js';
import { lerConsultaIndicePgdas } from '../../../../modules/fiscal/infrastructure/prisma/estadoDocumentalPgdas.js';
import { exigirCustodiaDas, referenciaDeclaratoriaDas } from '../../../../modules/fiscal/publicPgdas.js';
import { validarAtividadesTributariasPgdas } from '../../../../modules/fiscal/publicPgdas.js';
import { despacharSn, modoPersistenciaSn, conferirModoComandoSn } from '../../../../composition/despachoSn.js';
import { prepararCalculoSn, gravarCalculoSn, fecharCalculoSn, exigirViaCalculoSn, conferirReplaySn, congelarCalculoSn } from '../../../../composition/apuracaoSn.js';
import { autorizarLeituraGrupo, exigirGrupoEstabelecimentos, montarEstabelecimentosGrupo } from '../../../../composition/grupoEstabelecimentosPgdas.js';
import { prepararCalculoLocalSn } from '../../../../composition/revisaoLocalSn.js';
import { conferirDisponibilidadePgdas, consultarDisponibilidadePgdas } from '../../../../composition/documentosPgdas.js';
import { compararVersoesPgdas, identificarDeclaracaoNoIndice } from '../../../../modules/fiscal/domain/evidenciaDocumentalPgdas.js';
import { comDocumentosRbt12 } from '../../../../composition/composicaoRbt12.js';
import { sugestaoAtividadesPgdas } from '../../../../composition/sugestaoAtividadesPgdas.js';
import { autorizarHistoricoSn, exigirCustodiaDasVigente } from '../../../../composition/custodiaSn.js';
import { comFontesDaRevisaoFs12 } from '../../../../composition/fontesConferenciaFs12.js';
import { transacaoCoordenadaFs12, transacaoCoordenadaCommitAutomatico } from '../../../../modules/fiscal/infrastructure/prisma/coordenacaoFs12.js';
import { executarFiscalFs12, recuperarPedidoFiscalFs12, recuperarFiscalFs12, exigirRuntimeFs12, avaliarAptidaoFiscalOperacoes } from '../../../../composition/execucaoFs12.js';
import { selecionarSerieDeclaratoriaFs12 } from '../../../../modules/fiscal/domain/selecionarSerieDeclaratoriaFs12.js';
import { comContextoSerpro, contextoSerproAtual } from "../../../fiscal/serpro/serproCallContext.js";
import { exigirDespachoPgdasFs12Permitido } from '../../../../modules/fiscal/public.js';
import { validarFs12ParaNovoCalculo, validarUsoFs12DoCalculo } from '../../../../composition/fs12DoCalculo.js';
// Q15.5 — Orquestrador do fechamento de apuração (motor do FechamentoModal).
//
// 4 operações:
//   getDados  → tudo que o modal precisa (faturamento, atividades default, folha,
//               rbt12, disparidades, regime) — pré-preenchido da memória de config
//   calcular  → simulação oficial SERPRO (indicadorTransmissao:false) = verdade do preview
//   salvar    → persiste config no snapshot, estado "fechada", grava memória
//   transmitir→ consulta-antes-de-transmitir + TRANSDECLARACAO11 (individual)

import { criarVinculoCalculo, validarCalculoConfirmado, insumosFormulario, exigirRegimeSuportado, exigirEstadoLivre, erroCalculoObsoleto, hashCalculo, transmissaoAguardandoConfirmacao } from "./CalculoConfirmado.js";
import { acquireGuideLease } from '../../../guides/GuideLockService.js';
import { resolverOpcaoDaCompetencia, exigirOpcaoDaCompetencia, comReservaOpcao } from '../../../../composition/opcaoApuracaoCompetencia.js';
import { contextoOrigemCalculo, recuperarCalculo } from './RecuperacaoCalculo.js';
import { executarComRetomada, prepararRetomada } from './PeriodosRecusadosService.js';
import { conferirContextoCicloFiscal, conferirTentativaAutomaticaAntesSimulacao, conferirTentativaAutomaticaDespacho } from '../../../fiscal/automacaoCicloFiscalContext.js';
import { preparacaoAutomaticaAtual, prepararSimplesConsistente, conferirProvaAutomatica } from './PreparacaoAutomaticaSimples.js';
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { derivarFolha12m } from "./FolhaDerivadaService.js";
import { getResolvedSerproCredentials } from "../../../fiscal/serpro/SerproRuntimeSettings.js";
import { SerproPgdasdService } from "../../../fiscal/serpro/SerproPgdasdService.js";
import { PgdasSimulacaoService, parseRetornoSimulacao } from "../../../fiscal/serpro/PgdasSimulacaoService.js";
import { montarAtividadesDefault, carregarAtividades } from "./AtividadeResolver.js";
import { getRbt12, lerPeriodosAceitos, gravarPeriodosAceitos, comprovarReceitaAtual } from "./RbtExtratoService.js";
import { referenciaFatorRDaBase } from './FatorRService.js';
import { resolverAliquota } from './AliquotaResolver.js';
import { lerConfigMemory, salvarConfigMemory, normalizarFormaAtividades } from "./ApuracaoConfigMemoryService.js";
import { detectarDisparidades } from "./DisparidadeService.js";

function onlyDigits(v) { return String(v || "").replace(/\D+/g, ""); }
function round2(n) { return +Number(n || 0).toFixed(2); }

export class FechamentoError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

function rangeMes(competencia) {
  const [y, m] = competencia.split("-").map(Number);
  return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
}

// Q55: soma das atividades preenchidas (interno + externo).
function somaAtividades(atividades) {
  return round2((Array.isArray(atividades) ? atividades : []).reduce(
    (s, a) => s + Number(a?.valorInterno || 0) + Number(a?.valorExterno || 0), 0));
}

// Q55: faturamento REAL da competência = notas EMIT autorizadas (fonte da guarda anti-zero).
// Se não houver notas capturadas, retorna 0 (não bloqueia — tratamos como "sem movimento").
//
// EXPORTADA porque a marcação de "mês sem faturamento" (fechamento contábil) precisa da MESMA
// definição de faturamento que a apuração usa. Duas cópias desta query divergiriam, e aí a
// apuração e o fechamento discordariam sobre se o mês teve receita — com o contador no meio.
export async function faturamentoEmitDaCompetencia(portalClientId, competencia) {
  if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) return 0;
  const agg = await prisma.portalInvoice.aggregate({
    where: whereFaturamentoEmitDaCompetencia(portalClientId, competencia),
    _sum: { total: true },
  });
  return round2(Number(agg._sum?.total || 0));
}

/**
 * A CLÁUSULA da população de faturamento de UMA empresa em UMA competência — extraída de
 * `faturamentoEmitDaCompetencia`, que agora a consome.
 *
 * ⚠ EXISTE PARA NÃO HAVER UMA SEGUNDA QUERY EQUIVALENTE. O relatório de Faturamento no Período
 * precisa das LINHAS (nota a nota, item a item), não da soma — e escrever um segundo `findMany`
 * com `papel/statusEfetivo/competencia` repetidos à mão é exatamente como a apuração e o
 * fechamento passaram a discordar sobre o mesmo mês, com o contador no meio. Quem precisar de
 * outra forma de leitura da MESMA população parte daqui, não do zero.
 */
export function whereFaturamentoEmitDaCompetencia(portalClientId, competencia) {
  const { gte, lt } = rangeMes(competencia);
  return { ...whereFaturamentoEmit(), clientId: String(portalClientId), competencia: { gte, lt } };
}

/**
 * As NOTAS da mesma população (com os itens), para quem precisa detalhar em vez de somar.
 *
 * Variante de `faturamentoEmitDaCompetencia`: mesma cláusula, mesma janela, outro formato de
 * retorno. Somar `total` destas linhas dá exatamente o que aquela função devolve.
 */
export async function notasEmitDaCompetencia(portalClientId, competencia) {
  if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) return [];
  return prisma.portalInvoice.findMany({
    where: whereFaturamentoEmitDaCompetencia(portalClientId, competencia),
    select: {
      id: true, type: true, numero: true, serie: true, chaveAcesso: true,
      issueDate: true, competencia: true, total: true,
      tomadorNome: true, tomadorDoc: true,
      itens: {
        select: {
          id: true, valor: true, descricao: true, cfop: true, codigoServico: true, ncm: true,
          tipoReceita: true, flagST: true, flagMonofasico: true, flagExportacao: true,
        },
      },
    },
    orderBy: [{ issueDate: "asc" }, { numero: "asc" }],
  });
}

/**
 * O QUE CONTA COMO FATURAMENTO — uma definição só, para todo mundo.
 *
 * Nota EMIT autorizada. Nem rascunho, nem cancelada, nem recebida. Está isolada aqui porque já são
 * cinco chamadores (guarda anti-zero, "mês sem faturamento", transmissão zerada, conferência do
 * chip de guia vazia) e cada cópia desta cláusula é uma chance de duas telas discordarem sobre se
 * o mês teve receita.
 */
// ⚠ Exportada porque o Planejamento Tributário precisa da MESMA população numa janela de 12 meses
// (não de uma competência). Escrever `{ papel: "EMIT", statusEfetivo: "autorizada" }` de novo lá
// seria a sexta cópia — e a receita que a simulação de regime mostra ao cliente tem de ser a mesma
// que a apuração usa, senão o contador leva à reunião um faturamento que a tela ao lado desmente.
export function whereFaturamentoEmit() {
  return { papel: "EMIT", statusEfetivo: "autorizada" };
}

/**
 * Faturamento da competência para VÁRIAS empresas, numa query só.
 *
 * Existe para o chip de guia "vazia" poder ser confrontado com a realidade sem uma query por
 * empresa: marcar sem movimento é declaração fiscal, e se depois aparecer nota emitida naquele mês
 * o chip precisa voltar a pedir ação.
 *
 * @returns {Promise<Map<string, number>>} portalClientId → total (só quem tem > 0)
 */
export async function faturamentoEmitPorEmpresa({ portalIds, competencia }) {
  const mapa = new Map();
  if (!Array.isArray(portalIds) || !portalIds.length) return mapa;
  if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) return mapa;
  const { gte, lt } = rangeMes(competencia);
  const linhas = await prisma.portalInvoice.groupBy({
    by: ["clientId"],
    where: { ...whereFaturamentoEmit(), clientId: { in: portalIds }, competencia: { gte, lt } },
    _sum: { total: true },
  });
  for (const l of linhas) {
    const total = round2(Number(l._sum?.total || 0));
    if (total > 0) mapa.set(l.clientId, total);
  }
  return mapa;
}

/** Receita do mês segregada por tipoReceita + mercado (interno/externo). */
async function receitaPorTipoMercado({ portalClientId, competencia, db = prisma }) {
  const notas = await db.portalInvoice.findMany({
    where: { clientId: portalClientId, papel: "EMIT", statusEfetivo: "autorizada", competencia: rangeMes(competencia) },
    select: { total: true, itens: { select: { valor: true, tipoReceita: true, flagExportacao: true } } },
  });
  const acc = {};           // "TIPO|MERCADO" → valor
  const porTipo = {};       // TIPO → valor (pra disparidade)
  let semClassificacao = 0;
  for (const n of notas) {
    const total = Number(n.total || 0);
    const somaItens = (n.itens || []).reduce((s, it) => s + Number(it.valor || 0), 0);
    const escala = somaItens > 0 ? total / somaItens : 0;
    if (!n.itens || n.itens.length === 0) { semClassificacao += total; continue; }
    for (const it of n.itens) {
      const tipo = it.tipoReceita || "RECEITA_NAO_CLASSIFICADA";
      const mercado = it.flagExportacao ? "EXTERNO" : "INTERNO";
      const v = Number(it.valor || 0) * escala;
      acc[`${tipo}|${mercado}`] = (acc[`${tipo}|${mercado}`] || 0) + v;
      porTipo[tipo] = (porTipo[tipo] || 0) + v;
      if (tipo === "RECEITA_NAO_CLASSIFICADA") semClassificacao += v;
    }
  }
  for (const k of Object.keys(acc)) acc[k] = round2(acc[k]);
  for (const k of Object.keys(porTipo)) porTipo[k] = round2(porTipo[k]);
  return { receitaPorTipoMercado: acc, receitaPorTipo: porTipo, semClassificacao: round2(semClassificacao) };
}

// Q44: deriva a(s) atividade(s) default a partir do CNAE da empresa (quando não há notas
// classificadas nem memória). Reusa CnaeAnexo (cnae→tipoReceitaSugerido) + carregarAtividades
// (tipoReceita+mercado→idAtividade/anexo). Emite a linha mesmo com faturamento 0, só pra TRAZER o
// ANEXO — o contador ajusta os valores. Best-effort: sem CNAE/mapeamento → retorna [].
async function montarAtividadesDoCnae({ cnaePrincipal, faturamentoInterno = 0, faturamentoExterno = 0, dataReferencia = new Date(), db = prisma, strict = false }) {
  const cnae = String(cnaePrincipal || "").replace(/\D+/g, "");
  if (cnae.length < 7) return [];
  const anexoRow = await db.cnaeAnexo.findUnique({ where: { cnae: cnae.slice(0, 7) } }).catch(error => { if (strict) throw error; return null; });
  const tipo = anexoRow?.tipoReceitaSugerido;
  if (!tipo) return [];
  const { map } = await carregarAtividades(dataReferencia, db);
  const atvInterno = map.get(`${tipo}|INTERNO`);
  const atvExterno = map.get(`${tipo}|EXTERNO`);
  const out = [];
  if (faturamentoExterno > 0 && atvExterno) {
    out.push({
      idAtividade: atvExterno.idAtividade, descricao: atvExterno.descricao, anexoImplicito: atvExterno.anexoImplicito,
      mercado: atvExterno.mercado, sujeitoFatorR: atvExterno.sujeitoFatorR, tipoReceita: atvExterno.tipoReceita,
      valorInterno: 0, valorExterno: round2(faturamentoExterno),
    });
  }
  if (atvInterno) {
    out.push({
      idAtividade: atvInterno.idAtividade, descricao: atvInterno.descricao, anexoImplicito: atvInterno.anexoImplicito,
      mercado: atvInterno.mercado, sujeitoFatorR: atvInterno.sujeitoFatorR, tipoReceita: atvInterno.tipoReceita,
      valorInterno: round2(faturamentoInterno), valorExterno: 0,
    });
  }
  return out;
}

// ─── O VALOR PRÉ-PREENCHIDO VEM DA **PRÓPRIA COMPETÊNCIA** ────────────────────────────────────
//
// A memória (`ApuracaoConfigMemory`) tem chave `portalClientId` e **nenhuma competência**: um
// registro por empresa, reaberto em todo mês seguinte. Enquanto ela guardava o VALOR, o valor de um
// mês era carregado para dentro de outro — medido em produção, o faturamento de 07/2026 da ARAUJO
// (R$ 20.301,21) aparecia em fevereiro, março, abril, maio e junho, e 10 de 10 competências SEM
// faturamento nenhum abriam com valor > 0 na tela. Ver o cabeçalho de `ApuracaoConfigMemoryService`.
//
// Hoje a memória guarda só a FORMA (atividade, anexo, MERCADO) e o valor é aplicado aqui, a partir
// do faturamento da competência que está sendo apurada.
//
// ⚠ O MERCADO LEMBRADO MANDA NO DESTINO DO VALOR. `NotaItem.flagExportacao` é `false` em
// 16.153/16.153 itens (o único escritor é o parser de NF-e), então o faturamento da NFS-e chega aqui
// SEMPRE como "interno" — inclusive o da CDA MARKETING, que presta serviço ao exterior. Jogar o
// total sempre em `valorInterno` faria a declaração dela nascer interna, contrariando as duas que já
// saíram corretas (`65227792202606001`, `65227792202607001`). O mercado da forma é a única fonte
// dessa informação nesta base.
//
// ⚠ COM 2+ ATIVIDADES O VALOR FICA **VAZIO**, e isso é recusa deliberada. Não existe regra de rateio
// entre atividades — nem no cadastro, nem nas notas (a classificação v2 nunca rodou: `tipoReceita` é
// nulo em 16.153/16.153 itens). Dividir por conta própria seria o portal chutando o que vai numa
// declaração. Campo vazio é conferido; campo preenchido errado, não. Hoje as 12 memórias têm uma
// atividade cada, mas isso muda no dia em que alguém adicionar a segunda linha no modal.
export function aplicarFaturamentoNaForma({ forma, faturamentoInterno = 0, faturamentoExterno = 0 }) {
  const linhas = normalizarFormaAtividades(forma);
  const interno = round2(faturamentoInterno);
  const externo = round2(faturamentoExterno);
  const total = round2(interno + externo);
  const base = { total, indefinido: false, motivo: null, mercadoAplicado: null };

  if (!linhas.length) return { atividades: [], prefill: base };

  const vazias = (motivo) => ({
    atividades: linhas.map((a) => ({ ...a, valorInterno: null, valorExterno: null })),
    prefill: { ...base, indefinido: true, motivo },
  });

  if (linhas.length > 1) {
    return vazias(
      `A configuração lembrada desta empresa tem ${linhas.length} atividades, e o portal não tem `
      + "como saber quanto do faturamento da competência cabe a cada uma — não existe regra de "
      + "rateio. Preencha os valores.",
    );
  }

  const [unica] = linhas;
  // Receita interna E externa na mesma competência, com uma atividade só: a atividade do PGDAS-D é
  // mercado-específica (o mercado está no próprio `idAtividade`), então não há linha onde pôr a
  // outra metade. Não se escolhe uma e se esconde a outra.
  if (interno > 0 && externo > 0) {
    return vazias(
      `A competência tem receita interna (${interno.toFixed(2)}) e externa (${externo.toFixed(2)}), `
      + "mas a configuração lembrada tem uma atividade só. Adicione a atividade do outro mercado e "
      + "preencha os valores.",
    );
  }

  const ehExterno = String(unica.mercado || "").toUpperCase() === "EXTERNO";
  return {
    atividades: [{
      ...unica,
      valorInterno: ehExterno ? 0 : total,
      valorExterno: ehExterno ? total : 0,
    }],
    prefill: { ...base, mercadoAplicado: ehExterno ? "EXTERNO" : "INTERNO" },
  };
}

/**
 * Completa o `mercado` de uma forma antiga a partir do CATÁLOGO oficial — nunca por suposição.
 *
 * O mercado é codificado no próprio `idAtividade` (ex.: 1 = interno, 3 = exterior), e `mercado` é
 * coluna de `AtividadePgdasd`. Memória gravada antes de o campo existir na linha não pode virar
 * "INTERNO por padrão": é justamente a empresa exportadora que perderia a informação, e o erro
 * chegaria à declaração. As 12 memórias medidas hoje já trazem `mercado`; isto é rede.
 */
async function completarMercadoPeloCatalogo(forma, db = prisma, strict = false) {
  const linhas = Array.isArray(forma) ? forma : [];
  const faltando = linhas.filter((a) => a && !a.mercado).map((a) => Number(a.idAtividade)).filter(Number.isFinite);
  if (!faltando.length) return linhas;
  const doCatalogo = await db.atividadePgdasd.findMany({
    where: { idAtividade: { in: [...new Set(faltando)] } },
    select: { idAtividade: true, mercado: true, anexoImplicito: true, sujeitoFatorR: true, tipoReceita: true, descricao: true },
  }).catch(error => { if (strict) throw error; return []; });
  const porId = new Map(doCatalogo.map((a) => [String(a.idAtividade), a]));
  return linhas.map((a) => {
    if (!a || a.mercado) return a;
    const ref = porId.get(String(a.idAtividade));
    return ref ? { ...ref, ...a, mercado: ref.mercado } : a;
  });
}

// ─── A DECLARAÇÃO ENTREGUE **FORA** DO PORTAL ──────────────────────────────────────────────────
//
// Fato novo do dono (10/08/2026): *"já fiz envios antes para a Receita com a empresa sem
// faturamento"*. Ou seja, a declaração zerada É entregue — só que não por aqui (as 190 competências
// zeradas medidas em produção não têm um único `ApuracaoSnapshot`). Logo existem TRÊS desfechos, e
// nenhum pode se parecer com o outro na tela:
//
//   1. entregue POR AQUI      → `ApuracaoSnapshot.estado === "transmitida"` (+ `numeroDeclaracao`)
//   2. entregue POR FORA      → esta marca, e/ou o número que o extrato da RFB devolve
//   3. NÃO entregue           → nenhuma das duas. É a perigosa: vira obrigação esquecida
//
// ⚠ POR QUE `EntregaObrigacaoArquivo`, E NÃO UMA COLUNA NOVA
// Ela já é, letra por letra, "obrigação entregue no programa/portal oficial, marcada À MÃO pelo
// contador, nunca escrita por automação, com recibo e observação", chaveada por
// (empresa, tipo, competência). É o mesmo desenho que a EFD-Contribuições, a ECD e a ECF já
// usam. Uma coluna nova em
// `ApuracaoSnapshot` seria pior por dois motivos: os 190 casos NÃO TÊM snapshot, e criar um só
// para guardar esta marca exigiria inventar `rbt12`/`receitaPorTipo` (NOT NULL) — dado fiscal
// fabricado num registro auditável.
//
// ⚠ ISTO NÃO TRANSMITE NADA e NÃO É PROVA. `transmitidaEm` aqui é a afirmação do contador. A prova
// é `CompanyMonthlyCircular.pgdasNumeroDeclaracao`, que vem do índice da própria RFB. Os dois ficam
// em campos separados de propósito: promovida a comprovação, a afirmação faria o portal responder
// "entregue" a partir de nada além de um clique.
export const TIPO_ENTREGA_PGDAS = "PGDAS_D";

export async function lerEntregaExternaPgdas({ portalClientId, competencia, db = prisma, strict = false }) {
  return db.entregaObrigacaoArquivo.findUnique({
    where: {
      portalClientId_tipo_competencia: {
        portalClientId, tipo: TIPO_ENTREGA_PGDAS, competencia,
      },
    },
    select: { transmitidaEm: true, transmitidaPorId: true, observacao: true },
  }).catch(error => { if (strict) throw error; return null; });
}

/**
 * Registra (ou desfaz) a afirmação "esta declaração foi entregue FORA do portal".
 *
 * ⚠ RECUSA quando a apuração desta competência já consta como transmitida POR AQUI: seriam duas
 * histórias sobre a mesma entrega, e a segunda apagaria a primeira na leitura. A saída vai na
 * mensagem.
 *
 * Desmarcar é explícito (`entregue: false`) — erro de marcação não pode virar permanente.
 */
export async function registrarEntregaExternaPgdas({
  portalClientId, competencia, entregue, observacao = null, userId = null,
}) {
  if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) {
    throw new FechamentoError("competencia_required", "Competência inválida.");
  }
  const snapshot = await prisma.apuracaoSnapshot.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    select: { estado: true, numeroDeclaracao: true },
  }).catch(() => null);
  if (entregue && snapshot?.estado === "transmitida") {
    throw new FechamentoError(
      "ENTREGA_EXTERNA_JA_TRANSMITIDA",
      "Esta competência já consta como TRANSMITIDA pelo portal"
      + (snapshot.numeroDeclaracao ? ` (declaração ${snapshot.numeroDeclaracao})` : "")
      + ". Não dá para registrar também uma entrega feita fora — seriam duas histórias sobre a "
      + "mesma declaração. Se a transmissão daqui não aconteceu de fato, reabra a apuração antes.",
    );
  }

  const texto = String(observacao || "").trim();
  const data = entregue
    ? {
      transmitidaEm: new Date(),
      transmitidaPorId: userId,
      observacao: texto || null,
    }
    : { transmitidaEm: null, transmitidaPorId: null, observacao: null };

  const entrega = await prisma.entregaObrigacaoArquivo.upsert({
    where: {
      portalClientId_tipo_competencia: {
        portalClientId, tipo: TIPO_ENTREGA_PGDAS, competencia,
      },
    },
    create: { portalClientId, tipo: TIPO_ENTREGA_PGDAS, competencia, ...data },
    update: data,
  });
  return { ok: true, competencia, entregueFora: Boolean(entregue), entrega };
}

/**
 * Dados pro modal de fechamento. Pré-preenche atividades/folha da memória de config.
 */
export async function getDadosFechamento(args) {
  const autorId = args.autorId || contextoSerproAtual().userId;
  const db = args.db || prisma;
  await autorizarLeituraGrupo({...args, autorId}, db);
  const provas = new Map();
  let historicoIndisponivel = false;
  const conferirHistorico = async (numeroDeclaracao, fonte) => {
    const entrada = { portalClientId: args.portalClientId, competencia: args.competencia, autorId, numeroDeclaracao };
    try {
      if ((fonte?.portalClientId != null && fonte.portalClientId !== args.portalClientId)
        || (fonte?.competencia != null && fonte.competencia !== args.competencia)) throw new Error('SN_CUSTODIA_INCOMPATIVEL');
      const custodia = await autorizarHistoricoSn(entrada, db);
      if (custodia && fonte) {
        for (const [campo, tipo] of [['pgdasDeclaracaoFileId', 'DECLARACAO'], ['pgdasReciboFileId', 'RECIBO']]) {
          const chave = fonte[campo];
          if (chave != null && chave !== ''
            && custodia.documentos.filter(d => d.tipo === tipo && d.storageKey === chave).length !== 1) {
            throw new Error('SN_CUSTODIA_INCOMPATIVEL');
          }
        }
      }
      const prova = JSON.stringify(custodia);
      if (provas.has(numeroDeclaracao) && provas.get(numeroDeclaracao) !== prova) throw new Error('SN_CUSTODIA_INCOMPATIVEL');
      provas.set(numeroDeclaracao, prova);
      return true;
    } catch {
      historicoIndisponivel = true;
      return false;
    }
  };
  const invalidarHistorico = () => { historicoIndisponivel = true; };
  const dados = await comDocumentosRbt12(() => getDadosFechamentoComDocumentos({ ...args, autorId, conferirHistorico, invalidarHistorico }));
  // Sugestão somente para conferência humana. Lotes/rotinas não a consomem como
  // formulário confirmado, nem extraem PDF sob a transação de preparação.
  if (!args.preparacaoAutomatica) {
    dados.sugestaoAtividades = await sugestaoAtividadesPgdas({ portalClientId: args.portalClientId, competencia: args.competencia,
      ...(autorId ? { autorId } : {}) }, db);
  }
  // Revalidate after all I/O, including suggestion and payroll reads. Storage
  // absence is not denial; an unproven historical version cannot leak via DTOs.
  for (const numero of provas.keys()) await conferirHistorico(numero);
  if (historicoIndisponivel) {
    const local = {};
    for (const campo of ['portalClientId', 'competencia', 'razao', 'cnpj', 'cadastroCompleto', 'cnaePrincipal',
      'faturamento', 'receitaPorTipo', 'semClassificacao', 'empresaZerada', 'semFaturamento',
      'semFaturamentoEm', 'semFaturamentoConferencia', 'regimeApuracao', 'opcaoApuracao']) local[campo] = dados[campo];
    return { ...local, estado: 'indisponivel', snapshot: null, atividades: [], folhaMensal12: null,
      rbt12: null, rbt12Base: null, rbt12Consumido: null, baseEnquadramento: null, referenciaFatorR: null,
      entregaPgdas: { extratoSalvo: null, numeroDeclaracaoRfb: null, temPdfDaDeclaracao: null,
        erroDocumentoDeclaracao: 'ENTREGA_CONSOLIDADA_INDISPONIVEL' } };
  }
  return dados;
}
async function getDadosFechamentoComDocumentos({ portalClientId, competencia, autorId, conferirHistorico, invalidarHistorico, db = prisma, preparacaoAutomatica = false, provaReceitaAtual = null }) {
  const portal = await db.portalClient.findUnique({
    where: { id: portalClientId },
    select: { cnpj: true, razao: true, companyId: true, empresaZerada: true },
  });
  if (!portal) throw new FechamentoError("PORTAL_NOT_FOUND", "Empresa não encontrada");

  const cadastro = await db.cadastroFiscal.findUnique({ where: { portalClientId } });
  // Q44: CNAE efetivo — do CadastroFiscal, senão do cadastro da empresa (Company legada, vindo do CNPJ).
  let companyCnae = null;
  if (!cadastro?.cnaePrincipal && portal.companyId) {
    companyCnae = await db.company.findUnique({
      where: { id: portal.companyId }, select: { cnaePrincipal: true },
    }).catch(error => { if (preparacaoAutomatica) throw error; return null; });
  }
  const cnaePrincipalEfetivo = cadastro?.cnaePrincipal || companyCnae?.cnaePrincipal || null;
  // Afirmação de "mês sem faturamento" feita no fechamento contábil — entra aqui só como dica.
  //
  // ⚠ `pgdasNumeroDeclaracao` e `serproLastSyncAt` viajam junto porque são a PROVA de entrega que
  // não é nossa: o número vem do índice da RFB (`CONSDECLARACAO13`, via `syncPgdasByCompetencia`).
  // É ele que distingue "a declaração existe na Receita" de "o contador diz que entregou".
  let circularDoMes = await db.companyMonthlyCircular.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    select: {
      portalClientId: true, competencia: true,
      semFaturamento: true, semFaturamentoEm: true, semFaturamentoConferencia: true,
      pgdasNumeroDeclaracao: true, pgdasDeclaracaoFileId: true, pgdasReciboFileId: true,
      receitaBruta: true, dasTotal: true, metadata: true,
      serproSyncStatus: true, serproLastSyncAt: true,
    },
  }).catch(error => { if (preparacaoAutomatica) throw error; return null; });
  if (circularDoMes && (circularDoMes.pgdasNumeroDeclaracao || circularDoMes.pgdasDeclaracaoFileId
    || circularDoMes.pgdasReciboFileId || circularDoMes.receitaBruta != null || circularDoMes.dasTotal != null)
    && !await conferirHistorico(circularDoMes.pgdasNumeroDeclaracao, circularDoMes)) {
    circularDoMes = { semFaturamento: circularDoMes.semFaturamento, semFaturamentoEm: circularDoMes.semFaturamentoEm,
      semFaturamentoConferencia: circularDoMes.semFaturamentoConferencia };
  }
  // A preparação do cálculo usa apenas fatos fiscais; disponibilidade do PDF é apresentação.
  // Não ler storage nem extrair PDFs sob os locks da preparação transacional.
  const disponibilidadePgdas = preparacaoAutomatica || typeof db.$transaction !== 'function'
    ? { declaracao: { ok: null, erro: 'DISPONIBILIDADE_NAO_CONFERIDA' } }
    : await conferirDisponibilidadePgdas(circularDoMes, { ...portal, id: portalClientId }, competencia,
      undefined, { autorId: autorId || contextoSerproAtual().userId, db }).catch(error => {
        if (error.status === 403 || ['GRUPO_ACESSO_NEGADO', 'SN_CUSTODIA_INCOMPATIVEL', 'SN_LEITURA_SEM_PROVA'].includes(error.code)) invalidarHistorico();
        return {
          declaracao: { ok: null, erro: 'DISPONIBILIDADE_NAO_CONFERIDA' },
          recibo: { ok: null, erro: 'DISPONIBILIDADE_NAO_CONFERIDA' },
        };
      });
  const entregaExterna = await lerEntregaExternaPgdas({ portalClientId, competencia, db, strict: preparacaoAutomatica });
  const { receitaPorTipoMercado: rtm, receitaPorTipo, semClassificacao } =
    await receitaPorTipoMercado({ portalClientId, competencia, db });

  const faturamentoInterno = round2(Object.entries(rtm).filter(([k]) => k.endsWith("|INTERNO")).reduce((s, [, v]) => s + v, 0));
  const faturamentoExterno = round2(Object.entries(rtm).filter(([k]) => k.endsWith("|EXTERNO")).reduce((s, [, v]) => s + v, 0));

  // Atividades default: da memória (última config) OU derivadas das notas
  //
  // ⚠ DA MEMÓRIA VEM A **FORMA**; O VALOR VEM DAQUI. `lerConfigMemory` já devolve a lista sem os
  // campos de valor, e `aplicarFaturamentoNaForma` põe o faturamento DESTA competência na atividade
  // lembrada, no mercado lembrado — ou deixa vazio quando não dá para saber (2+ atividades).
  const memory = await lerConfigMemory({ portalClientId, db });
  let atividades;
  let origemAtividades;
  let prefillValor = { total: 0, indefinido: false, motivo: null, mercadoAplicado: null, origem: "nenhum" };
  if (memory?.atividadesEscolhidas && Array.isArray(memory.atividadesEscolhidas) && memory.atividadesEscolhidas.length) {
    const forma = await completarMercadoPeloCatalogo(memory.atividadesEscolhidas, db, preparacaoAutomatica);
    const aplicado = aplicarFaturamentoNaForma({ forma, faturamentoInterno, faturamentoExterno });
    atividades = aplicado.atividades;
    prefillValor = { ...aplicado.prefill, origem: "faturamento_da_competencia" };
    origemAtividades = `memoria(${memory.atualizadoEm ? new Date(memory.atualizadoEm).toISOString().slice(0,10) : "?"})`;
  } else {
    const dataRef = rangeMes(competencia).gte;
    const { atividades: def, semMapeamento } = await montarAtividadesDefault({ receitaPorTipoMercado: rtm, dataReferencia: dataRef, db });
    atividades = def;
    origemAtividades = "notas";
    // ⚠ ESTE CAMINHO NÃO PASSA PELO APLICADOR, e é decisão. O valor de cada linha aqui já é o da
    // PRÓPRIA competência, item por item, com o mercado vindo do `flagExportacao` de cada item —
    // evidência, não memória. Rateio evidenciado não é rateio chutado; blindá-lo com a regra do
    // "vazio com 2+ atividades" jogaria fora a única segregação que a base sabe fazer sozinha.
    prefillValor = {
      total: round2(faturamentoInterno + faturamentoExterno),
      indefinido: false, motivo: null, mercadoAplicado: null, origem: "notas_classificadas",
    };
    if (semMapeamento.length) {
      // anexa info de receita sem mapeamento (vira aviso na UI)
      atividades._semMapeamento = semMapeamento;
    }
  }

  // Q44: sem atividades (nem memória nem notas classificadas) → deriva do CNAE da empresa
  // pra TRAZER O ANEXO automaticamente. O contador ajusta atividade/valores no modal.
  if ((!Array.isArray(atividades) || atividades.length === 0) && cnaePrincipalEfetivo) {
    const doCnae = await montarAtividadesDoCnae({
      cnaePrincipal: cnaePrincipalEfetivo, faturamentoInterno, faturamentoExterno,
      dataReferencia: rangeMes(competencia).gte, db, strict: preparacaoAutomatica,
    });
    if (doCnae.length) {
      atividades = doCnae;
      origemAtividades = "cnae";
      // Também já sai com o faturamento da própria competência (é o que `montarAtividadesDoCnae`
      // recebe), com a mesma segregação por item do caminho das notas.
      prefillValor = {
        total: round2(faturamentoInterno + faturamentoExterno),
        indefinido: false, motivo: null, mercadoAplicado: null, origem: "cnae_da_empresa",
      };
    }
  }

  let snapshot = await db.apuracaoSnapshot.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
  });
  if (snapshot) {
    const numeros = new Set();
    const visitar = value => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if (/^numeroDeclaracao(?:Anterior)?$/.test(key) && child) numeros.add(String(child));
        else visitar(child);
      }
    };
    visitar(snapshot);
    if (snapshot.estado === 'transmitida' && !numeros.size) numeros.add(null);
    for (const numero of numeros) if (!await conferirHistorico(numero, snapshot)) { snapshot = null; break; }
  }
  let rbt = await getRbt12({ portalClientId, competencia, db, persistir: false });
  const disparidades = await detectarDisparidades({ portalClientId, atividadesEscolhidas: atividades, receitaPorTipo, db });
  if (rbt.politica?.fase === 'PRIMEIRO_PERIODO' && provaReceitaAtual?.coleta?.complete === true && !prefillValor?.indefinido && !semClassificacao && !disparidades.length
    && !atividades?._semMapeamento?.length && Math.abs(somaAtividades(atividades) - faturamentoInterno - faturamentoExterno) < 0.005) {
    const receitaAtual = comprovarReceitaAtual({ portalClientId, competencia, contexto: provaReceitaAtual.contexto,
      coleta: provaReceitaAtual.coleta, formulario: { atividades, semMovimento: provaReceitaAtual.semMovimento === true } });
    if (receitaAtual) rbt = await getRbt12({ portalClientId, competencia, db, persistir: false, receitaAtual });
  }


  let contextoAtual = null;
  if (snapshot && !preparacaoAutomatica) {
    try { contextoAtual = await contextoOrigemCalculo({ portalClientId, competencia }, db); } catch { /* Falha de leitura mantém o cálculo somente para consulta. */ }
  }
  let preparacaoAtual = null;
  if (snapshot && !preparacaoAutomatica && String(snapshot.idempotencyKey || '').startsWith('fech:auto:')) {
    try { preparacaoAtual = await conferirProvaAutomatica(snapshot, { portalClientId, competencia, autorId }, { db }); } catch { /* Mantém apenas consulta; sem prova não libera. */ }
  }
  const opcaoApuracao = await resolverOpcaoDaCompetencia({ portalClientId, competencia }, db);
  const recuperacao = recuperarCalculo(snapshot, { portalClientId, competencia, cnpj: portal.cnpj, regimeApuracao: opcaoApuracao.comprovada ? opcaoApuracao.valor : cadastro?.regimeApuracao || "COMPETENCIA", contextoOrigem: contextoAtual, preparacaoAtual });
  const divergenciaVersoes = compararVersoesPgdas({ portalClientId, competencia, snapshot, circular: circularDoMes });
  const baseRecuperada = snapshot?.simulacaoSerpro?._rbt12Base || snapshot?.simulacaoSerpro?._portalCalculo?.rbt12Base;
  const baseVigente = recuperacao.calculoRecuperavel ? baseRecuperada : rbt;
  // A base proporcional e a janela pertencem ao domínio; a tela não anualiza receitas.
  const baseEnquadramento = baseVigente?.elegivelCalculo === true
    && baseVigente?.politica?.competencia === competencia && baseVigente.rbt12 != null
    && Number.isFinite(Number(baseVigente.rbt12)) && Number(baseVigente.rbt12) >= 0
    ? { valor: Number(baseVigente.rbt12), competencia, politica: baseVigente.politica,
      origem: baseVigente.origem, mercados: 'INTERNO_E_EXTERNO', fundamento: baseVigente.politica.fundamento } : null;
  const referenciaFatorR = referenciaFatorRDaBase({ competencia, base: recuperacao.calculoRecuperavel ? baseRecuperada : rbt,
    folhaMensal12: recuperacao.calculoRecuperavel?.formulario?.folhaMensal12 || memory?.folhaMensal12 });
  const aliquotasNominais = {};
  if (!preparacaoAutomatica && !divergenciaVersoes.divergente && recuperacao.calculoRecuperavel && baseEnquadramento && competencia.startsWith('2026-')) {
    const anexos = [...new Set((recuperacao.calculoRecuperavel.formulario?.atividades || [])
      .map(a => a.sujeitoFatorR ? referenciaFatorR?.anexoDecidido : a.anexoImplicito).filter(a => ['I', 'II', 'III', 'IV', 'V'].includes(a)))];
    for (const anexo of anexos) {
      try {
        const faixa = await resolverAliquota({ anexo, rbt12: baseEnquadramento.valor, dataReferencia: rangeMes(competencia).gte });
        if (faixa.anexo === anexo && Number.isFinite(faixa.aliquotaNominal)) aliquotasNominais[anexo] = faixa.aliquotaNominal;
      } catch { /* Ausência de faixa comprovada permanece desconhecida; não estimar. */ }
    }
  }
  return {
    ...recuperacao,
    divergenciaVersoes,
    aliquotasNominais: { calculoId: recuperacao.calculoRecuperavel?.calculoId || null, competencia, valores: aliquotasNominais },
    ...(divergenciaVersoes.divergente ? {
      formularioTransmitidoHistorico: recuperacao.formularioTransmitido || null,
      formularioTransmitido: null,
    } : {}),
    baseEnquadramento,
    referenciaFatorR,
    portalClientId, competencia,
    razao: portal.razao, cnpj: portal.cnpj,
    regimeApuracao: opcaoApuracao.valor,
    opcaoApuracao,
    // Q44: completo se há CadastroFiscal OU CNAE utilizável (Company) — some o aviso p/ empresa com CNPJ.
    cadastroCompleto: Boolean(cadastro) || Boolean(cnaePrincipalEfetivo),
    cnaePrincipal: cnaePrincipalEfetivo,
    faturamento: { interno: faturamentoInterno, externo: faturamentoExterno, total: round2(faturamentoInterno + faturamentoExterno) },
    // Sem movimento: disponível quando não há faturamento EMIT na competência. empresaZerada = dica p/ UI.
    semMovimentoDisponivel: round2(faturamentoInterno + faturamentoExterno) === 0,
    empresaZerada: Boolean(portal.empresaZerada),
    // Afirmação POR MÊS feita na aba Lançamentos (`CompanyMonthlyCircular.semFaturamento`).
    // Só DICA para a UI pré-marcar a caixa — não decide nada aqui: quem transmite é o contador.
    semFaturamento: circularDoMes?.semFaturamento === true,
    semFaturamentoEm: circularDoMes?.semFaturamentoEm || null,
    semFaturamentoConferencia: circularDoMes?.semFaturamentoConferencia || null,
    // ─── ONDE ESTÁ A DECLARAÇÃO DESTA COMPETÊNCIA ────────────────────────────────────────────
    // Fatos crus, sem veredito: quem os combina é `features/apuracao/lib/entregaPgdas.js`, do lado
    // da tela, numa cópia só. Combinar aqui TAMBÉM daria duas leituras da mesma pergunta — o
    // defeito que mais reapareceu neste projeto.
    entregaPgdas: {
      extratoSalvo: circularDoMes?.pgdasNumeroDeclaracao || circularDoMes?.pgdasDeclaracaoFileId
        ? {
          dados: { receitaBruta: circularDoMes.receitaBruta, dasTotal: circularDoMes.dasTotal,
            numeroDeclaracao: circularDoMes.pgdasNumeroDeclaracao },
          files: { declaracaoFileId: circularDoMes.pgdasDeclaracaoFileId, reciboFileId: circularDoMes.pgdasReciboFileId },
          consultadoEm: circularDoMes.serproLastSyncAt,
        } : null,
      // A RFB confirmando que a declaração existe (extrato do PGDAS-D). É PROVA, e não é nossa.
      //
      // ⚠ A ÂNCORA É A COLUNA, NUNCA O PDF. O `metadata` guarda declaração/recibo/autenticação em
      // base64, mas 20 das 102 circulares com marca de PGDAS-D já perderam esse bloco (sync
      // posterior sobrescreveu, ou é formato antigo). `pgdasNumeroDeclaracao` é coluna e
      // sobreviveu — perder o PDF não pode virar "não foi entregue".
      numeroDeclaracaoRfb: circularDoMes?.pgdasNumeroDeclaracao || null,
      temPdfDaDeclaracao: disponibilidadePgdas.declaracao.ok,
      erroDocumentoDeclaracao: disponibilidadePgdas.declaracao.erro || null,
      // ⚠ "Nunca consultamos" ≠ "consultamos e não há". `NOT_FOUND` é a Receita respondendo que não
      // existe declaração no período; `null` é ninguém ter perguntado. Sem esta distinção, toda
      // competência que ninguém buscou apareceria como obrigação em aberto.
      extratoStatus: circularDoMes?.serproSyncStatus || null,
      extratoConsultadoEm: circularDoMes?.serproLastSyncAt || null,
      // O contador afirmando que entregou fora do portal. É AFIRMAÇÃO — nunca vira prova sozinha.
      declaradaForaEm: entregaExterna?.transmitidaEm || null,
      declaradaForaPor: entregaExterna?.transmitidaPorId || null,
      declaradaForaObservacao: entregaExterna?.observacao || null,
    },
    receitaPorTipo,
    semClassificacao,
    atividades,
    origemAtividades,
    // De onde saiu o VALOR que aparece na tela, e quando ele foi deixado em branco de propósito.
    // A tela precisa disto: campo vazio sem explicação parece campo quebrado, e o contador
    // preencheria "o que estava lá antes" — que é exatamente o valor fantasma que saiu daqui.
    prefillValor,
    folhaMensal12: memory?.folhaMensal12 || null,
    // CONFERÊNCIA da folha: soma dos lançamentos contábeis de folha/pró-labore dos 12 meses.
    // Não substitui `folhaMensal12` (que o contador digita) — vai ao lado, para comparar.
    // O Fator R decide Anexo III ou V, e hoje esse número não tem nenhuma segunda fonte.
    folhaDerivada: preparacaoAutomatica ? null : await derivarFolha12m({ portalClientId, competencia, client: db }),
    ...(preparacaoAutomatica ? { rbtPreparado: rbt } : {}),
    rbt12: rbt.rbt12,
    rbt12Origem: rbt.origem,
    rbt12Base: rbt,
    rbt12Consumido: snapshot?.simulacaoSerpro?._rbt12Base || snapshot?.simulacaoSerpro?._portalCalculo?.rbt12Base || null,
    disparidades,
    estado: snapshot?.estado || "aberta",
    snapshot,
  };
}

/** Resolve credenciais SERPRO (contratante = escritório) + contribuinte. */
export async function resolverCnpjs(portalClientId, db = prisma) {
  const creds = await getResolvedSerproCredentials().catch((err) => {
    throw new FechamentoError("OFFICE_CERT_NOT_CONFIGURED", `Cert escritório não configurado: ${err?.message || err}`);
  });
  if (!creds?.certificate?.hasCertificate) {
    throw new FechamentoError("OFFICE_CERT_NOT_CONFIGURED", "Cert do escritório não configurado (Configurações da Firma → SERPRO).");
  }
  const contratanteCnpj = onlyDigits(creds.certificate.document);
  const portal = await db.portalClient.findUnique({ where: { id: portalClientId }, select: { cnpj: true } });
  const contribuinteCnpj = onlyDigits(portal?.cnpj);
  if (contribuinteCnpj.length !== 14) throw new FechamentoError("INVALID_CNPJ", "CNPJ da empresa inválido");
  return { contratanteCnpj, contribuinteCnpj };
}

// PGDAS-D rejeita a declaração inteira se folhasSalario vier sem atividade sujeita ao Fator-R
// ("SN-Entregar: Foi informada a lista de Folha de Salários mas não há atividade com este requisito").
// A folha vem pré-preenchida da memória de config, então só entra no payload quando alguma atividade
// selecionada exige Fator-R. Se NENHUMA atividade trouxer o campo definido (payload de cliente antigo),
// consulta o catálogo AtividadePgdasd — nunca cortar a folha de quem precisa (Anexo III/V).
async function folhasSalarioSeAplicavel(atividades, folhaMensal12) {
  const lista = Array.isArray(folhaMensal12) ? folhaMensal12 : [];
  if (!lista.length) return [];
  const atvs = Array.isArray(atividades) ? atividades : [];
  const algumDefinido = atvs.some((a) => a && a.sujeitoFatorR !== undefined);
  let temFatorR;
  if (algumDefinido) {
    temFatorR = atvs.some((a) => a?.sujeitoFatorR === true);
  } else {
    const ids = atvs.map((a) => Number(a?.idAtividade)).filter(Number.isFinite);
    const doCatalogo = ids.length
      ? await prisma.atividadePgdasd.findMany({ where: { idAtividade: { in: ids }, sujeitoFatorR: true }, select: { id: true }, take: 1 })
      : [];
    temFatorR = doCatalogo.length > 0;
  }
  return temFatorR ? lista.map((f) => ({ pa: f.pa, valor: f.valor })) : [];
}

// A RFB só aceita, tanto em `receitasBrutasAnteriores` quanto em `folhasSalario`, os meses que ela
// NÃO tem declarados. Para os demais rejeita a declaração inteira apontando o mês:
//
//   "SN-Entregar: Foi enviada receita bruta de um período desnecessário: MM/AAAA. Remova este
//    período e tente novamente."
//   "SN-Entregar: Foi enviada folha de um período desnecessário: 07/2025. Remova este período e
//    tente novamente."
//
// Fazemos literalmente o que ela manda: remove o PA apontado da lista CERTA e re-executa, até
// convergir (pior caso: as duas listas esvaziam e os campos somem do payload — a RFB usa o que ela
// já tem). Qualquer OUTRO erro propaga intacto: não mascaramos rejeição real.
//
// ⚠ O ajuste da FOLHA foi o bug que travava o Calcular de toda empresa com Fator-R. O regex antigo
// casava com as duas mensagens mas removia sempre de `receitasBrutasAnteriores`: quando a queixa
// era de folha, ou o mês não estava na lista de receitas e o erro voltava intacto (Calcular "não
// fazia nada", porque a mensagem ainda era engolida pelo front), ou estava, e aí comia um mês de
// receita que a RFB precisava, repetindo até estourar em 14 chamadas SERPRO por clique.
//
// Por isso o subject entra no regex: é ele que decide de QUAL lista remover.
const RE_PERIODO_DESNECESSARIO = /foi enviada\s+(folha|receita bruta)[^:]*per[íi]odo desnecess[áa]rio:?\s*(\d{2})\/(\d{4})/i;
// Sem identificação explícita da lista, não presumir que a recusa é de receita.
// Uma frase nova do provedor deve ser conferida antes de alterar o payload fiscal.

// Exportada para teste: a regra de "de qual lista remover" já saiu errada uma vez e travou o
// Calcular de toda empresa com Fator-R, sem deixar rastro nenhum.
export async function executarComAjusteDePeriodos(executar, { receitasBrutasAnteriores, folhasSalario, ...params }, { onPeriodoRemovido, maxTentativas = 3 } = {}) {
  let receitas = [...(receitasBrutasAnteriores || [])];
  let folhas = [...(folhasSalario || [])];
  const removidos = { receitas: [], folhas: [] };
  let ultimaRecusa;
  // Cada recusa precisa eliminar um período presente; nunca há repetição automática por rede.
  const limite = Math.min(25, Math.max(1, Math.trunc(Number(maxTentativas) || 3)));
  for (let tentativa = 0; tentativa < limite; tentativa += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const resultado = await executar({ ...params, receitasBrutasAnteriores: receitas, folhasSalario: folhas });
      return { resultado, receitasAceitas: receitas, folhasAceitas: folhas, periodosRemovidos: removidos };
    } catch (err) {
      const msg = String(err?.message || "");
      const comSujeito = msg.match(RE_PERIODO_DESNECESSARIO);
      if (!comSujeito || err?.desfecho?.estado !== 'ERRO_VALIDACAO' || err.desfecho.recusaComprovada !== true) throw err;
      ultimaRecusa = err.desfecho;

      const ehFolha = /folha/i.test(comSujeito[1]);
      const [mes, ano] = [comSujeito[2], comSujeito[3]];
      const pa = `${ano}-${mes}`; // "06/2025" → "2025-06"

      const alvo = ehFolha ? folhas : receitas;
      const depois = alvo.filter((r) => String(r.pa) !== pa);
      if (depois.length === alvo.length) throw err; // PA não está na lista → evita loop infinito
      if (ehFolha) { folhas = depois; removidos.folhas.push(pa); }
      else { receitas = depois; removidos.receitas.push(pa); }
      // Registre a evidência antes de qualquer nova chamada paga. Falha de persistência interrompe.
      await onPeriodoRemovido?.({ lista: ehFolha ? 'folhas' : 'receitas', pa });
    }
  }
  throw new FechamentoError(
    "RECEITAS_ANTERIORES_NAO_CONVERGIU",
    onPeriodoRemovido
      ? "A simulação atingiu o limite de ajustes de períodos. Os períodos explicitamente recusados foram salvos e não serão reenviados com os mesmos dados. O cálculo ainda não foi concluído; confira a configuração antes de continuar."
      : "A simulação atingiu o limite de ajustes de períodos e não foi concluída. Confira os períodos recusados antes de continuar.",
    { desfecho: ultimaRecusa, detalhe: {
      tentativas: limite,
      periodosRemovidos: removidos,
      acao: "REVISAR_PERIODOS_ANTERIORES",
      // Não chamar as listas restantes de 'aceitas': nenhuma resposta confirmou sucesso.
      ajusteConfirmado: false,
    } },
  );
}

// A RECUSA DA DECLARAÇÃO ZERADA, DITA POR INTEIRO.
//
// O contador que apura uma empresa sem faturamento recebia, como única explicação, a frase de
// campo da RFB — que fala de "valor da atividade" numa tela onde ele acabou de afirmar que o mês
// não teve receita nenhuma. Medido em produção (10/08/2026, PHAOS CONSULTORIA LTDA, competência
// sem uma única nota, duas chamadas PAGAS seguidas):
//
//     HTTP 400 — "SN-Entregar: O valor da atividade deve ser maior que zero."
//
// ⚠ A recusa é da RECEITA, não nossa, e NÃO É AFROUXADA aqui: o erro continua sendo erro e nada
// é transmitido. O que muda é só o que o contador lê — a frase da RFB continua citada literalmente
// (não se reescreve mensagem de órgão), com o contexto que falta em volta dela.
//
// ⚠ A CAUSA FOI ENCONTRADA E CORRIGIDA — esta função virou REDE, não explicação do defeito.
//
// O payload zerado saía com `estabelecimentos[0].atividades: []`, e a forma que a RFB aceita é
// **omitir a chave**. Está na documentação oficial do `TRANSDECLARACAO11` ("Se não houve atividade
// para o estabelecimento, não enviar esta lista") e na AÇÃO do próprio erro, no catálogo de
// mensagens do PGDAS-D (`MSG_ISN_023`). Corrigido em `buildDeclaracaoPayload`, com teste de forma
// em `fiscal/serpro/__tests__/buildDeclaracaoPayloadZerada.test.js`.
//
// ⚠ MAS A CORREÇÃO NÃO FOI EXERCIDA CONTRA A RECEITA — nenhuma chamada real foi feita depois dela
// (regra 5: não se dispara ato fiscal para testar). Então esta tradução FICA: se a recusa voltar, o
// contador precisa ler algo melhor que a frase de campo da RFB, e o texto tem de dizer que o
// formato documentado já está sendo enviado — senão manda investigar o que já foi investigado.
const RE_ATIVIDADE_MAIOR_QUE_ZERO = /valor da atividade deve ser maior que zero/i;

export function traduzirRecusaDeclaracaoZerada(err, declaracaoZerada) {
  if (!declaracaoZerada) return err;
  const msg = String(err?.message || "");
  if (!RE_ATIVIDADE_MAIOR_QUE_ZERO.test(msg)) return err;
  return new FechamentoError(
    "DECLARACAO_ZERADA_RECUSADA_RFB",
    "A Receita recusou a declaração SEM MOVIMENTO. **Nada foi transmitido.** "
    + `Resposta da RFB: "${msg}". `
    + "⚠ Isto não deveria mais acontecer: o portal já envia a declaração zerada no formato que a "
    + "documentação oficial descreve (sem a lista de atividades). Se esta mensagem apareceu, a "
    + "causa é outra e precisa ser investigada — entregue esta competência pelo portal do PGDAS-D "
    + "e registre a entrega aqui.",
    { rfb: msg },
  );
}

/**
 * [Calcular] — simulação oficial SERPRO (não transmite). Verdade do preview.
 * Persiste snapshot estado "calculada" + grava RBT12 da simulação no cache.
 */
function provaComposicaoPedido(grupo) {
  if (!grupo?.revisoesLocais) return grupo;
  const { revisao, autorId, confirmadoEm, ...conteudo } = grupo;
  return conteudo;
}
export async function calcularFechamento(params, confirmacaoLocal) {
  params = { ...params, autorId: params.autorId || contextoSerproAtual().userId };
  exigirViaCalculoSn(params);
  const ciclo = await conferirContextoCicloFiscal(undefined, { requireCompany: true, portalClientId: params.portalClientId });
  exigirRegimeSuportado(params.regimeApuracao);
  // Calendar policy precedes runtime availability and replay lookup.
  if (params.competencia >= '2027-01') exigirDespachoPgdasFs12Permitido({competencia:params.competencia});
  const previa = !ciclo ? await prepararCalculoLocalSn(params, prisma, { persistir: false, confirmacaoLocal }) : params;
  // Apenas a preparação autenticada cria outro objeto; payload HTTP não comprova grupo.
  const grupoLocal = previa !== params;
  params = previa;
  if(params.competencia>='2026-11') {
    params={...params,autorId:params.autorId||contextoSerproAtual().userId};
    params.pedidoHash=hashCalculo({intencao:'SIMULAR',atividades:params.atividades||[],regimeApuracao:params.regimeApuracao||'COMPETENCIA',
      semMovimento:Boolean(params.semMovimento),revisao:params.fs12RevisaoEsperada,contexto:params.fs12ContextoRevisao,operationsRequestId:params.manualOperation?.requestId||null,...(params.rbt12ManifestoEsperado ? {rbt12ManifestoEsperado:params.rbt12ManifestoEsperado} : {}),...(params.grupoEstabelecimentos?{grupoEstabelecimentos:provaComposicaoPedido(params.grupoEstabelecimentos),totaisEstabelecimentos:params.totaisEstabelecimentos,totaisConsolidados:params.totaisConsolidados}:{})});
    const replay=params.chaveIdempotencia ? await recuperarPedidoFiscalFs12({...params,intencao:'SIMULAR'}) : null;
    // buscarReplay autoriza a prova e os membros do grupo ORIGINAL.
    if(replay) return replay;
  }
  const lease = await acquireGuideLease(`apuracao-calculo:${params.portalClientId}:${params.competencia}`);
  if (!lease) throw new FechamentoError('CALCULO_EM_ANDAMENTO', 'Já existe um cálculo em andamento para esta empresa e competência. Acompanhe a tarefa antes de tentar novamente.');
  try {
    if (grupoLocal) {
      // Recusa antes de materializar, inclusive quando o pedido omitiu o regime.
      await exigirOpcaoDaCompetencia(params, prisma, params.regimeApuracao);
    }
    if (grupoLocal) params = await prepararCalculoLocalSn(params, prisma, { lease, grupoEsperado: params.grupoEstabelecimentos });
    else if (!ciclo) {
      const atual = await prepararCalculoLocalSn(params, prisma, { persistir: false });
      if (atual !== params) throw new FechamentoError('SN_CONSOLIDACAO_DESATUALIZADA', 'Confira as revisões locais e a composição vigente.');
    }
    return await comFontesDaRevisaoFs12(params, {}, () => comDocumentosRbt12(() => calcularFechamentoComDocumentos(params, lease)));
  } finally { await lease.release(); }
}
async function calcularFechamentoComDocumentos(params, lease) {
  params.grupoEstabelecimentos=await exigirGrupoEstabelecimentos(params);
  if (params.rbt12ManifestoEsperado !== undefined) {
    const base = await getRbt12({ portalClientId: params.portalClientId, competencia: params.competencia, persistir: false });
    if (!/^[a-f0-9]{64}$/.test(params.rbt12ManifestoEsperado) || base.manifesto !== params.rbt12ManifestoEsperado) throw erroCalculoObsoleto();
  }
  // A origem automática vem do contexto interno, nunca de um campo HTTP.
  // Revalida também a identidade empresarial antes de reservar o cálculo.
  const automatico = Boolean(await conferirContextoCicloFiscal(undefined, { requireCompany: true, portalClientId: params.portalClientId }));
  return calcularFechamentoReservado(params, lease, { automatico });
}

async function calcularFechamentoReservado({ portalClientId, competencia, atividades, folhaMensal12, regimeApuracao, semMovimento = false, expectedAutomaticContextHash, manualOperation, autorId, fs12RevisaoEsperada, fs12ContextoRevisao, chaveIdempotencia, pedidoHash, rbt12ManifestoEsperado, grupoEstabelecimentos, totaisEstabelecimentos, totaisConsolidados }, lease, { automatico = false } = {}) {
  grupoEstabelecimentos = await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId,grupoEstabelecimentos,atividades,totaisEstabelecimentos,totaisConsolidados,regimeApuracao,semMovimento});
  if (grupoEstabelecimentos) {
    if (automatico) throw new FechamentoError('GRUPO_PREPARO_AUTOMATICO_NAO_COMPROVADO','Calcule o grupo no fluxo manual com distribuição confirmada.');
    montarEstabelecimentosGrupo({grupoEstabelecimentos,atividades,totaisEstabelecimentos,totaisConsolidados,competencia});
  }
  const preparo = automatico ? preparacaoAutomaticaAtual() : null;
  if (automatico && (!preparo || preparo.prova.portalClientId !== portalClientId || preparo.prova.competencia !== competencia || hashCalculo(preparo.formulario) !== hashCalculo({ atividades, folhaMensal12, regimeApuracao, semMovimento }))) throw erroCalculoObsoleto();
  exigirRegimeSuportado(regimeApuracao);
  const opcaoConfirmada = await exigirOpcaoDaCompetencia({ portalClientId, competencia }, prisma, regimeApuracao);
  regimeApuracao = opcaoConfirmada.valor;
  const regimeCadastrado = { regimeApuracao };
  const anterior = await prisma.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
  exigirEstadoLivre(anterior);
  if (automatico && (await lerEntregaExternaPgdas({ portalClientId, competencia, strict: true }))?.transmitidaEm) {
    throw new FechamentoError('PGDAS_APURACAO_EXTERNA', 'Apuração realizada fora da Altan. Consulte a declaração e recupere seus documentos.');
  }
  if (anterior?.estado === 'transmitida') throw new FechamentoError('ESTADO_INVALIDO', 'Reabra a apuração para retificar antes de calcular novamente.');
  let provaFs12 = null;
  if (competencia >= '2026-11') {
    autorId ||= contextoSerproAtual().userId;
    // Preserve the domain failure (missing/stale revision) instead of masking it
    // behind the aggregate aptitude intended for display.
    provaFs12 = await validarFs12ParaNovoCalculo({portalClientId,competencia,autorId});
    exigirRuntimeFs12();
    const aptidao=await avaliarAptidaoFiscalOperacoes({portalClientId,competencia,autorId});
    if(!aptidao.capacidades.calcular) throw new FechamentoError('FS12_CALCULO_IMPEDIDO',aptidao.impedimentos.map(i=>i.mensagem).join(' ')||'Reabra a apuração antes de novo cálculo.');

    folhaMensal12 = selecionarSerieDeclaratoriaFs12({competencia,prova:provaFs12,
      revisaoEsperada:fs12RevisaoEsperada,contextoHash:fs12ContextoRevisao});
  }
  // Normaliza pra [] — o restante usa atividades.reduce/JSON.stringify.
  atividades = Array.isArray(atividades) ? atividades : [];
  const catalogoTratamentos = await carregarAtividades(new Date(competencia + '-01T00:00:00Z'));
  if (catalogoTratamentos !== undefined && !Array.isArray(catalogoTratamentos?.linhas)) throw new FechamentoError('CATALOGO_INVALIDO', 'Catálogo de atividades indisponível.');
  validarAtividadesTributariasPgdas(atividades, { competencia, catalogo: catalogoTratamentos?.linhas });

  // ⚠ A DECLARAÇÃO É ZERADA QUANDO AS ATIVIDADES **SOMAM** ZERO — não quando a lista está vazia.
  //
  // `buildDeclaracaoPayload` descarta a linha de valor 0 (`if (valor <= 0) return null`), então
  // lista vazia e lista com R$ 0,00 produzem **o mesmo payload**. Enquanto esta guarda perguntava
  // pelo COMPRIMENTO, a empresa sem faturamento cujo modal vinha com uma linha derivada do CNAE
  // (`montarAtividadesDoCnae` emite a atividade mesmo com faturamento 0, só pra trazer o anexo)
  // ou da memória da última competência passava por AQUI SEM NENHUMA VERIFICAÇÃO e ia direto para
  // o SERPRO — chamada PAGA — para receber 400 da RFB. Medido em produção (10/08/2026, PHAOS
  // CONSULTORIA, dois cliques, duas chamadas pagas):
  //
  //     HTTP 400 — "SN-Entregar: O valor da atividade deve ser maior que zero."
  //
  // Perguntar pela SOMA alinha esta guarda com o payload que de fato sai daqui, e faz a trava
  // anti-zero (`SEM_MOVIMENTO_COM_FATURAMENTO`) alcançar também esse caso — que antes escapava
  // dela por completo e só era pego DEPOIS de pagar, pela guarda de baixo.
  const declaracaoZerada = somaAtividades(atividades) === 0;
  if (declaracaoZerada) {
    // ⚠ O FATURAMENTO É CONSULTADO ANTES DE ESCOLHER A MENSAGEM, e não é detalhe de redação.
    //
    // A recusa genérica ("marque Declarar SEM MOVIMENTO se o mês não teve receita") só é verdadeira
    // para quem realmente não faturou. Dita a uma empresa COM nota na competência, ela aponta para
    // uma ação que a trava seguinte recusa — mandar o contador tentar o que vai ser negado é a
    // mesma classe de defeito que "desabilitado sem explicação".
    //
    // ⚠ E é aqui que mora a guarda anti-zero da Q55 (`APURACAO_ZERADA_COM_FATURAMENTO`), que ficava
    // DEPOIS da simulação: com a decisão pela soma, nenhuma execução chegava mais nela — a guarda
    // virava letra morta enquanto o comentário ainda a anunciava como cinto. Subi-la para cá a faz
    // voltar a morder E economiza a chamada PAGA que ela antes só pegava depois de gastar.
    const fat = await faturamentoEmitDaCompetencia(portalClientId, competencia);
    if (fat > 0) {
      throw semMovimento
        ? new FechamentoError(
          "SEM_MOVIMENTO_COM_FATURAMENTO",
          `Não é possível declarar sem movimento: a empresa tem faturamento de R$ ${fat.toFixed(2)} na competência.`,
          { faturamento: fat },
        )
        : new FechamentoError(
          "APURACAO_ZERADA_COM_FATURAMENTO",
          `Empresa com faturamento de R$ ${fat.toFixed(2)} na competência, mas as atividades somam R$ 0,00. Classifique/preencha as receitas antes de apurar.`,
          { faturamento: fat },
        );
    }
    if (!semMovimento) {
      throw new FechamentoError(
        "NO_ATIVIDADES",
        atividades.length
          ? "As atividades somam R$ 0,00. Preencha os valores, ou marque \"Declarar SEM MOVIMENTO\" se o mês realmente não teve receita."
          : "Sem atividades pra calcular. Adicione a atividade, ou marque \"Declarar SEM MOVIMENTO\" se o mês realmente não teve receita.",
      );
    }
  }
  const semAtividades = declaracaoZerada;
  const { contratanteCnpj, contribuinteCnpj } = await resolverCnpjs(portalClientId);
  if (preparo && (preparo.identidade.contribuinteCnpj !== contribuinteCnpj || preparo.identidade.contratanteCnpj !== contratanteCnpj)) throw erroCalculoObsoleto();
  const contextoOrigem = preparo ? preparo.contexto : await contextoOrigemCalculo({ portalClientId, competencia });
  const rbt = preparo ? preparo.rbt : await getRbt12({ portalClientId, competencia,
    receitaAtual: comprovarReceitaAtual({ portalClientId, competencia, formulario: { atividades, folhaMensal12, regimeApuracao, semMovimento }, contexto: contextoOrigem }) });
  if (rbt.rbt12 == null || !['EXTRATO_PGDAS', 'COMPOSICAO_MANUAL', 'RECEITA_CORRENTE_COMPROVADA'].includes(rbt.origem) || rbt.elegivelCalculo !== true) throw new FechamentoError(
    'RBT12_NAO_COMPROVADO', 'Confira a composição histórica do RBT12 antes de calcular.', { impedimentos: rbt.impedimentos || [] });

  if (rbt.manifesto !== contextoOrigem.manifestoRbt12 || (rbt12ManifestoEsperado !== undefined && rbt.manifesto !== rbt12ManifestoEsperado)) throw erroCalculoObsoleto();
  if (automatico && expectedAutomaticContextHash && hashCalculo(contextoOrigem) !== expectedAutomaticContextHash) throw erroCalculoObsoleto();
  const recuperacao = recuperarCalculo(anterior, { portalClientId, competencia, cnpj: contribuinteCnpj, regimeApuracao: regimeCadastrado?.regimeApuracao || 'COMPETENCIA', contextoOrigem });
  const salvo = recuperacao.calculoRecuperavel;
  if (!provaFs12 && salvo && hashCalculo(salvo.formulario) === hashCalculo(insumosFormulario({ atividades, folhaMensal12, regimeApuracao, grupoEstabelecimentos, totaisEstabelecimentos, totaisConsolidados }))) {
    await conferirReplaySn({portalClientId,competencia,autorId,rbt},anterior);
    return { ok: true, ...salvo, recuperado: true, snapshot: anterior };
  }

  const sim = new PgdasSimulacaoService();
  const folhasSalario = provaFs12 ? folhaMensal12 : preparo ? preparo.folhasSalario : await folhasSalarioSeAplicavel(atividades, folhaMensal12);

  // ─── PARTIR DA LISTA QUE A RFB JÁ ACEITOU ─────────────────────────────────────────────────
  //
  // O laço abaixo converge por tentativa e erro: a RFB rejeita apontando um mês "desnecessário", o
  // código remove aquele mês e re-executa — e **cada re-execução é uma chamada COBRADA**. Medido em
  // produção: 18 rejeições para 1 sucesso na mesma empresa, e exatamente o mesmo custo repetido no
  // dia seguinte. 75 das 214 chamadas pagas do mês (35%) eram esse laço.
  //
  // A lista aceita SEMPRE foi calculada e devolvida pelo laço — só era jogada fora, porque a
  // gravação estava atrás de `if (resultado.rbt12 != null)` e o simulador devolve `rbt12: null`
  // sempre (a RFB não retorna RBT12). Guarda que nunca podia ser verdadeira.
  //
  // Palpite BOM, não verdade: se a empresa transmitir uma declaração retroativa, o conjunto muda e
  // a lista envelhece — a RFB rejeita, o laço reconverge e regrava. Pior caso volta a ser o de hoje.
  const aceitos = preparo ? preparo.periodosAceitos : await lerPeriodosAceitos({ portalClientId, competencia }).catch(() => null);
  const podar = (lista, aceitosPa) => (
    Array.isArray(aceitosPa)
      ? (lista || []).filter((r) => aceitosPa.includes(String(r.pa)))
      : (lista || [])
  );
  const receitasAnteriores = rbt.politica?.fase === 'PRIMEIRO_PERIODO' ? [] : rbt.detalhePorMes;
  const receitasIniciais = provaFs12 ? receitasAnteriores : preparo ? preparo.receitasBrutasAnteriores : podar(receitasAnteriores, aceitos?.receitas);
  const folhasIniciais = provaFs12 ? folhasSalario : podar(folhasSalario, aceitos?.folhas);

  const entradaSn = { portalClientId, competencia, autorId, grupoEstabelecimentos, atividades, regimeApuracao,
    totaisEstabelecimentos, totaisConsolidados, semMovimento, rbt, folhas: folhasSalario || [],
    ...(provaFs12 ? { fs12: { revisaoId: provaFs12.revisaoFs12Id, revisao: provaFs12.revisaoFs12,
      contextoHash: provaFs12.contextoHash, politicaVersao: provaFs12.politicaVersao } } : {}) };
  const provaSn = await prepararCalculoSn(entradaSn);
  const snModo = modoPersistenciaSn();

  const executar = async p => {
    lease.assertActive();
    await conferirContextoCicloFiscal(undefined, { requireCompany: true, portalClientId });
    if (automatico) await conferirTentativaAutomaticaAntesSimulacao(prisma, { portalClientId });
    await manualOperation?.beforeDispatch?.();
    await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId,grupoEstabelecimentos});
    if (provaSn && (await prepararCalculoSn(entradaSn)).hash !== provaSn.hash) throw erroCalculoObsoleto();
    if (await conferirModoComandoSn() !== snModo) throw erroCalculoObsoleto();
    return sim.simular(p);
  };
  const params = { contratanteCnpj, contribuinteCnpj, competencia, grupoEstabelecimentos, totaisEstabelecimentos, totaisConsolidados,
    regimeApuracao: regimeApuracao || "COMPETENCIA", atividades: atividades || [],
    receitasBrutasAnteriores: receitasIniciais, folhasSalario: folhasIniciais, permitirSemMovimento: semMovimento && semAtividades };
  if (provaFs12) {
    const formulario=insumosFormulario({atividades,folhaMensal12,regimeApuracao,grupoEstabelecimentos,totaisEstabelecimentos,totaisConsolidados});
    const fs12={revisaoId:provaFs12.revisaoFs12Id,revisao:provaFs12.revisaoFs12,
      contextoHash:provaFs12.contextoHash,politicaVersao:provaFs12.politicaVersao};
    const dadosCalculo={portalClientId,competencia,formulario,receitasBrutasAnteriores:receitasIniciais,
      folhasSalario:folhasIniciais,contribuinteCnpj,contratanteCnpj,contextoOrigem,fs12,rbt12Base:rbt,
      ...(anterior?.estado==='aberta' && String(anterior.idempotencyKey).startsWith('reaberta:') ? {reaberturaReferencia:anterior.idempotencyKey} : anterior?.simulacaoSerpro?._portalCalculo?.reaberturaReferencia ? {reaberturaReferencia:anterior.simulacaoSerpro._portalCalculo.reaberturaReferencia} : {})};
    const calculoId=`fech:v1:${randomUUID()}:${hashCalculo(dadosCalculo)}`;
    const snapshotAnterior = anterior ? { id: anterior.id, estado: anterior.estado, idempotencyKey: anterior.idempotencyKey } : null;
    const snPreparacaoCifrada = await congelarCalculoSn({ ...entradaSn, calculoId }, provaSn, snapshotAnterior);
    const receitaPorTipo=(await receitaPorTipoMercado({portalClientId,competencia})).receitaPorTipo;
    await manualOperation?.verify?.();
    return executarFiscalFs12({portalClientId,competencia,autorId,intencao:'SIMULAR',
      fs12RevisaoEsperada,fs12ContextoRevisao,chaveIdempotencia,despachar:executar,
      provaPreparacao:{versao:1,pedidoHash,snModo,operationsRequestId:manualOperation?.requestId||null,snapshotAnterior,
        ...(snPreparacaoCifrada ? { snPreparacaoCifrada } : {}),
        contextoOrigem,formulario,fs12,parametros:params,calculoId,calculoConfirmado:{...dadosCalculo,calculoId},
        snapshotDados:{rbt12:round2(rbt.rbt12),rbt12Extrato:rbt.origem === 'EXTRATO_PGDAS' ? round2(rbt.rbt12) : null,atividadesEscolhidas:atividades,
          folhaMensal12,receitaInterna:round2(atividades.reduce((a,b)=>a+Number(b.valorInterno||0),0)),
          receitaExterna:round2(atividades.reduce((a,b)=>a+Number(b.valorExterno||0),0)),receitaPorTipo}}});
  }
  const executarAutomatico = () => executarComAjusteDePeriodos(executar, preparo.parametrosPreparados, {
    maxTentativas: 1,
    onPeriodoRemovido: async recusa => {
      // Só depois de uma recusa explícita. Reutiliza o registrador existente;
      // seus params relidos jamais retornam ao transporte desta tentativa.
      const registro = await prepararRetomada(preparo.parametrosOriginais, { portalClientId, competencia });
      await registro.onPeriodoRemovido(recusa);
    },
  });
  const { resultado, receitasAceitas, folhasAceitas, periodosRemovidos } = await (preparo
    ? executarAutomatico()
    : executarComRetomada(executar, params, { portalClientId, competencia, ajustarPeriodos: executarComAjusteDePeriodos, tentativaUnica: Boolean(manualOperation) })
  ).catch(err => { throw traduzirRecusaDeclaracaoZerada(err, declaracaoZerada); });

  // HTTP 200 não comprova um cálculo utilizável. Zero explícito é válido.
  if (typeof resultado?.dasValor !== "number" || !Number.isFinite(resultado.dasValor) || resultado.dasValor < 0) {
    throw new FechamentoError("SIMULACAO_RESPOSTA_INVALIDA", "O provedor retornou uma resposta sem valor de DAS válido. O cálculo anterior foi preservado. Confira o registro da tentativa antes de continuar; não repita a simulação automaticamente.");
  }
  lease.assertActive();
  if (hashCalculo(contextoOrigem) !== hashCalculo(await contextoOrigemCalculo({ portalClientId, competencia }))) throw erroCalculoObsoleto();

  const faturamentoInterno = round2(atividades.reduce((s, a) => s + Number(a.valorInterno || 0), 0));
  const faturamentoExterno = round2(atividades.reduce((s, a) => s + Number(a.valorExterno || 0), 0));

  // ⚠ A guarda anti-zero da Q55 (`APURACAO_ZERADA_COM_FATURAMENTO`) MORAVA AQUI e subiu para o
  // gate do topo. Não foi removida — `atividades` não é reatribuída entre um ponto e outro, então
  // com a decisão pela soma esta posição passou a ser inalcançável: soma 0 já tinha lançado lá em
  // cima, e soma > 0 nunca satisfaz a condição. Deixá-la aqui seria manter um cinto que não
  // aperta, com o comentário afirmando que aperta.

  // ─── A SEGREGAÇÃO POR TIPO DO MÊS, DE VERDADE ────────────────────────────────────────────────
  //
  // ⚠ Aqui se gravava `receitaPorTipo: {}` — e o comentário que acompanhava (`mantém compat com
  // schema (NOT NULL? — confere)`) diz o que era: um preenchimento para satisfazer o NOT NULL no
  // `create`, aplicado também no `update`. O efeito colateral era destrutivo: toda competência que
  // passasse pelo [Calcular] tinha a segregação por tipo do mês APAGADA do snapshot, inclusive a
  // que o motor havia acabado de calcular.
  //
  // O caminho da simulação TEM esse dado — é a mesma função que o `getDadosFechamento` já usa para
  // montar o modal e que a `detectarDisparidades` já consome. Não é conta nova nem segunda
  // definição de faturamento: é a mesma população (`EMIT` autorizada da competência), rateada item
  // a item pelo `tipoReceita`. Custa uma leitura local; nenhuma chamada externa.
  if (preparo && (await prepararSimplesConsistente({ portalClientId, competencia, autorId })).hash !== preparo.hash) throw erroCalculoObsoleto();
  const receitaPorTipoDoMes = preparo ? preparo.dados.receitaPorTipo : (await receitaPorTipoMercado({ portalClientId, competencia })).receitaPorTipo;

  await manualOperation?.verify?.();
  // Persiste snapshot (configurando→calculada)
  const vinculo = criarVinculoCalculo({ portalClientId, competencia,
    formulario: insumosFormulario({ atividades, folhaMensal12, regimeApuracao, grupoEstabelecimentos, totaisEstabelecimentos, totaisConsolidados }),
    receitasBrutasAnteriores: receitasAceitas, folhasSalario: folhasAceitas, contribuinteCnpj, contratanteCnpj, contextoOrigem,
    ...(preparo ? { preparacaoAutomatica: { versao: 1, attemptId: preparo.attemptId, revision: preparo.revision, hash: preparo.hash, prova: preparo.prova } } : {}) });
  const reaberturaReferencia = anterior?.estado === 'aberta' && String(anterior.idempotencyKey).startsWith('reaberta:')
    ? anterior.idempotencyKey : anterior?.simulacaoSerpro?._portalCalculo?.reaberturaReferencia;
  if (reaberturaReferencia) {
    vinculo.reaberturaReferencia = reaberturaReferencia;
    const { calculoId: anteriorId, ...dadosVinculo } = vinculo;
    vinculo.calculoId = `${anteriorId.slice(0, anteriorId.lastIndexOf(':'))}:${hashCalculo(dadosVinculo)}`;
  }
  const idempotencyKey = vinculo.calculoId;
  const data = {
    rbt12: round2(rbt.rbt12),
    rbt12Extrato: rbt.origem === 'EXTRATO_PGDAS' ? round2(resultado.rbt12 ?? rbt.rbt12) : null,
    atividadesEscolhidas: atividades,
    folhaMensal12: folhaMensal12 || null,
    receitaInterna: faturamentoInterno,
    receitaExterna: faturamentoExterno,
    simulacaoSerpro: { raw: resultado.raw ?? resultado, _portalCalculo: vinculo, _rbt12Base: rbt },
    // ⚠ A SIMULAÇÃO OFICIAL DA RFB VAI NA COLUNA DA RFB, NUNCA EM `dasCalculadoLocal`.
    //
    // Este número é o que a Receita respondeu ao `TRANSDECLARACAO11` com
    // `indicadorTransmissao:false`. Ele foi gravado por muito tempo em `dasCalculadoLocal` — a
    // coluna do NOSSO motor —, e como o motor também escreve lá, a coluna passou a guardar ora um
    // número, ora o outro, sem nada na linha que dissesse qual. A tela teve de inventar um estado
    // ("DAS gravado — procedência ambígua") para não mentir sobre um dado fiscal.
    //
    // ⚠ E NÃO É `dasRetornadoSerpro`: simular não é transmitir. Ver o comentário da coluna nova.
    dasSimuladoSerpro: resultado.dasValor != null ? round2(resultado.dasValor) : null,
    receitaPorTipo: receitaPorTipoDoMes,
    // ⚠ `dasCalculadoLocal`, `dasCalculadoLocalProcedencia`, `receitaPorAnexo`,
    // `aliquotaEfetivaPorAnexo` e `vigenciaAliquota` NÃO APARECEM AQUI, e a ausência é a decisão.
    //
    // São o grupo de colunas do motor local: o DAS dele e a decomposição que o explica. Este
    // caminho não calcula nenhum deles — quem decide anexo, faixa e repartição a partir das
    // `atividadesEscolhidas` é a RFB. Sobrescrevê-los deixaria o número do motor sem a conta que o
    // sustenta; e gravar `{}` afirmaria "calculei e não achou anexo nenhum", que é outra coisa.
    // No `create` (não havia snapshot) `receitaPorAnexo` nasce NULO = "o motor nunca rodou aqui".
    estado: "calculada",
    idempotencyKey,
    erroMensagem: null,
  };
  const coordenarCommit = automatico ? transacaoCoordenadaCommitAutomatico : transacaoCoordenadaFs12;
  if (provaSn) data.simulacaoSerpro._snSemMovimento = semMovimento === true;
  const snapshot = await coordenarCommit(prisma, { portalClientId, competencia, autorId }, async tx => {
  if (automatico) await conferirTentativaAutomaticaDespacho(tx, { portalClientId, requireAttempt: true });
  await exigirOpcaoDaCompetencia({ portalClientId, competencia }, tx, regimeApuracao);
  if (hashCalculo(contextoOrigem) !== hashCalculo(await contextoOrigemCalculo({ portalClientId, competencia }, tx))) throw erroCalculoObsoleto();
  lease.assertActive();
  let gravacao;
  if (anterior) {
    const gravado = await tx.apuracaoSnapshot.updateMany({ where: { id: anterior.id, idempotencyKey: anterior.idempotencyKey, estado: anterior.estado }, data });
    if (gravado.count !== 1) throw erroCalculoObsoleto();
    gravacao = { ...anterior, ...data };
  } else {
    try { gravacao = await tx.apuracaoSnapshot.create({ data: { ...data, portalClientId, competencia } }); }
    catch (err) { if (err?.code === 'P2002') throw erroCalculoObsoleto(); throw err; }
  }
  lease.assertActive();
  await gravarCalculoSn(tx, { ...entradaSn, calculoId: idempotencyKey }, provaSn, gravacao);
  return gravacao;
  });
  // Guarda o que a RFB aceitou — as DUAS listas. `gravarDaSimulacao` só cobria as receitas, e é a
  // FOLHA que precisa ser podada nas empresas de Fator-R (exatamente as que mais gastavam).
  //
  // ⚠ Sem tocar em `rbt12` nem em `origem`: a RFB não devolve RBT12, então o número continua sendo
  // nosso. Gravá-lo como "veio da simulação" promoveria a confiabilidade de um dado que nós
  // calculamos — o tipo de mentira de procedência que este projeto não aceita.
  await gravarPeriodosAceitos({
    portalClientId, competencia,
    receitas: receitasAceitas,
    folhas: folhasAceitas,
  }).catch(() => null);

  // Memória da última config (anexo/atividades/folha/regime) já no Calcular — antes só o Salvar
  // gravava, e quando o cálculo falhava a escolha se perdia. Best-effort.
  if (!automatico) await salvarConfigMemory({
    portalClientId,
    atividadesEscolhidas: atividades,
    folhaMensal12: folhaMensal12 || null,
    regimeApuracao: regimeApuracao || null,
  }).catch(() => null);

  return { ok: true, calculoId: idempotencyKey, dasValor: resultado.dasValor, rbt12: data.rbt12, rbt12Base: rbt, mensagens: resultado.mensagens, periodosRemovidos, snapshot };
}

/**
 * [Salvar] — congela a config (estado "fechada") + grava memória pra próxima.
 */
export async function salvarFechamento(params) { return comFontesDaRevisaoFs12({ ...params, autorId: params.userId }, {}, () => comDocumentosRbt12(() => salvarFechamentoComDocumentos(params))); }
async function salvarFechamentoComDocumentos(params) {
  await exigirGrupoEstabelecimentos({...params,autorId:params.userId});
  await getRbt12({ portalClientId: params.portalClientId, competencia: params.competencia, persistir: false });
  return comReservaOpcao(params, async lease => {
    lease.assertActive();
    await exigirOpcaoDaCompetencia({ portalClientId: params.portalClientId, competencia: params.competencia }, prisma, params.regimeApuracao);
    return salvarFechamentoReservado(params, lease);
  });
}
async function salvarFechamentoReservado({ portalClientId, competencia, atividades, folhaMensal12, regimeApuracao, userId, calculoId, grupoEstabelecimentos, totaisEstabelecimentos, totaisConsolidados }, lease) {
  if (competencia >= '2026-11') {
    if (!['2026-11','2026-12'].includes(competencia)) exigirDespachoPgdasFs12Permitido({competencia});
    return transacaoCoordenadaFs12(prisma,{portalClientId,competencia,autorId:userId},async tx=>{
      await exigirOpcaoDaCompetencia({portalClientId,competencia},tx,regimeApuracao);
      const existing=await tx.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}});
      exigirEstadoLivre(existing);
      if(!existing || !['calculada','fechada'].includes(existing.estado)) throw erroCalculoObsoleto();
      // The browser cannot replace the confirmed declaratory series on save.
      const vinculo=validarCalculoConfirmado(existing,{portalClientId,competencia,calculoId,
        formulario:insumosFormulario({atividades,folhaMensal12:existing.folhaMensal12,regimeApuracao,grupoEstabelecimentos,totaisEstabelecimentos,totaisConsolidados})});
      await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId:userId,grupoEstabelecimentos:vinculo.formulario.grupoEstabelecimentos},tx);
      await validarUsoFs12DoCalculo({portalClientId,competencia,calculoId,autorId:userId},{db:prisma,tx});
      if(hashCalculo(await contextoOrigemCalculo({portalClientId,competencia},tx))!==hashCalculo(vinculo.contextoOrigem)) throw erroCalculoObsoleto();
      if(existing.conferenciaStatus==='divergente') throw new FechamentoError('DIVERGENCIA_CONFERENCIA','Resolva a divergência da conferência antes de fechar.');
      lease.assertActive();
      await fecharCalculoSn(tx,{portalClientId,competencia,autorId:userId},existing);
      const snapshot=await tx.apuracaoSnapshot.update({where:{id:existing.id},data:{estado:'fechada',fechadaEm:new Date(),fechadaPor:userId}});
      return {ok:true,snapshot};
    });
  }
  return transacaoCoordenadaFs12(prisma, { portalClientId, competencia, autorId: userId }, async tx => {
  await exigirOpcaoDaCompetencia({ portalClientId, competencia }, tx, regimeApuracao);
  const existing = await tx.apuracaoSnapshot.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
  });
  if (!existing) throw new FechamentoError("NAO_CALCULADA", "Calcule a apuração antes de salvar.");

  exigirEstadoLivre(existing);
  await conferirProvaAutomatica(existing, { portalClientId, competencia, autorId: userId }, { db: tx, transacaoExistente: true });
  const vinculo = validarCalculoConfirmado(existing, { portalClientId, competencia, calculoId, formulario: insumosFormulario({ atividades, folhaMensal12, regimeApuracao, grupoEstabelecimentos, totaisEstabelecimentos, totaisConsolidados }) });
  await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId:userId,grupoEstabelecimentos:vinculo.formulario.grupoEstabelecimentos},tx);
  if (!vinculo.contextoOrigem || hashCalculo(vinculo.contextoOrigem) !== hashCalculo(await contextoOrigemCalculo({ portalClientId, competencia }, tx))) throw erroCalculoObsoleto();
  if (!['calculada', 'fechada'].includes(existing.estado)) throw erroCalculoObsoleto();
  if (competencia >= '2027-01') exigirDespachoPgdasFs12Permitido({ competencia });
  if (competencia >= '2026-11') {
    await validarUsoFs12DoCalculo({ portalClientId, competencia, calculoId, autorId: userId });
    // Nenhuma simulação compatível nova foi habilitada no B3.2. Mesmo uma prova
    // local válida não pode promover o cálculo a fechado antes do B3.3.
    exigirDespachoPgdasFs12Permitido({ competencia });
  }
  // Camada 2 (Robustez): se a conferência com o ADN achou nota que falta no nosso lado, TRAVA o
  // fechamento (é o "28 vs 27"). Só trava em divergência confirmada — "nao_conferivel" (município
  // fora do ADN / sem cert próprio) e "ok" liberam. Resolver: capturar/importar a(s) nota(s) faltante(s)
  // e reconferir. Ver ConferenciaAdnService / docs/robustez-nfse-adn.md.
  if (existing.conferenciaStatus === "divergente") {
    const r = existing.conferenciaResultado || {};
    const n = Array.isArray(r.faltantes) ? r.faltantes.length : 0;
    throw new FechamentoError(
      "DIVERGENCIA_CONFERENCIA",
      `Conferência com o ADN achou ${n} nota(s) que faltam no nosso lado (ADN ${r.adnTotal ?? "?"} × nós ${r.nossoTotal ?? "?"}). Capture/importe as notas faltantes e reconfira antes de fechar.`,
    );
  }

  lease.assertActive();
  await fecharCalculoSn(tx,{portalClientId,competencia,autorId:userId},existing);
  const fechamento = await tx.apuracaoSnapshot.updateMany({
    where: { id: existing.id, idempotencyKey: calculoId, estado: existing.estado },
    data: {
      estado: "fechada",
      fechadaEm: new Date(),
      fechadaPor: userId || null,
    },
  });

  if (fechamento.count !== 1) throw erroCalculoObsoleto();
  const snapshot = { ...existing, estado: 'fechada' };
  // A memória usada como prova automática não é regravada pelo próprio aceite.
  if (vinculo.origemCalculo !== 'AUTOMATICO_SIMPLES') await salvarConfigMemory({
    portalClientId,
    atividadesEscolhidas: atividades ?? existing.atividadesEscolhidas,
    folhaMensal12: folhaMensal12 ?? existing.folhaMensal12,
    regimeApuracao,
    userId,
    db: tx,
  });

  lease.assertActive();
  return { ok: true, snapshot };
  });
}

/**
 * [Apurar/Transmitir] individual — consulta-antes-de-transmitir + TRANSDECLARACAO11.
 */
/**
 * C12 — pós-transmissão: reconsulta o extrato e traz a guia DAS, para o contador NÃO precisar
 * rodar uma busca depois. Antes isso só acontecia na retificação; agora vale para toda
 * transmissão (inclusive quando o PA já estava declarado).
 *
 * Best-effort por definição: a declaração já foi transmitida quando chegamos aqui, então
 * falha de rede/SERPRO NÃO pode desfazer nada — volta como `skipped` no payload.
 *
 * @param {boolean} liberarReenvio  só na RETIFICAÇÃO: zera os flags de e-mail da guia DAS para
 *   ela poder ser reenviada ao cliente (numa transmissão normal a guia já nasce PENDING).
 */
async function sincronizarExtratoEGuia({ portalClientId, competencia, liberarReenvio = false, indiceExistente = null, atualizar = false, somenteDocumentosFaltantes = false }) {
  if (somenteDocumentosFaltantes) {
    try {
      const { completarDocumentosOperacao } = await import('../../../operacoes/OperationsDocuments.js');
      return await completarDocumentosOperacao(prisma, { portalClientId, competencia, indiceExistente });
    } catch {
      // Falha documental posterior não desfaz nem reclassifica uma transmissão
      // que já teve resposta comprovada e persistência concluída.
      return { extrato: { ok: false, skipped: true, reason: 'Extrato pendente de consulta.' },
        guia: { ok: false, skipped: true, reason: 'DAS pendente de consulta.' } };
    }
  }
  if (atualizar && !contextoSerproAtual().reconsultarAposTransmissao) return comContextoSerpro({ ...contextoSerproAtual(), atualizar: true, reconsultarAposTransmissao: true }, () => sincronizarExtratoEGuia({ portalClientId, competencia, liberarReenvio, indiceExistente, atualizar }));
  const out = { extrato: null, guia: null };
  let guiaSincronizada = null;
  let erroSincronizacaoGuia = null;

  // (a) extrato: reescreve a circular (receitas/DAS) e re-roda os lançamentos RECEITA_*/DAS.
  try {
    const { syncPgdasByCompetencia } = await import("../../../fiscal/serpro/SerproPgdasDeclaracaoService.js");
    const r = await syncPgdasByCompetencia({ portalClientId, competencia, indiceExistente, atualizar });
    guiaSincronizada = r?.guide;
    erroSincronizacaoGuia = r?.guideFetchError;
    if (erroSincronizacaoGuia?.code === 'forbidden' && !erroSincronizacaoGuia.anterior) {
      return { extrato: { skipped: true }, guia: { skipped: true, code: 'forbidden' } };
    }
    const disponibilidade = await consultarDisponibilidadePgdas(r?.circular, r?.guide, r?.company, competencia);
    out.extrato = {
      ok: disponibilidade.extrato,
      skipped: !disponibilidade.extrato,
      receitaStatus: r?.circular?.receitaStatus ?? null,
      receitaBruta: r?.circular?.receitaBruta ?? null,
      dasTotal: r?.circular?.dasTotal ?? null,
    };
  } catch (err) {
    if (err?.code === 'forbidden') return { extrato: { skipped: true }, guia: { skipped: true, code: 'forbidden' } };
    out.extrato = { skipped: true, reason: err?.message || "erro" };
    // sync pode falhar depois da captura/contabilização. Sem retorno conclusivo,
    // não sabemos se o efeito externo já ocorreu: impedir fallback duplicado.
    erroSincronizacaoGuia = { code: err?.code || "PGDAS_SINCRONIZACAO_INCONCLUSIVA", message: err?.message || "Sincronização documental pendente de recuperação." };
  }

  // (b) guia DAS: emite/atualiza o PDF e devolve os dados pra tela mostrar na hora.
  try {
    // Uma tentativa já realizada pode ter persistido/contabilizado o DAS antes
    // de falhar na custódia. Preservar a pendência sem repetir efeito externo.
    if (erroSincronizacaoGuia) throw Object.assign(new Error(erroSincronizacaoGuia.message), { code: erroSincronizacaoGuia.code });
    // Falha de captura não libera uma guia anterior como resultado desta consulta.
    if (!guiaSincronizada?.id) throw new Error("DAS pendente de recuperação documental da declaração.");

    const dasGuide = await prisma.$transaction(async tx => {
      // Serialize reopening with declaration changes as well as guide replacement.
      await tx.$queryRaw`SELECT id FROM company_monthly_circulars
        WHERE "portalClientId" = ${portalClientId} AND competencia = ${competencia} FOR UPDATE`;
      exigirCustodiaDas(guiaSincronizada);
      const atual = await tx.guide.findFirst({
        where: { id: guiaSincronizada.id, portalClientId, competencia, tipo: 'SIMPLES', source: 'SERPRO', parcelamentoId: null,
          status: 'PROCESSED', pdfBytes: { not: null }, NOT: { pdfBytes: Buffer.alloc(0) } },
        orderBy: { updatedAt: "desc" },
      });
      if (!atual) return null;
      if (atual.hash !== guiaSincronizada.hash
        || new Date(atual.updatedAt).getTime() !== new Date(guiaSincronizada.updatedAt).getTime()
        || !Buffer.from(atual.pdfBytes).equals(Buffer.from(guiaSincronizada.pdfBytes)))
        throw Object.assign(new Error('O DAS mudou desde a sincronização.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
      await exigirCustodiaDasVigente(guiaSincronizada,tx);
      if (liberarReenvio) {
        const released = await tx.guide.updateMany({
          where: { id: atual.id,hash:atual.hash,updatedAt:atual.updatedAt,pdfBytes:atual.pdfBytes },
          data: { emailStatus: "PENDING", emailAttempts: 0, emailLastError: null, emailSentAt: null, emailNextRetryAt: null },
        });
        if(released.count!==1)throw Object.assign(new Error('O DAS mudou antes da liberação.'),{code:'SN_DAS_CUSTODIA_PENDENTE'});
      }
      return atual;
    }, { isolationLevel: 'Serializable' });
    if (!dasGuide) {
      out.guia = { skipped: true, reason: "das_guide_nao_encontrada" };
    } else {
      out.guia = {
        guideId: dasGuide.id,
        status: dasGuide.status,
        valor: dasGuide.valor != null ? Number(dasGuide.valor) : null,
        vencimento: dasGuide.vencimento || null,
        liberadaReenvio: Boolean(liberarReenvio && dasGuide.status === "PROCESSED"),
      };
    }
  } catch (err) {
    if (err?.code === 'forbidden' && !erroSincronizacaoGuia?.anterior) {
      return { extrato: { skipped: true }, guia: { skipped: true, code: 'forbidden' } };
    }
    out.guia = { skipped: true, reason: err?.message || "erro" };
  }

  return out;
}

export async function transmitirFechamento(params) {
  const autorId = params.userId || params.autorId;
  if (params.competencia >= '2027-01') exigirDespachoPgdasFs12Permitido({ competencia: params.competencia });
  if (params.competencia >= '2026-11' && params.chaveIdempotencia) {
    const replay = await recuperarPedidoFiscalFs12({ ...params, autorId,
      intencao: params.retificar ? 'RETIFICAR' : 'TRANSMITIR' });
    // Não condicionar a recuperação autorizada à composição/snapshot atual.
    if (replay) return replay;
  }
  return comFontesDaRevisaoFs12({ ...params, autorId }, {}, () => comDocumentosRbt12(() => transmitirFechamentoComDocumentos(params)));
}
async function transmitirFechamentoComDocumentos(params) {
  return comReservaOpcao(params, async lease => transmitirFechamentoReservado({ ...params, antesDeTransmitir: async () => {
    lease.assertActive();
    await exigirOpcaoDaCompetencia({ portalClientId: params.portalClientId, competencia: params.competencia });
    await params.antesDeTransmitir?.();
  } }));
}
// A intenção vem do cálculo salvo e a referência vem da reabertura auditada.
// Não consultar o provedor aqui: somente conferir evidências já obtidas.
export async function conferirReferenciaRetificacao({ portalClientId, competencia, snapshot, vinculo, retificar, indice }, db = prisma) {
  if (Boolean(vinculo.reaberturaReferencia) !== Boolean(retificar)) throw new FechamentoError('FS12_INTENCAO_DIVERGENTE', 'Confira a intenção de transmissão ou retificação.');
  if (!retificar) return;
  const registros = await db.appSetting.findMany({ where: { key: { startsWith: 'apuracao_reabertura:' }, value: { path: ['novaRevisao'], equals: vinculo.reaberturaReferencia } } });
  const prova = registros.map(r => r.value).find(v => v?.evento === 'APURACAO_REABERTA' && v.portalClientId === portalClientId && v.competencia === competencia && v.snapshotId === snapshot.id && v.novaRevisao === vinculo.reaberturaReferencia);
  const referencia = prova?.numeroDeclaracaoAnterior;
  if (!referencia || prova.estadoAnterior !== 'transmitida' || prova.snapshotAnterior?.numeroDeclaracao !== referencia || String(snapshot.numeroDeclaracao) !== String(referencia)) throw new FechamentoError('PGDAS_REFERENCIA_RETIFICACAO_INVALIDA', 'A declaração reaberta não foi comprovada. Confira o histórico antes de retificar.');
  const circular = await db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
  const consultas = await db.appSetting.findMany({ where: { key: { startsWith: `pgdas_indice_documental:${encodeURIComponent(portalClientId)}:${competencia}:` } }, orderBy: [{ createdAt: 'desc' }, { key: 'desc' }] });
  const consulta = consultas.map(r => r.value).find(v => v?.versao === 1 && v.portalClientId === portalClientId && v.competencia === competencia && v.cnpj === onlyDigits(vinculo.contribuinteCnpj) && v.servico === 'CONSDECLARACAO13' && v.atorId && v.numeroDeclaracao);
  // Uma consulta de A não invalida B comprovadamente transmitida depois dela.
  // A prova vem do snapshot imutável da reabertura, nunca do cálculo novo,
  // da numeração das declarações, de updatedAt ou do instante de reabertura.
  const anterior = prova.snapshotAnterior;
  const calculoAnterior = anterior?.simulacaoSerpro?._portalCalculo;
  const transmissaoAnterior = anterior?.simulacaoSerpro?._portalTransmissao;
  const evidencia = transmissaoAnterior?.evidencia;
  const instante = valor => typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(valor) ? Date.parse(valor) : NaN;
  const consultaEm = instante(consulta?.consultadoEm);
  const transmitidaEm = instante(anterior?.transmitidoEm);
  const consultaSuperada = Boolean(consulta && prova.userId
    && anterior.id === snapshot.id && anterior.portalClientId === portalClientId && anterior.competencia === competencia
    && anterior.estado === 'transmitida' && anterior.idempotencyKey && anterior.idempotencyKey === prova.revisaoAnterior
    && calculoAnterior?.calculoId === anterior.idempotencyKey && calculoAnterior.portalClientId === portalClientId
    && calculoAnterior.competencia === competencia && onlyDigits(vinculo.contribuinteCnpj).length === 14
    && onlyDigits(calculoAnterior.contribuinteCnpj) === onlyDigits(vinculo.contribuinteCnpj)
    && transmissaoAnterior?.resultado === 'TRANSMITIDA' && evidencia?.origem === 'ALTAN'
    && evidencia.competencia === competencia && onlyDigits(evidencia.contribuinteCnpj) === onlyDigits(vinculo.contribuinteCnpj)
    && String(evidencia.numeroDeclaracao) === String(referencia)
    && Number.isFinite(consultaEm) && Number.isFinite(transmitidaEm) && transmitidaEm > consultaEm);
  const oficial = indice === undefined ? null : identificarDeclaracaoNoIndice(indice, { competencia, contribuinteCnpj: vinculo.contribuinteCnpj });
  if ((indice !== undefined && !oficial) || [circular?.pgdasNumeroDeclaracao, consultaSuperada ? null : consulta?.numeroDeclaracao, oficial?.numeroDeclaracao].some(n => n && String(n) !== String(referencia))) throw new FechamentoError('PGDAS_VERSAO_DIVERGENTE', 'A declaração conhecida difere da declaração reaberta. Concilie os documentos antes de retificar; nenhum novo envio foi iniciado.');
}

async function transmitirFechamentoReservado({ portalClientId, competencia, userId, retificar = false, calculoId, antesDeTransmitir, somenteDocumentosFaltantes = false, chaveIdempotencia, transmissaoInterativa = false }) {
  if (competencia >= '2027-01') exigirDespachoPgdasFs12Permitido({competencia});
  if (competencia >= '2026-11') {
    await autorizarLeituraGrupo({portalClientId,competencia,autorId:userId}, prisma, undefined, erroCalculoObsoleto);
    const anterior=await prisma.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}});
    const formularioGrupo=anterior?.simulacaoSerpro?._portalCalculo?.formulario;
    await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId:userId,grupoEstabelecimentos:formularioGrupo?.grupoEstabelecimentos});
    const pedidoHash=hashCalculo({intencao:retificar?'RETIFICAR':'TRANSMITIR',calculoId,...(formularioGrupo?.grupoEstabelecimentos?{grupoEstabelecimentos:formularioGrupo.grupoEstabelecimentos,totaisEstabelecimentos:formularioGrupo.totaisEstabelecimentos,totaisConsolidados:formularioGrupo.totaisConsolidados}:{})});
    await antesDeTransmitir?.();
    const snapshot=await prisma.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId,competencia}}});
    exigirEstadoLivre(snapshot);

    const vinculo=validarCalculoConfirmado(snapshot,{portalClientId,competencia,calculoId});
    await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId:userId,grupoEstabelecimentos:vinculo.formulario.grupoEstabelecimentos});
    if (snapshot?.estado!=='fechada') throw new FechamentoError('ESTADO_INVALIDO','Confirme a apuração antes de transmitir.');
    const {vinculo:fs12Vinculo}=await validarUsoFs12DoCalculo({portalClientId,competencia,calculoId,autorId:userId});
    exigirRuntimeFs12();
    const contextoOrigem=await contextoOrigemCalculo({portalClientId,competencia});
    if(hashCalculo(contextoOrigem)!==hashCalculo(vinculo.contextoOrigem)) throw erroCalculoObsoleto();
    const params={...vinculo.formulario,contratanteCnpj:vinculo.contratanteCnpj,contribuinteCnpj:vinculo.contribuinteCnpj,
      competencia,receitasBrutasAnteriores:vinculo.receitasBrutasAnteriores,folhasSalario:vinculo.folhasSalario,
      permitirSemMovimento:somaAtividades(vinculo.formulario.atividades)===0,tipoDeclaracao:retificar?2:1};
    const aptidao=await avaliarAptidaoFiscalOperacoes({portalClientId,competencia,autorId:userId,calculoId});
    if(!aptidao.capacidades.transmitir) throw new FechamentoError('FS12_TRANSMISSAO_IMPEDIDA',aptidao.impedimentos.map(i=>i.mensagem).join(' ')||'A transmissão não está autorizada.');
    await conferirReferenciaRetificacao({portalClientId,competencia,snapshot,vinculo,retificar});
    const sim=new PgdasSimulacaoService();
    const resultado=await executarFiscalFs12({portalClientId,competencia,autorId:userId,intencao:retificar?'RETIFICAR':'TRANSMITIR',
      fs12RevisaoEsperada:fs12Vinculo.revisaoFs12,fs12ContextoRevisao:fs12Vinculo.contextoHash,chaveIdempotencia,
      despachar:async p=>{await antesDeTransmitir?.();await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId:userId,grupoEstabelecimentos:vinculo.formulario.grupoEstabelecimentos});await conferirReferenciaRetificacao({portalClientId,competencia,snapshot,vinculo,retificar});return despacharSn({portalClientId,competencia,autorId:userId,calculoId,retificar},p,q=>sim.transmitir(q));},
      provaPreparacao:{versao:1,pedidoHash,snModo:modoPersistenciaSn(),snapshotAnterior:{id:snapshot.id,estado:snapshot.estado,idempotencyKey:snapshot.idempotencyKey},
        contextoOrigem,formulario:vinculo.formulario,fs12:vinculo.fs12,parametros:params,calculoId,calculoConfirmado:vinculo}});
    // A custódia também devolve resultados recuperáveis ainda inconclusivos.
    // Não iniciar sincronização documental nem anunciar conclusão nesse caso.
    if (transmissaoAguardandoConfirmacao(resultado)) return { ...resultado,
      mensagem: 'Transmissão aguardando confirmação. Confira a situação da transmissão.' };
    if (resultado?.ok !== true) return resultado;
    // Fiscal commit already succeeded. Document failure cannot turn it uncertain.
    let posTransmissao;
    try {posTransmissao=await sincronizarExtratoEGuia({portalClientId,competencia,liberarReenvio:retificar,atualizar:true,somenteDocumentosFaltantes});}
    catch(error){posTransmissao={ok:false,pendente:true,motivo:error.code||'DOCUMENTOS_PENDENTES'};}
    return {...resultado,posTransmissao};
  }
  await autorizarLeituraGrupo({portalClientId,competencia,autorId:userId}, prisma, undefined, erroCalculoObsoleto);
  await antesDeTransmitir?.();
  const snapshot = await prisma.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
  exigirEstadoLivre(snapshot);
  const vinculo = validarCalculoConfirmado(snapshot, { portalClientId, competencia, calculoId });
  if (!vinculo.contextoOrigem || hashCalculo(vinculo.contextoOrigem) !== hashCalculo(await contextoOrigemCalculo({ portalClientId, competencia }))) throw erroCalculoObsoleto();
  if (!['calculada', 'fechada'].includes(snapshot.estado)) throw erroCalculoObsoleto();
  // O HTTP interativo fixa esta opção no servidor; consumidores automáticos
  // conservam sua própria prova/autorização, conferida antes do despacho.
  if (transmissaoInterativa && snapshot.estado !== 'fechada') throw new FechamentoError('ESTADO_INVALIDO', 'Confirme a apuração antes de transmitir.');
  await conferirReferenciaRetificacao({portalClientId,competencia,snapshot,vinculo,retificar});
  const iniciadaEm = new Date().toISOString();
  const reserva = await prisma.apuracaoSnapshot.updateMany({ where: { id: snapshot.id, portalClientId, competencia, idempotencyKey: calculoId, estado: snapshot.estado }, data: { estado: 'transmitindo', simulacaoSerpro: { ...snapshot.simulacaoSerpro, _portalTransmissao: { retificar, iniciadaEm } } } });
  if (reserva.count !== 1) throw erroCalculoObsoleto();
  let envioIniciado = false;
  try {
    return await transmitirSnapshotConfirmado({ portalClientId, competencia, userId, retificar, snapshot, vinculo, antesDeTransmitir, somenteDocumentosFaltantes, iniciarEnvio: () => { envioIniciado = true; } });
  } catch (err) {
    const recusaConhecida = err?.desfecho?.estado === 'ERRO_VALIDACAO' && err.desfecho.recusaComprovada === true;
    const incerto = envioIniciado && !recusaConhecida;
    try { await prisma.apuracaoSnapshot.updateMany({ where: { id: snapshot.id, portalClientId, competencia, idempotencyKey: calculoId, estado: 'transmitindo' }, data: {
      estado: incerto ? 'erro_transmissao' : snapshot.estado, erroMensagem: incerto ? 'Transmissão aguardando confirmação.' : String(err?.message || 'Falha na transmissão'),
      simulacaoSerpro: { ...snapshot.simulacaoSerpro, _portalTransmissao: { retificar, iniciadaEm,
        resultado: incerto ? 'RESULTADO_INCERTO' : recusaConhecida ? 'ERRO_VALIDACAO' : 'ERRO_TECNICO',
        codigo: err?.code || null, mensagens: err?.mensagens || [],
      } },
    } }); } catch (persistenciaError) {
      // A reserva transmitindo já foi persistida: queda no banco nunca a libera.
      throw new FechamentoError('TRANSMISSAO_RESULTADO_INCERTO', 'Transmissão aguardando confirmação. Confira a situação da transmissão.', { cause: err, persistenciaError });
    }
    if (incerto) throw new FechamentoError('TRANSMISSAO_RESULTADO_INCERTO', 'Transmissão aguardando confirmação. Confira a situação da transmissão.', { cause: err });
    throw err;
  }
}

async function transmitirSnapshotConfirmado({ portalClientId, competencia, userId, retificar = false, snapshot, vinculo, iniciarEnvio, antesDeTransmitir, somenteDocumentosFaltantes }) {
  await conferirProvaAutomatica(snapshot, { portalClientId, competencia, autorId: userId });
  // Q55: retificar permite reprocessar uma competência já "transmitida".
  const estadosOk = retificar ? ["fechada", "calculada", "transmitida"] : ["fechada", "calculada"];
  if (!estadosOk.includes(snapshot.estado)) {
    throw new FechamentoError("ESTADO_INVALIDO", `Estado "${snapshot.estado}" não permite ${retificar ? "retificar" : "transmitir"}.`);
  }

  // Q55: GUARDA ANTI-ZERO — nunca transmitir declaração zerada de empresa com faturamento.
  // (Roda ANTES de qualquer chamada ao SERPRO — usa os valores já salvos no snapshot.)
  const somaAtiv = somaAtividades(snapshot.atividadesEscolhidas);
  const fatEmit = await faturamentoEmitDaCompetencia(portalClientId, competencia);
  if (fatEmit > 0 && somaAtiv === 0) {
    throw new FechamentoError(
      "TRANSMISSAO_ZERADA_BLOQUEADA",
      `Transmissão bloqueada: empresa com faturamento R$ ${fatEmit.toFixed(2)} mas a apuração está zerada (atividades R$ 0,00). Recalcule com os valores corretos antes de transmitir.`,
      { faturamento: fatEmit },
    );
  }
  // Declaração SEM MOVIMENTO: atividades = 0 só chega aqui quando faturamento também é 0 (a guarda
  // acima bloqueia fat>0 + soma 0). Nesse caso transmite o PGDAS-D zerado (atividades vazias).
  const semMovimento = somaAtiv === 0;

  const { contratanteCnpj, contribuinteCnpj } = await resolverCnpjs(portalClientId);

  if (vinculo.contribuinteCnpj !== contribuinteCnpj || vinculo.contratanteCnpj !== contratanteCnpj) throw erroCalculoObsoleto();

  // 1. CONSULTA-ANTES-DE-TRANSMITIR: já existe declaração pra esse PA?
  const pgdas = new SerproPgdasdService();
  const indice = await pgdas.consultarDeclaracaoIndice({
    contratanteCnpj, contribuinteCnpj, periodoApuracao: competencia,
  }).catch(err => reconhecerAusenciaDeclaracao(err, competencia));
  if (!indice) throw new FechamentoError('CONSULTA_DECLARACAO_FALHOU', 'Não foi possível conferir se esta competência já foi entregue. Nenhuma transmissão foi iniciada.');
  const jaDeclarado = detectarDeclaracaoExistente(indice, competencia);
  await conferirReferenciaRetificacao({portalClientId,competencia,snapshot,vinculo,retificar,indice});
  // Q55: em RETIFICAÇÃO, NÃO fazemos o short-circuit — o objetivo é justamente retransmitir.
  if (jaDeclarado && !retificar) {
    const updated = await prisma.apuracaoSnapshot.update({
      where: { id: snapshot.id, idempotencyKey: snapshot.idempotencyKey, estado: 'transmitindo' },
      // O índice comprova uma declaração, não o uso deste cálculo.
      data: { estado: snapshot.estado, simulacaoSerpro: snapshot.simulacaoSerpro },
    });
    // C12: mesmo sem retransmitir, traz extrato + guia — é justamente o caso em que o contador
    // mais precisava rodar a busca na mão (a declaração existe, mas a guia podia não estar aqui).
    const posTransmissao = await sincronizarExtratoEGuia({ portalClientId, competencia, indiceExistente: indice, somenteDocumentosFaltantes: true });
    return {
      ok: true, jaDeclarado: true, origem: 'EXTERNA', snapshot: updated, posTransmissao,
      mensagem: "PA já declarado — não retransmitido (evita retificadora acidental).",
    };
  }

  // Consulta/conciliação acima não atribui uma declaração ao cálculo. Um novo
  // despacho continua bloqueado até o contrato SERPRO do B3.3, inclusive retificação.
  exigirDespachoPgdasFs12Permitido({ competencia });
  // 2. Transmite de fato
  await exigirOpcaoDaCompetencia({ portalClientId, competencia }, prisma, vinculo.formulario.regimeApuracao);
  if ((await lerEntregaExternaPgdas({ portalClientId, competencia, strict: true }))?.transmitidaEm && !retificar) {
    throw new FechamentoError('PGDAS_APURACAO_EXTERNA', 'Apuração realizada fora da Altan. Verificação oficial pendente; nenhuma nova declaração será enviada.');
  }
  const sim = new PgdasSimulacaoService();
  let resultado;
  let rejeicaoAnterior;
  try {
    // Auto-ajuste dos períodos anteriores (receita bruta E folha) também aqui: a rejeição "período
    // desnecessário" ocorre ANTES de a declaração ser aceita, então re-tentar com a lista corrigida
    // é seguro. O cache já convergido pelo Calcular torna o retry raro.
    const exec = await executarComAjusteDePeriodos(
      async (p) => {
        await antesDeTransmitir?.();
        await exigirGrupoEstabelecimentos({portalClientId,competencia,autorId:userId,grupoEstabelecimentos:vinculo.formulario.grupoEstabelecimentos});
        await conferirReferenciaRetificacao({portalClientId,competencia,snapshot,vinculo,retificar,indice});
        try { return await despacharSn({portalClientId,competencia,autorId:userId,calculoId:snapshot.idempotencyKey,retificar,rejeicaoAnterior},p,q=>sim.transmitir(q),iniciarEnvio); }
        catch (error) { rejeicaoAnterior = error.snRejeicao; throw error; }
      },
      {
        ...vinculo.formulario, contratanteCnpj, contribuinteCnpj, competencia,
        regimeApuracao: vinculo.formulario.regimeApuracao,
        // Q55: retificadora (2) na retificação explícita; original (1) caso contrário.
        tipoDeclaracao: retificar ? 2 : 1,
        atividades: snapshot.atividadesEscolhidas || [],
        receitasBrutasAnteriores: vinculo.receitasBrutasAnteriores,
        // Mesmo gate do calcular — senão a transmissão sofreria a mesma rejeição da RFB.
        folhasSalario: vinculo.folhasSalario,
        permitirSemMovimento: semMovimento,
      },
    );
    resultado = exec.resultado;
  } catch (err) {
    // Uma recusa por duplicidade exige conciliação; não é recibo da tentativa local.
    if (erroIndicaJaDeclarado(err) && !retificar) {
      // Rejeição por duplicidade não identifica qual declaração foi entregue.
      // Não atribuir o cálculo local nem marcar transmissão sem conciliação.
      throw new FechamentoError('PGDAS_DECLARACAO_EXISTENTE_A_CONFERIR', 'A Receita informou declaração existente. Consulte os documentos antes de continuar.', { cause: err });
    }
    throw err;
  }

  if (resultado?.indicadorTransmissao !== true || !resultado?.numeroDeclaracao || resultado?.desfecho?.confirmada !== true) {
    throw new FechamentoError('PGDAS_TRANSMISSAO_NAO_COMPROVADA', 'Retorno sem declaração transmitida comprovada. Concilie a tentativa antes de repetir.');
  }
  const updated = await prisma.apuracaoSnapshot.update({
    where: { id: snapshot.id, idempotencyKey: snapshot.idempotencyKey, estado: 'transmitindo' },
    data: {
      estado: "transmitida",
      simulacaoSerpro: { ...snapshot.simulacaoSerpro, _portalTransmissao: {
        retificar, evidencia: resultado.desfecho.evidencia, resultado: 'TRANSMITIDA',
      } },
      dasRetornadoSerpro: resultado.dasValor != null ? round2(resultado.dasValor) : null,
      numeroDeclaracao: resultado.numeroDeclaracao || null,
      transmitidoEm: new Date(),
      erroMensagem: null,
    },
  });
  // C12: toda transmissão (não só a retificação) já devolve extrato + guia — o contador não
  // precisa mais rodar uma busca depois. Só a retificação libera a guia pra reenvio.
  const posTransmissao = await sincronizarExtratoEGuia({ portalClientId, competencia, liberarReenvio: retificar, atualizar: true, somenteDocumentosFaltantes });

  return {
    ok: true,
    jaDeclarado: false,
    transmissao: { estado: 'TRANSMITIDA', confirmada: true, origem: 'ALTAN',
      numeroDeclaracao: resultado.numeroDeclaracao, evidencia: resultado.desfecho.evidencia },
    dasValor: resultado.dasValor,
    numeroDeclaracao: resultado.numeroDeclaracao,
    snapshot: updated,
    posTransmissao,
    // Nome antigo mantido enquanto houver quem leia (o bloco nasceu só pra retificação).
    posRetificacao: retificar ? posTransmissao : null,
  };
}

/**
 * Q55 — [Reabrir para retificar] muda uma apuração "transmitida" → "aberta",
 * para o contador corrigir os valores (modal → calcular → fechar) e retransmitir como retificadora.
 * Não toca na RFB; só muda o estado local.
 */
export async function reabrirFechamento({ portalClientId, competencia, userId, motivo, externa = false, numeroDeclaracaoEsperado }, db = prisma) {
  if (externa === true) return registrarIndicacaoRetificacaoExterna({ portalClientId, competencia, userId, motivo, numeroDeclaracaoEsperado }, db);
  const motivoInformado = typeof motivo === 'string' ? motivo.trim() : null;
  if (motivoInformado?.length > 2000) throw new FechamentoError('MOTIVO_INVALIDO', 'Informe um motivo com até 2000 caracteres.');
  return transacaoCoordenadaCommitAutomatico(db, {portalClientId,competencia}, async tx => {
  await exigirSemEnvioDasPendente(tx,{portalClientId,competencia});
  const snapshot = await tx.apuracaoSnapshot.findUnique({
    where: { portalClientId_competencia: { portalClientId, competencia } },
  });
  if (!snapshot) throw new FechamentoError("NAO_CALCULADA", "Apuração não encontrada.");
  exigirEstadoLivre(snapshot);
  if (snapshot.estado !== "transmitida") {
    throw new FechamentoError("ESTADO_INVALIDO", `Só uma apuração 'transmitida' pode ser reaberta para retificar (estado atual: ${snapshot.estado}).`);
  }
  const circular = await tx.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
  const divergencia = compararVersoesPgdas({ portalClientId, competencia, snapshot, circular });
  if (divergencia.divergente) throw new FechamentoError('PGDAS_VERSAO_DIVERGENTE', divergencia.mensagem);
  const novaRevisao = `reaberta:${randomUUID()}`;
  const updated = await tx.apuracaoSnapshot.updateMany({
    where: { id: snapshot.id, idempotencyKey: snapshot.idempotencyKey, estado: "transmitida" },
    data: { estado: "aberta", idempotencyKey: novaRevisao, erroMensagem: null },
  });
  if (updated.count !== 1) throw erroCalculoObsoleto();
  await tx.appSetting.create({ data: {
    key: `apuracao_reabertura:${randomUUID()}`,
    value: {
      evento: 'APURACAO_REABERTA', dominio: 'APURACAO', portalClientId, competencia,
      userId: userId || null, motivo: motivoInformado || null, ocorridoEm: new Date().toISOString(),
      snapshotId: snapshot.id, estadoAnterior: snapshot.estado, estadoAtual: 'aberta',
      snapshotAnterior: JSON.parse(JSON.stringify(snapshot)),
      revisaoAnterior: snapshot.idempotencyKey || null, novaRevisao,
      numeroDeclaracaoAnterior: snapshot.numeroDeclaracao || null,
      transmitidoEmAnterior: snapshot.transmitidoEm ? new Date(snapshot.transmitidoEm).toISOString() : null,
    },
  } });
  return { ok: true, snapshot: { ...snapshot, estado: "aberta", idempotencyKey: novaRevisao } };
  });
}

export async function registrarIndicacaoRetificacaoExterna({ portalClientId, competencia, userId, motivo, numeroDeclaracaoEsperado }, db = prisma) {
  if (!userId || !numeroDeclaracaoEsperado || (typeof motivo === 'string' && motivo.length > 2000)) throw new FechamentoError('RETIFICACAO_EXTERNA_INVALIDA', 'Confira a empresa, competência e declaração anterior.');
  return transacaoCoordenadaFs12(db, { portalClientId, competencia, autorId: userId }, async tx => {
    const circular = await tx.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
    if (!circular || String(circular.pgdasNumeroDeclaracao || '') !== String(numeroDeclaracaoEsperado)) throw erroCalculoObsoleto();
    const snapshot = await tx.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
    const company = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, cnpj: true } });
    const consulta = await lerConsultaIndicePgdas(tx, { portalClientId, competencia }, company, circular, snapshot);
    if (referenciaDeclaratoriaDas({ circular, snapshot, consulta }) !== String(numeroDeclaracaoEsperado)) throw erroCalculoObsoleto();
    const anterior = circular.metadata?.dasRetificacao;
    if (anterior?.estado === 'PENDENTE' && anterior.numeroDeclaracaoAnterior === String(numeroDeclaracaoEsperado)) return { ok: true, retificacaoExterna: anterior };
    const retificacaoExterna = { estado: 'PENDENTE', revisao: `externa:${randomUUID()}`, numeroDeclaracaoAnterior: String(numeroDeclaracaoEsperado),
      autorId: userId, iniciadaEm: new Date().toISOString(), motivo: typeof motivo === 'string' ? motivo.trim() : null };
    const updated = await tx.companyMonthlyCircular.updateMany({ where: { id: circular.id, updatedAt: circular.updatedAt },
      data: { metadata: { ...(circular.metadata || {}), dasRetificacao: retificacaoExterna } } });
    if (updated.count !== 1) throw erroCalculoObsoleto();
    await tx.appSetting.create({ data: { key: `apuracao_indicacao_retificacao:${randomUUID()}`, value: { evento: 'RETIFICACAO_EXTERNA_INDICADA',
      portalClientId, competencia, anterior: anterior || null, ...retificacaoExterna } } });
    return { ok: true, retificacaoExterna };
  });
}

async function cancelarIndicacaoRetificacaoExterna({ portalClientId, competencia, userId, revisaoEsperada, confirmarValidadeAnterior }, db) {
  const negar = () => { throw new FechamentoError('RETIFICACAO_CANCELAMENTO_PENDENTE', 'Confirme a validade da declaração anterior antes de cancelar.'); };
  if (!userId || confirmarValidadeAnterior !== true) negar();
  return transacaoCoordenadaFs12(db, { portalClientId, competencia, autorId: userId }, async tx => {
    const where = { portalClientId_competencia: { portalClientId, competencia } };
    const [circular, snapshot] = await Promise.all([tx.companyMonthlyCircular.findUnique({ where }), tx.apuracaoSnapshot.findUnique({ where })]);
    const anterior = circular?.metadata?.dasRetificacao;
    if (!anterior || anterior.estado !== 'PENDENTE' || anterior.revisao !== revisaoEsperada
      || String(circular.pgdasNumeroDeclaracao || '') !== anterior.numeroDeclaracaoAnterior
      || ['transmitindo', 'erro_transmissao'].includes(snapshot?.estado)) negar();
    if (await tx.fs12Comando.findFirst({ where: { portalClientId, competencia, intencao: 'RETIFICAR', criadoEm: { gte: new Date(anterior.iniciadaEm) } } })) negar();
    const company = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, cnpj: true } });
    const consulta = await lerConsultaIndicePgdas(tx, { portalClientId, competencia }, company, circular, snapshot);
    if (consulta?.numeroDeclaracao && consulta.numeroDeclaracao !== anterior.numeroDeclaracaoAnterior) negar();
    const prova = await conferirDisponibilidadePgdas(circular, company, competencia, undefined, { autorId: userId, db: tx });
    if (!prova.declaracao?.ok || !prova.recibo?.ok) negar();
    const retificacaoExterna = { ...anterior, estado: 'CANCELADA', canceladaEm: new Date().toISOString(), canceladaPor: userId };
    const updated = await tx.companyMonthlyCircular.updateMany({ where: { id: circular.id, updatedAt: circular.updatedAt }, data: { metadata: { ...circular.metadata, dasRetificacao: retificacaoExterna } } });
    if (updated.count !== 1) negar();
    await tx.appSetting.create({ data: { key: `apuracao_cancelamento_retificacao:${randomUUID()}`, value: { evento: 'RETIFICACAO_EXTERNA_CANCELADA', portalClientId, competencia, anterior, ...retificacaoExterna } } });
    return { ok: true, retificacaoExterna };
  });
}

export async function cancelarRetificacaoFechamento({ portalClientId, competencia, userId, revisaoEsperada, confirmarValidadeAnterior }, db = prisma) {
  if (String(revisaoEsperada || '').startsWith('externa:')) return cancelarIndicacaoRetificacaoExterna({ portalClientId, competencia, userId, revisaoEsperada, confirmarValidadeAnterior }, db);
  const negar = () => { throw new FechamentoError('RETIFICACAO_CANCELAMENTO_PENDENTE', 'A declaração anterior precisa continuar válida e sem tentativa fiscal pendente.'); };
  if (!userId || confirmarValidadeAnterior !== true || !revisaoEsperada) negar();
  return transacaoCoordenadaFs12(db, { portalClientId, competencia, autorId: userId }, async tx => {
    const where = { portalClientId_competencia: { portalClientId, competencia } };
    const snapshot = await tx.apuracaoSnapshot.findUnique({ where });
    if (!snapshot || !['aberta', 'calculada', 'fechada'].includes(snapshot.estado) || snapshot.idempotencyKey !== revisaoEsperada) negar();
    const reabertura = snapshot.estado === 'aberta' ? snapshot.idempotencyKey : snapshot.simulacaoSerpro?._portalCalculo?.reaberturaReferencia;
    if (!/^reaberta:/.test(reabertura || '')) negar();
    const registros = await tx.appSetting.findMany({ where: { key: { startsWith: 'apuracao_reabertura:' },
      value: { path: ['novaRevisao'], equals: reabertura } } });
    const registro = registros.map(r => r.value).find(v => v.portalClientId === portalClientId && v.competencia === competencia && v.snapshotId === snapshot.id);
    const anterior = registro?.snapshotAnterior;
    if (!anterior || anterior.estado !== 'transmitida' || !anterior.numeroDeclaracao || !registro.ocorridoEm) negar();
    // Uma reserva fiscal posterior à reabertura não é cancelada pela restauração local.
    const comando = await tx.fs12Comando.findFirst({ where: { portalClientId, competencia, intencao: 'RETIFICAR', criadoEm: { gte: new Date(registro.ocorridoEm) } } });
    if (comando) negar();
    const circular = await tx.companyMonthlyCircular.findUnique({ where });
    if (String(circular?.pgdasNumeroDeclaracao || '') !== String(anterior.numeroDeclaracao)) negar();
    const company = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, cnpj: true } });
    const consulta = await lerConsultaIndicePgdas(tx, { portalClientId, competencia }, company, circular, snapshot);
    if (consulta?.numeroDeclaracao && String(consulta.numeroDeclaracao) !== String(anterior.numeroDeclaracao)) negar();
    const prova = await conferirDisponibilidadePgdas(circular, company, competencia, undefined, { autorId: userId, db: tx });
    if (!prova.declaracao?.ok || !prova.recibo?.ok) negar();
    const { id, createdAt, updatedAt, portalClientId: portalAnterior, competencia: paAnterior, ...restauracao } = anterior;
    if (id !== snapshot.id || portalAnterior !== portalClientId || paAnterior !== competencia) negar();
    for (const campo of ['receitaPorAnexo', 'aliquotaEfetivaPorAnexo', 'atividadesEscolhidas', 'folhaMensal12',
      'simulacaoSerpro', 'tributosPorTributo', 'disparidades', 'conferenciaResultado'])
      if (Object.hasOwn(restauracao, campo) && restauracao[campo] === null) restauracao[campo] = Prisma.DbNull;
    const atualizado = await tx.apuracaoSnapshot.updateMany({ where: { id: snapshot.id, estado: snapshot.estado, idempotencyKey: revisaoEsperada }, data: restauracao });
    if (atualizado.count !== 1) negar();
    await tx.appSetting.create({ data: { key: `apuracao_cancelamento_retificacao:${randomUUID()}`, value: {
      evento: 'RETIFICACAO_CANCELADA', portalClientId, competencia, userId, ocorridoEm: new Date().toISOString(),
      revisaoCancelada: revisaoEsperada, revisaoRestaurada: anterior.idempotencyKey,
      numeroDeclaracao: String(anterior.numeroDeclaracao), snapshotAntes: JSON.parse(JSON.stringify(snapshot)),
    } } });
    return { ok: true, snapshot: anterior };
  });
}

// Reconciliação explícita: ausência temporária no índice NÃO prova que um envio incerto falhou.
export async function conferirTransmissaoFechamento({ portalClientId, competencia, autorId, encerrarSemDespacho = false }) {
  if (competencia >= '2026-11') return recuperarFiscalFs12({portalClientId,competencia,autorId,encerrarSemDespacho:encerrarSemDespacho===true});
  const snapshot = await prisma.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId, competencia } } });
  if (!['erro_transmissao', 'transmitindo'].includes(snapshot?.estado)) throw new FechamentoError('ESTADO_INVALIDO', 'A conferência está disponível para transmissões sem confirmação.');
  if (snapshot.simulacaoSerpro?._portalTransmissao?.retificar || snapshot.numeroDeclaracao) return { ok: true, confirmada: false, mensagem: 'Transmissão aguardando confirmação. O índice não comprova a retificadora. Confira os documentos da retificação; a declaração anterior e o bloqueio de envio permanecem preservados.' };
  const cnpjs = await resolverCnpjs(portalClientId);
  const indice = await new SerproPgdasdService().consultarDeclaracaoIndice({ ...cnpjs, periodoApuracao: competencia }).catch(err => reconhecerAusenciaDeclaracao(err, competencia));
  if (!detectarDeclaracaoExistente(indice, competencia)) return { ok: true, confirmada: false, mensagem: 'A entrega ainda não consta no índice. O envio permanece bloqueado para evitar duplicidade. Confira o recibo no portal oficial antes de qualquer nova transmissão.' };
  // O índice pode representar entrega externa posterior ao timeout. Sem resposta
  // correlacionada à tentativa, conserva a incerteza e o bloqueio local.
  return { ok: true, confirmada: false, declaracaoLocalizada: true,
    mensagem: 'Declaração localizada na Receita, mas o índice não comprova qual cálculo foi utilizado. Recupere os documentos para conferência. A tentativa local permanece incerta, sem novo envio.' };
}

/** Contrato CONSDECLARACAO13: periodo mensal ou periodos anuais, com operacoes.
 * https://apicenter.estaleiro.serpro.gov.br/documentacao/api-integra-contador/pt/solucoes/integra-sn/pgdasd/servicos/consultar_declaracao_por_ano_pa/
 * Resposta desconhecida nunca autoriza transmissão. Exportado para regressões sem rede. */
function reconhecerAusenciaDeclaracao(err, competencia) {
  if (err?.code === 'SERPRO_BUSINESS_ERROR' && [400, 404, 422].includes(err.status) && err.details) {
    try { if (detectarDeclaracaoExistente({ ...err.details, status: err.status }, competencia) === false) return err.details; } catch { /* conserva a recusa original */ }
  }
  throw err;
}

export function detectarDeclaracaoExistente(indice, competencia) {
  const falhar = () => { throw new FechamentoError('CONSULTA_DECLARACAO_FALHOU', 'A consulta de declarações retornou dados incompletos. Nenhuma transmissão foi iniciada; confira a situação antes de tentar novamente.'); };
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(competencia))) return falhar();
  const pa = competencia.replace('-', '');
  let dados = indice?.dados ?? indice?.dadosSaida;
  const vazio = dados == null || (typeof dados === 'string' && !dados.trim());
  const mensagens = Array.isArray(indice?.mensagens) ? indice.mensagens : [];
  const ausencia = mensagens.length > 0 && mensagens.every(m =>
    ['[EntradaIncorreta-PGDASD-MSG_ISN_005]', 'EntradaIncorreta-PGDASD-MSG_ISN_005', '[Aviso-PGDASD-MSG_ISN_027]'].includes(m?.codigo));
  // Código oficial de ausência; texto solto, erro técnico ou payload contraditório não bastam.
  if (ausencia) {
    // MSG_ISN_027: negativa explícita observada em produção com HTTP 200 e dados vazios.
    // Não generalizar avisos nem aceitar texto livre como prova de ausência de entrega.
    const avisoSemDeclaracoes = mensagens.some(m => m.codigo === '[Aviso-PGDASD-MSG_ISN_027]');
    const statusValido = avisoSemDeclaracoes ? indice?.status === 200 : [undefined, 200, 400, 404, 422].includes(indice?.status);
    return vazio && statusValido ? false : falhar();
  }
  if (indice?.status != null && indice.status !== 200) return falhar();
  if (mensagens.some(m => m?.codigo !== 'Sucesso-PGDASD')) return falhar();
  if (typeof dados === 'string') { try { dados = JSON.parse(dados); } catch { return falhar(); } }
  if (dados?.periodo !== undefined || dados?.periodos !== undefined) {
    if (dados.periodo !== undefined && dados.periodos !== undefined) return falhar();
    const ano = dados.anoCalendario ?? dados.anocalendario;
    if (ano != null && String(ano) !== pa.slice(0, 4)) return falhar();
    const periodos = dados.periodo !== undefined ? [dados.periodo] : dados.periodos;
    if (!Array.isArray(periodos) || !periodos.length || periodos.some(p => !/^\d{4}(0[1-9]|1[0-2])$/.test(String(p?.periodoApuracao)) || !Array.isArray(p?.operacoes))) return falhar();
    const correspondentes = periodos.filter(p => String(p.periodoApuracao) === pa);
    if (correspondentes.length !== 1) return falhar();
    const operacoes = correspondentes[0].operacoes;
    if (operacoes.some(o => typeof o?.indiceDeclaracao?.numeroDeclaracao === 'string' && o.indiceDeclaracao.numeroDeclaracao.trim())) return true;
    // Lista sem índice de declaração (inclusive só DAS) não prova ausência de entrega.
    return falhar();
  }
  // Compatibilidade de respostas antigas: um PA explícito divergente sempre invalida o índice.
  if (dados?.periodoApuracao != null && String(dados.periodoApuracao).replace('-', '') !== pa) return falhar();
  if (dados && !Array.isArray(dados) && (dados.idDeclaracao || dados.numeroDeclaracao)) return true;
  const lista = Array.isArray(dados) ? dados : dados?.declaracoes ?? dados?.listaDeclaracoes ?? dados?.declaracaoTransmitida;
  if (Array.isArray(lista) && lista.every(d => d && (d.idDeclaracao || d.numeroDeclaracao) && (d.periodoApuracao == null || String(d.periodoApuracao).replace('-', '') === pa))) return lista.length > 0;
  return falhar();
}

// Q44: a mensagem de negócio do SERPRO que prova que já existe declaração no PA
// ("...1-Original não está de acordo... O correto é 2-Retificadora.").
function erroIndicaJaDeclarado(err) {
  if (!err) return false;
  if (err.code !== "SERPRO_BUSINESS_ERROR") return false;
  const msg = String(err.message || "");
  return /retificadora|n[ãa]o est[áa] de acordo|1[-\s]?original/i.test(msg);
}

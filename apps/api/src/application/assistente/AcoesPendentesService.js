import { chaveCancelamento, conferirCancelamentoAnterior, reservarCancelamento } from './ControleCancelamentoWhatsapp.js';
// AS AÇÕES PENDENTES — a ligação com o banco e a EXECUÇÃO do que o cliente confirmou.
//
// ⚠⚠ A IA NUNCA EXECUTA. Ela chama `criarPendencia` (via ferramenta); quem executa é
// `confirmarEExecutar`, chamado pelo serviço DEPOIS de a regex reconhecer "CONFIRMAR <código>" —
// fora do modelo. A execução chama AS MESMAS funções das rotas do cliente:
//   EMITIR_NFSE     → `NfseService.issue`            (a mesma de `POST /client/.../nfse`)
//   CANCELAR_NFSE   → `NfseService.sendEvent`        (a mesma de `POST /client/.../cancelar`)
//   RECALCULAR_GUIA → `capturePgdasGuideForCompany` / `reemitirDarfLp`, dentro de
//                     `comContextoSerpro({ origem: "whatsapp:recalcular", forcar: false })`
//
// ⚠⚠ A RESERVA É ATÔMICA: `updateMany({ where: { id, status: "pendente", expiraEm: { gt: now } } })`
// lendo o `count`. Dupla confirmação (reentrega do webhook, dois toques) executa UMA vez.
//
// ⚠ Desfecho `TRANSPORTE` (502, desconhecido): a pendência fica `executada` com
// `resultado.indeterminado = true`, o cliente lê que não se sabe se saiu, e o fio vai para a fila
// humana. NUNCA se retenta sozinho — reemitir é E0014 numa nota que talvez exista.

// ⚠⚠ A CONFIRMAÇÃO RECONFERE (03/09/2026, achado do agente "A · guardas"). Entre o pedido e o
// CONFIRMAR passam até 10 minutos, e a rota HTTP reconfere o portão a CADA POST: o escritório pode
// ter revogado `emissaoClienteLiberada`, o papel da pessoa pode ter caído, a guia pode ter sido
// paga. Por isso, antes de executar: EMITIR/CANCELAR passam de novo por `autorizarEmissaoDoCliente`
// e RECALCULAR refaz as 4 travas da rota. Reconferência que FALHA (erro interno) recusa — fechado.
// E a reserva leva o `conversaId`: a pendência de um fio nunca é confirmada por outro.

import { prisma } from "../../infrastructure/db/prisma.js";
import { Prisma } from '@prisma/client';
import { comControleEmissao, conferirControleEmissao } from '../whatsapp/ControleEmissaoWhatsapp.js';
import { log as logPadrao } from "../../config.js";
import { TIPOS, STATUS, TTL_MS, gerarCodigo, rodapeDeConfirmacao } from "./confirmacaoPendente.js";
import { NfseService } from "../nfse/NfseService.js";
import { NfseRepository } from "../../infrastructure/db/NfseRepository.js";
import { resolveLegacyCompanyId } from "../../routes/middlewares/portalAccess.js";
import { autorizarEmissaoDoCliente } from "../nfse/autorizacaoEmissaoDoCliente.js";
import { classificarFalha, CAMADA } from "../nfse/desfechoEmissao.js";
import { comContextoSerpro } from "../fiscal/serpro/serproCallContext.js";
import { capturePgdasGuideForCompany } from "../fiscal/serpro/CaptureSerproGuidesService.js";
import { reemitirDarfLp } from "../fiscal/lp/LucroPresumidoProvisaoService.js";
import { SERPRO_PGDASD_SERVICE_COBRANCA } from "../fiscal/serpro/SerproPgdasdService.js";
import { markGuideOpenBySerpro } from "../guides/GuidePaymentStatusService.js";
import { ESPECIE_RECALCULO, especieDoRecalculo, leituraDosAcrescimos, traduzirRecusaParaCliente, canGuideRecalculate, isGuideOverdue } from "../guides/lib/recalculoDaGuia.js";
import { fmtBRL } from "@contabilidade/shared/declaracao-nfse";
import { PERMISSOES_ASSISTENTE, temPermissaoAssistente } from "../whatsapp/permissoesAssistente.js";
import { papelAlcanca, PAPEL_MINIMO_LEITURA, PAPEL_MINIMO_EMISSAO } from "./sessaoDoContato.js";
import { conferirContextoResponsavel, filtroAtendimentoAtivo } from "../whatsapp/AtendimentoResponsavelWhatsappService.js";

export const ORIGENS = Object.freeze({
  EMITIR: "whatsapp:emitir",
  CANCELAR: "whatsapp:cancelar",
  RECALCULAR: "whatsapp:recalcular",
});

/** As funções de fora, INJETÁVEIS — o teste passa dublês e mede a recusa por NÃO-CHAMADA. */
export const DEPS_PADRAO = Object.freeze({
  NfseService, NfseRepository, resolveLegacyCompanyId, autorizarEmissaoDoCliente,
  comContextoSerpro, capturePgdasGuideForCompany, reemitirDarfLp, markGuideOpenBySerpro,
  canGuideRecalculate, isGuideOverdue, autorizarPermissaoDaAcao,
});

const TEXTO_RECONFERENCIA = "Desde o seu pedido a autorização para este ato mudou, então NÃO executei. O escritório vai conferir e responder por aqui.";

const PERMISSAO_POR_ACAO = Object.freeze({
  [TIPOS.EMITIR_NFSE]: PERMISSOES_ASSISTENTE.EMISSAO_NFSE,
  [TIPOS.CANCELAR_NFSE]: PERMISSOES_ASSISTENTE.CANCELAMENTO_NFSE,
  [TIPOS.RECALCULAR_GUIA]: PERMISSOES_ASSISTENTE.RECALCULO_GUIA,
});

const PAPEL_POR_ACAO = Object.freeze({
  [TIPOS.EMITIR_NFSE]: PAPEL_MINIMO_EMISSAO,
  [TIPOS.CANCELAR_NFSE]: PAPEL_MINIMO_EMISSAO,
  [TIPOS.RECALCULAR_GUIA]: PAPEL_MINIMO_LEITURA,
});

/** Reconfere o contato e a permissão do número na hora do CONFIRMAR. */
export async function autorizarPermissaoDaAcao({ acao, client = prisma }) {
  const permissao = PERMISSAO_POR_ACAO[acao?.tipo];
  if (!permissao) return { ok: false, codigo: "FUNCAO_DESCONHECIDA" };
  const conversa = await client.conversaWhatsapp.findFirst({
    where: { id: String(acao.conversaId), portalClientId: String(acao.portalClientId), escopoVerificado: true, excluidaEm: null },
    select: { telefoneE164: true },
  });
  if (!conversa?.telefoneE164 || !acao?.userId) return { ok: false, codigo: "CONTATO_NAO_IDENTIFICADO" };
  const usuario = await client.user.findUnique({ where: { id: String(acao.userId) }, select: { id: true, status: true } });
  if (!usuario || usuario.status !== "active") return { ok: false, codigo: "USUARIO_INATIVO" };
  const contatos = await client.contatoWhatsapp.findMany({
    where: {
      portalClientId: String(acao.portalClientId),
      ativo: true,
      OR: [{ telefoneE164: conversa.telefoneE164 }, { waId: conversa.telefoneE164 }],
    },
    select: { userId: true, permissoesAssistente: true },
    take: 2,
  });
  if (contatos.length !== 1) return { ok: false, codigo: "CONTATO_NAO_IDENTIFICADO" };
  if (String(contatos[0].userId || "") !== String(acao.userId)) {
    return { ok: false, codigo: "CONTATO_REATRIBUIDO" };
  }
  if (!temPermissaoAssistente(contatos[0], permissao)) {
    return { ok: false, codigo: "FUNCAO_NAO_LIBERADA", permissao };
  }
  const vinculo = await client.companyClientUser.findUnique({
    where: { companyId_userId: { companyId: String(acao.portalClientId), userId: String(acao.userId) } },
    select: { role: true, status: true },
  });
  if (!vinculo || vinculo.status !== "ACTIVE" || !papelAlcanca(vinculo.role, PAPEL_POR_ACAO[acao.tipo])) {
    return { ok: false, codigo: "PAPEL_INSUFICIENTE", permissao };
  }
  return { ok: true, permissao };
}

/** A pendência ABERTA do fio (a mais recente, `pendente`), ou null. Expiração é conferida por quem lê. */
export async function pendenciaAberta(conversaId, { client = prisma } = {}) {
  return client.acaoPendenteWhatsapp.findFirst({
    where: { conversaId: String(conversaId), status: STATUS.PENDENTE },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * CRIA a pendência. Uma por fio: montar explicitamente um pedido novo CANCELA o anterior.
 * Conversa livre por si só não cancela nem confirma; a decisão pertence ao fluxo de confirmação.
 * @returns {{acao, texto}} `texto` = o corpo que o cliente LÊ + o rodapé com o código
 */
export async function criarPendencia({ conversaId, portalClientId, userId, tipo, payload, corpo, contexto = null, atendimentoId = contexto?.atendimentoId ?? null, contextoVersao = contexto?.versao ?? null, agora = new Date(), rand = Math.random, client = prisma } = {}) {
  if (!Object.values(TIPOS).includes(tipo)) throw new Error(`tipo de pendência desconhecido: ${tipo}`);
  if (tipo === TIPOS.EMITIR_NFSE) {
    const incerta = await client.acaoPendenteWhatsapp.findFirst({ where: {
      conversaId: String(conversaId), portalClientId: String(portalClientId), tipo,
      OR: [{ status: STATUS.CONFIRMADA }, { status: STATUS.EXECUTADA, resultado: { path: ['indeterminado'], equals: true } }],
    } });
    if (incerta) throw Object.assign(new Error("A equipe precisa conferir a tentativa anterior antes de preparar outra emissão."), { code: "NFSE_RESULTADO_INDETERMINADO" });
  }
  if (tipo === TIPOS.CANCELAR_NFSE) await conferirCancelamentoAnterior({ portalClientId, payload }, client);
  // Não escolher a empresa atual aqui. A versão pertence ao pedido recebido, mesmo que a
  // consulta fiscal tenha demorado e o responsável já tenha selecionado outra empresa.
  const conversa = await client.conversaWhatsapp?.findUnique?.({ where: { id: String(conversaId) } });
  if (atendimentoId || conversa?.atendimentoId) {
    if (!conversa || atendimentoId !== conversa.atendimentoId || !Number.isInteger(contextoVersao) || conversa.portalClientId !== portalClientId) {
      throw Object.assign(new Error("O pedido perdeu seu contexto de empresa."), { codigo: "CONTEXTO_ALTERADO" });
    }
    await conferirContextoResponsavel({ conversa, contexto: { ...contexto, atendimentoId, versao: contextoVersao, conversaId, portalClientId }, client });
  }
  const codigo = gerarCodigo(rand);
  const texto = `${String(corpo || "").trim()}\n\n${rodapeDeConfirmacao(codigo)}`;
  await client.acaoPendenteWhatsapp.updateMany({
    where: { conversaId: String(conversaId), status: STATUS.PENDENTE },
    data: { status: STATUS.CANCELADA },
  });
  const acao = await client.acaoPendenteWhatsapp.create({
    data: {
      conversaId: String(conversaId),
      portalClientId: String(portalClientId),
      userId: userId ? String(userId) : null,
      ...(atendimentoId ? { atendimentoId, contextoVersao } : {}),
      tipo,
      payload,
      textoDeConfirmacao: texto,
      codigo,
      expiraEm: new Date(agora.getTime() + TTL_MS),
      status: STATUS.PENDENTE,
    },
  });
  return { acao, texto, codigo };
}

export async function cancelarPendencia(acaoId, { client = prisma } = {}) {
  await client.acaoPendenteWhatsapp.updateMany({ where: { id: String(acaoId), status: STATUS.PENDENTE }, data: { status: STATUS.CANCELADA } });
}

export async function marcarExpirada(acaoId, { client = prisma } = {}) {
  await client.acaoPendenteWhatsapp.updateMany({ where: { id: String(acaoId), status: STATUS.PENDENTE }, data: { status: STATUS.EXPIRADA } });
}

// Recupera somente prova já persistida; nunca consulta provedor nem reenvia DPS.
// Uma tentativa ainda pending continua bloqueada, inclusive após expirar o lease.
export async function recuperarEmissaoPersistida(acao, { client = prisma, deps = DEPS_PADRAO } = {}) {
  const invoiceId = acao?.resultado?.nfseId;
  if (acao?.tipo !== TIPOS.EMITIR_NFSE || !invoiceId) return acao;
  if (acao.status !== STATUS.CONFIRMADA && !(acao.status === STATUS.EXECUTADA && acao.resultado.indeterminado)) return acao;
  const companyId = await deps.resolveLegacyCompanyId(acao.portalClientId);
  if (!companyId) return acao;
  const nota = await client.serviceInvoice.findFirst({ where: { id: invoiceId, companyId },
    select: { id: true, status: true, chaveAcesso: true, numeroNfse: true },
  });
  if (nota?.status !== "issued" || !nota.chaveAcesso || !nota.numeroNfse) return acao;
  const data = { status: STATUS.EXECUTADA, executadaEm: new Date(),
    resultado: { ...acao.resultado, status: "issued", nfseId: nota.id, numero: nota.numeroNfse, indeterminado: false, recuperada: true },
    respostaAoCliente: `Nota emitida — número ${nota.numeroNfse}. O resultado foi recuperado; nenhuma nova nota foi enviada.`, encaminharHumano: false };
  const aplicada = await client.acaoPendenteWhatsapp.updateMany({ where: {
    id: acao.id, conversaId: acao.conversaId, portalClientId: acao.portalClientId, userId: acao.userId,
    status: acao.status, resultado: { equals: acao.resultado },
  }, data });
  return aplicada.count === 1 ? { ...acao, ...data } : acao;
}

/**
 * CONFIRMA (reserva atômica) E EXECUTA. Devolve o que dizer ao cliente e se o fio vai à fila humana.
 * @returns {Promise<{executou:boolean, texto:string, filaHumana:boolean, resultado:object|null}>}
 */
export async function confirmarEExecutar(args = {}) {
  const client = args.client || prisma;
  const acao = await client.acaoPendenteWhatsapp.findUnique({ where: { id: String(args.acaoId) } });
  if (acao?.tipo === TIPOS.EMITIR_NFSE && !args.executores) return comControleEmissao({ acaoId: acao.id, client,
    executar: controleExecucao => confirmarEExecutarInterno({ ...args, controleExecucao }) });
  if (acao?.tipo === TIPOS.CANCELAR_NFSE) {
    if (acao.status === STATUS.EXECUTADA
      && (!args.conversaId || String(args.conversaId) === acao.conversaId)
      && (!args.portalClientId || String(args.portalClientId) === acao.portalClientId)
      && (!args.userId || String(args.userId) === acao.userId)
      && (!acao.atendimentoId || ((args.atendimentoId ?? args.contexto?.atendimentoId) === acao.atendimentoId
        && (args.contextoVersao ?? args.contexto?.versao) === acao.contextoVersao))) {
      return { executou: false, codigo: 'RESULTADO_RECUPERADO', texto: acao.respostaAoCliente || 'A equipe precisa conferir o resultado deste pedido.',
        filaHumana: Boolean(acao.encaminharHumano), resultado: acao.resultado ?? null };
    }
    return comControleEmissao({ acaoId: chaveCancelamento(acao), client, executar: async controle => {
      await conferirCancelamentoAnterior(acao, client, acao.id);
      return confirmarEExecutarInterno({ ...args, antesDeExecutar: async () => {
        await conferirControleEmissao(controle);
        await args.antesDeExecutar?.();
      } });
    } });
  }
  return confirmarEExecutarInterno(args);
}

async function confirmarEExecutarInterno({ acaoId, conversaId = null, portalClientId = null, userId = null, contexto = null, atendimentoId = contexto?.atendimentoId ?? null, contextoVersao = contexto?.versao ?? null, confirmacao = null, agora = new Date(), client = prisma, log = logPadrao, executores = null, deps = DEPS_PADRAO, antesDeExecutar = null, controleExecucao = null } = {}) {
  const pin = atendimentoId ? { atendimentoId, versao: contextoVersao, conversaId, portalClientId } : null;
  if (pin && (!Number.isInteger(contextoVersao) || !conversaId || !portalClientId || !confirmacao?.mensagemId)) {
    return { executou: false, codigo: "CONTEXTO_ALTERADO", texto: "A empresa deste pedido precisa ser selecionada novamente antes de confirmar.", filaHumana: false, resultado: null };
  }
  // O conjunto visto pelo turno é conferido no MESMO comando que reserva o ato. Uma leitura
  // anterior separada deixa uma correção entrar entre o SELECT e o UPDATE. Sem exclusão por
  // respondidaPelaIaEm: outro consumidor da caixa não pode tornar uma correção invisível.
  const entradasNovas = confirmacao ? {
    direcao: "in", registradaEm: { gte: new Date(confirmacao.registradaEm) },
    id: { notIn: [...new Set([confirmacao.mensagemId, ...(confirmacao.mensagensConhecidas || [])])] },
  } : null;
  const escopoConversa = {
    ...(entradasNovas ? {
      escopoVerificado: true, excluidaEm: null, atendidaPor: null, atendidaDesde: null,
      ...(portalClientId ? { portalClientId: String(portalClientId) } : {}),
      OR: [{ automacaoInvalidadaEm: null }, { automacaoInvalidadaEm: { lt: new Date(confirmacao.registradaEm) } }],
      mensagens: { none: entradasNovas },
    } : {}),
    // Um código legado não ganha autorização multiempresa ao migrar a conversa.
    atendimentoId: atendimentoId || null,
  };
  const escopoAtendimento = pin ? {
    ...filtroAtendimentoAtivo({ conversa: { id: conversaId, portalClientId, atendimentoId }, contexto: pin, mensagem: { registradaEm: confirmacao.registradaEm }, agora }),
    // As entradas chegam ao segmento neutro ANTES de sua resolução. Uma troca ainda na fila
    // precisa impedir o ato antigo, mesmo que o outro worker não tenha incrementado a versão.
    conversas: { none: { mensagens: { some: entradasNovas } } },
  } : null;
  const reserva = await client.acaoPendenteWhatsapp.updateMany({
    where: {
      id: String(acaoId), status: STATUS.PENDENTE, expiraEm: { gt: agora },
      ...(conversaId ? { conversaId: String(conversaId) } : {}),
      // ⚠ A EMPRESA TAMBÉM ENTRA: o escritório pode ter RE-VINCULADO o fio a outra empresa nos 10
      // minutos da pendência, e aí o ato sairia no CNPJ em que ela nasceu, não no do fio de agora.
      ...(portalClientId ? { portalClientId: String(portalClientId) } : {}),
      ...(userId ? { userId: String(userId) } : {}),
      atendimentoId: atendimentoId || null,
      ...(pin ? { contextoVersao, atendimento: { is: escopoAtendimento } } : {}),
      conversa: { is: escopoConversa },
    },
    data: { status: STATUS.CONFIRMADA, confirmadaEm: agora, ...(confirmacao ? { mensagemConfirmacaoId: String(confirmacao.mensagemId) } : {}) },
  });
  if (!reserva.count) {
    if (entradasNovas) {
      // Só afirmar que a correção impediu o ato se ainda era pendente. Se outro consumidor já
      // reservou/executou, não inventar que nada ocorreu nem permitir uma nova execução.
      const cancelada = await client.acaoPendenteWhatsapp.updateMany({ where: {
        id: String(acaoId), status: STATUS.PENDENTE,
        ...(conversaId ? { conversaId: String(conversaId) } : {}),
        ...(portalClientId ? { portalClientId: String(portalClientId) } : {}),
        ...(userId ? { userId: String(userId) } : {}),
        atendimentoId: atendimentoId || null,
        ...(pin ? { contextoVersao, atendimento: { is: { id: atendimentoId, conversas: { some: { mensagens: { some: entradasNovas } } } } } }
          : { conversa: { is: { mensagens: { some: entradasNovas } } } }),
      }, data: { status: STATUS.CANCELADA } });
      if (cancelada.count) return { executou: false, codigo: "CONFIRMACAO_SUPERADA", texto: "Recebi uma nova mensagem depois da confirmação e não executei o pedido. Vamos conferir as alterações antes de confirmar novamente.", filaHumana: false, resultado: null };
    }
    // Já confirmada por outra entrega, cancelada, expirou entre a leitura e a reserva — ou é de outro fio.
    return { executou: false, texto: "Esse pedido já foi tratado ou expirou. Se ainda quiser, peça de novo.", filaHumana: false, resultado: null };
  }
  const acao = await client.acaoPendenteWhatsapp.findUnique({ where: { id: String(acaoId) } });

  if (controleExecucao) {
    await conferirControleEmissao(controleExecucao);
    const resultado = { ...(acao.resultado || {}), controleEmissaoToken: controleExecucao.token };
    const claim = await client.acaoPendenteWhatsapp.updateMany({ where: { id: acao.id, status: STATUS.CONFIRMADA,
      resultado: { equals: acao.resultado ?? Prisma.DbNull } }, data: { resultado } });
    if (claim.count !== 1) throw Object.assign(new Error('O pedido mudou antes da execução.'), { code: 'NFSE_PEDIDO_ALTERADO' });
    acao.resultado = resultado;
  }

  const gravarAntesExecucao = async ({ where, data }) => {
    if (!controleExecucao) return client.acaoPendenteWhatsapp.update({ where, data });
    await conferirControleEmissao(controleExecucao);
    const r = await client.acaoPendenteWhatsapp.updateMany({ where: { ...where, status: STATUS.CONFIRMADA,
      resultado: { equals: acao.resultado ?? Prisma.DbNull } }, data: { ...data, resultado: { ...acao.resultado, ...data.resultado } } });
    if (r.count !== 1) throw Object.assign(new Error('O pedido mudou durante a conferência.'), { code: 'NFSE_PEDIDO_ALTERADO' });
  };

  // ⚠ A RECONFERÊNCIA DO PORTÃO, fechada: recusa E erro interno terminam sem executar.
  let permissaoAtual;
  try {
    permissaoAtual = await deps.autorizarPermissaoDaAcao({ acao, client });
  } catch (err) {
    log?.error?.({ err: err?.message, acaoId: acao.id }, "assistente: reconferência da permissão do contato lançou — recusando");
    permissaoAtual = { ok: false, codigo: "RECONFERENCIA_FALHOU" };
  }
  if (!permissaoAtual?.ok) {
    await gravarAntesExecucao({ where: { id: acao.id }, data: { status: STATUS.CANCELADA, resultado: { erro: "RECONFERENCIA_CONTATO", codigo: permissaoAtual?.codigo || null }, respostaAoCliente: TEXTO_RECONFERENCIA, encaminharHumano: true } });
    return { executou: false, texto: TEXTO_RECONFERENCIA, filaHumana: true, resultado: { erro: "RECONFERENCIA_CONTATO", codigo: permissaoAtual?.codigo || null } };
  }

  if (acao.tipo === TIPOS.EMITIR_NFSE || acao.tipo === TIPOS.CANCELAR_NFSE) {
    let autorizacao;
    try {
      autorizacao = await deps.autorizarEmissaoDoCliente({ portalClientId: acao.portalClientId, userId: acao.userId, client });
    } catch (err) {
      log?.error?.({ err: err?.message, acaoId: acao.id }, "assistente: reconferência da autorização lançou — recusando");
      autorizacao = { ok: false, codigo: "RECONFERENCIA_FALHOU" };
    }
    if (!autorizacao?.ok) {
      await gravarAntesExecucao({ where: { id: acao.id }, data: { status: STATUS.CANCELADA, resultado: { erro: "RECONFERENCIA", codigo: autorizacao?.codigo || null }, respostaAoCliente: TEXTO_RECONFERENCIA, encaminharHumano: true } });
      log?.warn?.({ acaoId: acao.id, tipo: acao.tipo, codigo: autorizacao?.codigo }, "assistente: autorização mudou entre o pedido e a confirmação");
      return { executou: false, texto: TEXTO_RECONFERENCIA, filaHumana: true, resultado: { erro: "RECONFERENCIA", codigo: autorizacao?.codigo || null } };
    }
  }

  const exec = executores || EXECUTORES;
  const executor = exec[acao.tipo];
  // O lease/corte pode mudar durante as reconferências acima. Uma recusa aqui ainda prova que
  // nenhum executor foi chamado; persiste essa diferença antes de devolver o erro ao chamador,
  // que também precisa impedir uma resposta automática depois de um atendimento humano.
  if (antesDeExecutar || acao.atendimentoId) {
    try {
      await antesDeExecutar?.();
      if (acao.atendimentoId) {
        const conversaAtual = await client.conversaWhatsapp.findUnique({ where: { id: acao.conversaId } });
        if (!conversaAtual || conversaAtual.atendimentoId !== acao.atendimentoId || conversaAtual.portalClientId !== acao.portalClientId) {
          throw Object.assign(new Error("O segmento da empresa mudou antes da execução."), { codigo: "CONTEXTO_ALTERADO" });
        }
        const contextoDaAcao = { atendimentoId: acao.atendimentoId, versao: acao.contextoVersao, conversaId: acao.conversaId, portalClientId: acao.portalClientId };
        await conferirContextoResponsavel({ conversa: conversaAtual, mensagem: { id: confirmacao.mensagemId, registradaEm: confirmacao.registradaEm }, contexto: contextoDaAcao, client });
        const permissaoFinal = await deps.autorizarPermissaoDaAcao({ acao, client });
        if (!permissaoFinal?.ok) throw Object.assign(new Error("A permissão da função foi retirada antes da execução."), { codigo: "ACESSO_REVOGADO" });
        const nova = await client.mensagemWhatsapp.findFirst({ where: {
          ...entradasNovas, conversa: { is: { atendimentoId: acao.atendimentoId } },
        }, select: { id: true } });
        if (nova) throw Object.assign(new Error("Outra mensagem chegou antes da execução."), { codigo: "CONFIRMACAO_SUPERADA" });
      }
    } catch (err) {
      const superada = err?.codigo === "CONFIRMACAO_SUPERADA";
      const texto = superada
        ? "Recebi uma nova mensagem depois da confirmação e não executei o pedido. Vamos conferir as alterações antes de confirmar novamente."
        : "Não executei o pedido porque o atendimento ou a autorização mudou antes da execução. A equipe vai conferir antes de continuar.";
      await gravarAntesExecucao({ where: { id: acao.id }, data: {
        status: STATUS.CANCELADA,
        resultado: { erro: "EXECUCAO_INTERROMPIDA", codigo: err?.codigo || err?.code || "ACESSO_ALTERADO" },
        respostaAoCliente: texto,
        encaminharHumano: !superada,
      } });
      if (superada) return { executou: false, codigo: "CONFIRMACAO_SUPERADA", texto, filaHumana: false, resultado: null };
      throw err;
    }
  }
  let desfecho;
  try {
    desfecho = await executor({ acao, log, client, deps, agora, antesDeExecutar, controleExecucao });
  } catch (err) {
    log?.error?.({ err: err?.message, acaoId: acao.id, tipo: acao.tipo }, "assistente: execução da ação pendente lançou");
    desfecho = { texto: "Não consegui concluir o pedido — o escritório vai conferir e responder por aqui.", filaHumana: true, resultado: { erro: String(err?.code || err?.message || "erro"), indeterminado: true } };
  }
  if (controleExecucao) {
    await conferirControleEmissao(controleExecucao);
    const atual = await client.acaoPendenteWhatsapp.findUnique({ where: { id: acao.id } });
    if (atual.status !== STATUS.CONFIRMADA || atual.resultado?.controleEmissaoToken !== controleExecucao.token) return { executou: false, texto: atual.respostaAoCliente || 'A equipe está conferindo a emissão.', filaHumana: true, resultado: atual.resultado };
    const aplicada = await client.acaoPendenteWhatsapp.updateMany({ where: { id: acao.id, status: STATUS.CONFIRMADA,
      resultado: { equals: atual.resultado ?? Prisma.DbNull } },
    data: { status: STATUS.EXECUTADA, executadaEm: new Date(), resultado: { ...atual.resultado, ...desfecho.resultado }, respostaAoCliente: desfecho.texto, encaminharHumano: Boolean(desfecho.filaHumana) } });
    if (aplicada.count !== 1) throw Object.assign(new Error('O resultado mudou durante a conferência.'), { code: 'NFSE_CONCILIACAO_ESTADO_ALTERADO' });
  } else await client.acaoPendenteWhatsapp.update({
    where: { id: acao.id },
    data: { status: STATUS.EXECUTADA, executadaEm: new Date(), resultado: desfecho.resultado ?? null, respostaAoCliente: desfecho.texto, encaminharHumano: Boolean(desfecho.filaHumana) },
  });
  return { executou: true, ...(desfecho.resultado?.erro === "NFSE_RESUMO_ALTERADO" ? { codigo: "NFSE_RESUMO_ALTERADO" } : {}), texto: desfecho.texto, filaHumana: Boolean(desfecho.filaHumana), resultado: desfecho.resultado ?? null };
}

// ── OS EXECUTORES — um por tipo, chamando a MESMA função da rota ─────────────────────────────────

async function executarEmissao({ acao, log, client, antesDeExecutar, controleExecucao, deps = DEPS_PADRAO }) {
  const legacyCompanyId = await deps.resolveLegacyCompanyId(acao.portalClientId);
  if (!legacyCompanyId) return { texto: "Não encontrei o cadastro fiscal da empresa. O escritório vai conferir.", filaHumana: true, resultado: { erro: "company_not_found" } };
  let result;
  let tentativaId = null;
  const conferirAutorizacaoFinal = async () => {
    const permissao = await deps.autorizarPermissaoDaAcao({ acao, client });
    const fiscal = await deps.autorizarEmissaoDoCliente({ portalClientId: acao.portalClientId, userId: acao.userId, client });
    if (!permissao?.ok || !fiscal?.ok) throw Object.assign(new Error("A autorização mudou antes do envio."), { code: "NFSE_ACESSO_REVOGADO", antesDoPost: true });
    await antesDeExecutar?.();
    if (controleExecucao) await conferirControleEmissao(controleExecucao);
  };
  try {
    result = await deps.NfseService.issue({ data: { ...(acao.payload || {}), companyId: legacyCompanyId }, log,
      fingerprintConfirmado: acao.payload?.fingerprintConfirmacao, exigirConfirmacao: true,
      controleExecucao,
      autorizarEnvioFinal: conferirAutorizacaoFinal,
      antesDeEnviar: async (invoiceId) => {
        await antesDeExecutar?.();
        const permissao = await deps.autorizarPermissaoDaAcao({ acao, client });
        const fiscal = await deps.autorizarEmissaoDoCliente({ portalClientId: acao.portalClientId, userId: acao.userId, client });
        if (!permissao?.ok || !fiscal?.ok) throw Object.assign(new Error("A autorização mudou antes do envio."), { code: "NFSE_ACESSO_REVOGADO", antesDoPost: true });
        const vinculada = await client.acaoPendenteWhatsapp.updateMany({ where: {
          id: acao.id, conversaId: acao.conversaId, portalClientId: acao.portalClientId,
          userId: acao.userId, status: STATUS.CONFIRMADA,
          ...(controleExecucao ? { resultado: { equals: acao.resultado ?? Prisma.DbNull } } : {}),
        }, data: { resultado: { ...acao.resultado, nfseId: invoiceId, indeterminado: true, tentativaVinculadaEm: new Date().toISOString() } } });
        if (vinculada.count !== 1) throw Object.assign(new Error("O pedido mudou antes do envio."), { code: "NFSE_PEDIDO_ALTERADO", antesDoPost: true });
        if (controleExecucao) acao.resultado = (await client.acaoPendenteWhatsapp.findUnique({ where: { id: acao.id } })).resultado;
        tentativaId = invoiceId;
        await antesDeExecutar?.();
      },
    });
  } catch (err) {
    const codigo = String(err?.code || "");
    if (codigo === 'NFSE_NOT_CONFIGURED' && err.antesDoPost === true) return {
      texto: 'A integração de emissão não está configurada. Nada foi enviado; o escritório precisa corrigir a configuração antes de preparar um novo resumo.',
      filaHumana: true, resultado: { erro: codigo, antesDoPost: true, indeterminado: false, nfseId: null },
    };
    if (codigo === "NFSE_RESUMO_ALTERADO") return { texto: "A configuração deste serviço mudou. Confira um novo resumo antes de confirmar.", filaHumana: false, resultado: { erro: codigo, nfseId: tentativaId, indeterminado: false } };
    if (codigo === "COMPANY_MISSING_FIELDS") {
      return { texto: `A empresa está com o cadastro de emissão incompleto (${(err.missing || []).join(", ")}). O escritório precisa completar antes de emitir.`, filaHumana: true, resultado: { erro: codigo, missing: err.missing || [] } };
    }
    // Uma exceção não classificada pode ocorrer ao persistir um resultado já aceito. Sem prova
    // da etapa alcançada, não afirmar recusa anterior ao envio nem recomendar uma nova emissão.
    return { texto: "Não consegui confirmar o resultado da emissão. A equipe vai conferir antes de tentar novamente; não envie outro pedido desta nota por enquanto.", filaHumana: true, resultado: { erro: codigo || "EMISSAO_DESFECHO_DESCONHECIDO", nfseId: tentativaId, indeterminado: true } };
  }
  if (result?.codigo === "NFSE_RESUMO_ALTERADO") return { texto: "A configuração deste serviço mudou. Confira um novo resumo antes de confirmar.", filaHumana: false, resultado: { erro: result.codigo, nfseId: result?.nfse?.id || tentativaId, indeterminado: false } };
  if (result?.indeterminado || result?.camada === CAMADA.TRANSPORTE || result?.codigo === "E0014") return {
    texto: "Ainda não foi possível confirmar o resultado. A equipe precisa conferir esta tentativa antes de emitir novamente.", filaHumana: true,
    resultado: { status: result?.status || "falha_envio", codigo: result?.codigo || null, camada: result?.camada || null,
      nfseId: result?.invoiceId || result?.nfse?.id || tentativaId, indeterminado: true },
  };
  if (result?.status === "issued") {
    const numero = result?.nfse?.numeroNfse || result?.nfse?.numero || result?.numeroNfse || null;
    return {
      texto: `Nota emitida${numero ? ` — número ${numero}` : ""}. Ela aparece no portal.`,
      filaHumana: false,
      resultado: { status: "issued", indeterminado: false, numero, nfseId: result?.nfse?.id || result?.invoiceId || tentativaId },
    };
  }
  if (result?.status === "rejected") {
    return {
      texto: `A prefeitura/sistema nacional RECUSOU a nota: ${result.message || result.codigo || "motivo não informado"}. Nada foi emitido. ${result.correcao || "O escritório pode corrigir e emitir de novo."}`,
      filaHumana: true,
      resultado: { status: "rejected", indeterminado: false, codigo: result.codigo || null, camada: result.camada || CAMADA.RECEITA, nfseId: result?.invoiceId || result?.nfse?.id || tentativaId },
    };
  }
  if (result?.camada === CAMADA.TRANSPORTE) {
    return {
      texto: "Não consegui confirmar se a nota saiu: a comunicação com o sistema nacional falhou no meio. NÃO peça de novo — o escritório vai conferir antes de qualquer nova tentativa.",
      filaHumana: true,
      resultado: { status: result?.status || "falha_envio", camada: CAMADA.TRANSPORTE, indeterminado: true, codigo: result?.codigo || null },
    };
  }
  return {
    texto: `A emissão não saiu: ${result?.message || result?.codigo || "motivo não informado"}. O escritório vai conferir.`,
    filaHumana: true,
    resultado: { status: result?.status || "falha_envio", indeterminado: !(result?.antesDoPost === true || result?.camada === CAMADA.NOSSA), camada: result?.camada || CAMADA.NOSSA, codigo: result?.codigo || null, nfseId: result?.invoiceId || result?.nfse?.id || tentativaId },
  };
}

async function executarCancelamento({ acao, log, client, antesDeExecutar, deps = DEPS_PADRAO }) {
  const legacyCompanyId = await deps.resolveLegacyCompanyId(acao.portalClientId);
  if (!legacyCompanyId) return { texto: "Não encontrei o cadastro fiscal da empresa. O escritório vai conferir.", filaHumana: true, resultado: { erro: "company_not_found" } };
  const p = acao.payload || {};
  const concluir = await reservarCancelamento(acao, client);
  let iniciouChamada = false;
  const finalizar = async desfecho => { await concluir(desfecho.resultado); return desfecho; };
  try {
    await antesDeExecutar?.();
    iniciouChamada = true;
    const r = await deps.NfseService.sendEvent({
      chaveAcesso: p.chaveAcesso,
      tipoEvento: "e101101",
      cMotivo: p.cMotivo,
      justificativa: p.justificativa,
      companyId: legacyCompanyId,
      acaoId: acao.id,
      revalidarAutorizacao: async () => {
        const permissao = await deps.autorizarPermissaoDaAcao({ acao, client });
        const fiscal = await deps.autorizarEmissaoDoCliente({ portalClientId: acao.portalClientId, userId: acao.userId, client });
        if (!permissao?.ok || !fiscal?.ok) throw Object.assign(new Error('Autorização atual não comprovada.'), { antesDoPost: true, code: 'NFSE_CANCELAMENTO_AUTORIZACAO' });
        await antesDeExecutar?.();
        if (await deps.resolveLegacyCompanyId(acao.portalClientId) !== legacyCompanyId) throw Object.assign(new Error('Vínculo empresarial alterado.'), { antesDoPost: true, code: 'NFSE_CANCELAMENTO_AUTORIZACAO' });
      },
      log,
    });
    if (r?.confirmacaoFiscal !== true) throw Object.assign(new Error('Cancelamento não comprovado.'), { camada: CAMADA.TRANSPORTE, codigo: 'NFSE_CANCELAMENTO_NAO_CONFIRMADO' });
    return finalizar({ texto: `Cancelamento fiscal da nota ${p.numero || ""} confirmado pelo evento do sistema nacional.`, filaHumana: false, resultado: { status: 'cancelled', confirmacaoFiscal: true } });
  } catch (err) {
    const camada = err?.camada || null;
    if (camada === CAMADA.TRANSPORTE || (iniciouChamada && err?.antesDoPost !== true && camada !== CAMADA.NOSSA && camada !== CAMADA.RECEITA)) {
      return finalizar({ texto: "Não consegui confirmar se o cancelamento foi registrado: a comunicação falhou no meio. NÃO peça de novo — o escritório vai conferir antes.", filaHumana: true, resultado: { camada, indeterminado: true, codigo: err?.codigo || err?.code || null } });
    }
    if (camada === CAMADA.RECEITA) {
      return finalizar({ texto: `O sistema nacional RECUSOU o cancelamento: ${err?.message || err?.codigo || "motivo não informado"}. A nota continua válida.`, filaHumana: true, resultado: { camada, indeterminado: false, codigo: err?.codigo || null } });
    }
    return finalizar({ texto: `O cancelamento não saiu: ${err?.message || err?.code || "motivo não informado"}. Nada foi cancelado. O escritório vai conferir.`, filaHumana: true, resultado: { camada: camada || CAMADA.NOSSA, indeterminado: false, codigo: err?.code || err?.codigo || null } });
  }
}

async function executarRecalculo({ acao, log, client, deps = DEPS_PADRAO, agora = new Date() }) {
  const p = acao.payload || {};
  // ⚠ AS 4 TRAVAS DA ROTA, DE NOVO, NA HORA DE EXECUTAR — a guia pode ter sido paga ou revogada
  // nos 10 minutos entre o pedido e o CONFIRMAR, e a chamada ao SERPRO é PAGA.
  const guide = await client.guide.findFirst({ where: { id: String(p.guideId), portalClientId: acao.portalClientId, liberadaCliente: true } });
  if (!guide) return { texto: "Não encontrei essa guia liberada para a empresa.", filaHumana: false, resultado: { erro: "not_found" } };
  if (guide.status !== "PROCESSED") return { texto: "Esta guia ainda está sendo processada; não dá para gerar a atualizada agora.", filaHumana: false, resultado: { erro: "guia_nao_processada" } };
  if (!deps.canGuideRecalculate(guide)) return { texto: "Esta guia não pode ser gerada de novo por aqui. Fale com o escritório.", filaHumana: true, resultado: { erro: "recalculo_indisponivel" } };
  if (!deps.isGuideOverdue(guide, agora)) return { texto: "Esta guia não consta como vencida agora — use a que você já tem.", filaHumana: false, resultado: { erro: "guia_nao_vencida" } };
  const recalculo = {
    apresentada: guide, canal: 'assistente', userId: acao.userId,
    conferirCanal: async tx => {
      await tx.$queryRaw`SELECT id FROM conversas_whatsapp WHERE id = ${acao.conversaId} FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM contatos_whatsapp WHERE "portalClientId" = ${acao.portalClientId} AND "userId" = ${acao.userId} FOR SHARE`;
      if (!(await deps.autorizarPermissaoDaAcao({ acao, client: tx }))?.ok)
        throw Object.assign(new Error('Permissão revogada.'), { code: 'forbidden', status: 403 });
    },
  };
  const contexto = { origem: ORIGENS.RECALCULAR, userId: acao.userId || null, forcar: false };
  try {
    const especie = especieDoRecalculo(guide);
    let atualizada;
    let acrescimos = null;
    if (especie === ESPECIE_RECALCULO.DARF_PRESUMIDO) {
      const darf = await deps.comContextoSerpro(contexto, () => deps.reemitirDarfLp({ portalClientId: acao.portalClientId, competencia: guide.competencia, guideId: guide.id, recalculo }));
      await deps.markGuideOpenBySerpro({ recalculo, guideId: guide.id });
      atualizada = await client.guide.findUnique({ where: { id: guide.id } });
      acrescimos = leituraDosAcrescimos(darf?.composicao, { ehCliente: true });
    } else {
      const result = await deps.comContextoSerpro(contexto, () => deps.capturePgdasGuideForCompany({
        portalClientId: acao.portalClientId, competencia: guide.competencia, existingGuideId: guide.id, recalculo, serviceId: SERPRO_PGDASD_SERVICE_COBRANCA,
      }));
      await deps.markGuideOpenBySerpro({ recalculo, guideId: result.guide.guideId });
      atualizada = await client.guide.findUnique({ where: { id: result.guide.guideId } });
    }
    if (!atualizada) return { texto: "O pedido de recálculo foi processado, mas não consegui recuperar a guia para conferir valor e vencimento. Encaminhei para a equipe verificar antes de uma nova tentativa.", filaHumana: true, resultado: { guideId: guide.id, erro: "GUIA_ATUALIZADA_NAO_ENCONTRADA", conferenciaPendente: true } };
    const venc = atualizada.vencimento ? new Date(atualizada.vencimento).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "não informado";
    const valor = atualizada.valor == null || !Number.isFinite(Number(atualizada.valor)) ? "valor não informado" : fmtBRL(atualizada.valor);
    return {
      texto: `Guia atualizada: ${valor}, vencimento ${venc}.${acrescimos?.texto ? ` ${acrescimos.texto}` : ""} Posso mandar o PDF por aqui.`,
      filaHumana: false,
      resultado: { guideId: atualizada?.id || guide.id, valor: atualizada?.valor != null ? Number(atualizada.valor) : null, vencimento: atualizada?.vencimento || null },
    };
  } catch (err) {
    // ⚠ A recusa da guarda do SERPRO chega TRADUZIDA: o orçamento do escritório nunca vai ao cliente.
    const traduzida = traduzirRecusaParaCliente(err);
    return { texto: traduzida?.mensagem || "Não consegui gerar a guia atualizada agora. O escritório vai conferir.", filaHumana: true, resultado: { erro: traduzida?.codigo || err?.code || String(err?.message || "erro") } };
  }
}

export const EXECUTORES = Object.freeze({
  [TIPOS.EMITIR_NFSE]: executarEmissao,
  [TIPOS.CANCELAR_NFSE]: executarCancelamento,
  [TIPOS.RECALCULAR_GUIA]: executarRecalculo,
});

// Reexportado para quem monta o texto da pendência de emissão sem depender do serviço inteiro.
export { classificarFalha };

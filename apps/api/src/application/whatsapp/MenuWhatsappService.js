import { clienteHandoffSuporte } from '../solicitacoes/SolicitacoesOrigemWhatsappService.js';
import { enviarDanfseWhatsapp, emissaoConfirmada } from './EnvioDanfseWhatsappService.js';
import { confirmarPagamentoWhatsapp, fluxoPagamentoAtual, ehInteracaoPagamento } from "../guides/ConfirmarPagamentoWhatsappService.js";
import { recalcularGuiaWhatsapp } from '../guides/RecalcularGuiaWhatsappService.js';
// Menus determinísticos do WhatsApp. Cliques nunca passam pelo modelo: o id estável decide a ação,
// e toda leitura refaz empresa, contato, pessoa, papel e permissão antes de responder.

import { prisma } from "../../infrastructure/db/prisma.js";
import { coletaComercialHabilitada } from "../onboarding/politicaColetaComercial.js";
import { entradaComercialPublica } from "./entradaComercialWhatsapp.js";
import { pedidoOperacionalComercial, responderDuvidaComercial } from "../onboarding/interpretacaoComercialWhatsapp.js";
import { avisoAtendimentoComercial } from "../onboarding/mensagensComerciais.js";
import { whatsappPorCanal } from "./CanalWhatsappService.js";
import { enviarMensagemRastreada } from "./SaidaWhatsappService.js";
import { janelaDaConversa } from "./ConversaWhatsappService.js";
import { SITUACOES_JANELA } from "./janela24h.js";
import { resolverVinculoPorTelefone } from "./ContatoWhatsappService.js";
import { SITUACOES } from "./vinculoTelefone.js";
import { sessaoDoContato, fraseSemSessao } from "../assistente/sessaoDoContato.js";
import { definicoes, executarFerramenta } from "../assistente/ferramentas/index.js";
import { expedienteDoEscritorio } from "../assistente/expediente.js";
import { adquirirLease, renovarLease, liberarLease } from "./WhatsappLeaseService.js";
import { processarEmissaoGuiada } from "./EmissaoGuiadaWhatsappService.js";
import { ehPedidoDeEmissao } from "../assistente/coletaEmissaoWhatsapp.js";
import { chaveLeaseResponsavel, conferirContextoResponsavel, encaminharResponsavelParaEquipe } from "./AtendimentoResponsavelWhatsappService.js";
import { registrarEncaminhamentoSuporte } from './EncaminhamentoSuporteService.js';
import { IA_SUPORTE_OPENAI } from '../../config.js';
import { vincularOpcoesAoContexto } from "./contextoMenuWhatsapp.js";
import { resolverConsultaCliente, atenderConsultaCliente } from "./ConsultasClienteWhatsappService.js";
import { pedidoDeConsulta } from "./consultaClienteWhatsapp.js";
import { pediuMenuWhatsapp, pediuMenuExplicitamente, pediuEquipeWhatsapp } from "./navegacaoWhatsapp.js";

export const IDS_MENU_WHATSAPP = Object.freeze({
  CLIENTE_GUIAS_ABERTO: "altan.client.guides.open.v1",
  CLIENTE_GUIAS_MES: "altan.client.guides.current.v1",
  CLIENTE_SITUACAO_FISCAL: "altan.client.fiscal.status.v1",
  CLIENTE_MAIS: "altan.client.more.v1",
  CLIENTE_QUANTO_DEVO: "altan.client.guides.balance.v1",
  CLIENTE_NOTAS: "altan.client.invoices.current.v1",
  CLIENTE_FATURAMENTO: "altan.client.revenue.v1",
  CLIENTE_CNPJ: "altan.client.cnpj.v1",
  CLIENTE_DOCUMENTOS: "altan.client.documents.v1",
  CLIENTE_RECALCULO: "altan.client.guide.recalculate.v1",
  CLIENTE_EMISSAO: "altan.client.nfse.issue.v1",
  CLIENTE_CANCELAMENTO: "altan.client.nfse.cancel.v1",
  CLIENTE_EQUIPE: "altan.client.human.v1",
  LEAD_ANALISAR: "altan.lead.analyze.v1",
  LEAD_CLIENTE: "altan.lead.existing-client.v1",
  LEAD_EQUIPE: "altan.lead.human.v1",
});

const ACAO_POR_ID = Object.freeze({
  [IDS_MENU_WHATSAPP.CLIENTE_GUIAS_ABERTO]: "GUIAS_ABERTO",
  [IDS_MENU_WHATSAPP.CLIENTE_GUIAS_MES]: "GUIAS_MES",
  [IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL]: "SITUACAO_FISCAL",
  [IDS_MENU_WHATSAPP.CLIENTE_MAIS]: "MAIS",
  [IDS_MENU_WHATSAPP.CLIENTE_QUANTO_DEVO]: "QUANTO_DEVO",
  [IDS_MENU_WHATSAPP.CLIENTE_NOTAS]: "NOTAS",
  [IDS_MENU_WHATSAPP.CLIENTE_FATURAMENTO]: "FATURAMENTO",
  [IDS_MENU_WHATSAPP.CLIENTE_CNPJ]: "CNPJ",
  [IDS_MENU_WHATSAPP.CLIENTE_DOCUMENTOS]: "DOCUMENTOS",
  [IDS_MENU_WHATSAPP.CLIENTE_RECALCULO]: "RECALCULO",
  [IDS_MENU_WHATSAPP.CLIENTE_EMISSAO]: "EMISSAO",
  [IDS_MENU_WHATSAPP.CLIENTE_CANCELAMENTO]: "CANCELAMENTO",
  [IDS_MENU_WHATSAPP.CLIENTE_EQUIPE]: "EQUIPE",
  [IDS_MENU_WHATSAPP.LEAD_ANALISAR]: "LEAD_ANALISAR",
  [IDS_MENU_WHATSAPP.LEAD_CLIENTE]: "LEAD_CLIENTE",
  [IDS_MENU_WHATSAPP.LEAD_EQUIPE]: "LEAD_EQUIPE",
});

const FERRAMENTA_POR_ACAO = Object.freeze({
  // O mês deste atalho é o do VENCIMENTO. DAS/INSS/FGTS normalmente têm competência anterior;
  // `quanto_devo` traz as liberadas OPEN/OVERDUE e permite filtrar sem confundir os dois campos.
  GUIAS_MES: "quanto_devo",
  SITUACAO_FISCAL: "situacao_fiscal",
  QUANTO_DEVO: "quanto_devo",
  NOTAS: "listar_notas",
  DOCUMENTOS: "listar_documentos",
  RECALCULO: "preparar_recalculo",
  EMISSAO: "preparar_emissao",
  CANCELAMENTO: "preparar_cancelamento",
});

function semAcento(valor) {
  return String(valor || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

export function rotularEmpresa(texto, conversa, rotulo = "Empresa") {
  if (String(texto || "").startsWith(`${rotulo}:`)) return texto;
  const empresa = conversa?.portalClient;
  if (!empresa?.razao) return texto;
  return `${rotulo}: ${empresa.razao}${empresa.cnpj ? ` · CNPJ ${empresa.cnpj}` : ""}\n\n${texto || ""}`;
}

export function acaoDoTextoLivre(texto, { cliente = false } = {}) {
  const t = semAcento(texto).replace(/[!?.,]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (pediuMenuWhatsapp(texto)) return "MENU";
  if (cliente) {
    if (ehPedidoDeEmissao(texto)) return "EMISSAO";
    if (/^nova (?:emissao|nota)$/.test(t)) return "EMISSAO";
    if (pedidoDeConsulta(texto)?.acao === "FATURAMENTO") return "FATURAMENTO";
    if (/^(?:(?:manda|mande|envia|envie|quero|preciso|consultar|ver)(?: me)? (?:as? |minhas? )?)?guias?(?: do mes| desse mes)?$/.test(t)) return "GUIAS_MES";
    if (t === "guias em aberto") return "GUIAS_ABERTO";
    if (/^(quanto devo|dividas|debitos)$/.test(t)) return "QUANTO_DEVO";
    if (t === "documentos") return "DOCUMENTOS";
    if (pediuEquipeWhatsapp(texto)) return "EQUIPE";
    if (/^(mais opcoes|outras opcoes|outras|outros)$/.test(t)) return "MAIS";
    return null;
  }
  if (/\b(analisar|analise)\b.*\b(empresa|cnpj|negocio)\b/.test(t)) return "LEAD_ANALISAR";
  if (/\b(ja sou cliente|sou cliente|cliente altan)\b/.test(t)) return "LEAD_CLIENTE";
  if (/\b(falar|atendente|equipe|pessoa|humano|especialista)\b/.test(t)) return "LEAD_EQUIPE";
  return "LEAD_EQUIPE";
}

function competenciaAtual(agora) {
  const partes = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit",
  }).formatToParts(agora).map(({ type, value }) => [type, value]));
  return `${partes.year}-${partes.month}`;
}

async function carregarSessao(conversa, client) {
  if (!conversa?.portalClientId) return sessaoDoContato({ portalClientId: null });
  const contatos = await client.contatoWhatsapp.findMany({
    where: { portalClientId: conversa.portalClientId, ativo: true, ...(conversa.vinculoNumeroId ? { vinculoNumeroId: conversa.vinculoNumeroId } : {}), OR: [{ telefoneE164: conversa.telefoneE164 }, { waId: conversa.telefoneE164 }] },
    take: 2,
    select: { id: true, nome: true, userId: true, permissoesAssistente: true },
  });
  const contato = contatos.length === 1 ? contatos[0] : null;
  const vinculoRbac = contato?.userId
    ? await client.companyClientUser.findUnique({
      where: { companyId_userId: { companyId: conversa.portalClientId, userId: contato.userId } },
      select: { role: true, status: true },
    })
    : null;
  const usuario = contato?.userId ? await client.user.findUnique({ where: { id: contato.userId }, select: { id: true, status: true } }) : null;
  return sessaoDoContato({ portalClientId: conversa.portalClientId, contato, vinculoRbac, usuario });
}

const ferramentaLiberada = (sessao, nome) => definicoes(sessao).some((f) => f.name === nome);

export function opcoesIniciaisDoCliente(sessao) {
  // Quatro atalhos exigem lista; botões de resposta da Meta aceitam no máximo três.
  const opcoes = [
    ["quanto_devo", IDS_MENU_WHATSAPP.CLIENTE_GUIAS_ABERTO, "Guias em aberto"],
    ["preparar_emissao", IDS_MENU_WHATSAPP.CLIENTE_EMISSAO, "Emitir nota"],
    ["listar_documentos", IDS_MENU_WHATSAPP.CLIENTE_DOCUMENTOS, "Documentos"],
  ].filter(([nome]) => ferramentaLiberada(sessao, nome))
    .map(([, id, titulo]) => ({ id, titulo }));
  opcoes.push({ id: IDS_MENU_WHATSAPP.CLIENTE_MAIS, titulo: "Outras" });
  return opcoes;
}

export function linhasDoCliente(sessao) {
  const candidatas = [
    ["situacao_fiscal", IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL, "Situação fiscal", "Consultar o relatório fiscal salvo"],
    ["quanto_devo", IDS_MENU_WHATSAPP.CLIENTE_QUANTO_DEVO, "Quanto devo", "Guias liberadas ainda em aberto"],
    ["listar_notas", IDS_MENU_WHATSAPP.CLIENTE_NOTAS, "Notas do mês", "Consultar NFS-e emitidas"],
    ["consultar_faturamento", IDS_MENU_WHATSAPP.CLIENTE_FATURAMENTO, "Faturamento", "Ver quanto a empresa faturou no período"],
    ["preparar_recalculo", IDS_MENU_WHATSAPP.CLIENTE_RECALCULO, "Atualizar guia", "Atualização automática ou pelo contador"],
    ["preparar_cancelamento", IDS_MENU_WHATSAPP.CLIENTE_CANCELAMENTO, "Cancelar NFS-e", "Pedido com confirmação por código"],
  ];
  const linhas = candidatas.filter(([nome]) => ferramentaLiberada(sessao, nome))
    .map(([, id, titulo, descricao]) => ({ id, titulo, descricao }));
  linhas.push({ id: IDS_MENU_WHATSAPP.CLIENTE_CNPJ, titulo: "CNPJ da empresa", descricao: "Receber o número para copiar" });
  linhas.push({ id: IDS_MENU_WHATSAPP.CLIENTE_EQUIPE, titulo: "Falar com a equipe", descricao: "Encaminhar para atendimento humano" });
  return linhas;
}

function textoSituacao(resultado) {
  if (!resultado?.ok) return resultado?.mensagem || "Não consegui consultar a situação fiscal agora.";
  const data = resultado.relatorioDe || resultado.consultadaEm || "data não informada";
  if (resultado.enviado === true) return `Enviei o relatório fiscal salvo, de ${data}, em PDF. Ele mostra a situação naquela data; para atualizar, a equipe precisa fazer uma nova consulta.`;
  if (!resultado.situacao) return "Ainda não há um relatório fiscal disponível por aqui. A equipe precisa conferir a situação da empresa.";
  const situacoes = { EM_PARCELAMENTO: "há registro de parcelamento", REGULAR: "não foram indicadas pendências", IRREGULAR: "foram indicadas pendências" };
  const resumo = situacoes[resultado.situacao];
  return `Na consulta salva de ${data}${resumo ? `, ${resumo}` : ", há informações para a equipe conferir"}. Para saber a situação atual, a equipe precisa fazer uma nova consulta.`;
}

function textoQuantoDevo(resultado) {
  if (!resultado?.ok) return resultado?.mensagem || "Não consegui consultar as guias em aberto agora.";
  if (resultado.totalParcial) return `Encontrei ${resultado.quantidade} guia(s) liberada(s) em aberto. Os valores informados somam ${resultado.subtotalConhecidoFormatado}; ${resultado.semValor} guia(s) estão sem valor informado, então ainda não consigo afirmar o total. ${resultado.observacao || ""}`.trim();
  return resultado.quantidade
    ? `Há ${resultado.quantidade} guia(s) liberada(s) em aberto, no total de ${resultado.totalFormatado}. ${resultado.vencidas ? `${resultado.vencidas} já vencida(s).` : "Nenhuma está vencida."}`
    : resultado.observacao;
}

function textoNotas(resultado, competencia) {
  if (!resultado?.ok) return resultado?.mensagem || "Não consegui consultar as notas agora.";
  if (!resultado.notas?.length) return `Não encontrei NFS-e emitida em ${competencia}.`;
  return [`NFS-e emitidas em ${competencia}:`, ...resultado.notas.slice(0, 10).map((n) => `• nº ${n.numero || "não informado"} · ${n.valorFormatado} · ${n.outraParte || "tomador não informado"}`)].join("\n");
}

function textoDePreparacao(acao) {
  if (acao === "EMISSAO") return "Para emitir uma NFS-e, envie: CPF/CNPJ e nome do tomador, descrição do serviço, valor e competência. Nada será emitido sem a confirmação por código.";
  return "Diga o número da NFS-e, o motivo do cancelamento e uma justificativa de 15 a 255 caracteres. Nada será cancelado sem a confirmação por código.";
}

function mensagemLead(acao, agora) {
  if (acao === "LEAD_ANALISAR") {
    return "Envie o CNPJ e conte, em uma frase, seu objetivo ou dúvida. A equipe fará uma consulta inicial de dados públicos — isso não comprova regularidade fiscal — e continuará o atendimento por aqui.";
  }
  if (acao === "LEAD_CLIENTE") {
    return `Não localizei este número em uma empresa cliente. Envie o CNPJ da empresa para a equipe conferir o cadastro. ${expedienteDoEscritorio(agora, { encaminhamentoHumano: true }).mensagem}`;
  }
  return `Recebi sua mensagem e encaminhei para a equipe. ${expedienteDoEscritorio(agora, { encaminhamentoHumano: true }).mensagem}`;
}

async function marcarHandoff(conversa, agora, client) {
  return client.conversaWhatsapp.updateMany({
    where: { id: conversa.id, portalClientId: conversa.portalClientId, excluidaEm: null, atendidaPor: null, atendidaDesde: null },
    data: { atendidaDesde: agora },
  });
}

function vinculoExato(vinculo, portalClientId, contexto = null) {
  if (contexto?.portalClientId === portalClientId) return vinculo?.empresas?.some(e => e.portalClientId === portalClientId && !e.pessoaAmbigua);
  return vinculo?.situacao === SITUACOES.VINCULADO
    && vinculo.empresas?.length === 1
    && String(vinculo.empresas[0]?.portalClientId || "") === String(portalClientId || "");
}

function mensagemPosteriorAoCorte(mensagem, corte) {
  if (!corte) return true;
  const recebidaEm = new Date(mensagem?.registradaEm).getTime();
  return Number.isFinite(recebidaEm) && recebidaEm > new Date(corte).getTime();
}

/**
 * @returns `{ tratado }`. `false` deixa texto livre claro seguir para o assistente existente.
 */
export async function responderMenuWhatsapp(args = {}) {
  const conversaId = args.registro?.conversa?.id;
  if (!conversaId) return { tratado: false };
  const client = args.client || prisma;
  if (args.leaseExterno && typeof args.conferirLease === "function") return atenderMenu(args);
  const lease = await (args.adquirirLease || adquirirLease)(chaveLeaseResponsavel(args.registro.conversa), { client, ttlMs: 90000 });
  if (!lease) throw Object.assign(new Error("A conversa já está sendo atendida; o inbox tentará novamente."), { codigo: "FIO_OCUPADO" });
  let valido = true;
  const timer = setInterval(() => (args.renovarLease || renovarLease)(lease, { client }).then(ok => { valido = ok; }).catch(() => { valido = false; }), 20000);
  timer.unref?.();
  try {
    return await atenderMenu({ ...args, conferirLease: async () => {
      if (!valido || !await (args.renovarLease || renovarLease)(lease, { client })) throw Object.assign(new Error("A reserva da conversa expirou."), { codigo: "LEASE_PERDIDA" });
    } });
  } finally {
    clearInterval(timer);
    await (args.liberarLease || liberarLease)(lease, { client });
  }
}

async function atenderMenu({ registro, interacao = null, texto = null, agora = new Date(), logger = console, client = prisma, cloud = null, executar = executarFerramenta, conferirJanela = janelaDaConversa, resolverVinculo = resolverVinculoPorTelefone, conferirLease, textoLivreDisponivel = true, coleta = processarEmissaoGuiada, servicosColeta = {} } = {}) {
  const conversa = registro?.conversa;
  const mensagem = registro?.mensagem;
  const comercialPublico = entradaComercialPublica(registro);
  if (!conversa?.id || !mensagem?.id || mensagem.direcao === "out") return { tratado: false };
  if (conversa.atendidaPor || conversa.atendidaDesde) return { tratado: false, motivo: "ASSUMIDA_POR_HUMANO" };
  if (!mensagemPosteriorAoCorte(mensagem, conversa.automacaoInvalidadaEm)) return { tratado: false, motivo: "AUTOMACAO_INVALIDADA" };
  if (!comercialPublico && conversa.portalClientId && (conversa.escopoVerificado !== true || !vinculoExato(registro?.vinculo, conversa.portalClientId, registro.contexto))) {
    return { tratado: false, motivo: "SEM_ESCOPO_VERIFICADO" };
  }
  // Uma mensagem antiga do segmento não atribuído não recebe menu de lead se o número já passou
  // a identificar uma empresa. O segmento correto será usado na próxima mensagem do contato.
  if (!comercialPublico && !conversa.portalClientId && registro?.vinculo?.situacao === SITUACOES.VINCULADO) {
    return { tratado: false, motivo: "VINCULO_MUDOU" };
  }

  const turnoId = `menu:${mensagem.id}`;
  const saidaAnterior = await client.mensagemWhatsapp.findFirst({ where: { turnoIaId: turnoId, direcao: "out" } });
  if (saidaAnterior) {
    await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
    return { tratado: true, motivo: "SAIDA_ANTERIOR" };
  }

  const sessao = comercialPublico ? sessaoDoContato({ portalClientId: null }) : await carregarSessao(conversa, client);
  const cliente = Boolean(sessao.ok);
  const rascunhoPausado = cliente && conversa.atendimentoId
    ? await client.rascunhoEmissaoWhatsapp.findUnique({ where: { conversaId: conversa.id } }) : null;
  const avisoRascunho = rascunhoPausado?.estado?.status === "PAUSADO" && new Date(rascunhoPausado.expiraEm) > agora
    ? " Há uma emissão pausada desta empresa. Escreva “retomar” para continuar ou “nova emissão” para começar outra." : "";
  const idRecebido = String(interacao?.id || "").trim();
  const menuExplicito = !idRecebido && pediuMenuExplicitamente(texto);
  let acao = idRecebido ? ACAO_POR_ID[idRecebido] || "ID_DESCONHECIDO" : acaoDoTextoLivre(texto, { cliente });
  if (!comercialPublico && !idRecebido && registro.contexto?.resultado?.acaoOperacao === "EMISSAO") acao = "EMISSAO";
  const clienteId = idRecebido.startsWith("altan.client.");
  const leadId = idRecebido.startsWith("altan.lead.");
  if ((clienteId && !cliente) || (leadId && cliente)) acao = "ESCOPO_INVALIDO";
  const coletaAtiva = coletaComercialHabilitada(conversa.telefoneE164, { canal: registro.canal, canalId: conversa.canalId });
  let introducaoComercial = null;
  if (!cliente && coletaAtiva) {
    if (acao === "LEAD_ANALISAR" || acao === "ID_DESCONHECIDO") {
      introducaoComercial = acao === "ID_DESCONHECIDO"
        ? "Essa opção não está mais disponível. Escolha abaixo como podemos ajudar."
        : "Para orientar a análise, escolha abaixo a situação da empresa.";
      acao = "MENU";
    } else if (!idRecebido && texto?.trim() && acao === "LEAD_EQUIPE" && !pediuEquipeWhatsapp(texto) && !pedidoOperacionalComercial(texto)) {
      introducaoComercial = responderDuvidaComercial(texto)
        || "Posso ajudar com a abertura de uma empresa, a troca de contador ou uma empresa parada. Escolha uma opção ou conte o que precisa.";
      acao = "MENU";
    }
  }
  const consulta = cliente && acao !== "ESCOPO_INVALIDO"
    ? await resolverConsultaCliente({ texto, interacao, acaoMenu: acao, registro, client, agora }) : null;
  if (consulta) acao = "CONSULTA_CLIENTE";

  const whatsapp = await whatsappPorCanal(conversa, { cloud, client, log: logger });
  // O acolhimento não usa seleção de empresa, mas conserva a guarda da pessoa.
  const conversaDaGuarda = comercialPublico ? { ...conversa, atendimentoId: null } : conversa;
  const opcoesNoContexto = opcoes => vincularOpcoesAoContexto(opcoes, registro.contexto);
  let encaminhamentoDoMenu = false;
  const registroClient = client;
  const antesDeEnviar = async (ferramenta = null, assinatura = null, client = registroClient) => {
    await conferirLease();
    if (comercialPublico) {
      const canalAtual = await client.canalWhatsapp.findUnique({ where: { id: conversa.canalId } });
      if (!entradaComercialPublica({ ...registro, canal: canalAtual })) throw Object.assign(new Error("O canal comercial mudou durante o atendimento."), { codigo: "CANAL_ALTERADO" });
    }
    await conferirContextoResponsavel({ conversa: conversaDaGuarda, mensagem, contexto: comercialPublico ? null : registro.contexto, client, resolverVinculo, permitirHandoffEm: encaminhamentoDoMenu ? agora : null });
    const atual = await client.conversaWhatsapp.findUnique({ where: { id: conversa.id } });
    if (!atual || atual.excluidaEm || atual.atendidaPor || (atual.atendidaDesde && (!encaminhamentoDoMenu || new Date(atual.atendidaDesde).getTime() !== agora.getTime())) || atual.portalClientId !== conversa.portalClientId
      || (atual.canalId || null) !== (conversa.canalId || null) || (atual.vinculoNumeroId || null) !== (conversa.vinculoNumeroId || null)
      || !mensagemPosteriorAoCorte(mensagem, atual.automacaoInvalidadaEm)) {
      throw Object.assign(new Error("A conversa mudou antes da resposta do menu."), { codigo: "AUTOMACAO_INVALIDADA" });
    }
    if (!comercialPublico && atual.portalClientId) {
      if (atual.escopoVerificado !== true || !vinculoExato(await resolverVinculo(atual.telefoneE164, { client }), atual.portalClientId, registro.contexto)) {
        throw Object.assign(new Error("O vínculo deste número mudou antes da resposta do menu."), { codigo: "ACESSO_REVOGADO" });
      }
    }
    // A assinatura também protege menus e respostas sem ferramenta: um vínculo criado, removido
    // ou tornado ambíguo enquanto o webhook era processado não pode receber opções calculadas com
    // o acesso antigo. Quando há ferramenta, além da assinatura, ela precisa continuar liberada.
    if (!comercialPublico && assinatura !== null) {
      const sessaoAtual = await carregarSessao(atual, client);
      const atualAssinada = JSON.stringify({ ok: sessaoAtual.ok, userId: sessaoAtual.userId, papel: sessaoAtual.papel, permissoes: [...(sessaoAtual.permissoesAssistente || [])].sort() });
      if (atualAssinada !== assinatura || (ferramenta && !ferramentaLiberada(sessaoAtual, ferramenta))) {
        throw Object.assign(new Error("O acesso deste número mudou antes da resposta do menu."), { codigo: "ACESSO_REVOGADO" });
      }
    }
    const janela = await conferirJanela(conversa.id, new Date());
    if (janela.situacao !== SITUACOES_JANELA.ABERTA) throw Object.assign(new Error("A janela de atendimento fechou."), { codigo: "FORA_DA_JANELA" });
  };
  const assinatura = JSON.stringify({ ok: sessao.ok, userId: sessao.userId, papel: sessao.papel, permissoes: [...(sessao.permissoesAssistente || [])].sort() });
  const encaminhar = async (motivo = 'Cliente solicitou atendimento da equipe', { aoPersistir, origem = { tipo: 'HANDOFF_MENSAGEM' } } = {}) => {
    const handoffClient = clienteHandoffSuporte(client);
    await antesDeEnviar(null, assinatura);
    const registrar = async tx => {
      const suporte = (IA_SUPORTE_OPENAI || ['RECALCULO_GUIA', 'DOCUMENTO_INDISPONIVEL'].includes(origem.tipo)
        || (origem.tipo === 'HANDOFF_MENSAGEM' && origem.ferramenta === 'preparar_recalculo')) && !comercialPublico && conversa.portalClientId
        ? await registrarEncaminhamentoSuporte({ conversa, mensagem, motivo, origem, client: tx, agora }) : null;
      await aoPersistir?.(tx, suporte);
    };
    const r = conversaDaGuarda.atendimentoId || conversaDaGuarda.vinculoNumeroId
      ? await encaminharResponsavelParaEquipe({ conversa: conversaDaGuarda, mensagem, contexto: comercialPublico ? null : registro.contexto, client: handoffClient, quando: agora,
        aoEncaminhar: registrar })
      : await handoffClient.$transaction(async tx => {
        const mudou = await marcarHandoff(conversa, agora, tx);
        if (mudou.count) await registrar(tx);
        return mudou;
      });
    if (!r.count) throw Object.assign(new Error("A conversa mudou antes do encaminhamento."), { codigo: "AUTOMACAO_INVALIDADA" });
    encaminhamentoDoMenu = true;
  };
  const enviar = async ({ tipo = "text", corpo, ferramenta = null, chamada, idTurno = turnoId, contextoConsulta, documentoGuia }) => enviarMensagemRastreada({
    conversa, tipo, corpo, autor: "SISTEMA", turnoIaId: idTurno, client, contextoConsulta, documentoGuia: documentoGuia ? { ...documentoGuia, mensagemEntradaId: mensagem.id } : null,
    antesDeEnviar: () => antesDeEnviar(ferramenta, assinatura), enviar: chamada,
  });

  if (!comercialPublico && idRecebido.startsWith('altan.payment.recalculate.')) {
    const resultado = await recalcularGuiaWhatsapp({ id: idRecebido, conversa, mensagem, client, cloud: whatsapp, enviar,
      agora, encaminhar, conferirAcesso: () => antesDeEnviar(null, assinatura) });
    await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
    return resultado;
  }

  // Declaração vinculada ao destinatário da guia: não concede acesso geral ao portal.
  if (!comercialPublico && (ehInteracaoPagamento(idRecebido) || await fluxoPagamentoAtual(client, conversa, agora))) {
    const confirmacao = await confirmarPagamentoWhatsapp({ id: idRecebido, conversa, mensagem, client, agora, conferirAcesso: tx => antesDeEnviar(null, assinatura, tx) });
    if (confirmacao) {
    await enviar({ tipo: confirmacao.botoes?.length ? 'interactive' : 'text', corpo: confirmacao.texto,
      chamada: () => confirmacao.botoes?.length
        ? whatsapp.enviarBotoes({ telefone: conversa.telefoneE164, texto: confirmacao.texto, botoes: confirmacao.botoes })
        : whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: confirmacao.texto }) });
    await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
    return { tratado: true, acao: 'CONFIRMAR_PAGAMENTO' };
    }
  }

  // No canal operacional, um contato de empresa sem RBAC segue para conferência.
  // No comercial, qualquer pessoa pode tratar um novo serviço sem acessar dados fiscais.
  if (!comercialPublico && conversa.portalClientId && !cliente) {
    const corpo = `${fraseSemSessao(sessao.motivo)} ${expedienteDoEscritorio(agora, { encaminhamentoHumano: true }).mensagem}`;
    await encaminhar();
    await enviar({ corpo, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
    await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
    return { tratado: true, motivo: "SEM_SESSAO_CLIENTE", acao: "EQUIPE" };
  }

  // A coleta tem prioridade sobre orçamento/flag do modelo e permanece no piloto do menu.
  if (cliente && ferramentaLiberada(sessao, "preparar_emissao") && !registro.contexto?.resultado?.menuDesatualizado) {
    const pausar = ["EQUIPE", "MENU", "MAIS", "GUIAS_MES", "GUIAS_ABERTO", "SITUACAO_FISCAL", "QUANTO_DEVO", "NOTAS", "DOCUMENTOS", "RECALCULO", "CANCELAMENTO", "CONSULTA_CLIENTE"].includes(acao);
    const guiada = await coleta({ conversa, mensagem, sessao, texto: texto || "", interacao, iniciar: acao === "EMISSAO", pausar,
      retomarComTexto: registro.contexto?.resultado?.retomarColeta ? registro.contexto.resultado.textoRetomada : null,
      agora, client, executar, servicos: servicosColeta, log: logger, conferirAcesso: () => antesDeEnviar("preparar_emissao", assinatura) });
    if (guiada.tratado) {
      if (emissaoConfirmada(guiada.resultado)) {
        try {
          if (!ferramentaLiberada(sessao, 'danfse_da_nota')) throw Object.assign(new Error('DANFSe não liberado para este contato.'), { codigo: 'ACESSO_REVOGADO' });
          await enviarDanfseWhatsapp({ conversa, notaId: guiada.resultado.nfseId, acaoId: guiada.acaoId,
            mensagemEntradaId: mensagem.id, client, cloud: whatsapp, turnoIaId: turnoId,
            ...(servicosColeta.gerarDanfseDaNota ? { gerar: servicosColeta.gerarDanfseDaNota } : {}),
            conferirAcesso: () => antesDeEnviar('danfse_da_nota', assinatura) });
        } catch {
          guiada.texto += ' A nota permanece emitida, mas a entrega do DANFSe precisa de conferência pela equipe. Não solicite outra emissão para obter o PDF.';
          guiada.filaHumana = true;
        }
      }
      if (guiada.filaHumana) await encaminhar();
      const corpo = rotularEmpresa(guiada.texto, conversa, "Empresa emissora");
      const opcoes = corpo.length <= 1024 ? (guiada.opcoes || []).slice(0, 10).map((o, i) => ({ ...o, titulo: `${i + 1}. ${o.titulo}` })) : [];
      await enviar({ corpo, ferramenta: "preparar_emissao", tipo: opcoes.length ? "interactive" : "text", chamada: () => opcoes.length > 3
        ? whatsapp.enviarLista({ telefone: conversa.telefoneE164, texto: corpo, tituloBotao: "Escolher", tituloSecao: "Emissão", linhas: opcoes.map(o => ({ ...o, titulo: o.titulo.slice(0, 24) })) })
        : opcoes.length ? whatsapp.enviarBotoes({ telefone: conversa.telefoneE164, texto: corpo, botoes: opcoes.map(o => ({ ...o, titulo: o.titulo.slice(0, 20) })) })
          : whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
      await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
      return { tratado: true, motivo: guiada.motivo, acao: "EMISSAO_GUIADA" };
    }
  }
  if (consulta) {
    await atenderConsultaCliente({ pedido: consulta, registro, sessao, agora, executar, client, cloud: whatsapp, enviar,
      antesDeEnviar: nome => antesDeEnviar(nome, assinatura), permitida: nome => ferramentaLiberada(sessao, nome),
      vincularOpcoes: opcoesNoContexto, rotular: corpo => rotularEmpresa(corpo, conversa), encaminhar });
    await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
    return { tratado: true, motivo: "CONSULTA_SEM_IA", acao: consulta.acao === "GUIAS" ? "GUIAS_MES" : consulta.acao };
  }
  if (cliente && !idRecebido && !menuExplicito && acao !== "EQUIPE" && textoLivreDisponivel) {
    const pendente = await client.acaoPendenteWhatsapp.findFirst({ where: { conversaId: conversa.id, status: "pendente" }, select: { id: true } });
    if (pendente) return { tratado: false, motivo: "PEDIDO_AGUARDANDO_CONFIRMACAO" };
  }
  if (!acao && cliente && texto?.trim() && !textoLivreDisponivel) acao = "EQUIPE";
  if (!acao && cliente && texto?.trim()) {
    const recente = await client.mensagemWhatsapp.findFirst({ where: { conversaId: conversa.id, direcao: "out", tipo: "interactive", registradaEm: { gte: new Date(agora.getTime() - 86400000) } }, select: { id: true } });
    const inicioAnterior = await client.mensagemWhatsapp.findFirst({ where: { turnoIaId: `menu-inicio:${mensagem.id}`, direcao: "out" }, select: { id: true } });
    if (!recente && !inicioAnterior) acao = "INICIO_LIVRE";
  }
  if (!acao) return { tratado: false };

  if (acao === "INICIO_LIVRE") {
    const corpo = `Olá${sessao.contatoNome ? `, ${sessao.contatoNome}` : ""}! Vou atender seu pedido. Estas opções também estão disponíveis:`;
    await enviar({ tipo: "interactive", corpo, idTurno: `menu-inicio:${mensagem.id}`, chamada: () => whatsapp.enviarLista({ telefone: conversa.telefoneE164, texto: corpo, linhas: opcoesNoContexto(opcoesIniciaisDoCliente(sessao)), tituloBotao: "Ver opções", tituloSecao: "Atendimento", rodape: "Pode continuar escrevendo normalmente." }) });
    return { tratado: false, motivo: "INICIO_LIVRE", inicioExibido: true };
  } else if (acao === "MENU") {
    const recente = await client.mensagemWhatsapp.findFirst({
      where: { conversaId: conversa.id, direcao: "out", tipo: "interactive", registradaEm: { gte: new Date(agora.getTime() - 24 * 60 * 60 * 1000) } },
      select: { id: true },
    });
    if (recente && !menuExplicito && cliente) {
      const corpo = rotularEmpresa(`Olá! Como posso ajudar? Pode escrever seu pedido por aqui.${avisoRascunho}`, conversa);
      await enviar({ corpo, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
    } else if (cliente) {
      const linhas = opcoesNoContexto(opcoesIniciaisDoCliente(sessao));
      const corpo = rotularEmpresa(registro.contexto?.resultado?.menuDesatualizado
        ? `Esse menu é de uma seleção anterior. Estas são as opções da empresa atual.${avisoRascunho}`
        : `Olá${sessao.contatoNome ? `, ${sessao.contatoNome}` : ""}. Como posso ajudar?${avisoRascunho}`, conversa);
      await enviar({ tipo: "interactive", corpo, chamada: () => whatsapp.enviarLista({ telefone: conversa.telefoneE164, texto: corpo, linhas, tituloBotao: "Ver opções", tituloSecao: "Atendimento", rodape: "Você também pode escrever seu pedido." }) });
    } else {
      const botoes = [
        { id: IDS_MENU_WHATSAPP.LEAD_ANALISAR, titulo: "Analisar empresa" },
        { id: IDS_MENU_WHATSAPP.LEAD_CLIENTE, titulo: "Já sou cliente" },
        { id: IDS_MENU_WHATSAPP.LEAD_EQUIPE, titulo: "Falar com a equipe" },
      ];
      const corpo = introducaoComercial || "Olá! Como a Altan pode ajudar?";
      if (coletaAtiva) {
        const linhas = [
          { id: "altan.comercial.abertura.v1", titulo: "Abrir uma empresa" },
          { id: "altan.comercial.transferencia.v1", titulo: "Trocar de contador" },
          { id: "altan.comercial.planejamento.v1", titulo: "Planejamento tributário" },
          { id: "altan.comercial.inativa.v1", titulo: "Regularizar empresa" },
          { id: IDS_MENU_WHATSAPP.LEAD_EQUIPE, titulo: "Falar com a equipe" },
        ];
        await enviar({ tipo: "interactive", corpo, chamada: () => whatsapp.enviarLista({ telefone: conversa.telefoneE164, texto: corpo, linhas, tituloBotao: "Ver opções", tituloSecao: "Atendimento", rodape: "Você também pode escrever seu pedido." }) });
      } else {
        await enviar({ tipo: "interactive", corpo, chamada: () => whatsapp.enviarBotoes({ telefone: conversa.telefoneE164, texto: corpo, botoes, rodape: "Você também pode escrever seu pedido." }) });
      }
    }
  } else if (!cliente) {
    const final = ["LEAD_ANALISAR", "LEAD_CLIENTE", "LEAD_EQUIPE"].includes(acao) ? acao : "LEAD_EQUIPE";
    const corpo = comercialPublico && ["LEAD_CLIENTE", "LEAD_EQUIPE"].includes(final)
      ? `Vou chamar a equipe para continuar seu atendimento por aqui. ${avisoAtendimentoComercial(agora)}`
      : mensagemLead(final, agora);
    if (["LEAD_CLIENTE", "LEAD_EQUIPE"].includes(final)) await encaminhar();
    await enviar({ corpo, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
  } else if (acao === "MAIS") {
    const linhas = opcoesNoContexto(linhasDoCliente(sessao));
    const corpo = rotularEmpresa(`Como posso ajudar? Escolha uma opção ou escreva seu pedido.${avisoRascunho}`, conversa);
    await enviar({ tipo: "interactive", corpo, chamada: () => whatsapp.enviarLista({ telefone: conversa.telefoneE164, texto: corpo, tituloBotao: "Ver opções", tituloSecao: "Atendimento", linhas }) });
  } else if (acao === "EQUIPE") {
    const corpo = `Encaminhei sua mensagem para a equipe. ${expedienteDoEscritorio(agora, { encaminhamentoHumano: true }).mensagem}`;
    await encaminhar();
    await enviar({ corpo, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
  } else if (["EMISSAO", "CANCELAMENTO"].includes(acao)) {
    const ferramenta = FERRAMENTA_POR_ACAO[acao];
    const corpo = ferramentaLiberada(sessao, ferramenta)
      ? textoDePreparacao(acao)
      : "Este número não está autorizado a usar essa função. A equipe pode revisar o acesso no cadastro do contato.";
    await enviar({ corpo, ferramenta: ferramentaLiberada(sessao, ferramenta) ? ferramenta : null, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
  } else if (["SITUACAO_FISCAL", "QUANTO_DEVO", "NOTAS"].includes(acao)) {
    const ferramenta = FERRAMENTA_POR_ACAO[acao];
    if (!ferramentaLiberada(sessao, ferramenta)) {
      const corpo = "Este número não está autorizado a consultar essa informação. A equipe pode revisar o acesso no cadastro do contato.";
      await enviar({ corpo, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
    } else {
      const competencia = competenciaAtual(agora);
      const input = acao === "NOTAS" ? { competencia, direcao: "emitidas" } : {};
      // Revalida imediatamente antes da leitura, além da revalidação feita antes da resposta.
      await antesDeEnviar(ferramenta, assinatura);
      const resultado = await executar(ferramenta, input, {
        sessao, conversa, prisma: client, agora, janela: { aberta: true }, log: logger,
        ...(acao === "SITUACAO_FISCAL" ? { enviarDocumento: async ({ conteudo, nomeArquivo, legenda, mimeType }) => enviar({
          tipo: "document", corpo: legenda || nomeArquivo, ferramenta,
          chamada: () => whatsapp.enviarDocumento({ telefone: conversa.telefoneE164, conteudo, nomeArquivo, legenda, mimeType }),
        }) } : {}),
      });
      const resposta = acao === "SITUACAO_FISCAL" ? textoSituacao(resultado)
          : acao === "QUANTO_DEVO" ? textoQuantoDevo(resultado)
            : textoNotas(resultado, competencia);
      const corpo = rotularEmpresa(resposta, conversa);
      await enviar({ corpo, ferramenta, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
    }
  } else {
    const corpo = "Essa opção não é válida ou expirou. Escreva “menu” para ver as opções disponíveis.";
    await enviar({ corpo, chamada: () => whatsapp.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
  }

  await client.mensagemWhatsapp.updateMany({ where: { id: mensagem.id, respondidaPelaIaEm: null }, data: { respondidaPelaIaEm: new Date() } });
  return { tratado: true, motivo: idRecebido ? "MENU_INTERATIVO" : "MENU_TEXTO", acao };
}

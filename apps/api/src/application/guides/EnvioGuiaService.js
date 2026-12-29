import { dasMensal } from '../../modules/fiscal/publicPgdas.js';
import { coordenarEnvioDas, exigirEnvioDasNaoCancelado } from '../../composition/envioDas.js';
import { exigirCustodiaDasVigente } from '../../composition/custodiaSn.js';
import { travarGuiaArrecadatoria } from './lib/documentoNaoArrecadatorio.js';
// O ESTADO DE ENVIO DE UMA GUIA — agora por canal.
//
// ⚠ POR QUE ESTA CAMADA EXISTE
// Até aqui quem respondia "esta guia foi enviada?" era `Guide.emailStatus`. Não era um detalhe do
// e-mail: é dele que `guideCompliance.resolveNode` deriva o estado `enviada`, e daí saem o chip da
// listagem, o selo "Guias concluídas" e a barra de progresso. Funcionava com UM canal.
//
// Com o WhatsApp, um campo só não representa "enviada por WhatsApp, ainda não por e-mail" — e o
// contador pode escolher "Ambos". Daqui em diante `envios_guia` é a fonte da verdade do ENVIO, e
// `emailStatus` continua existindo como detalhe de transporte do e-mail (o worker segue escrevendo
// nele, e o backfill garante que nada nasce sem histórico).

import { prisma } from "../../infrastructure/db/prisma.js";
import { randomUUID } from "node:crypto";
import { entregaExternaVigente } from './EntregaExternaGuiaService.js';

const transacao = (client, executar) => typeof client.$transaction === "function" ? client.$transaction(executar) : executar(client);

export const CANAL = Object.freeze({ EMAIL: "EMAIL", WHATSAPP: "WHATSAPP", EXTERNO: "EXTERNO" });

/** Estados que bloqueiam repetição automática; WhatsApp enviado significa aceite, não entrega. */
export const STATUS_TERMINAL = Object.freeze(["enviado", "entregue", "lido"]);

/**
 * A guia foi enviada?
 *
 * ⚠ TERMINAL EM QUALQUER CANAL BASTA. Se foi por e-mail e o WhatsApp falhou, ela chegou — cobrar
 * o segundo canal seria transformar uma escolha de conveniência em pendência. O contrário também
 * vale: enviada só por WhatsApp é enviada.
 */
export function foiEnviada(envios) {
  return (envios || []).some((e) => STATUS_TERMINAL.includes(String(e.status)) || e.canal === 'EXTERNO' && e.status === 'declarado_externo' && e.entregaExterna);
}

/**
 * A mesma pergunta, tolerando guia que ainda não foi convertida pelo backfill.
 *
 * ⚠ POR QUE ESTE CAMINHO EXISTE
 * Entre o deploy e o `backfill-envio-guia.mjs` há uma janela: a tabela está vazia e o código já lê
 * dela. Sem esta tolerância, nessa janela a carteira INTEIRA aparece como não enviada — e o
 * contador reenvia guias que o cliente já recebeu. Depender de "rodar o script rápido" seria trocar
 * uma garantia por uma corrida.
 *
 * Não é invenção: `emailStatus: SENT` é exatamente o dado que o backfill converteria. A tolerância
 * só vale quando NÃO existe nenhum envio registrado — assim que houver um, ele manda, e uma guia
 * cujo e-mail falhou mas o WhatsApp entregou continua sendo lida corretamente pelos envios.
 *
 * É caminho de TRANSIÇÃO: depois do backfill rodado em todos os ambientes, ele fica inerte.
 */
export function foiEnviadaComLegado(envios, guideLegado) {
  if (envios && envios.length) return foiEnviada(envios);
  return String(guideLegado?.emailStatus || "").toUpperCase() === "SENT";
}

/** Canais com envio registrado, usando a mesma regra de legado do estado da guia. */
export function canaisEnviadosComLegado(envios, guideLegado) {
  if (!envios?.length) return foiEnviadaComLegado(envios, guideLegado) ? [CANAL.EMAIL] : [];
  return Object.values(CANAL).filter(canal => envios.some(e => e.canal === canal && foiEnviada([e])));
}

/** O envio mais "adiantado" — é o que o popover do chip mostra. */
export function envioParaExibir(envios) {
  const ordem = { lido: 4, entregue: 3, declarado_externo: 2, enviado: 2, enviando: 1, pendente: 0, falhou: -1 };
  return (envios || [])
    .slice()
    .sort((a, b) => (ordem[b.status] ?? -2) - (ordem[a.status] ?? -2))[0] || null;
}

/**
 * Registra a intenção de enviar. Idempotente por `(guideId, canal)` — é o que faz reexecutar o
 * lote não redisparar nada.
 *
 * Devolve `{ envio, jaEnviado }`: quem chama precisa saber que não deve mandar de novo, e o painel
 * de revisão do lote precisa mostrar "já enviada" em vez de fingir que vai enviar.
 */
export async function registrarEnvio({ guideId, canal, destino, reenviar = false, tx = prisma }) {
  if (typeof tx.$transaction === "function") return tx.$transaction(client => registrarEnvio({ guideId, canal, destino, reenviar, tx: client }));
  const guiaFiscal = await tx.guide.findFirst({where:{id:String(guideId)}});
  if (dasMensal(guiaFiscal)) { await coordenarEnvioDas(tx,[guiaFiscal]); await exigirEnvioDasNaoCancelado(await tx.guide.findUnique({where:{id:guiaFiscal.id}}),tx); await exigirCustodiaDasVigente(guiaFiscal,tx); }
  exigirDarfDisponivel(await travarGuiaArrecadatoria(tx, guideId));
  // ⚠ A CHAVE INCLUI O DESTINO desde 05/09/2026: mandar a mesma guia para OUTRO telefone não é
  // repetir, é outro destinatário. `destino` nulo é a linha LEGADA (ver `linhaLegadoDoEmail`).
  const alvo = destino || null;
  const chave = { guideId: String(guideId), canal, destino: alvo };
  const existente = await tx.envioGuia.findFirst({ where: chave });
  if (existente && ["enviando", "indeterminado", "pendente"].includes(existente.status)) {
    return { envio: existente, jaEnviado: false, emAndamento: existente.status !== "pendente" };
  }
  if (existente && STATUS_TERMINAL.includes(existente.status)) {
    // ⚠ REENVIAR É DECISÃO DO CONTADOR, e ele a toma depois de a tela dizer que a guia já foi
    // (decisão do dono, 05/09/2026). Sem o pedido explícito, o comportamento é o de antes: recusa.
    // ⚠ O LOTE NUNCA passa `reenviar` — é o que impede a carteira inteira de sair duas vezes num
    // clique. Quem passa é o envio POR GUIA.
    if (!reenviar) return { envio: existente, jaEnviado: true };
  }
  if (existente) {
    // A linha mostra a tentativa atual; erros anteriores permanecem no histórico de tentativas.
    const r = await tx.envioGuia.updateMany({
      where: { id: existente.id, status: existente.status, updatedAt: existente.updatedAt },
      data: { status: "pendente", erroCodigo: null, erroMensagemUsuario: null },
    });
    const envio = await tx.envioGuia.findFirst({ where: chave });
    return { envio, ...(r.count === 1 && reenviar && STATUS_TERMINAL.includes(existente.status) ? { anterior:existente } : {}), jaEnviado: false, emAndamento: r.count !== 1 && envio?.status !== "pendente", reenvio: r.count === 1 && STATUS_TERMINAL.includes(existente.status) };
  }
  try {
    const envio = await tx.envioGuia.create({ data: { ...chave, status: "pendente" } });
    return { envio, jaEnviado: false };
  } catch (err) {
    if (err?.code !== "P2002") throw err;
    const envio = await tx.envioGuia.findFirst({ where: chave });
    if (!envio) throw err;
    return { envio, jaEnviado: STATUS_TERMINAL.includes(envio.status), emAndamento: envio.status !== "pendente" };
  }
}

/**
 * RESERVA O ENVIO PARA ESTA TENTATIVA — e devolve se conseguiu.
 *
 * ⚠ NÃO É UM `update` SIMPLES, E A DIFERENÇA É A CORRIDA. `registrarEnvio` é check-then-act: entre
 * o `findUnique` e o `upsert` cabe outra requisição (duplo clique no botão, ou o lote rodando junto
 * do envio individual da mesma guia). As duas passariam pela verificação de "já enviado" antes de
 * qualquer uma escrever, e a guia sairia DUAS VEZES para o cliente.
 *
 * O idioma é o mesmo que este projeto já usa nas baixas (`updateMany` condicional dentro do estado
 * anterior, seguido de `count === 1`): quem conseguir mover `pendente → enviando` é quem manda; a
 * segunda tentativa recebe `false` e desiste **antes** de gastar upload e mensagem.
 *
 * `pendente` é o único estado que autoriza — é exatamente o que `registrarEnvio` acabou de gravar.
 * `enviando` não autoriza (há um envio em curso), e os terminais já foram barrados lá em cima.
 */
export async function marcarEnviando(envioId, tx = prisma) {
  return transacao(tx, async (client) => {
    const envioAtual = await client.envioGuia.findFirst({ where: { id: String(envioId) } });
    if (!envioAtual) return { reservado: false, tentativaId: null };
    const guiaFiscal = await client.guide.findFirst({where:{id:envioAtual.guideId}});
    if (dasMensal(guiaFiscal)) { await coordenarEnvioDas(client,[guiaFiscal]); await exigirEnvioDasNaoCancelado(await client.guide.findUnique({where:{id:guiaFiscal.id}}),client); await exigirCustodiaDasVigente(guiaFiscal,client); }
    exigirDarfDisponivel(await travarGuiaArrecadatoria(client, envioAtual.guideId));
    const tentativaId = randomUUID();
    const r = await client.envioGuia.updateMany({
      where: { id: String(envioId), status: "pendente" },
      data: {
        status: "enviando", tentativas: { increment: 1 }, tentativaAtualId: tentativaId,
        providerMessageId: null, enviadoEm: null, entregueEm: null, lidoEm: null,
        erroCodigo: null, erroMensagemUsuario: null, proximaTentativaEm: null,
      },
    });
    if (r.count !== 1) return { reservado: false, tentativaId: null };
    await client.envioGuiaTentativa.create({ data: { id: tentativaId, envioGuiaId: String(envioId), status: "enviando" } });
    return { reservado: true, tentativaId };
  });
}

/**
 * A LINHA DE ENVIO QUE O HISTÓRICO DE E-MAIL DESTA GUIA JÁ PROVA — ou `null`. PURA.
 *
 * ⚠⚠ ESTA FUNÇÃO EXISTE POR CAUSA DA ARMADILHA MAIS CARA DESTA TABELA, e ela merece ser lida
 * inteira antes de qualquer mexida aqui.
 *
 * `foiEnviadaComLegado` desliga a tolerância na PRIMEIRA linha que existir para a guia
 * (`if (envios && envios.length)`). Enquanto ninguém escrevia em `envios_guia`, toda guia valia
 * pelo `emailStatus` antigo e a tela estava correta. O envio por WhatsApp é o **primeiro escritor
 * de produção** desta tabela — e, sem cuidado, ele produziria exatamente o estrago que o backfill
 * produziria:
 *
 *   guia já enviada por e-mail (`emailStatus: SENT`, nenhuma linha em `envios_guia`)
 *   → alguém tenta mandá-la também por WhatsApp e a Meta recusa
 *   → passa a existir UMA linha (`WHATSAPP/falhou`)
 *   → a tolerância se desliga e a guia vira **não enviada** — apesar de o cliente TER recebido.
 *
 * Card do dashboard eternamente aberto, "✓ Guias concluídas" que nunca condensa.
 *
 * A saída não é enfraquecer a tolerância (ela é o que segura a carteira inteira): é **trazer o
 * legado junto** no instante em que a guia é tocada. Quem liga a tabela para uma guia materializa,
 * na mesma transação, o que o e-mail dela já provava.
 *
 * ⚠ **SÓ `SENT` VIRA LINHA — e é aí que isto difere do backfill.** O backfill converte TODOS os
 * estados (`PENDING`/`SENDING` → `pendente`, `ERROR` → `falhou`), e é essa conversão que congela em
 * "não enviada" toda guia que estivesse pendente no instante em que ele roda. Aqui, um estado que
 * não seja `SENT` **não gera linha nenhuma**: a resposta do legado para ele já era "não enviada",
 * então não há nada a preservar e não se inventa histórico. A consequência é uma invariante que dá
 * para provar: **tocar uma guia por WhatsApp nunca rebaixa a resposta do `guideCompliance`.**
 *
 * ⚠ `destino` fica NULO de propósito. O destino é do ENVIO, não do cadastro — e para um e-mail
 * enviado antes desta tabela existir ninguém sabe para onde foi. Copiar o
 * `guideNotificationEmail` de hoje afirmaria um endereço que pode ter mudado desde então.
 */
export function linhaLegadoDoEmail(guide) {
  if (String(guide?.emailStatus || "").toUpperCase() !== "SENT") return null;
  return {
    guideId: String(guide.id),
    canal: CANAL.EMAIL,
    status: "enviado",
    destino: null,
    enviadoEm: guide.emailSentAt || null,
    tentativas: Number(guide.emailAttempts || 0),
  };
}

/**
 * Grava a linha acima se ainda não existir, protegida pelo índice parcial de legado sem destino.
 *
 * Devolve `{ materializou }` — o chamador registra isso no log/resposta, porque é uma escrita que
 * ninguém pediu explicitamente e que muda o que a tela responde sobre aquela guia.
 */
export async function materializarEnvioDeEmailLegado(guide, tx = prisma) {
  const linha = linhaLegadoDoEmail(guide);
  if (!linha) return { materializou: false };
  // ⚠ `findFirst` com `destino: null`, não `findUnique`: a chave passou a incluir o destino, e a
  // linha legada é justamente a que não tem um. Quem garante que ela é única é o índice PARCIAL da
  // migration `20260905150000` — este `if` é a leitura, o índice é a garantia.
  const existente = await tx.envioGuia.findFirst({
    where: { guideId: linha.guideId, canal: linha.canal, destino: null },
  });
  if (existente) return { materializou: false };
  try {
    await tx.envioGuia.create({ data: linha });
    return { materializou: true };
  } catch (err) {
    if (err?.code !== "P2002") throw err;
    return { materializou: false };
  }
}

export async function marcarEnviado({ envioId, providerMessageId, tentativaId }, tx = prisma) {
  if (tentativaId) {
    return finalizarTentativa({ envioId, tentativaId, status: "enviado", providerMessageId, aceitoEm: new Date() }, tx);
  }
  return tx.envioGuia.update({
    where: { id: String(envioId) },
    data: {
      status: "enviado",
      providerMessageId: providerMessageId || null,
      enviadoEm: new Date(),
      erroCodigo: null,
      erroMensagemUsuario: null,
      proximaTentativaEm: null,
    },
  });
}

/**
 * ⚠ O erro chega aqui JÁ TRADUZIDO. Código cru da Meta não passa deste ponto: a tela mostra o que
 * o contador tem que fazer, não um número. Mesma lição do `validation_failed`, que exibia o código
 * e escondia o campo.
 */
export async function marcarFalhou({ envioId, codigo, mensagemUsuario, proximaTentativaEm, tentativaId }, tx = prisma) {
  if (tentativaId) return finalizarTentativa({ envioId, tentativaId, status: "falhou", erroCodigo: codigo, erroMensagemUsuario: mensagemUsuario }, tx);
  return tx.envioGuia.update({
    where: { id: String(envioId) },
    data: {
      status: "falhou",
      erroCodigo: codigo ? String(codigo) : null,
      erroMensagemUsuario: mensagemUsuario || null,
      proximaTentativaEm: proximaTentativaEm || null,
    },
  });
}

// A negativa do servidor fica na trilha da tentativa. Não rebaixa uma entrega já aceita.
export async function registrarRecusaDeAcesso({ envioId, tentativaId, anterior }, tx = prisma) {
  return transacao(tx, async client => {
    const where = { id:String(envioId), tentativaAtualId:tentativaId, status:'enviando' };
    const audit = { status:'falhou', erroCodigo:'forbidden', erroMensagemUsuario:'Tentativa recusada por falta de autorização.' };
    const atualizada = await client.envioGuiaTentativa.updateMany({
      where:{ id:tentativaId, envioGuiaId:String(envioId), status:'enviando' }, data:audit,
    });
    if (!atualizada.count) return;
    const restaurar = anterior?.id === envioId && STATUS_TERMINAL.includes(anterior.status);
    await client.envioGuia.updateMany({ where, data:restaurar ? {
      status:anterior.status, tentativaAtualId:anterior.tentativaAtualId, tentativas:anterior.tentativas,
      providerMessageId:anterior.providerMessageId, enviadoEm:anterior.enviadoEm,
      entregueEm:anterior.entregueEm, lidoEm:anterior.lidoEm,
      erroCodigo:anterior.erroCodigo, erroMensagemUsuario:anterior.erroMensagemUsuario,
      proximaTentativaEm:anterior.proximaTentativaEm,
    } : { ...audit, proximaTentativaEm:null } });
  });
}

export async function marcarIndeterminado({ envioId, tentativaId, providerMessageId, mensagemUsuario }, tx = prisma) {
  return finalizarTentativa({ envioId, tentativaId, status: "indeterminado", providerMessageId,
    erroCodigo: "ENVIO_INDETERMINADO", erroMensagemUsuario: mensagemUsuario }, tx);
}

async function finalizarTentativa({ envioId, tentativaId, status, providerMessageId, aceitoEm, erroCodigo = null, erroMensagemUsuario = null }, tx) {
  return transacao(tx, async (client) => {
    const dados = { status, erroCodigo, erroMensagemUsuario,
      ...(providerMessageId ? { providerMessageId } : {}), ...(aceitoEm ? { aceitoEm } : {}) };
    // Um webhook pode ter confirmado a entrega antes do término do request original.
    const r = await client.envioGuiaTentativa.updateMany({
      where: { id: tentativaId, envioGuiaId: String(envioId), status: { in: ["enviando", "indeterminado"] } }, data: dados,
    });
    if (r.count === 1) {
      await client.envioGuia.updateMany({
        where: { id: String(envioId), tentativaAtualId: tentativaId, status: { in: ["enviando", "indeterminado"] } },
        data: { status, erroCodigo, erroMensagemUsuario, proximaTentativaEm: null,
          ...(providerMessageId ? { providerMessageId } : {}), ...(aceitoEm ? { enviadoEm: aceitoEm } : {}) },
      });
    }
    return client.envioGuia.findFirst({ where: { id: String(envioId) } });
  });
}

/**
 * Status vindo do webhook (`delivered` / `read`).
 *
 * ⚠ NUNCA REBAIXA. A Meta entrega eventos fora de ordem: um `delivered` atrasado chegando depois do
 * `read` faria a mensagem "desler". A escrita condicional no estado anterior impede isso.
 */
export async function aplicarStatusDoProvedor({ providerMessageId, status, ocorridaEmProvedor = null }, tx = prisma) {
  const novo = status === "read" ? "lido" : status === "delivered" ? "entregue" : status === "sent" ? "enviado" : null;
  if (!novo || !providerMessageId) return null;
  const quando = ocorridaEmProvedor instanceof Date && !Number.isNaN(ocorridaEmProvedor.getTime())
    ? ocorridaEmProvedor
    : new Date();
  return aplicarEvento({ providerMessageId, novo, quando }, tx);
}

async function aplicarEvento({ providerMessageId, novo, quando, codigo, mensagemUsuario }, tx) {
  return transacao(tx, async (client) => {
    const tentativa = await client.envioGuiaTentativa.findUnique({ where: { providerMessageId: String(providerMessageId) } });
    const envio = await client.envioGuia.findFirst({ where: tentativa ? { id: tentativa.envioGuiaId } : { providerMessageId: String(providerMessageId) } });
    if (!envio) return null;
    const anterior = tentativa?.status || envio.status;
    // `sent` atrasado nunca apaga falha. Entrega/leitura são evidência mais forte.
    const permitidos = novo === "lido" ? ["pendente", "enviando", "indeterminado", "enviado", "falhou", "entregue"]
      : novo === "entregue" ? ["pendente", "enviando", "indeterminado", "enviado", "falhou"]
        : novo === "enviado" ? ["pendente", "enviando", "indeterminado"]
          : ["pendente", "enviando", "indeterminado", "enviado"];
    if (!permitidos.includes(anterior)) return { envio, mudou: false, aplicada: false, anterior,
      motivo: novo === "falhou" && ["entregue", "lido"].includes(anterior) ? "CHEGADA_JA_CONFIRMADA" : null };
    const dados = { status: novo,
      erroCodigo: novo === "falhou" ? codigo || null : null,
      erroMensagemUsuario: novo === "falhou" ? mensagemUsuario || null : null,
      ...(novo === "entregue" ? { entregueEm: quando } : {}),
      ...(novo === "lido" ? { lidoEm: quando, entregueEm: (tentativa ? tentativa.entregueEm : envio.entregueEm) || quando } : {}),
    };
    let mudou = false;
    if (tentativa) {
      const r = await client.envioGuiaTentativa.updateMany({ where: { id: tentativa.id, providerMessageId: String(providerMessageId), status: { in: permitidos } }, data: dados });
      mudou = r.count === 1;
      if (mudou) await client.envioGuia.updateMany({ where: { id: envio.id, tentativaAtualId: tentativa.id, status: { in: permitidos } }, data: { ...dados, proximaTentativaEm: null } });
    } else {
      const r = await client.envioGuia.updateMany({ where: { id: envio.id, providerMessageId: String(providerMessageId), status: { in: permitidos } }, data: { ...dados, proximaTentativaEm: null } });
      mudou = r.count === 1;
    }
    return { envio: await client.envioGuia.findFirst({ where: { id: envio.id } }), mudou, aplicada: mudou, anterior, motivo: null };
  });
}

/**
 * FALHA vinda do webhook (`statuses[].status === "failed"`).
 *
 * ⚠ **POR QUE ELA NÃO PASSA POR `aplicarStatusDoProvedor`.** Aquela função traduz qualquer status
 * que não seja `read`/`delivered` para **`enviado`** (`const novo = … : "enviado"`). Entregar-lhe um
 * `failed` PROMOVERIA a falha a enviada: a guia apareceria concluída no chip, com "✓ Guias
 * concluídas" no card, para um cliente que não recebeu nada. Falha já tem função própria
 * (`marcarFalhou`), e é ela que se usa.
 *
 * ⚠ **ELA REBAIXA, E ISSO É O CONTRÁRIO DA REGRA "NUNCA REBAIXA" — na parte que importa.** O que
 * `aplicarStatusDoProvedor` protege é a escada de SUCESSO chegando fora de ordem. Aqui:
 *   · de `pendente`/`enviando`/`enviado` o rebaixamento é obrigatório — `enviado` é exatamente o
 *     estado em que a guia fica quando a Meta ACEITA a chamada e só depois descobre que não
 *     entrega, e é esse o caso que o webhook de `failed` existe para contar;
 *   · de `entregue`/`lido` o estado FICA. Esses dois são confirmação do aparelho do cliente; um
 *     `failed` posterior é contradição, não novidade. A contradição sobe no retorno em vez de
 *     apagar uma entrega comprovada.
 *
 * ⚠ `proximaTentativaEm` fica NULO de propósito. Quem responde "posso tentar de novo?" é
 * `errosMeta.podeTentarDeNovo` — com `true`/`false`/**`null`** —, e neste projeto **não existe laço
 * que drene retentativa** (`emailNextRetryAt` já é o precedente: gravado e sem leitor; os loops
 * automáticos saíram na Q55). Gravar um instante que ninguém lê seria uma promessa de reenvio que
 * não acontece.
 *
 * @returns {null|{envio, aplicada: boolean, motivo: string|null}} `null` = nenhum envio de guia com
 *   esse `providerMessageId` (caso NORMAL: o status pode ser de uma mensagem de conversa, que não é
 *   envio de guia nenhum).
 */
export async function aplicarFalhaDoProvedor({ providerMessageId, codigo, mensagemUsuario }, tx = prisma) {
  if (!providerMessageId) return null;
  return aplicarEvento({ providerMessageId, novo: "falhou", codigo, mensagemUsuario }, tx);
}

/** Envios de um conjunto de guias, agrupados — uma query para a listagem inteira. */
export async function enviosPorGuia(guideIds) {
  const ids = [...new Set((guideIds || []).filter(Boolean))];
  if (!ids.length) return new Map();
  const envios = await prisma.envioGuia.findMany({ where: { guideId: { in: ids } }, include: { historicoTentativas: { where: { status: 'declarado_externo' } } } });
  const externos = envios.filter(e => e.canal === 'EXTERNO').map(e => e.guideId);
  const guias = externos.length ? await prisma.guide.findMany({ where: { id: { in: externos } }, select: { id: true, portalClientId: true, status: true, pdfBytes: true, storageKey: true, hash: true, tipo: true, parcelamentoId: true, numeroParcela: true, competencia: true, valor: true, extracted: true, vencimento: true } }) : [];
  const porId = new Map(guias.map(g => [g.id, g]));
  const mapa = new Map();
  for (const e of envios) {
    if (e.canal === 'EXTERNO') {
      e.entregaExterna = entregaExternaVigente(e, porId.get(e.guideId));
      if (!e.entregaExterna) continue;
    }
    delete e.guide; delete e.historicoTentativas;
    if (!mapa.has(e.guideId)) mapa.set(e.guideId, []);
    mapa.get(e.guideId).push(e);
  }
  return mapa;
}

// Revalidar com a trava de linha já obtida, inclusive para tentativas antigas.
function exigirDarfDisponivel(guia) {
  if (String(guia?.sourceFileId || '').startsWith('serpro:dctfweb:lp:') &&
      (guia.status !== 'PROCESSED' || guia.extracted?.ordemDeclaracaoLpPendente || !guia.hash))
    throw Object.assign(new Error('DARF ainda indisponível.'), {code:'GUIA_DOCUMENTO_INVALIDO',status:409});
}

// Contatos de WhatsApp da empresa — cadastro, opt-in e a decisão de canal.
//
// É o pré-requisito do envio: sem contato com opt-in não existe lote. E é aqui que mora a regra que
// protege o número do escritório.

import { prisma } from "../../infrastructure/db/prisma.js";
import { conferirEnvioConsentido, lerConsentimentoWhatsapp } from './ConsentimentoWhatsappService.js';
import {
  normalizarPermissoesAssistente,
  permissoesAssistenteInvalidas,
} from "./permissoesAssistente.js";
import { normalizarE164, variantesE164 } from "./telefone.js";
import { resolverVinculoTelefone } from "./vinculoTelefone.js";
import { WHATSAPP_IDENTIDADE_V2 } from '../../config.js';
import { garantirIdentidadeWhatsapp } from './IdentidadeComunicacaoService.js';

export const CANAIS = Object.freeze(["EMAIL", "WHATSAPP"]);
export const CANAL_PADRAO = Object.freeze(["EMAIL", "WHATSAPP", "PERGUNTAR"]);

export class ContatoWhatsappError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * E-mail em minúsculas e sem espaços, ou `null`.
 *
 * ⚠ A FORMA É A MESMA do resto do projeto (`emailValido`, `companySchemas.js`): um `@`, algo antes,
 * algo com ponto depois. Uma segunda definição de "e-mail válido" faria a tela aceitar o que o
 * cadastro da empresa recusa, no mesmo endereço.
 */
export function normalizarEmail(valor) {
  const v = String(valor ?? "").trim().toLowerCase();
  if (!v) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

export async function listarContatos(portalClientId) {
  const contatos = await prisma.contatoWhatsapp.findMany({
    where: { portalClientId: String(portalClientId) },
    orderBy: [{ ativo: "desc" }, { createdAt: "asc" }],
  });
  return Promise.all(contatos.map(async c => ({...c, consentimentoWhatsapp: c.telefoneE164 ? await lerConsentimentoWhatsapp(c.telefoneE164) : null})));
}

/**
 * Cria ou atualiza um contato.
 *
 * ⚠ O telefone é validado AQUI, no cadastro — não na hora do envio. Número inválido descoberto no
 * disparo do lote significa uma empresa que fica sem a guia no dia do vencimento, e o contador só
 * descobre pelo painel de falhas. Validar cedo é o que transforma isso num campo vermelho na tela
 * de cadastro.
 */
export async function salvarContato({ portalClientId, id, nome, papel, telefone, email, optIn, optInOrigem, ativo, userId, permissoesAssistente }) {
  // ⚠ UM DOS DOIS BASTA, e nenhum dos dois é obrigatório sozinho (05/09/2026). O destinatário virou
  // "por onde esta pessoa recebe": só e-mail, só WhatsApp, ou os dois. Exigir telefone deixaria de
  // fora o financeiro que só recebe por e-mail — que é a maioria da carteira hoje.
  const temTelefone = Boolean(String(telefone || "").trim());
  const e164 = temTelefone ? normalizarE164(telefone) : null;
  if (temTelefone && !e164) {
    throw new ContatoWhatsappError(
      "TELEFONE_INVALIDO",
      "Telefone inválido. Digite DDD + número (ex.: 21 99999-8888) — o +55 entra sozinho.",
    );
  }
  const emailLimpo = normalizarEmail(email);
  if (email !== undefined && email !== null && String(email).trim() && !emailLimpo) {
    throw new ContatoWhatsappError("EMAIL_INVALIDO", "E-mail inválido. Confira o endereço.");
  }
  // ⚠ A TRAVA "UM CANAL BASTA" PASSOU A SER SOBRE O RESULTADO, não sobre o payload (05/09/2026).
  //
  // Com a atualização parcial (abaixo), quem salva só o NOME não manda telefone nem e-mail — e a
  // checagem antiga (`!e164 && !emailLimpo`) recusaria isso como "sem canal", sobre um contato que
  // tem os dois gravados. O que precisa continuar impossível é o contato **terminar** sem canal
  // nenhum; e quem não toca nos canais não pode deixá-lo assim.
  const mexeuEmCanal = telefone !== undefined || email !== undefined;
  if (mexeuEmCanal && !e164 && !emailLimpo) {
    // Os dois campos vieram (ou o único que veio veio vazio) e nenhum sobrou: aí é sem canal mesmo.
    const zeraOsDois = telefone !== undefined && email !== undefined;
    if (zeraOsDois || !id) {
      throw new ContatoWhatsappError(
        "SEM_CANAL",
        "Informe ao menos um canal: e-mail, telefone, ou os dois.",
      );
    }
    // Só um dos dois veio, vazio, num contato existente: o outro canal precisa existir no banco.
    const atual = await prisma.contatoWhatsapp.findFirst({
      where: { id: String(id), portalClientId: String(portalClientId) },
      select: { telefoneE164: true, email: true },
    });
    const restaTelefone = telefone === undefined ? Boolean(atual?.telefoneE164) : Boolean(e164);
    const restaEmail = email === undefined ? Boolean(atual?.email) : Boolean(emailLimpo);
    if (!restaTelefone && !restaEmail) {
      throw new ContatoWhatsappError(
        "SEM_CANAL",
        "Este destinatário ficaria sem nenhum canal. Informe e-mail ou telefone, ou remova-o.",
      );
    }
  } else if (!mexeuEmCanal && !id) {
    // Criação sem nenhum canal informado.
    throw new ContatoWhatsappError(
      "SEM_CANAL",
      "Informe ao menos um canal: e-mail, telefone, ou os dois.",
    );
  }
  if (!String(nome || "").trim()) {
    throw new ContatoWhatsappError("NOME_OBRIGATORIO", "Informe o nome de quem recebe as mensagens.");
  }

  // ⚠⚠ O QUE NÃO VEIO NÃO SE TOCA (05/09/2026) — antes, TUDO era reescrito a cada salvamento.
  //
  // `dados` era montado com os cinco campos SEMPRE, e o mesmo objeto ia para o `update` e para o
  // `upsert.update`. Três estragos, todos silenciosos:
  //   · salvar sem telefone gravava `telefoneE164: null` e APAGAVA o WhatsApp do destinatário;
  //   · salvar sem e-mail APAGAVA o e-mail;
  //   · `ativo === undefined ? true` REATIVAVA um contato desativado — desativar não sobrevivia ao
  //     salvamento seguinte, e contato inativo é justamente o que o vínculo descarta.
  //
  // É a disciplina que `PATCH /emissao-nfse` já segue e que este arquivo não seguia: **`undefined`
  // = não mexer · `null` (ou string vazia) = apagar**.
  const veio = (v) => v !== undefined;
  const dados = { nome: String(nome).trim() };
  if (veio(papel)) dados.papel = String(papel || "").trim() || null;
  if (veio(telefone)) dados.telefoneE164 = e164;
  if (veio(email)) dados.email = emailLimpo;
  if (veio(ativo)) dados.ativo = Boolean(ativo);
  if (veio(permissoesAssistente)) {
    const invalidas = permissoesAssistenteInvalidas(permissoesAssistente);
    if (invalidas.length) {
      throw new ContatoWhatsappError(
        "PERMISSOES_ASSISTENTE_INVALIDAS",
        invalidas[0] === "FORMATO_INVALIDO"
          ? "As funções do assistente devem ser enviadas como uma lista."
          : `Função do assistente inválida: ${invalidas.join(", ")}.`,
      );
    }
    dados.permissoesAssistente = normalizarPermissoesAssistente(permissoesAssistente);
  }

  let telefoneAnterior;
  if (id && veio(telefone)) {
    const anterior = await prisma.contatoWhatsapp.findFirst({
      where: { id: String(id), portalClientId: String(portalClientId) },
      select: { telefoneE164: true },
    });
    telefoneAnterior = anterior?.telefoneE164 || null;
    if (anterior && anterior.telefoneE164 !== e164) {
      // A identidade e o consentimento pertencem ao destino anterior, não ao nome do contato.
      dados.waId = null;
      dados.optInEm = null;
      dados.optInOrigem = null;
      if (WHATSAPP_IDENTIDADE_V2) {
        // Trocar o destino não transporta direitos. O escritório pode concedê-los explicitamente.
        if (userId === undefined) dados.userId = null;
        if (permissoesAssistente === undefined) dados.permissoesAssistente = [];
      }
    }
  }

  // O opt-in é gravado com DATA e ORIGEM porque ele é o que se apresenta se a Meta questionar o
  // envio. "Marcamos a caixinha" não é registro de consentimento; quando e de onde, é.
  if (optIn === true) {
    const numero = telefone !== undefined ? e164 : id ? (await prisma.contatoWhatsapp.findFirst({where:{id:String(id),portalClientId:String(portalClientId)},select:{telefoneE164:true}}))?.telefoneE164 : null;
    if(numero)try { await conferirEnvioConsentido(numero); } catch(e) {
      if(e.code === 'WHATSAPP_CONSENTIMENTO_REVOGADO')throw new ContatoWhatsappError(e.code,e.message);
      throw e;
    }
    dados.optInEm = new Date();
    dados.optInOrigem = String(optInOrigem || "").trim() || "nao_informado";
  }
  // ⚠⚠ `optIn === false` NÃO APAGA MAIS O CONSENTIMENTO EXISTENTE, e este é o estrago mais caro dos
  // quatro. A tela manda `optIn: optIn === true` SEMPRE — ou seja, `false` quando a caixa está
  // desmarcada — e ela não tem edição: todo salvamento é um upsert pelo telefone. Resultado
  // medido: recadastrar o mesmo número (para corrigir um nome, por exemplo) apagava `optInEm` e
  // `optInOrigem`, e a empresa saía do lote de WhatsApp sem que ninguém tocasse no consentimento.
  //
  // ⚠ Isto NÃO afrouxa o opt-in: gravar continua exigindo data e origem, e o contato que nunca o
  // teve continua sem ele. O que muda é que TIRAR consentimento deixou de ser efeito colateral de
  // um salvamento que não falava do assunto. Para revogar, remove-se o destinatário — que é o
  // caminho que a tela oferece, e que deixa rastro.

  // ── QUEM É A PESSOA, quando se sabe ──────────────────────────────────────────────────────────
  //
  // ⚠ O `papel` acima é RÓTULO DE TELA (texto livre: "financeiro", "sócio"). O papel que decide o
  // que a pessoa pode fazer é o do RBAC de cliente (`CompanyClientUser.role`), e ele só existe se o
  // contato apontar para um USUÁRIO. Sem esse ponteiro, o vínculo identifica a empresa e diz, com
  // todas as letras, que não identifica pessoa nenhuma — casar por nome seria exatamente a
  // adivinhação que este módulo existe para não fazer.
  //
  // ⚠ E o usuário TEM DE SER MEMBRO DESTA EMPRESA. Aceitar um `userId` qualquer criaria, pelo
  // cadastro de contato, um vínculo que o RBAC nunca concedeu.
  if (userId === null) {
    dados.userId = null;
  } else if (userId !== undefined && String(userId).trim()) {
    const membro = await prisma.companyClientUser.findUnique({
      where: { companyId_userId: { companyId: String(portalClientId), userId: String(userId).trim() } },
      select: { status: true },
    });
    if (!membro || membro.status !== "ACTIVE") {
      throw new ContatoWhatsappError(
        "USUARIO_SEM_VINCULO",
        "Este usuário não é membro ativo desta empresa. Vincule-o à empresa antes de ligá-lo a um contato.",
      );
    }
    dados.userId = String(userId).trim();
  }

  if (WHATSAPP_IDENTIDADE_V2 && e164 && veio(telefone)) {
    const identidade = await garantirIdentidadeWhatsapp({ telefone: e164, client: prisma });
    dados.vinculoNumeroId = identidade.vinculoNumero.id;
  } else if (WHATSAPP_IDENTIDADE_V2 && veio(telefone) && !e164) dados.vinculoNumeroId = null;

  if (id) {
    // ⚠ `portalClientId` VIAJA NO `where`, e não é redundância. A rota autoriza o chamador sobre a
    // empresa do PATH (`requireFirmCompanyAccess`), mas o alvo era escolhido só pelo `id` do corpo:
    // um id de contato de OUTRA empresa era atualizado sem que nada conferisse a quem ele pertence.
    // O mesmo vale para a exclusão, abaixo. Multi-tenancy por `portalClientId` é inegociável, e no
    // vínculo ela é o próprio assunto.
    try {
      return await prisma.contatoWhatsapp.update({
        where: { id: String(id), portalClientId: String(portalClientId), ...(veio(telefone) ? { telefoneE164: telefoneAnterior } : {}) },
        data: dados,
      });
    } catch (err) {
      if (err?.code === "P2025" && veio(telefone)) throw new ContatoWhatsappError("CONTATO_ALTERADO", "Este contato foi alterado durante o salvamento. Atualize o cadastro e confira o telefone antes de salvar novamente.");
      throw err;
    }
  }
  // ⚠ O UPSERT SÓ EXISTE COM TELEFONE: a chave única é `(portalClientId, telefoneE164)`, e com
  // `telefoneE164` nulo não há chave para casar — o Prisma recusaria. Destinatário só de e-mail é
  // sempre CRIADO; editar o dele exige o `id`, que a tela manda.
  if (!e164) {
    return prisma.contatoWhatsapp.create({ data: { portalClientId: String(portalClientId), ...dados } });
  }
  return prisma.contatoWhatsapp.upsert({
    where: { portalClientId_telefoneE164: { portalClientId: String(portalClientId), telefoneE164: e164 } },
    create: { portalClientId: String(portalClientId), ...dados },
    update: dados,
  });
}

/** Atualiza somente as funções do assistente, sem tocar em telefone, canais, opt-in ou usuário. */
export async function salvarPermissoesAssistente({ portalClientId, contatoId, permissoesAssistente }) {
  const invalidas = permissoesAssistenteInvalidas(permissoesAssistente);
  if (invalidas.length) {
    throw new ContatoWhatsappError(
      "PERMISSOES_ASSISTENTE_INVALIDAS",
      invalidas[0] === "FORMATO_INVALIDO"
        ? "As funções do assistente devem ser enviadas como uma lista."
        : `Função do assistente inválida: ${invalidas.join(", ")}.`,
    );
  }
  try {
    return await prisma.contatoWhatsapp.update({
      where: { id: String(contatoId), portalClientId: String(portalClientId) },
      data: { permissoesAssistente: normalizarPermissoesAssistente(permissoesAssistente) },
    });
  } catch (err) {
    if (err?.code === "P2025") {
      throw new ContatoWhatsappError("CONTATO_NAO_ENCONTRADO", "Contato não encontrado nesta empresa.");
    }
    throw err;
  }
}

/**
 * OS DESTINATÁRIOS DE UMA EMPRESA, por canal (05/09/2026).
 *
 * Decisão do dono: *"quando enviarmos, enviar para todos os canais cadastrados"*. Então aqui não se
 * escolhe UM destino — devolve-se a lista de cada canal, e quem envia manda para todos.
 *
 * ⚠ O OPT-IN VALE SÓ PARA O WHATSAPP. É exigência de política da Meta e é o que protege o número
 * contra denúncia; e-mail nunca dependeu dele. Um destinatário sem opt-in aparece em `emails` e não
 * aparece em `telefones` — e o motivo sobe em `semOptIn`, para a tela poder dizer por quê.
 *
 * ⚠⚠ ESTA LISTA É A ÚNICA FONTE DO DESTINATÁRIO DA GUIA desde 05/09/2026, e este parágrafo dizia o
 * CONTRÁRIO no mesmo dia: a cascata (`guideNotificationEmail` → `Company.email` → e-mail do sócio)
 * foi removida do caminho da guia por decisão do dono — *"a guia só vai para e-mail ou número
 * cadastrado na aba de guias, fora isso não sai e mostra por que não foi"*. Vazio aqui é guia que
 * não sai, com a recusa nomeada. Ver `resolveCompanyNotificationEmails`.
 *
 * @returns {Promise<{emails: string[], telefones: Array<{id, nome, telefoneE164}>, semOptIn: Array<{nome, telefoneE164}>}>}
 */
export async function destinatariosDeEnvio(portalClientId, db = prisma) {
  const contatos = await db.contatoWhatsapp.findMany({
    where: { portalClientId: String(portalClientId), ativo: true },
    select: { id: true, nome: true, email: true, telefoneE164: true, waId: true, optInEm: true, vinculoNumeroId: true,
      ...(WHATSAPP_IDENTIDADE_V2 ? { vinculoNumero: { select: { encerrouEm: true, interlocutor: { select: { estado: true } } } } } : {}) },
    orderBy: { createdAt: "asc" },
  });

  const emails = [];
  const vistos = new Set();
  const telefones = [];
  const semOptIn = [];
  for (const c of contatos) {
    const e = normalizarEmail(c.email);
    if (e && !vistos.has(e)) {
      vistos.add(e);
      emails.push(e);
    }
    if (c.telefoneE164) {
      if (WHATSAPP_IDENTIDADE_V2 && (!c.vinculoNumero || c.vinculoNumero.encerrouEm || c.vinculoNumero.interlocutor.estado !== 'ATIVO')) {
        semOptIn.push({ nome: c.nome, telefoneE164: c.telefoneE164, motivo: 'identificação do destinatário precisa de conferência' });
        continue;
      }
      if (c.optInEm) telefones.push({ id: c.id, nome: c.nome, telefoneE164: c.telefoneE164, waId: c.waId || null,
        ...(c.vinculoNumeroId ? { vinculoNumeroId: c.vinculoNumeroId } : {}) });
      else semOptIn.push({ nome: c.nome, telefoneE164: c.telefoneE164 });
    }
  }
  return { emails, telefones, semOptIn };
}

/** ⚠ `portalClientId` é OBRIGATÓRIO — ver a nota do `update` acima. */
export async function removerContato(portalClientId, id) {
  return prisma.contatoWhatsapp.delete({
    where: { id: String(id), portalClientId: String(portalClientId) },
  });
}

/**
 * Acha o contato a partir do número que a Meta devolveu.
 *
 * ⚠ CASA DÍGITO A DÍGITO COM O CADASTRO. Ela tolerava o nono dígito (`variantesE164`), e isso
 * contraria a decisão do dono de 14/08/2026 — *"você nunca deve pressupor o número, o número de
 * comunicação com o cliente será o do cadastro"*. Ver o cabeçalho de `vinculoTelefone.js`.
 *
 * ⚠ E o `findFirst` era pior que a tolerância: sem `orderBy` e sem escopo, ele escolhia UM contato
 * entre os que casassem — possivelmente de outra empresa — e devolvia como se não houvesse dúvida.
 * O mesmo número pode legitimamente falar por mais de um CNPJ.
 *
 * ⚠ QUEM RESPONDE "DE QUEM É ESTA MENSAGEM?" É `resolverVinculoPorTelefone`, não esta função. Ela
 * sobrevive só como atalho de leitura para quem já sabe que há um contato só; o webhook (F5/F6)
 * usa o vínculo, que sabe dizer AMBIGUO e DESCONHECIDO com todas as letras.
 */
export async function acharContatoPorWaId(waIdOuTelefone) {
  const e164 = normalizarE164(waIdOuTelefone);
  if (!e164) return null;
  return prisma.contatoWhatsapp.findFirst({
    where: { OR: [{ waId: e164 }, { telefoneE164: e164 }] },
    include: { portalClient: { select: { id: true, razao: true, cnpj: true } } },
  });
}

/**
 * GRAVA O `waId` QUE A META DEVOLVEU — o único escritor desta coluna (05/09/2026).
 *
 * ⚠⚠ ATÉ HOJE `contatos_whatsapp.waId` NÃO TINHA ESCRITOR NENHUM. O `schema.prisma` afirmava que
 * ela era *"descoberta no primeiro contato"*, `vinculoTelefone.js` afirmava que o `waId` é
 * *"o identificador que a PRÓPRIA Meta já devolveu"*, e o ramo `casouPor: "WA_ID"` era **código
 * morto**: a coluna era sempre nula. Duas afirmações do código sobre um mecanismo inexistente.
 *
 * O `wa_id` vem em `contacts[0]` da resposta de envio e é o número que a META usa — que pode
 * diferir do cadastrado justamente pelo **nono dígito**. É ele que volta no webhook quando o
 * cliente responde; sem gravá-lo, a resposta cai na fila de "não vinculados" com o cadastro certo.
 *
 * ⚠ NÃO SOBRESCREVE valor já gravado e NÃO toca em `telefoneE164`: o número de comunicação continua
 * sendo o do CADASTRO (decisão do dono, 14/08/2026). Isto acrescenta um apelido conhecido, não
 * corrige o cadastro por conta própria.
 *
 * @returns {Promise<boolean>} gravou?
 */
export async function gravarWaIdDoContato({ contatoId, telefoneEnviado, waId, vinculoNumeroId = null, client = prisma }) {
  const id = String(contatoId || "").trim();
  const valor = String(waId || "").trim();
  const telefone = normalizarE164(telefoneEnviado);
  if (!id || !valor || !telefone) return false;
  // ⚠ `waId: null` no `where` é a trava: quem já tem apelido conhecido não é reescrito por um envio.
  const r = await client.contatoWhatsapp.updateMany({
    // Uma resposta atrasada do número antigo não pode atribuir sua identidade ao novo cadastro.
    where: { id, telefoneE164: telefone, waId: null, ...(vinculoNumeroId ? { vinculoNumeroId, vinculoNumero: { is: { encerrouEm: null } } } : {}) },
    data: { waId: valor },
  });
  return r.count === 1;
}

/**
 * O contato que RECEBE — e o motivo, quando não há nenhum.
 *
 * ⚠ Devolve o motivo em vez de só `null`. Quem chama precisa dizer ao contador POR QUE aquela
 * empresa caiu para e-mail; "sem contato" e "sem opt-in" são problemas diferentes, com consertos
 * diferentes, e some-los num `null` faria a empresa desaparecer do lote em silêncio.
 */
export async function destinatarioWhatsapp(portalClientId) {
  const contatos = await prisma.contatoWhatsapp.findMany({
    where: { portalClientId: String(portalClientId), ativo: true,
      ...(WHATSAPP_IDENTIDADE_V2 ? { vinculoNumero: { is: { encerrouEm: null, interlocutor: { estado: 'ATIVO' } } } } : {}) },
    orderBy: { createdAt: "asc" },
  });

  if (!contatos.length) {
    return { contato: null, motivo: "sem contato de WhatsApp cadastrado" };
  }
  // ⚠⚠ TELEFONE É EXIGIDO AQUI, e a falta disso era um defeito de produção (05/09/2026).
  //
  // Isto era `contatos.find((c) => c.optInEm)` — sem olhar telefone. Desde que o destinatário passou
  // a poder ter só e-mail (05/09), um contato SÓ DE E-MAIL com a caixa de opt-in marcada fazia a
  // empresa parecer apta ao WhatsApp: a prévia do lote a listava como "vai por WhatsApp", o envio
  // montava o destino com `telefoneE164: null`, e a guia falhava — sem ter ido também por e-mail,
  // porque a prévia já a tinha classificado como WhatsApp. Guia que não sai por canal nenhum.
  const comTelefone = contatos.filter((c) => String(c.telefoneE164 || "").trim());
  if (!comTelefone.length) {
    return { contato: null, motivo: "sem telefone de WhatsApp cadastrado" };
  }
  const comOptIn = comTelefone.find((c) => c.optInEm);
  if (!comOptIn) {
    // ⚠ NÃO É FORMALIDADE. Sem opt-in, o cliente pode denunciar a mensagem como spam; denúncia
    // derruba a qualidade do número, e número derrubado tira o canal de TODOS os clientes de uma
    // vez. Por isso bloqueia em vez de avisar.
    return { contato: null, motivo: "contato sem opt-in registrado" };
  }
  return { contato: comOptIn, motivo: null };
}

/**
 * Por onde a guia desta empresa deve sair.
 *
 * `PERGUNTAR` não é resolvido aqui: ele sobe para a tela, que pergunta. Escolher um canal por
 * conta própria quando o cadastro diz "pergunte" seria decidir no lugar do contador.
 */
export async function canaisParaEnvio(portalClientId, escolhaExplicita) {
  const portal = await prisma.portalClient.findUnique({
    where: { id: String(portalClientId) },
    select: { canalPadraoEnvio: true, guideNotificationEmail: true },
  });
  const padrao = portal?.canalPadraoEnvio || "EMAIL";
  const escolha = escolhaExplicita || (padrao === "PERGUNTAR" ? null : padrao);
  return { padrao, escolha, emailDestino: portal?.guideNotificationEmail || null };
}

/** Os campos que o vínculo precisa — para o `select` não arrastar a linha toda. */
export const SELECT_CONTATO_PARA_VINCULO = Object.freeze({
  id: true,
  portalClientId: true,
  nome: true,
  papel: true,
  telefoneE164: true,
  waId: true,
  optInEm: true,
  ativo: true,
  userId: true,
  permissoesAssistente: true,
  ...(WHATSAPP_IDENTIDADE_V2 ? { vinculoNumeroId: true, vinculoNumero: { select: { encerrouEm: true, interlocutor: { select: { estado: true } } } } } : {}),
  portalClient: { select: { id: true, razao: true, cnpj: true, apelidosWhatsapp: true } },
});

/**
 * NÚMERO → EMPRESA (→ PESSOA). A ligação com o banco; a REGRA é `vinculoTelefone.js`.
 *
 * ⚠ A BUSCA É DELIBERADAMENTE SEM ESCOPO DE TENANT, e isso é o oposto de furar a multi-tenancy: a
 * pergunta desta função É "de qual tenant se trata?". Não existe `portalClientId` para filtrar
 * ANTES de ela responder. O que a resposta faz é justamente **produzir** o escopo — e todo
 * consumidor tem de usá-lo como escopo dali em diante, nunca como permissão (ver o cabeçalho de
 * `vinculoTelefone.js`).
 *
 * ⚠ A rede é lançada larga (`variantesE164`) e quem estreita é a REGRA, que casa dígito a dígito
 * com o cadastro. Isso NÃO afrouxa a decisão do dono — é o que a torna verificável: fosse a query a
 * estreitar, a leitura alternativa ficaria invisível e `divergemPeloNonoDigito` nunca poderia
 * acender para dizer que um cadastro está no formato antigo.
 */
export async function resolverVinculoPorTelefone(telefone, { client = prisma } = {}) {
  const e164 = normalizarE164(telefone);
  if (!e164) return resolverVinculoTelefone(telefone, []);

  const variantes = variantesE164(e164);
  const contatos = await client.contatoWhatsapp.findMany({
    where: { OR: [{ telefoneE164: { in: variantes } }, { waId: { in: variantes } }] },
    select: SELECT_CONTATO_PARA_VINCULO,
  });
  if (!contatos.length) return resolverVinculoTelefone(e164, []);

  // O papel vem do RBAC que já existe — não é recalculado nem copiado para o contato.
  const comUsuario = contatos.filter((c) => c.userId);
  const vinculos = comUsuario.length
    ? await client.companyClientUser.findMany({
        where: { OR: comUsuario.map((c) => ({ companyId: c.portalClientId, userId: c.userId })) },
        select: { companyId: true, userId: true, role: true, status: true },
      })
    : [];
  const porChave = new Map(vinculos.map((v) => [`${v.companyId}|${v.userId}`, { role: v.role, status: v.status }]));

  return resolverVinculoTelefone(
    e164,
    contatos.map((c) => ({ ...c,
      ...(WHATSAPP_IDENTIDADE_V2 && (!c.vinculoNumeroId || c.vinculoNumero?.encerrouEm || c.vinculoNumero?.interlocutor?.estado !== 'ATIVO') ? { ativo: false } : {}),
      vinculoRbac: c.userId ? porChave.get(`${c.portalClientId}|${c.userId}`) || null : null })),
  );
}

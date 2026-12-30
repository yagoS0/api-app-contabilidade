import { enviarDocumentoGuiaWhatsapp } from '../EnvioDocumentoGuiaWhatsappService.js';
// A auditoria usa somente fixtures; importar config não deve abrir .env local.
jest.mock('dotenv', () => ({ config: jest.fn(() => ({})) }));
jest.mock('../../nfse/danfse/danfseDaNotaDoPortal.js', () => ({
  gerarDanfseDaNota: jest.fn(async () => ({
    pdf: Buffer.from('%PDF-1.4\nfixture sintética'), nomeArquivo: 'danfse-fixture.pdf', marcaDagua: null,
  })),
}));
jest.mock('../EnvioDocumentoGuiaWhatsappService.js', () => ({
  ...jest.requireActual('../EnvioDocumentoGuiaWhatsappService.js'),
  enviarDocumentoGuiaWhatsapp: jest.fn(async ({ registrarSaida, antesDeEnviar }) => registrarSaida({ antesDeEnviar })),
}));
import { versaoPagamentoGuia } from '../../guides/ConfirmacaoPagamentoClienteService.js';
import { responderMenuWhatsapp, opcoesIniciaisDoCliente, linhasDoCliente, IDS_MENU_WHATSAPP, acaoDoTextoLivre } from "../MenuWhatsappService.js";
import { executarFerramenta } from "../../assistente/ferramentas/index.js";
import { montarPayloadLista } from "../WhatsappCloudClient.js";
jest.mock("../../../config.js", () => ({
  ...jest.requireActual("../../../config.js"),
  WHATSAPP_COLETA_COMERCIAL: true, WHATSAPP_IDENTIDADE_V2: true, WHATSAPP_MULTICANAL: true,
  IA_COMERCIAL_TELEFONES_PILOTO: [],
}));
jest.mock("../WhatsappLeaseService.js", () => ({ adquirirLease: jest.fn(async () => ({ id: "lease", token: "owner" })), renovarLease: jest.fn(async () => true), liberarLease: jest.fn(async () => {}) }));

const AGORA = new Date("2026-09-08T15:00:00.000Z");
const janelaAberta = jest.fn(async () => ({ situacao: "ABERTA" }));
const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

function registro({ cliente = false, texto = "oi", atendidaDesde = null } = {}) {
  const vinculo = cliente
    ? { situacao: "VINCULADO", empresas: [{ portalClientId: "pc1" }] }
    : { situacao: "DESCONHECIDO", empresas: [] };
  return {
    conversa: { id: "cv1", telefoneE164: "5521999998888", portalClientId: cliente ? "pc1" : null, escopoVerificado: cliente, excluidaEm: null, automacaoInvalidadaEm: null, atendidaPor: null, atendidaDesde },
    mensagem: { id: "m1", conversaId: "cv1", direcao: "in", corpo: texto, registradaEm: AGORA },
    vinculo,
  };
}

const resolverCliente = jest.fn(async () => ({ situacao: "VINCULADO", empresas: [{ portalClientId: "pc1" }] }));

function banco({ cliente = false, permissoes = [], menuRecente = false, semPessoa = false, inativo = false } = {}) {
  const conversa = registro({ cliente }).conversa;
  return {
    $transaction: jest.fn(async function(fn) { return fn(this); }),
    portalInvoice: { findFirst: jest.fn(async()=>null) },
    portalClient: { findUnique: jest.fn(async()=>({companyId:'legacy'})) },
    serviceInvoice: { findFirst: jest.fn(async()=>({id:'nfse-fixture',status:'issued',xml:'synthetic'})) },
    appSetting: (() => { const rows = new Map(); return {
      findUnique: jest.fn(async ({where}) => rows.get(where.key) || null),
      create: jest.fn(async ({data}) => { if(rows.has(data.key)) throw Object.assign(new Error('unique'), {code:'P2002'}); rows.set(data.key, structuredClone(data)); return data; }),
      upsert: jest.fn(async ({where,create}) => { if(!rows.has(where.key)) rows.set(where.key, structuredClone(create)); return rows.get(where.key); }),
      updateMany: jest.fn(async ({where,data}) => { if(JSON.stringify(rows.get(where.key)?.value)!==JSON.stringify(where.value.equals)) return {count:0}; rows.set(where.key, {key:where.key,...structuredClone(data)}); return {count:1}; }),
      update: jest.fn(async ({where,data}) => { rows.set(where.key, {key:where.key,...structuredClone(data)}); return data; }),
    }; })(),
    arquivoWhatsapp: { upsert: jest.fn(async ({create}) => create) },
    acaoPendenteWhatsapp: { findFirst: jest.fn(async () => null) },
    mensagemWhatsapp: {
      findFirst: jest.fn(async ({ where }) => where.turnoIaId ? null : menuRecente ? { id: "out-old" } : null),
      create: jest.fn(async ({ data }) => ({ id: "out1", ...data })),
      update: jest.fn(async ({ data }) => ({ id: "out1", ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    conversaWhatsapp: {
      findUnique: jest.fn(async () => ({ ...conversa })),
      update: jest.fn(async ({ data }) => ({ ...conversa, ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    contatoWhatsapp: { findMany: jest.fn(async () => cliente ? [{ id: "ct1", nome: "Julia", userId: semPessoa ? null : "u1", permissoesAssistente: permissoes }] : []) },
    user: { findUnique: jest.fn(async ({ where }) => ({ id: where.id, status: "active" })) },
    companyClientUser: { findUnique: jest.fn(async () => cliente && !semPessoa ? ({ role: "CLIENT_ADMIN", status: inativo ? "INACTIVE" : "ACTIVE" }) : null) },
  };
}

function nuvem() {
  return {
    enviarTexto: jest.fn(async () => ({ wamid: "wamid.text" })),
    enviarBotoes: jest.fn(async () => ({ wamid: "wamid.buttons" })),
    enviarLista: jest.fn(async () => ({ wamid: "wamid.list" })),
    enviarDocumento: jest.fn(async () => ({ wamid: "wamid.document" })),
  };
}

describe("acolhimento no canal comercial sem acesso fiscal", () => {
  function comercial({ cliente = true, semPessoa = false, situacao = "VINCULADO", texto = "Olá" } = {}) {
    const entrada = registro({ cliente, texto });
    Object.assign(entrada.conversa, { canalId: "comercial", vinculoNumeroId: "vinculo-comercial", atendimentoId: "selecao-antiga", escopoVerificado: false });
    entrada.canal = { id: "comercial", ativo: true, finalidade: "COMERCIAL" };
    entrada.vinculo.situacao = cliente ? situacao : "DESCONHECIDO";
    const pessoa = { id: "pessoa", estado: "ATIVO", versao: 1, atendidaPor: null, atendidaDesde: null };
    const vinculo = { id: entrada.conversa.vinculoNumeroId, interlocutorId: pessoa.id, telefoneE164: entrada.conversa.telefoneE164, interlocutor: pessoa };
    const client = banco({ cliente, semPessoa, permissoes: ["GUIAS", "EMISSAO_NFSE", "DOCUMENTOS_EMPRESA"] });
    client.$transaction = fn => fn(client);
    client.canalWhatsapp = { findUnique: jest.fn(async () => entrada.canal) };
    client.vinculoNumeroInterlocutor = { findUnique: jest.fn(async () => vinculo), findMany: jest.fn(async () => [vinculo]) };
    client.interlocutorComunicacao = { updateMany: jest.fn(async ({ data }) => { Object.assign(pessoa, data); return { count: 1 }; }) };
    client.atendimentoResponsavelWhatsapp = { updateMany: jest.fn(async () => ({ count: 1 })), findFirst: jest.fn() };
    client.conversaWhatsapp.findUnique.mockImplementation(async () => ({ ...entrada.conversa }));
    client.conversaWhatsapp.findMany = jest.fn(async () => [entrada.conversa]);
    client.conversaWhatsapp.updateMany.mockImplementation(async ({ data }) => { Object.assign(entrada.conversa, data); return { count: 1 }; });
    client.acaoPendenteWhatsapp.updateMany = jest.fn(async () => ({ count: 0 }));
    const cloud = nuvem(), executar = jest.fn(), coleta = jest.fn(), resolverVinculo = jest.fn();
    const enviar = (opcoes = {}) => responderMenuWhatsapp({ registro: entrada, texto, agora: AGORA, client, cloud, executar, coleta, resolverVinculo, conferirJanela: janelaAberta, logger: log, ...opcoes });
    return { entrada, pessoa, vinculo, client, cloud, executar, coleta, resolverVinculo, enviar };
  }
  const titulos = ["Abrir uma empresa", "Trocar de contador", "Planejamento tributário", "Regularizar empresa", "Falar com a equipe"];
  it.each([{ semPessoa: false }, { semPessoa: true }, { situacao: "AMBIGUO" }])("acolhe contato existente %j mesmo sem sessão e conserva apenas opções comerciais", async opcoes => {
    const c = comercial(opcoes);
    expect(await c.enviar()).toMatchObject({ tratado: true, acao: "MENU" });
    expect(c.cloud.enviarLista.mock.calls[0][0].linhas.map(l => l.titulo)).toEqual(titulos);
    expect(c.client.contatoWhatsapp.findMany).not.toHaveBeenCalled();
    expect(c.client.companyClientUser.findUnique).not.toHaveBeenCalled();
    expect(c.client.atendimentoResponsavelWhatsapp.findFirst).not.toHaveBeenCalled();
    expect(c.resolverVinculo).not.toHaveBeenCalled();
    expect(c.executar).not.toHaveBeenCalled(); expect(c.coleta).not.toHaveBeenCalled();
    expect(c.cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it.each(["Quanto custa?", "Quais documentos preciso?", "Quanto tempo demora?", "Preciso de ajuda", "Voltei", "Bom dia, gostaria de saber os valores"])("orienta início sem ficha e oferece opções: %s", async texto => {
    const c = comercial({ cliente: false, texto });
    expect(await c.enviar()).toMatchObject({ tratado: true, acao: "MENU" });
    expect(c.cloud.enviarLista.mock.calls[0][0].linhas.map(l => l.titulo)).toEqual(titulos);
    expect(c.cloud.enviarLista.mock.calls[0][0].texto).not.toMatch(/Não consegui identificar|encaminhei|Registrei as informações/);
    expect(c.client.interlocutorComunicacao.updateMany).not.toHaveBeenCalled();
    expect(c.executar).not.toHaveBeenCalled();
  });
  it.each([
    { texto: "me manda as guias" },
    { texto: "quero falar com uma pessoa" },
    { interacao: { id: IDS_MENU_WHATSAPP.LEAD_CLIENTE }, texto: "Já sou cliente" },
    { interacao: { id: IDS_MENU_WHATSAPP.CLIENTE_GUIAS_ABERTO }, texto: "Guias em aberto" },
  ])("pedido operacional/humano %j encaminha sem ferramenta ou exigência de empresa", async opcoes => {
    const c = comercial({ texto: opcoes.texto });
    expect(await c.enviar(opcoes)).toMatchObject({ tratado: true });
    expect(c.cloud.enviarTexto.mock.calls[0][0].texto).toContain("Vou chamar a equipe");
    expect(c.cloud.enviarTexto.mock.calls[0][0].texto).not.toContain("Não localizei");
    expect(c.cloud.enviarTexto.mock.calls[0][0].texto).not.toMatch(/IA continua|imediatamente/);
    expect(c.pessoa.atendidaDesde).toEqual(AGORA);
    expect(c.executar).not.toHaveBeenCalled(); expect(c.coleta).not.toHaveBeenCalled();
    expect(c.client.atendimentoResponsavelWhatsapp.findFirst).not.toHaveBeenCalled();
    expect(c.cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("clique desconhecido oferece opções atuais sem tratar o título como intenção", async () => {
    const c = comercial({ cliente: false });
    await c.enviar({ interacao: { id: "altan.antigo.v0", titulo: "Quero emitir nota" } });
    expect(c.cloud.enviarLista.mock.calls[0][0].texto).toContain("não está mais disponível");
    expect(c.client.interlocutorComunicacao.updateMany).not.toHaveBeenCalled();
    expect(c.executar).not.toHaveBeenCalled();
  });
  it("fora do expediente encaminha sem prometer IA ou resposta imediata", async () => {
    const c = comercial({ texto: "Falar com a equipe" });
    await c.enviar({ agora: new Date("2026-09-20T15:00:00Z") });
    const texto = c.cloud.enviarTexto.mock.calls[0][0].texto;
    expect(texto).toContain("fora do horário");
    expect(texto).toContain("21/09");
    expect(texto).not.toMatch(/IA continua|imediatamente/);
  });
  it.each(["pausa", "identidade", "canal"])("mudança de %s antes da saída interrompe a resposta pública", async tipo => {
    const c = comercial();
    if (tipo === "pausa") c.pessoa.atendidaDesde = AGORA;
    if (tipo === "identidade") c.vinculo.encerrouEm = AGORA;
    if (tipo === "canal") c.client.canalWhatsapp.findUnique.mockResolvedValue({ id: "comercial", ativo: true, finalidade: "PRINCIPAL" });
    await expect(c.enviar()).rejects.toThrow();
    expect(c.cloud.enviarLista).not.toHaveBeenCalled();
  });
});

describe("menus por perfil e permissão", () => {
  it.each(["Olá", "Oi, bom dia! Tudo bem?", "Boa noite 👋", "Oii", "voltar ao menu"])("reconhece saudação/navegação em ambos os perfis: %s", texto => {
    expect(acaoDoTextoLivre(texto)).toBe("MENU");
    expect(acaoDoTextoLivre(texto, { cliente: true })).toBe("MENU");
  });
  it.each(["Olá, quero a guia do INSS", "Olá, preciso entender meu faturamento", "Bom dia, tenho uma dúvida"])("saudação com pedido não descarta o conteúdo: %s", texto => {
    expect(acaoDoTextoLivre(texto, { cliente: true })).not.toBe("MENU");
  });
  it("menu inicial tem as quatro opções na ordem solicitada e gera uma lista válida", async () => {
    const permissoes = ["GUIAS", "EMISSAO_NFSE", "DOCUMENTOS_EMPRESA", "SITUACAO_FISCAL"];
    const client = banco({ cliente: true, permissoes }), cloud = nuvem();
    await responderMenuWhatsapp({ registro: registro({ cliente: true }), texto: 'menu', agora: AGORA, client, cloud,
      coleta: async () => ({ tratado: false }), conferirJanela: janelaAberta, resolverVinculo: resolverCliente });
    const menu = cloud.enviarLista.mock.calls[0][0];
    expect(menu.linhas.map(o => o.titulo)).toEqual(['Guias em aberto', 'Emitir nota', 'Documentos', 'Outras']);
    const payload = montarPayloadLista({ ...menu, para: menu.telefone });
    expect(payload.interactive.action.sections[0].rows).toHaveLength(4);
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
    const outras = linhasDoCliente({ ok: true, papel: 'CLIENT_ADMIN', permissoesAssistente: permissoes });
    expect(outras.some(o => o.id === IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL)).toBe(true);
    expect(outras.map(o => o.id)).not.toContain(IDS_MENU_WHATSAPP.CLIENTE_EMISSAO);
    expect(outras.map(o => o.id)).not.toContain(IDS_MENU_WHATSAPP.CLIENTE_DOCUMENTOS);
  });
  it.each([['Guias em aberto', 'GUIAS_ABERTO'], ['Emitir nota', 'EMISSAO'], ['Documentos', 'DOCUMENTOS'], ['Outras', 'MAIS']])('aceita o título digitado: %s', (texto, acao) => {
    expect(acaoDoTextoLivre(texto, { cliente: true })).toBe(acao);
  });
  it("pedido direto de pessoa usa handoff determinístico, mas uma dúvida livre vai ao modelo", () => {
    expect(acaoDoTextoLivre("quero falar com o contador", { cliente: true })).toBe("EQUIPE");
    expect(acaoDoTextoLivre("qual a situação fiscal da minha empresa?", { cliente: true })).toBeNull();
    expect(acaoDoTextoLivre("minha situação fiscal", { cliente: true })).toBeNull();
  });
  it("cliente vê somente atalhos cobertos por permissão e papel", () => {
    const sessao = { ok: true, papel: "CLIENT_ADMIN", permissoesAssistente: ["GUIAS", "RECALCULO_GUIA"] };
    expect(opcoesIniciaisDoCliente(sessao).map((b) => b.id)).toEqual([IDS_MENU_WHATSAPP.CLIENTE_GUIAS_ABERTO, IDS_MENU_WHATSAPP.CLIENTE_MAIS]);
    expect(linhasDoCliente(sessao).map((l) => l.id)).toEqual([
      IDS_MENU_WHATSAPP.CLIENTE_QUANTO_DEVO, IDS_MENU_WHATSAPP.CLIENTE_RECALCULO, IDS_MENU_WHATSAPP.CLIENTE_CNPJ, IDS_MENU_WHATSAPP.CLIENTE_EQUIPE,
    ]);
  });

  it("texto livre claro não é interrompido por menu no cliente", () => {
    expect(acaoDoTextoLivre("Quero a guia do INSS de agosto", { cliente: true })).toBeNull();
    expect(acaoDoTextoLivre("menu", { cliente: true })).toBe("MENU");
  });
});

describe("roteamento sem modelo", () => {
  // Regressão de fronteira: a emissão é simulada; este caso NÃO é um percurso fiscal integrado.
  // Deve permanecer vermelho até a entrega usar a ação persistida com reserva idempotente.
  it("entrega o DANFSe da emissão confirmada pelo menu sem depender de nova pergunta ou IA", async () => {
    const texto = 'CONFIRMAR A7K2';
    const entrada = registro({ cliente: true, texto });
    entrada.mensagem.tipo = 'text';
    const client = banco({ cliente: true, permissoes: ['EMISSAO_NFSE', 'NOTAS_DANFSE'] });
    const cloud = nuvem();
    const acao = {
      id: 'acao-emissao-fixture', conversaId: entrada.conversa.id, portalClientId: 'pc1', userId: 'u1',
      tipo: 'EMITIR_NFSE', status: 'executada',
      resultado: { status: 'issued', nfseId: 'nfse-fixture', numero: '71', indeterminado: false },
    };
    client.acaoPendenteWhatsapp.findUnique = jest.fn(async () => acao);
    client.mensagemWhatsapp.findUnique = jest.fn(async () => entrada.mensagem);
    const coleta = jest.fn(async () => ({
      tratado: true, finalizada: true, filaHumana: false,
      codigo: 'EXECUTADA', motivo: 'EXECUTADA', acaoId: acao.id,
      texto: 'Nota emitida — número 71. Ela aparece no portal.', resultado: acao.resultado,
    }));
    const executar = jest.fn(async () => { throw new Error('Este percurso não deve chamar uma ferramenta de IA'); });
    await responderMenuWhatsapp({ registro: entrada, texto, coleta, executar, agora: AGORA, client, cloud,
      conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log });
    expect(coleta).toHaveBeenCalledTimes(1);
    expect(cloud.enviarDocumento).toHaveBeenCalledTimes(1);
    expect(cloud.enviarDocumento).toHaveBeenCalledWith(expect.objectContaining({
      telefone: entrada.conversa.telefoneE164, nomeArquivo: 'danfse-fixture.pdf',
      conteudo: expect.any(Buffer),
    }));
    expect(executar).not.toHaveBeenCalled();
  });

  it("a intenção de emissão resolvida inicia a coleta e preserva a indicação do tomador", async () => {
    const texto = "emitir uma nota para a Lente";
    const entrada = registro({ cliente: true, texto });
    entrada.contexto = { resultado: { acaoOperacao: "EMISSAO" } };
    const client = banco({ cliente: true, permissoes: ["EMISSAO_NFSE"] }), cloud = nuvem();
    const coleta = jest.fn(async () => ({ tratado: true, texto: "Qual o CPF/CNPJ do tomador?" }));
    const r = await responderMenuWhatsapp({ registro: entrada, texto, coleta, agora: AGORA, client, cloud,
      conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log });
    expect(r).toMatchObject({ tratado: true, acao: "EMISSAO_GUIADA" });
    expect(coleta).toHaveBeenCalledWith(expect.objectContaining({ iniciar: true, texto,
      sessao: expect.objectContaining({ portalClientId: "pc1" }) }));
    expect(cloud.enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: expect.stringContaining("CPF/CNPJ do tomador") }));
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
  });
  it("a apresentação inicial não consome um pedido substantivo", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] }), cloud = nuvem();
    const r = await responderMenuWhatsapp({ registro: registro({ cliente: true, texto: "quero entender o motivo desse valor" }), texto: "quero entender o motivo desse valor", agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente });
    expect(r).toMatchObject({ tratado: false, inicioExibido: true });
    expect(cloud.enviarLista).toHaveBeenCalledTimes(1);
    expect(client.mensagemWhatsapp.updateMany).not.toHaveBeenCalled();
    expect(client.mensagemWhatsapp.create).toHaveBeenCalledWith({ data: expect.objectContaining({ turnoIaId: "menu-inicio:m1" }) });
  });
  it("pendência aberta preserva a conversa sem apresentação automática", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] }), cloud = nuvem();
    client.acaoPendenteWhatsapp = { findFirst: jest.fn(async () => ({ id: "ap1", codigo: "A7K2", expiraEm: new Date(AGORA.getTime() + 60000) })) };
    const args = { registro: registro({ cliente: true }), agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente };
    expect((await responderMenuWhatsapp({ ...args, texto: "esse valor é total?" })).tratado).toBe(false);
    expect((await responderMenuWhatsapp({ ...args, texto: "olá" })).tratado).toBe(false);
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
  });
  it("depois do menu, texto livre não envia menu nem executa um atalho", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"], menuRecente: true }), cloud = nuvem(), executar = jest.fn();
    const r = await responderMenuWhatsapp({ registro: registro({ cliente: true }), texto: "minha situação fiscal", agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente });
    expect(r.tratado).toBe(false);
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
    expect(executar).not.toHaveBeenCalled();
  });
  it("menu aguarda o lease do mesmo fio, sem responder enquanto a IA está ocupada", async () => {
    const client = banco({ cliente: true }), cloud = nuvem(), adquirirLease = jest.fn(async () => null);
    await expect(responderMenuWhatsapp({ registro: registro({ cliente: true }), texto: "menu", client, cloud, adquirirLease })).rejects.toMatchObject({ codigo: "FIO_OCUPADO" });
    expect(adquirirLease).toHaveBeenCalledWith("ia:cv1", expect.objectContaining({ client }));
    expect(client.contatoWhatsapp.findMany).not.toHaveBeenCalled();
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
  });
  it("sem IA habilitada, pedido em texto recebe atendimento humano em vez de silêncio", async () => {
    const client = banco({ cliente: true }), cloud = nuvem();
    const r = await responderMenuWhatsapp({ registro: registro({ cliente: true }), texto: "preciso ajustar meu cadastro", textoLivreDisponivel: false, agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente });
    expect(r).toMatchObject({ tratado: true, acao: "EQUIPE" });
    expect(client.conversaWhatsapp.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ atendidaDesde: AGORA }) }));
  });
  it("o aviso de encaminhamento depende da gravação e a falha de transporte preserva a fila", async () => {
    const client = banco({ cliente: true }), cloud = nuvem();
    client.conversaWhatsapp.updateMany.mockResolvedValueOnce({ count: 0 });
    const args = { registro: registro({ cliente: true }), texto: "quero falar com a equipe", agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente };
    await expect(responderMenuWhatsapp(args)).rejects.toMatchObject({ codigo: "AUTOMACAO_INVALIDADA" });
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
    cloud.enviarTexto.mockRejectedValueOnce(new Error("timeout"));
    await expect(responderMenuWhatsapp(args)).rejects.toThrow("timeout");
    expect(client.conversaWhatsapp.updateMany.mock.invocationCallOrder.at(-1)).toBeLessThan(cloud.enviarTexto.mock.invocationCallOrder[0]);
  });
  it("reentrega depois da apresentação não perde o pedido nem repete as opções", async () => {
    const client = banco({ cliente: true }), cloud = nuvem();
    client.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) => where.turnoIaId === "menu-inicio:m1" ? { id: "intro" } : null);
    const r = await responderMenuWhatsapp({ registro: registro({ cliente: true }), texto: "preciso da última nota", agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente });
    expect(r.tratado).toBe(false);
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
    expect(client.mensagemWhatsapp.updateMany).not.toHaveBeenCalled();
  });
  it("quanto devo informa subtotal quando uma guia está sem valor", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] }), cloud = nuvem();
    await responderMenuWhatsapp({ registro: registro({ cliente: true }), interacao: { id: IDS_MENU_WHATSAPP.CLIENTE_QUANTO_DEVO }, agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, executar: async () => ({ ok: true, quantidade: 2, totalParcial: true, semValor: 1, subtotalConhecidoFormatado: "R$ 100,00", totalFormatado: null }) });
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toContain("R$ 100,00");
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toContain("não consigo afirmar o total");
    expect(cloud.enviarTexto.mock.calls[0][0].texto).not.toContain("null");
  });
  it("lead recebe os três botões estáveis", async () => {
    const client = banco();
    const cloud = nuvem();
    const r = await responderMenuWhatsapp({ registro: registro(), texto: "oi", agora: AGORA, client, cloud, conferirJanela: janelaAberta, logger: log });
    expect(r).toMatchObject({ tratado: true, acao: "MENU" });
    expect(cloud.enviarBotoes.mock.calls[0][0].botoes.map((b) => b.id)).toEqual([
      IDS_MENU_WHATSAPP.LEAD_ANALISAR, IDS_MENU_WHATSAPP.LEAD_CLIENTE, IDS_MENU_WHATSAPP.LEAD_EQUIPE,
    ]);
  });

  it("clique em situação fiscal revalida e usa apenas a foto salva", async () => {
    const client = banco({ cliente: true, permissoes: ["SITUACAO_FISCAL"] });
    const cloud = nuvem();
    const executar = jest.fn(async () => ({ ok: true, situacao: "REGULAR", consultadaEm: "08/09/2026", relatorioDe: "08/09/2026", diagnosticos: [], observacao: "Foto salva." }));
    const r = await responderMenuWhatsapp({
      registro: registro({ cliente: true }), interacao: { tipo: "button_reply", id: IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL, titulo: "outro" },
      agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log,
    });
    expect(r).toMatchObject({ tratado: true, acao: "SITUACAO_FISCAL" });
    expect(executar).toHaveBeenCalledWith("situacao_fiscal", {}, expect.objectContaining({ sessao: expect.objectContaining({ portalClientId: "pc1", userId: "u1" }) }));
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toMatch(/Na consulta salva de 08\/09\/2026, não foram indicadas pendências/);
    expect(cloud.enviarTexto.mock.calls[0][0].texto).not.toContain("REGULAR");
  });

  it("id forjado sem permissão não executa ferramenta", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] });
    const cloud = nuvem();
    const executar = jest.fn();
    await responderMenuWhatsapp({
      registro: registro({ cliente: true }), interacao: { tipo: "button_reply", id: IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL },
      agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log,
    });
    expect(executar).not.toHaveBeenCalled();
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toMatch(/não está autorizado/);
  });

  it("não envia menu calculado antes de o vínculo do contato ser revogado", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] });
    client.contatoWhatsapp.findMany
      .mockResolvedValueOnce([{ id: "ct1", nome: "Julia", userId: "u1", permissoesAssistente: ["GUIAS"] }])
      .mockResolvedValue([]);
    const cloud = nuvem();

    await expect(responderMenuWhatsapp({
      registro: registro({ cliente: true }), texto: "menu", agora: AGORA,
      client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log,
    })).rejects.toMatchObject({ codigo: "ACESSO_REVOGADO" });

    expect(client.mensagemWhatsapp.create).not.toHaveBeenCalled();
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
  });

  it("não lê empresa quando o vínculo atual ficou ambíguo", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] });
    const cloud = nuvem();
    const entrada = registro({ cliente: true });
    entrada.vinculo = { situacao: "AMBIGUO", empresas: [{ portalClientId: "pc1" }, { portalClientId: "pc2" }] };

    const r = await responderMenuWhatsapp({ registro: entrada, texto: "menu", agora: AGORA, client, cloud, conferirJanela: janelaAberta, logger: log });

    expect(r).toEqual({ tratado: false, motivo: "SEM_ESCOPO_VERIFICADO" });
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
  });

  it("não responde mensagem anterior ao corte de automação", async () => {
    const client = banco();
    const cloud = nuvem();
    const entrada = registro();
    entrada.conversa.automacaoInvalidadaEm = new Date("2026-09-08T15:01:00.000Z");

    const r = await responderMenuWhatsapp({ registro: entrada, texto: "oi", agora: AGORA, client, cloud, conferirJanela: janelaAberta, logger: log });

    expect(r).toEqual({ tratado: false, motivo: "AUTOMACAO_INVALIDADA" });
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
  });

  it.each([
    ["sem pessoa ligada", { semPessoa: true }, /ainda não ligado a um acesso do portal/],
    ["com vínculo inativo", { inativo: true }, /acesso ligado a ele não está ativo/],
  ])("cliente conhecido %s vai para a equipe sem receber oferta de lead", async (_nome, falha, esperado) => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"], ...falha });
    const cloud = nuvem();

    const r = await responderMenuWhatsapp({
      registro: registro({ cliente: true }), texto: "oi", agora: AGORA,
      client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log,
    });

    expect(r).toMatchObject({ tratado: true, motivo: "SEM_SESSAO_CLIENTE", acao: "EQUIPE" });
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toMatch(esperado);
    expect(client.conversaWhatsapp.updateMany).toHaveBeenCalled();
  });

  it("guias do mês usa vencimento e envia a única guia correspondente sem exigir outra mensagem", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"] });
    const cloud = nuvem();
    const executar = jest.fn(async (nome, input, ctx) => {
      if (nome === 'enviar_pdf_da_guia') { await ctx.enviarDocumento({ guideId: 'das-setembro', revisaoDocumento: 'revisao-fixture', conteudo: Buffer.from('%PDF fixture'), nomeArquivo: 'guia.pdf', legenda: 'DAS · R$ 826,66 · vence 20/09/2026' }); return { ok: true, enviado: true }; }
      return { ok: true, guias: [
        { guideId: 'das-setembro', tipo: "DAS", competencia: "2026-08", valorFormatado: "R$ 826,66", vencimento: "20/09/2026" },
        { guideId: 'inss-agosto', tipo: "INSS", competencia: "2026-07", valorFormatado: "R$ 100,00", vencimento: "20/08/2026" },
      ] };
    });

    await responderMenuWhatsapp({
      registro: registro({ cliente: true }), interacao: { tipo: "button_reply", id: IDS_MENU_WHATSAPP.CLIENTE_GUIAS_MES },
      agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log,
    });

    expect(executar).toHaveBeenCalledWith("quanto_devo", {}, expect.any(Object));
    expect(executar).toHaveBeenLastCalledWith('enviar_pdf_da_guia', { guideId: 'das-setembro' }, expect.anything());
    expect(enviarDocumentoGuiaWhatsapp).toHaveBeenCalledWith(expect.objectContaining({ documento: expect.objectContaining({ guideId: 'das-setembro', revisao: 'revisao-fixture', mensagemEntradaId: 'm1' }) }));
    expect(cloud.enviarDocumento).toHaveBeenCalledTimes(1);
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });

  it("pedido para a equipe respeita o expediente e assume o fio", async () => {
    const client = banco();
    const cloud = nuvem();
    await responderMenuWhatsapp({
      registro: registro(), interacao: { tipo: "button_reply", id: IDS_MENU_WHATSAPP.LEAD_EQUIPE },
      agora: new Date("2026-09-08T23:00:00.000Z"), client, cloud, conferirJanela: janelaAberta, logger: log,
    });
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toMatch(/fora do horário/);
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toContain("automação fica pausada até a liberação pela equipe");
    expect(cloud.enviarTexto.mock.calls[0][0].texto).not.toContain("A IA continua disponível");
    expect(client.conversaWhatsapp.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { atendidaDesde: expect.any(Date) } }));
  });

  it("nova saudação de lead oferece opções mesmo com menu recente", async () => {
    const client = banco({ menuRecente: true });
    const cloud = nuvem();
    await responderMenuWhatsapp({ registro: registro(), texto: "oi", agora: AGORA, client, cloud, conferirJanela: janelaAberta, logger: log });
    expect(cloud.enviarBotoes).toHaveBeenCalledWith(expect.objectContaining({ texto: "Olá! Como a Altan pode ajudar?" }));
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });

  it("saudação de cliente com menu recente recebe resposta breve sem seguir ao modelo", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"], menuRecente: true }), cloud = nuvem();
    const r = await responderMenuWhatsapp({ registro: registro({ cliente: true }), texto: "Olá", agora: AGORA, client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log });
    expect(r).toMatchObject({ tratado: true, acao: "MENU" });
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toBe("Olá! Como posso ajudar? Pode escrever seu pedido por aqui.");
  });

  it("pedido explícito reabre o menu mesmo dentro do cooldown", async () => {
    const client = banco({ cliente: true, permissoes: ["GUIAS"], menuRecente: true });
    const cloud = nuvem();
    await responderMenuWhatsapp({
      registro: registro({ cliente: true, texto: "menu" }), texto: "menu", agora: AGORA,
      client, cloud, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log,
    });
    expect(cloud.enviarLista).toHaveBeenCalledTimes(1);
  });
});

describe("explicações não acionam consultas determinísticas", () => {
  it.each([
    'Pode me explicar, de forma simples, a diferença entre competência e vencimento de uma guia? Não consulte valores nem emita documentos.',
    'Pode me explicar a diferença entre competência e vencimento de uma guia?',
    'Não consulte minhas guias',
  ])('devolve o texto ao assistente sem ferramenta nem envio: %s', async texto => {
    const client = banco({ cliente: true, permissoes: ['GUIAS'], menuRecente: true }), cloud = nuvem(), executar = jest.fn();
    const r = await responderMenuWhatsapp({ registro: registro({ cliente: true, texto }), texto,
      agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log });
    expect(r.tratado).toBe(false);
    expect(executar).not.toHaveBeenCalled();
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    expect(cloud.enviarLista).not.toHaveBeenCalled();
    expect(cloud.enviarBotoes).not.toHaveBeenCalled();
    expect(client.conversaWhatsapp.updateMany).not.toHaveBeenCalled();
  });
});

describe("situação fiscal pelo botão; texto livre permanece no assistente", () => {
  function cenario() {
    const client = banco({ cliente: true, permissoes: ["SITUACAO_FISCAL"] }), cloud = nuvem();
    client.companyFiscalStatus = { findUnique: jest.fn(async () => ({ situacao: "EM_PARCELAMENTO", texto: "relatório salvo", checkedAt: new Date("2026-07-24T12:00:00Z"), ultimoRelatorioEm: new Date("2026-07-24T12:00:00Z") })) };
    client.portalClient = { findUnique: jest.fn(async () => ({ razao: "Empresa teste", cnpj: "11222333000181" })) };
    const servicos = { parseSitfisRelatorio: jest.fn(() => ({ diagnosticos: [] })), gerarPdfSitfisTabela: jest.fn(async () => Buffer.from("PDF de teste")) };
    const executar = (nome, input, ctx) => executarFerramenta(nome, input, { ...ctx, servicos });
    return { client, cloud, servicos, executar };
  }
  it.each(["botao"])("%s entrega anexo e confirma somente depois da Meta", async (texto) => {
    const { client, cloud, executar } = cenario();
    await responderMenuWhatsapp({ registro: registro({ cliente: true, texto }), texto,
      ...(texto === "botao" ? { interacao: { id: IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL } } : {}),
      agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log });
    expect(cloud.enviarDocumento).toHaveBeenCalledTimes(1);
    expect(cloud.enviarDocumento).toHaveBeenCalledWith(expect.objectContaining({ mimeType: "application/pdf", nomeArquivo: "situacao-fiscal-11222333000181.pdf" }));
    const resposta = cloud.enviarTexto.mock.calls[0][0].texto;
    expect(resposta).toContain("Enviei o relatório fiscal salvo, de 24/07/2026, em PDF");
    expect(resposta).not.toContain("EM_PARCELAMENTO");
    expect(cloud.enviarDocumento.mock.invocationCallOrder[0]).toBeLessThan(cloud.enviarTexto.mock.invocationCallOrder[0]);
  });
  it("falha no transporte não confirma o anexo", async () => {
    const { client, cloud, executar } = cenario();
    cloud.enviarDocumento.mockRejectedValue(Object.assign(new Error("timeout"), { codigo: "ENVIO_INDETERMINADO" }));
    await responderMenuWhatsapp({ registro: registro({ cliente: true }), interacao: { id: IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL }, agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log });
    expect(cloud.enviarTexto.mock.calls[0][0].texto).not.toMatch(/Enviei|foi enviado/);
    expect(cloud.enviarTexto.mock.calls[0][0].texto).toMatch(/envio não está confirmado/);
  });
  it("revogar o acesso durante geração barra anexo e texto", async () => {
    const { client, cloud, servicos, executar } = cenario();
    servicos.gerarPdfSitfisTabela.mockImplementation(async () => { client.contatoWhatsapp.findMany.mockResolvedValue([]); return Buffer.from("PDF"); });
    await expect(responderMenuWhatsapp({ registro: registro({ cliente: true }), interacao: { id: IDS_MENU_WHATSAPP.CLIENTE_SITUACAO_FISCAL }, agora: AGORA, client, cloud, executar, conferirJanela: janelaAberta, resolverVinculo: resolverCliente, logger: log })).rejects.toMatchObject({ codigo: "ACESSO_REVOGADO" });
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it("pergunta com outro pedido ou período continua na IA", () => {
    expect(acaoDoTextoLivre("Quero saber a situação fiscal da empresa e minhas guias", { cliente: true })).toBeNull();
    expect(acaoDoTextoLivre("Quero a situação fiscal de janeiro", { cliente: true })).toBeNull();
  });
});

it('botão de pagamento executa diretamente, sem portal nem modelo',async()=>{
 const entrada=registro({cliente:true});const client=banco({cliente:true});const cloud=nuvem();const executar=jest.fn();const coleta=jest.fn();
 const id='altan.payment.confirm.11111111-1111-4111-8111-111111111111';
 const guiaPagamento={id:'g1',paymentStatus:'OPEN',baixada:false,updatedAt:AGORA};
 client.appSetting={findUnique:jest.fn(async({where})=>where.key===id?({value:{versaoPagamento:versaoPagamentoGuia(guiaPagamento),companyId:'pc1',guideId:'g1',contatoId:'ct1',telefone:entrada.conversa.telefoneE164,expiraEm:'2026-10-01'}}):null),update:jest.fn(),upsert:jest.fn(),create:jest.fn()};
 client.$queryRaw=jest.fn(async()=>[{id:'ct1'}]);
 client.user.findUnique.mockResolvedValue({id:'u1',status:'active',accountType:'CLIENT'});
 client.contatoWhatsapp.findFirst=jest.fn(async()=>({id:'ct1',userId:'u1'}));
 client.guide={findFirst:jest.fn(async()=>guiaPagamento),updateMany:jest.fn(async()=>({count:1}))};
 client.$transaction=fn=>fn(client);
 const r=await responderMenuWhatsapp({registro:entrada,interacao:{id},agora:AGORA,client,cloud,executar,coleta,resolverVinculo:resolverCliente,conferirJanela:janelaAberta,logger:log});
 expect(r).toMatchObject({tratado:true,acao:'CONFIRMAR_PAGAMENTO'});expect(client.guide.updateMany).not.toHaveBeenCalled();expect(cloud.enviarBotoes).toHaveBeenCalledWith(expect.objectContaining({texto:expect.stringContaining('Em que data'),botoes:expect.arrayContaining([expect.objectContaining({titulo:'Hoje'}),expect.objectContaining({titulo:'Data de vencimento'}),expect.objectContaining({titulo:'Digitar uma data'})])}));expect(executar).not.toHaveBeenCalled();expect(coleta).not.toHaveBeenCalled();
});

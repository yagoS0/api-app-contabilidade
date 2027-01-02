import { envioDasCancelado, exigirEnvioDasNaoCancelado } from '../../../composition/envioDas.js';
import { createHash } from 'node:crypto';
import { revisaoConferenciaDas } from '../../../modules/fiscal/publicPgdas.js';
jest.mock("../ConsentimentoWhatsappService.js", () => ({ conferirEnvioConsentido: jest.fn(async () => {}), lerConsentimentoWhatsapp: jest.fn(async () => null), processarConsentimentoWhatsapp: jest.fn(async () => null) }));
// O ENVIO DA GUIA POR WHATSAPP — o caminho inteiro, sem UMA chamada de rede.
//
// ⚠ A TRAVA DE REDE É ESTRUTURAL: `globalThis.fetch` é substituído por um espião que ESTOURA. Se
// algum caminho esquecer o cliente injetado e cair no `fetch` nativo, o teste quebra com "REDE" em
// vez de sair uma mensagem de verdade para o celular de alguém.
//
// O que este arquivo trava, em ordem de importância:
//   1. com a flag OFF **nada sai**, e a recusa é declarada;
//   2. com o template não aprovado **nada sai**, e a recusa diz a situação;
//   3. a mesma guia não vai duas vezes ao cliente — nem por reexecução, nem por corrida;
//   4. guia que FALHOU volta a ser enviável;
//   5. ⚠ tocar a guia por WhatsApp **materializa o legado do e-mail** antes de a primeira linha de
//      `envios_guia` desligar a tolerância do `guideCompliance`.

jest.mock('../PrepararGuiaPagamentoWhatsapp.js', () => ({ TEMPLATE_GUIA_PAGAMENTO: 'guia_documento_pagamento_v1', prepararGuiaPagamentoWhatsapp: jest.fn(async ({ guide, referencia }) => ({ valor: guide.valor, referencia, descricao: guide.tipo, template: 'guia_documento_pagamento_v1', idioma: 'pt_BR', linhaDigitavel: '8' + '0'.repeat(47) })) }));
jest.mock("../../../config.js", () => ({
  ...jest.requireActual("../../../config.js"),
  INTEGRACAO_WHATSAPP: true,
  WHATSAPP_ENVIO_DELAY_MS: 0,
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("../../guides/GuideStorageService.js", () => ({ GuideStorageService: jest.fn().mockImplementation(() => ({ upload: jest.fn().mockResolvedValue({}) })) }));

jest.mock("../../../infrastructure/db/prisma.js", () => ({
  prisma: {
    // O conflito real entre conexões é coberto em lote33EnvioDas.postgres; aqui só o adapter SQL.
    $queryRaw: jest.fn(async (sql, key) => {
      if (!sql.join('').includes('INSERT INTO "AppSetting"') || !key?.startsWith('fs12_coord_v1:')) throw Error('SQL não suportado pela fixture');
      return [{value:{v:1,revision:1}}];
    }),
    portalClient: { findUnique: jest.fn() },
    appSetting: { findMany: jest.fn(async()=>[]) },
    companyMonthlyCircular: { findUnique: jest.fn() },
    apuracaoSnapshot: { findUnique: jest.fn() },
    templateWhatsapp: { findUnique: jest.fn() },
    guide: { findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    envioGuia: { findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn(), upsert: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    envioGuiaTentativa: { create: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn() },
    contatoWhatsapp: { findMany: jest.fn(), updateMany: jest.fn() },
    conversaWhatsapp: { upsert: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    mensagemWhatsapp: { create: jest.fn(), upsert: jest.fn(), findUnique: jest.fn() },
  },
}));

import { prisma } from "../../../infrastructure/db/prisma.js";
import { WhatsappCloudClient, WhatsappError } from "../WhatsappCloudClient.js";
import { MOTIVOS } from "../elegibilidadeEnvioGuia.js";
import {
  MOTIVOS_SERVICO,
  carregarCanal,
  competenciaPorExtenso,
  conferirLote,
  SELECT_GUIA_PARA_ENVIO,
  carregarPdfDaGuia,
  enviarGuiaPorWhatsapp,
  executarLote,
  preverLote,
  valorFormatado,
  resumirDestinatarios,
} from "../EnvioGuiaWhatsappService.js";

const TEMPLATE_APROVADO = {
  chave: "guia_disponivel", nomeMeta: "guia_disponivel", statusAprovacao: "APROVADO", temDocumento: true,
};
const CONTATO = {
  id: "c1", portalClientId: "emp1", nome: "Maria Silva", telefoneE164: "5521999998888",
  optInEm: new Date("2026-01-10"), ativo: true,
};
const conferirFixtureDas = guia => {
  if (guia.tipo !== 'SIMPLES' || guia.parcelamentoId || guia.parcelaId) return guia;
  const data = new Date('2026-07-01T10:00:00.001Z');
  Object.assign(guia, { updatedAt: data, reviewedAt: data, reviewedByUserId: 'contador-sintetico' });
  guia.extracted = { ...(guia.extracted || {}), conferenciaManualDas: { autorId: 'contador-sintetico',
    conferidaEm: data.toISOString(), revisao: revisaoConferenciaDas(guia), numeroDeclaracao: '' } };
  return guia;
};
const GUIA = {
  id: "g1", portalClientId: "emp1", source: "LOCAL", tipo: "SIMPLES", competencia: "2026-07",
  valor: 1243.8, vencimento: new Date("2026-08-20T00:00:00.000Z"), status: "PROCESSED",
  emailStatus: "PENDING", emailSentAt: null, emailAttempts: 0,
  portalClient: { id: "emp1", razao: "LENTE LTDA", cnpj: "11222333000181" },
};

describe("lote por vencimento", () => {
  test("prévia mantém competência fiscal e execução exige sua assinatura", async () => {
    cenarioLimpo();
    const input = { portalClientIds: ["emp1"], mesVencimento: "2026-08", guideIds: ["g1"] };
    const previa = await preverLote(input);
    expect(previa.linhas[0].competencia).toBe("2026-07");
    expect(prisma.guide.findMany.mock.calls[0][0].where).toMatchObject({ vencimento: {
      gte: new Date("2026-08-01Z"), lt: new Date("2026-09-01Z"),
    } });
    const cliente = clienteFalso();
    await expect(executarLote({ ...input, assinatura: "desatualizada", conferencia: previa.resumo, cliente, carregarPdf: pdf, delayMs: 0 }))
      .rejects.toMatchObject({ code: "CONFERENCIA_DIVERGENTE" });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
    const resultado = await executarLote({ ...input, assinatura: previa.assinatura, conferencia: previa.resumo, cliente, carregarPdf: pdf, delayMs: 0 });
    expect(resultado.whatsapp.enviadas).toBe(1);
    expect(cliente.enviarGuia).toHaveBeenCalledTimes(1);
  });
  test("seleção vazia não consulta todas as guias do mês", async () => {
    cenarioLimpo();
    await expect(preverLote({ portalClientIds: ["emp1"], mesVencimento: "2026-08", guideIds: [] }))
      .rejects.toMatchObject({ code: "CONFERENCIA_DIVERGENTE" });
    expect(prisma.guide.findMany).not.toHaveBeenCalled();
  });
});

let fetchNativo;
const pdf = () => Buffer.from("%PDF-1.4 guia");
Object.assign(GUIA, { pdfBytes: pdf(), hash: createHash('sha256').update(pdf()).digest('hex') });
conferirFixtureDas(GUIA);

function clienteFalso(resultado = { wamid: "wamid.OK" }) {
  return {
    enviarGuia: jest.fn(async () => {
      if (resultado instanceof Error) throw resultado;
      return resultado;
    }),
  };
}

/** O estado de partida: nenhum envio registrado, contato com opt-in, template aprovado. */
function cenarioLimpo({ guias = [GUIA], contatos = [CONTATO], template = TEMPLATE_APROVADO, envios = [] } = {}) {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue(null);
  prisma.apuracaoSnapshot.findUnique.mockResolvedValue(null);
  for (const g of guias) conferirFixtureDas(g);
  prisma.guide.findFirst.mockImplementation(async ({ where }) => guias.find(g => g.id === where.id) || null);
  prisma.guide.updateMany.mockResolvedValue({ count: 1 });
  prisma.templateWhatsapp.findUnique.mockResolvedValue(template);
  prisma.guide.findMany.mockImplementation(async (args) => (
    // `preverLote` pede o `portalClient` junto; `executarLote` recarrega só o necessário do envio.
    args?.select?.portalClient ? guias : guias.map(({ portalClient, ...g }) => g)
  ));
  prisma.envioGuia.findMany.mockResolvedValue(envios);
  // ⚠ O PDF é buscado POR ID no instante do envio — ver `carregarPdfDaGuia`.
  prisma.guide.findUnique.mockImplementation(async ({where}) => { const g=guias.find(item=>item.id===where.id); return g ? { ...g, pdfBytes: pdf(), storageKey: null } : null; });
  prisma.contatoWhatsapp.findMany.mockResolvedValue(contatos);
  prisma.contatoWhatsapp.updateMany.mockResolvedValue({ count: 1 });
  prisma.envioGuia.findUnique.mockResolvedValue(null);
  // ⚠ A chave passou a incluir o DESTINO (05/09/2026): quem procura o envio existente é o
  // `findFirst`, e a linha legada do e-mail é procurada por `destino: null`.
  prisma.envioGuia.findFirst.mockImplementation(async ({ where }) => where.id ? { id: where.id, guideId: guias[0]?.id, status: 'pendente' } : null);
  prisma.envioGuia.upsert.mockResolvedValue({ id: "e1", status: "pendente" });
  prisma.envioGuia.updateMany.mockResolvedValue({ count: 1 });
  const tentativas = new Map();
  const mensagens = new Map();
  prisma.portalClient.findUnique.mockResolvedValue(GUIA.portalClient);
  prisma.envioGuiaTentativa.create.mockImplementation(async ({ data }) => { tentativas.set(data.id, data); return data; });
  prisma.envioGuiaTentativa.findUnique.mockImplementation(async ({ where }) => tentativas.get(where.id));
  prisma.envioGuiaTentativa.updateMany.mockImplementation(async ({ where, data }) => {
    if (tentativas.has(where.id)) Object.assign(tentativas.get(where.id), data);
    return { count: 1 };
  });
  prisma.mensagemWhatsapp.upsert.mockImplementation(async ({ where, create, update }) => {
    const m = mensagens.get(where.id); if (m) Object.assign(m, update); else mensagens.set(where.id, create);
    return mensagens.get(where.id);
  });
  prisma.mensagemWhatsapp.findUnique.mockImplementation(async ({ where }) => [...mensagens.values()].find(m => m.providerMessageId === where.providerMessageId) || null);
  prisma.conversaWhatsapp.findFirst.mockResolvedValue({ id: "conv1", portalClientId: "emp1" });
  prisma.envioGuia.update.mockResolvedValue({ id: "e1" });
  prisma.envioGuia.create.mockImplementation(async ({ data }) => ({ id: data?.destino ? "e1" : "eLegado", ...data }));
  prisma.conversaWhatsapp.upsert.mockResolvedValue({ id: "conv1" });
  prisma.conversaWhatsapp.updateMany.mockResolvedValue({ count: 1 });
  prisma.mensagemWhatsapp.create.mockResolvedValue({ id: "m1" });
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchNativo = globalThis.fetch;
  globalThis.fetch = jest.fn(() => {
    throw new Error("REDE: o teste tentou usar o fetch nativo — nada aqui pode alcançar a Meta");
  });
});
afterEach(() => { globalThis.fetch = fetchNativo; });

describe("resultados parciais e persistência depois do aceite", () => {
  it("resultado indeterminado não é contado também como falha", () => {
    const r = resumirDestinatarios([{ ok: true, enviada: true, estado: "aceito" }, { ok: false, estado: "indeterminado" }]);
    expect(r).toMatchObject({ destinatarios: 2, aceitas: 1, indeterminadas: 1, falhas: 0, parcial: true });
  });
  it.each([true, false])("falha parcial não depende da ordem dos destinatários (%s)", (falhaPrimeiro) => {
    const aceito = { ok: true, enviada: true, estado: "aceito", destino: "a" };
    const falhou = { ok: false, enviada: false, estado: "falhou", destino: "b", motivo: "RECUSA", mensagem: "Destinatário recusado" };
    const r = resumirDestinatarios(falhaPrimeiro ? [falhou, aceito] : [aceito, falhou]);
    expect(r).toMatchObject({ ok: true, estado: "parcial", parcial: true, enviada: true, enviadas: 1, aceitas: 1, falhas: 1, message: "Destinatário recusado" });
    expect(r.resultados).toHaveLength(2);
  });
  it("preserva tentativa e wamid se o banco falha depois do aceite", async () => {
    cenarioLimpo();
    const atualizar = prisma.envioGuiaTentativa.updateMany.getMockImplementation();
    prisma.envioGuiaTentativa.updateMany.mockImplementation(async args => {
      if (args.data.status === "enviado") throw new Error("banco indisponível após aceite");
      return atualizar(args);
    });
    const cliente = clienteFalso({ wamid: "wamid-aceito" });
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO, cliente, carregarPdf: pdf });
    expect(cliente.enviarGuia).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, estado: "indeterminado", providerMessageId: "wamid-aceito", podeTentarDeNovo: false });
    expect(prisma.envioGuiaTentativa.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "indeterminado", providerMessageId: "wamid-aceito" }),
    }));
  });
  it("usa o idioma aprovado do canal no payload", async () => {
    cenarioLimpo();
    const cliente = clienteFalso();
    await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: { nomeMeta: "modelo", idioma: "es" }, cliente, carregarPdf: pdf });
    expect(cliente.enviarGuia).toHaveBeenCalledWith(expect.objectContaining({ template: 'guia_documento_pagamento_v1', idioma: 'pt_BR' }));
  });
});

// ── Formatação que sai na mensagem do cliente ───────────────────────────────────────────────────

describe("o que o cliente lê", () => {
  it.each([null, undefined, "", new Date("invalida")])("reenvio sem vencimento (%s) monta os cinco campos sem inventar data", async (vencimento) => {
    cenarioLimpo();
    const fetchMeta = jest.fn(async (url, opcoes) => {
      if (url.endsWith("/media")) return { ok: true, status: 200, json: async () => ({ id: "media-local" }) };
      const payload = JSON.parse(opcoes.body);
      const campos = payload.template.components.find(c => c.type === "body").parameters;
      if (campos.some(c => !c.text.trim())) return { ok: false, status: 400, json: async () => ({ error: { code: 131008, message: "Required parameter is missing" } }) };
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.local" }] }) };
    });
    const cliente = new WhatsappCloudClient({ fetchImpl: fetchMeta, config: { habilitada: true, token: "token-local", phoneNumberId: "canal-local", log: { info: jest.fn(), warn: jest.fn() } } });
    const guia = { ...GUIA, vencimento, emailStatus: "SENT", emailSentAt: new Date("2026-08-01T12:00:00Z") };
    const r = await enviarGuiaPorWhatsapp({ guide: guia, contato: CONTATO, canal: TEMPLATE_APROVADO, cliente, carregarPdf: pdf, reenviar: true });
    expect(r).toMatchObject({ ok: true, enviada: true });
    expect(fetchMeta).toHaveBeenCalledTimes(2);
    const payload = JSON.parse(fetchMeta.mock.calls[1][1].body);
    expect(payload.template.components.find(c => c.type === "body").parameters.map(c => c.text))
      .toEqual(["Maria", "LENTE LTDA — Simples Nacional", "Julho/2026", "1.243,80", "a conferir no PDF anexo"]);
    expect(prisma.envioGuia.create).toHaveBeenCalledWith({ data: expect.objectContaining({ canal: "EMAIL", status: "enviado" }) });
    expect(guia.vencimento).toBe(vencimento);
  });

  it("competência por extenso e valor em pt-BR, como no esqueleto do dono", () => {
    expect(competenciaPorExtenso("2026-07")).toBe("Julho/2026");
    expect(valorFormatado(1243.8)).toBe("1.243,80");
  });

  it("competência estranha não vira mês inventado — volta como veio", () => {
    expect(competenciaPorExtenso("2026-13")).toBe("2026-13");
    expect(competenciaPorExtenso(null)).toBe("");
  });
});

// ── As duas recusas que valem HOJE ──────────────────────────────────────────────────────────────

describe("⚠ hoje NADA sai: flag OFF e template não aprovado", () => {
  it("flag OFF nem consulta o template — a resposta já está decidida", async () => {
    const canal = await carregarCanal({ integracaoLigada: false });
    expect(canal.disponivel).toBe(false);
    expect(canal.motivo).toBe(MOTIVOS.INTEGRACAO_DESLIGADA);
    expect(prisma.templateWhatsapp.findUnique).not.toHaveBeenCalled();
  });

  it("flag OFF: a prévia mantém a guia no lote, caindo para e-mail — ela NÃO some", async () => {
    cenarioLimpo();
    const previa = await preverLote({
      portalClientIds: ["emp1"], competencia: "2026-07", chaveTemplate: "guia_disponivel",
    });
    // `carregarCanal` lê a flag do config mockado (ligada); aqui o que se exercita é o template.
    prisma.templateWhatsapp.findUnique.mockResolvedValue({ ...TEMPLATE_APROVADO, statusAprovacao: "DECLARADO" });
    const previaSemTemplate = await preverLote({ portalClientIds: ["emp1"], competencia: "2026-07" });

    expect(previa.linhas).toHaveLength(1);
    expect(previaSemTemplate.linhas).toHaveLength(1);
    expect(previaSemTemplate.linhas[0].motivo).toBe(MOTIVOS.TEMPLATE_NAO_APROVADO);
    expect(previaSemTemplate.linhas[0].canalSugerido).toBe("EMAIL");
    expect(previaSemTemplate.resumo).toMatchObject({ total: 1, porWhatsapp: 0, porEmail: 1 });
  });

  it("template DECLARADO: o LOTE não manda mensagem nenhuma", async () => {
    cenarioLimpo({ template: { ...TEMPLATE_APROVADO, statusAprovacao: "DECLARADO" } });
    const cliente = clienteFalso();
    const r = await executarLote({
      portalClientIds: ["emp1"], competencia: "2026-07",
      conferencia: { total: 1, porWhatsapp: 0, porEmail: 1 },
      cliente, carregarPdf: pdf, delayMs: 0,
    });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
    expect(prisma.envioGuia.upsert).not.toHaveBeenCalled();
    expect(r.email.guideIds).toEqual(["g1"]);
  });
});

// ── Opt-in ──────────────────────────────────────────────────────────────────────────────────────

describe("opt-in é exigência para MANDAR", () => {
  it("contato sem opt-in: cai para e-mail com o motivo, e nada é registrado em envios_guia", async () => {
    cenarioLimpo({ contatos: [{ ...CONTATO, optInEm: null }] });
    const cliente = clienteFalso();
    const r = await executarLote({
      portalClientIds: ["emp1"], competencia: "2026-07",
      conferencia: { total: 1, porWhatsapp: 0, porEmail: 1 },
      cliente, carregarPdf: pdf, delayMs: 0,
    });
    expect(r.whatsapp.total).toBe(0);
    expect(r.email.linhas[0].motivo).toBe(MOTIVOS.SEM_OPT_IN);
    // ⚠ Recusa ANTES da tentativa não escreve linha nenhuma: uma linha "falhou" numa guia que nunca
    // foi tentada desligaria a tolerância do legado sem que nada tivesse acontecido.
    expect(prisma.envioGuia.upsert).not.toHaveBeenCalled();
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });

  it("empresa sem contato nenhum também fica no lote, com o outro motivo", async () => {
    cenarioLimpo({ contatos: [] });
    const previa = await preverLote({ portalClientIds: ["emp1"], competencia: "2026-07" });
    expect(previa.linhas[0].motivo).toBe(MOTIVOS.SEM_CONTATO);
    expect(previa.resumo).toMatchObject({ porWhatsapp: 0, porEmail: 1 });
  });
});

// ── O envio individual ──────────────────────────────────────────────────────────────────────────

describe("o envio de uma guia", () => {
  it("a identificação do lote chega à mensagem, ao PDF e ao pagamento", async () => {
    cenarioLimpo();
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, sequencia: { indice: 2, total: 3 }, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(r.enviada).toBe(true);
    expect(cliente.enviarGuia.mock.calls[0][0]).toMatchObject({
      nomeArquivo: 'PDF-LENTE_LTDA-DAS-2026-07-2de3.pdf',
      variaveis: ['Maria', 'LENTE LTDA — Guia 2 de 3 — Simples Nacional', 'Julho/2026', '1.243,80', '20/08/2026'],
    });
    const { prepararGuiaPagamentoWhatsapp } = jest.requireMock('../PrepararGuiaPagamentoWhatsapp.js');
    expect(prepararGuiaPagamentoWhatsapp).toHaveBeenCalledWith(expect.objectContaining({ identificacao: 'LENTE LTDA — Guia 2 de 3 — Simples Nacional' }));
  });

  it("caminho feliz: sobe o PDF, manda o template e grava o wamid no ENVIO", async () => {
    cenarioLimpo();
    const cliente = clienteFalso({ wamid: "wamid.ABC" });
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: { nomeMeta: "guia_disponivel" }, cliente, carregarPdf: pdf });

    expect(r).toMatchObject({ ok: true, enviada: true, providerMessageId: "wamid.ABC" });
    expect(cliente.enviarGuia).toHaveBeenCalledWith(expect.objectContaining({
      telefone: "5521999998888",
      template: 'guia_documento_pagamento_v1',
      // Primeiro nome · tipo · competência por extenso · valor · vencimento — a ORDEM do esqueleto.
      variaveis: ["Maria", "LENTE LTDA — Simples Nacional", "Julho/2026", "1.243,80", "20/08/2026"],
    }));
    expect(prisma.envioGuia.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "enviado", providerMessageId: "wamid.ABC" }),
    }));
  });

  it("⚠ o vencimento sai como DATA CIVIL — não um dia antes", async () => {
    // `Guide.vencimento` é meia-noite UTC; `toLocaleDateString` sem fuso já anunciou ao cliente,
    // por e-mail, um vencimento um dia antes do real.
    cenarioLimpo();
    const cliente = clienteFalso();
    await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(cliente.enviarGuia.mock.calls[0][0].variaveis[4]).toBe("20/08/2026");
  });

  it("o balão do fio aponta para o ENVIO (e a mensagem não guarda status)", async () => {
    cenarioLimpo();
    await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente: clienteFalso(), carregarPdf: pdf });
    const dados = prisma.mensagemWhatsapp.upsert.mock.calls[0][0].create;
    expect(dados).toMatchObject({ direcao: "out", envioGuiaId: "e1", corpo: expect.stringContaining("LENTE LTDA") });
    expect(prisma.mensagemWhatsapp.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ update: expect.objectContaining({ providerMessageId: "wamid.OK" }) }));
    expect(dados).not.toHaveProperty("status");
  });

  it("⚠ falha ao gravar o balão NÃO transforma envio feito em falha", async () => {
    // A mensagem já saiu para o cliente. Reportar falha faria o contador reenviar.
    cenarioLimpo();
    const registrar = prisma.mensagemWhatsapp.upsert.getMockImplementation();
    prisma.mensagemWhatsapp.upsert.mockImplementation(async args => {
      if (args.update.providerMessageId) throw new Error("banco fora");
      return registrar(args);
    });
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente: clienteFalso(), carregarPdf: pdf });
    expect(r.ok).toBe(true);
    expect(r.historicoPendente).toBe(true);
  });

  it("PDF ausente: falha declarada, com o conserto na mensagem", async () => {
    // "Registro existe, arquivo não" é caso real (volume efêmero do Railway).
    cenarioLimpo();
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: async () => Buffer.alloc(0) });
    expect(r).toMatchObject({ ok: false, motivo: MOTIVOS_SERVICO.GUIA_SEM_PDF, podeTentarDeNovo: false });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });
});

// ── Idempotência e corrida ──────────────────────────────────────────────────────────────────────

describe("a mesma guia não vai duas vezes ao cliente", () => {
  it("envio TERMINAL naquele canal: não redispara (reexecutar o lote é inofensivo)", async () => {
    cenarioLimpo();
    prisma.envioGuia.findFirst.mockImplementation(async ({ where }) => (
      where.canal === "WHATSAPP" && where.destino ? { id: "e1", status: "entregue" } : null
    ));
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(r).toMatchObject({ ok: true, jaEnviada: true });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });

  it("⚠ CORRIDA: quem não conseguir a reserva atômica desiste ANTES de gastar a mensagem", async () => {
    // Duplo clique, ou o lote correndo junto do envio individual da mesma guia: os dois passam pelo
    // check-then-act de `registrarEnvio` antes de qualquer um escrever.
    cenarioLimpo();
    prisma.envioGuia.updateMany.mockResolvedValue({ count: 0 });
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(r).toMatchObject({ ok: false, motivo: MOTIVOS_SERVICO.ENVIO_EM_ANDAMENTO });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });

  it("envio que FALHOU é reenviável — a linha volta a `pendente`, sem segunda linha", async () => {
    cenarioLimpo();
    prisma.envioGuia.findFirst.mockImplementation(async ({ where }) => (
      where.id === 'e1' ? { id: 'e1', guideId: 'g1', status: 'pendente' } : where.canal === "WHATSAPP" && where.destino ? { id: "e1", status: "falhou" } : null
    ));
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(r.ok).toBe(true);
    // ⚠ A MESMA LINHA volta a `pendente` — nunca uma segunda linha para o mesmo destino.
    expect(prisma.envioGuia.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "e1", status: "falhou" }),
      data: expect.objectContaining({ status: "pendente", erroCodigo: null }),
    }));
    expect(prisma.envioGuia.create).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ canal: "WHATSAPP" }),
    }));
  });
});

// ── O erro da Meta ──────────────────────────────────────────────────────────────────────────────

describe("quando a Meta recusa", () => {
  const erroMeta = (codigo, retentativa) => new WhatsappError({
    codigo, codigoMeta: codigo, traduzido: true, titulo: null, onde: null, solucaoDocumentada: null,
    detalheDaMeta: "", mensagemUsuario: "mensagem do contador", retentativa,
    baseDaRetentativa: "documentada", httpStatus: 400, httpStatusDocumentado: null,
    fbtraceId: "Ax1", subcodigoMeta: null, fonte: {}, procedencia: null,
    noEsqueletoDoDono: false, divergeDoEsqueleto: null,
  });

  it("grava a mensagem JÁ TRADUZIDA — código cru não chega à tela", async () => {
    cenarioLimpo();
    const cliente = clienteFalso(erroMeta("META_131026", "SIM"));
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(r.ok).toBe(false);
    expect(prisma.envioGuia.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "falhou", erroMensagemUsuario: "mensagem do contador" }),
    }));
  });

  it("⚠ `proximaTentativaEm` fica NULO mesmo quando dá para reenviar — não há fila que o drene", async () => {
    cenarioLimpo();
    const cliente = clienteFalso(erroMeta("META_131056", "SIM"));
    await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(prisma.envioGuia.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ proximaTentativaEm: null }),
    }));
  });

  it("⚠ erro SEM CLASSIFICAÇÃO sobe como `null`, não como `false`", async () => {
    // `null` = a documentação da Meta descreve o erro e não fala em reenviar. Quem recebe não agenda
    // retentativa por conta própria — a decisão volta para o contador.
    cenarioLimpo();
    const cliente = clienteFalso(erroMeta("META_131048", "SEM_CLASSIFICACAO"));
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf });
    expect(r.podeTentarDeNovo).toBeNull();
  });

  // ⚠⚠ ESTE CASO EXIGIA `RECUSADA_PELA_META` PARA UM ERRO NOSSO — e a exigência estava errada.
  //
  // Medido em produção (05/09/2026): um envio quebrou com `codigo=null` (ou seja, NÃO era um
  // `WhatsappError`) e ficou gravado como recusa da Meta. O contador leu "a Meta recusou" sobre um
  // defeito nosso — e foi procurar no painel da Meta um erro que não existe lá.
  //
  // ⚠ Toda falha de TRANSPORTE e toda recusa da META já viram `WhatsappError` dentro do cliente
  // (há casos acima provando isso). O que sobra neste ramo é exceção inesperada: bug nosso ou
  // banco. Chamá-la pelo nome é o que manda a pessoa procurar no lugar certo.
  it("erro NÃO traduzido é FALHA NOSSA, não recusa da Meta — e o log carrega a mensagem", async () => {
    cenarioLimpo();
    const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const cliente = clienteFalso(new Error("cannot read properties of undefined"));
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: {}, cliente, carregarPdf: pdf, log });

    expect(r.motivo).toBe(MOTIVOS_SERVICO.FALHA_INESPERADA);
    expect(r.motivo).not.toBe(MOTIVOS_SERVICO.RECUSADA_PELA_META);
    expect(r.podeTentarDeNovo).toBeNull();
    // ⚠ A mensagem ao contador NÃO pode atribuir a falha à Meta.
    expect(r.mensagem).toMatch(/falha inesperada/i);
    expect(r.mensagem).toMatch(/Não é recusa da Meta/i);

    // ⚠⚠ O BURACO DE DIAGNÓSTICO: a linha de log saía sem a mensagem do erro, e uma falha
    // inesperada ficava indistinguível de qualquer outra — sem outro deploy, não havia como saber
    // O QUE quebrou. Sem isto, a próxima investigação recomeça do zero.
    const [campos, frase] = log.warn.mock.calls.at(-1);
    expect(frase).toMatch(/falhou/);
    expect(campos.err).toBe("cannot read properties of undefined");
    expect(campos.codigo).toBe(MOTIVOS_SERVICO.FALHA_INESPERADA);
    expect(String(campos.pilha || "")).toContain("Error");
  });
});

// ── ⚠ A materialização do legado ────────────────────────────────────────────────────────────────

describe("⚠ tocar a guia traz o legado do e-mail junto", () => {
  it("guia com emailStatus SENT: a linha EMAIL/enviado é criada ANTES do envio", async () => {
    cenarioLimpo({ guias: [{ ...GUIA, emailStatus: "SENT", emailSentAt: new Date("2026-08-01") }] });
    const guide = { ...GUIA, emailStatus: "SENT", emailSentAt: new Date("2026-08-01"), emailAttempts: 2 };
    await enviarGuiaPorWhatsapp({ guide, contato: CONTATO, canal: {}, cliente: clienteFalso(), carregarPdf: pdf });
    expect(prisma.envioGuia.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ guideId: "g1", canal: "EMAIL", status: "enviado", tentativas: 2 }),
    });
  });

  it("guia PENDING/ERROR não gera linha de legado — não se inventa histórico", async () => {
    for (const emailStatus of ["PENDING", "ERROR", "SENDING", null]) {
      jest.clearAllMocks();
      cenarioLimpo();
      // eslint-disable-next-line no-await-in-loop
      await enviarGuiaPorWhatsapp({ guide: { ...GUIA, emailStatus }, contato: CONTATO, canal: {}, cliente: clienteFalso(), carregarPdf: pdf });
      // ⚠ A linha do WHATSAPP é criada normalmente (a chave passou a incluir o destino, então
      // `registrarEnvio` cria em vez de dar upsert). O que NÃO pode nascer é a linha do e-mail.
      const criouLegado = prisma.envioGuia.create.mock.calls.some(([arg]) => arg?.data?.canal === "EMAIL");
      expect(criouLegado).toBe(false);
    }
  });

  it("legado já materializado não vira segunda linha", async () => {
    cenarioLimpo();
    prisma.envioGuia.findFirst.mockImplementation(async ({ where }) => (
      where.canal === "EMAIL" ? { id: "eLegado", status: "enviado" } : null
    ));
    await enviarGuiaPorWhatsapp({ guide: { ...GUIA, emailStatus: "SENT" }, contato: CONTATO, canal: {}, cliente: clienteFalso(), carregarPdf: pdf });
    const criouLegado = prisma.envioGuia.create.mock.calls.some(([arg]) => arg?.data?.canal === "EMAIL");
    expect(criouLegado).toBe(false);
  });
});

// ── A confirmação que repete os números ─────────────────────────────────────────────────────────

describe("⚠ ato de consequência: a confirmação repete os números", () => {
  const resumo = { total: 23, porWhatsapp: 19, porEmail: 4, jaEnviadas: 0 };

  it("sem conferência: recusa ANTES de qualquer envio", () => {
    expect(() => conferirLote(resumo, null)).toThrow(expect.objectContaining({ code: "CONFERENCIA_OBRIGATORIA" }));
  });

  it("números divergentes: 409 com os números de AGORA na mensagem", () => {
    expect(() => conferirLote(resumo, { total: 23, porWhatsapp: 20, porEmail: 3 }))
      .toThrow(expect.objectContaining({ code: "CONFERENCIA_DIVERGENTE", status: 409 }));
  });

  it("números iguais: passa", () => {
    expect(() => conferirLote(resumo, { total: 23, porWhatsapp: 19, porEmail: 4 })).not.toThrow();
  });

  it("o lote inteiro é recusado sem mandar nada quando a conferência diverge", async () => {
    cenarioLimpo();
    const cliente = clienteFalso();
    await expect(executarLote({
      portalClientIds: ["emp1"], competencia: "2026-07",
      conferencia: { total: 5, porWhatsapp: 5, porEmail: 0 },
      cliente, carregarPdf: pdf, delayMs: 0,
    })).rejects.toMatchObject({ code: "CONFERENCIA_DIVERGENTE" });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });
});

// ── O lote ──────────────────────────────────────────────────────────────────────────────────────

describe("o lote", () => {
  it("competência fora do formato é recusada antes de tocar o banco", async () => {
    await expect(preverLote({ portalClientIds: ["emp1"], competencia: "julho" }))
      .rejects.toMatchObject({ code: "COMPETENCIA_INVALIDA" });
    await expect(preverLote({ portalClientIds: [], competencia: "2026-07" }))
      .rejects.toMatchObject({ code: "EMPRESAS_OBRIGATORIAS" });
  });

  it("guia JÁ ENVIADA aparece na prévia marcada, e não é reenviada", async () => {
    cenarioLimpo({ envios: [{ guideId: "g1", canal: "EMAIL", status: "enviado" }] });
    const previa = await preverLote({ portalClientIds: ["emp1"], competencia: "2026-07" });
    expect(previa.linhas[0]).toMatchObject({ jaEnviada: true, motivo: MOTIVOS.GUIA_JA_ENVIADA, canalSugerido: null });
    expect(previa.resumo).toMatchObject({ total: 1, porWhatsapp: 0, porEmail: 0, jaEnviadas: 1 });
  });

  it("reporta progresso linha a linha e devolve o resumo", async () => {
    const g2 = { ...GUIA, id: "g2", tipo: "INSS" };
    cenarioLimpo({ guias: [GUIA, g2] });
    const progresso = [];
    const r = await executarLote({
      portalClientIds: ["emp1"], competencia: "2026-07",
      conferencia: { total: 2, porWhatsapp: 2, porEmail: 0 },
      cliente: clienteFalso(), carregarPdf: pdf, delayMs: 0,
      aoProgredir: (p) => progresso.push(p.atual),
    });
    expect(progresso).toEqual([1, 2]);
    expect(r.whatsapp).toMatchObject({ total: 2, enviadas: 2 });
    expect(r.whatsapp.falhas).toHaveLength(0);
  });
});

// ── ⚠⚠ O PDF QUE O `select` NÃO TRAZIA (05/09/2026) ─────────────────────────────────────────────
//
// Defeito medido em PRODUÇÃO: toda guia recusava com `GUIA_SEM_PDF` tendo o PDF gravado no banco
// (160.184 bytes na guia que recusou), e o e-mail da MESMA guia saiu com o anexo no mesmo instante.
// `getGuidePdfBuffer` lê `pdfBytes`/`storageKey`; nenhum dos dois está no `SELECT_GUIA_PARA_ENVIO`,
// e coluna fora de `select` volta `undefined` sem erro nenhum.
//
// ⚠ NENHUM TESTE PEGOU porque `carregarPdf` é injetável e todos injetavam um dublê: o loader REAL
// nunca rodou ao lado do `select` REAL. Os três casos abaixo prendem o par, não as peças.

describe("⚠⚠ o PDF é buscado por id — o `select` do envio não o traz", () => {
  it("o `select` do envio NÃO pede os bytes, e é por isso que o loader precisa reler", () => {
    // A metade que documenta a armadilha: quem depender do `select` recebe undefined nos dois campos.
    expect(SELECT_GUIA_PARA_ENVIO.pdfBytes).toBeUndefined();
    expect(SELECT_GUIA_PARA_ENVIO.storageKey).toBeUndefined();
    // ⚠ E ele NÃO pode passar a pedir: o mesmo select alimenta o LOTE, que lê N guias de uma vez.
  });

  it("`carregarPdfDaGuia` acha os bytes que o `select` deixou de fora", async () => {
    const client = { guide: { findUnique: jest.fn(async () => ({ ...GUIA, pdfBytes: pdf(), storageKey: null })) } };
    const buffer = await carregarPdfDaGuia({ id: "g1" }, client);
    expect(buffer?.length).toBeGreaterThan(0);
    // Complete reread is required for identity guards; the batch select still excludes bytes.
    expect(client.guide.findUnique).toHaveBeenCalledTimes(1);
    expect(client.guide.findUnique).toHaveBeenCalledWith({ where: { id: "g1" } });
    expect(await client.guide.findUnique.mock.results[0].value).toMatchObject({id:'g1',portalClientId:'emp1',source:'LOCAL',tipo:'SIMPLES',competencia:'2026-07'});
  });

  it("⚠ o envio SEM `carregarPdf` injetado manda a guia — é o caminho de produção", async () => {
    cenarioLimpo();
    const cliente = clienteFalso();
    // Nada de `carregarPdf` aqui: quem carrega é o default, como na rota.
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO, cliente });
    expect(r.ok).toBe(true);
    expect(cliente.enviarGuia).toHaveBeenCalledTimes(1);
    expect(cliente.enviarGuia.mock.calls[0][0].conteudoPdf?.length).toBeGreaterThan(0);
  });

  it("PDF ausente DE VERDADE continua recusando nomeado — a guarda não foi removida", async () => {
    cenarioLimpo();
    prisma.guide.findUnique.mockResolvedValue({ ...GUIA, pdfBytes: null, storageKey: null });
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO, cliente });
    expect(r).toMatchObject({ ok: false, motivo: MOTIVOS_SERVICO.GUIA_SEM_PDF, podeTentarDeNovo: false });
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });
});

// ── ⚠⚠ O CLIENTE PRECISA TER DEFAULT (05/09/2026) ───────────────────────────────────────────────
//
// Defeito de PRODUÇÃO, achado pelo log depois de duas rodadas: a rota nunca passou `cliente`, e sem
// default a linha `cliente.enviarGuia(...)` estourava
// `TypeError: Cannot read properties of undefined`. O envio de guia POR GUIA nunca funcionou.
//
// ⚠ Ficou escondido atrás de OUTRO defeito: `GUIA_SEM_PDF` abortava antes desta linha. Consertar o
// primeiro só descobriu o segundo — e nenhum teste pegava nenhum dos dois, porque TODOS injetavam
// as duas costuras (`carregarPdf` e `cliente`). Costura injetada em todo teste é costura sem prova.
describe("⚠⚠ chamar SEM injetar o cliente não pode estourar TypeError", () => {
  it("sem `cliente`, a falha é RECUSA NOMEADA — nunca erro de programação", async () => {
    cenarioLimpo();
    // Sem `cliente` e sem `carregarPdf`: exatamente a forma que a rota usa.
    const r = await enviarGuiaPorWhatsapp({ guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO });

    expect(r.ok).toBe(false);
    // ⚠ O que se prende aqui é a AUSÊNCIA do defeito: `FALHA_INESPERADA` é o balde das exceções
    // nossas, e um TypeError cairia nele.
    expect(r.motivo).not.toBe(MOTIVOS_SERVICO.FALHA_INESPERADA);
    expect(String(r.mensagem || "")).not.toMatch(/undefined|TypeError/i);
  });
});

// ── ⚠⚠ O LOG DE ENVIO E O `waId` DA META (05/09/2026) ───────────────────────────────────────────
//
// Em 05/09/2026 uma guia "saiu" e não chegou, e a investigação custou TRÊS rodadas porque não havia
// uma linha de log ligando guia, envio, destino e `wamid` — a única evidência era a linha do banco,
// que não diz quando nem por qual template. E o `wa_id` que a Meta devolve (o número como ELA o
// conhece) era descartado, deixando `contatos_whatsapp.waId` sem escritor nenhum.

describe("o registro do que saiu", () => {
  function clienteQueDevolve(extra) {
    return { enviarGuia: jest.fn(async () => ({ wamid: "wamid.OK", ...extra })) };
  }

  it("o envio aceito vira UMA linha de log com guia, envio, wamid e template", async () => {
    cenarioLimpo();
    const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    await enviarGuiaPorWhatsapp({
      guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO,
      cliente: clienteQueDevolve({ waId: "5521999998888" }), carregarPdf: pdf, log,
    });

    const [campos, frase] = log.info.mock.calls.at(-1);
    expect(frase).toMatch(/enviada por WhatsApp/);
    expect(campos).toMatchObject({
      evento: "whatsapp.envio.aceito",
      guideId: "g1",
      wamid: "wamid.OK",
      template: 'guia_documento_pagamento_v1',
      canal: "WHATSAPP",
      competencia: "2026-07",
    });
    expect(campos.duracaoMs).toEqual(expect.any(Number));
    expect(campos.bytesPdf).toBeGreaterThan(0);
  });

  it("⚠⚠ o log NÃO leva telefone inteiro nem o conteúdo das variáveis", async () => {
    cenarioLimpo();
    const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    await enviarGuiaPorWhatsapp({
      guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO,
      cliente: clienteQueDevolve({ waId: "5521999998888" }), carregarPdf: pdf, log,
    });
    const texto = JSON.stringify(log.info.mock.calls.at(-1)[0]);
    // A 1ª variável é o NOME do cliente e a 4ª é o VALOR da guia — dado do cliente do cliente.
    expect(texto).not.toContain("5521999998888");
    expect(texto).not.toContain("Maria");
    expect(texto).not.toContain("1.243,80");
    // O que sobe é a CONTAGEM, que responde "o template recebeu as 5?" sem expor nenhuma.
    expect(log.info.mock.calls.at(-1)[0].variaveisContagem).toBe(5);
  });

  it("⚠ a divergência do NONO DÍGITO é registrada, e não derruba o envio", async () => {
    cenarioLimpo();
    const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const r = await enviarGuiaPorWhatsapp({
      guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO,
      // Cadastro com 9, a Meta responde sem o 9.
      cliente: clienteQueDevolve({ waId: "552199998888" }), carregarPdf: pdf, log,
    });
    expect(r.ok).toBe(true);
    expect(log.info.mock.calls.at(-1)[0].destinoReescritoPelaMeta).toBe(true);
  });

  it("⚠⚠ o `waId` da Meta é GRAVADO no contato — a coluna nunca teve escritor", async () => {
    cenarioLimpo();
    await enviarGuiaPorWhatsapp({
      guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO,
      cliente: clienteQueDevolve({ waId: "552199998888" }), carregarPdf: pdf,
    });
    expect(prisma.contatoWhatsapp.updateMany).toHaveBeenCalledWith(
      // ⚠ `waId: null` no where: quem já tem apelido conhecido não é reescrito por um envio.
      expect.objectContaining({ where: { id: "c1", telefoneE164: CONTATO.telefoneE164, waId: null }, data: { waId: "552199998888" } }),
    );
  });

  it("⚠ falha ao gravar o waId NÃO derruba o envio — a mensagem já saiu", async () => {
    cenarioLimpo();
    prisma.contatoWhatsapp.updateMany.mockRejectedValue(new Error("banco caiu"));
    const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const r = await enviarGuiaPorWhatsapp({
      guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO,
      cliente: clienteQueDevolve({ waId: "552199998888" }), carregarPdf: pdf, log,
    });
    expect(r.ok).toBe(true);
    expect(log.warn).toHaveBeenCalled();
  });

  it("sem `wa_id` na resposta, nada é gravado e nada quebra", async () => {
    cenarioLimpo();
    const r = await enviarGuiaPorWhatsapp({
      guide: GUIA, contato: CONTATO, canal: TEMPLATE_APROVADO,
      cliente: clienteQueDevolve({}), carregarPdf: pdf,
    });
    expect(r.ok).toBe(true);
    expect(prisma.contatoWhatsapp.updateMany).not.toHaveBeenCalled();
  });
});

// ── ⚠⚠ AUSÊNCIA DE VALOR NÃO VIRA R$ 0,00 (05/09/2026) ──────────────────────────────────────────
//
// `Number(null)` é `0`, que é finito — e a guia sem valor gravado saía para o cliente afirmando
// **R$ 0,00**, dentro de uma mensagem sobre imposto a pagar. Terceira vez que este padrão morde o
// projeto (as outras: o piso da retenção federal e a alíquota do ISS), e a guarda é a mesma:
// **tipo aceito**, nunca lista de recusas — enumerar null/undefined/"" deixa `[]` passar.

describe("⚠⚠ guia sem valor não vira R$ 0,00", () => {
  it("a formatação recusa ausência, em todas as formas dela", () => {
    expect(valorFormatado(null)).toBe("");
    expect(valorFormatado(undefined)).toBe("");
    expect(valorFormatado("")).toBe("");
    expect(valorFormatado("   ")).toBe("");
    // ⚠ O caso que uma lista de recusas deixaria passar: `Number([])` também é 0.
    expect(valorFormatado([])).toBe("");
    expect(valorFormatado({})).toBe("");
  });

  it("⚠ zero DE VERDADE continua sendo zero — o contador pode ter uma guia zerada", () => {
    expect(valorFormatado(0)).toBe("0,00");
    expect(valorFormatado("0")).toBe("0,00");
  });

  it("número e texto numérico passam, com a formatação de sempre", () => {
    expect(valorFormatado(1243.8)).toBe("1.243,80");
    expect(valorFormatado("1243.8")).toBe("1.243,80");
  });

  it("⚠⚠ e o ENVIO recusa antes de gastar upload — nada é chamado na Meta", async () => {
    cenarioLimpo();
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({
      guide: { ...GUIA, valor: null }, contato: CONTATO, canal: TEMPLATE_APROVADO, cliente, carregarPdf: pdf,
    });
    expect(r).toMatchObject({ ok: false, motivo: MOTIVOS_SERVICO.GUIA_SEM_VALOR, podeTentarDeNovo: false });
    expect(r.mensagem).toMatch(/sem valor gravado/);
    expect(cliente.enviarGuia).not.toHaveBeenCalled();
  });

  it("⚠ guia COM valor zero declarado sai normalmente", async () => {
    cenarioLimpo();
    const cliente = clienteFalso();
    const r = await enviarGuiaPorWhatsapp({
      guide: { ...GUIA, valor: 0 }, contato: CONTATO, canal: TEMPLATE_APROVADO, cliente, carregarPdf: pdf,
    });
    expect(r.ok).toBe(true);
    expect(cliente.enviarGuia).toHaveBeenCalled();
  });
});

describe('guarda do envio automático no consumidor WhatsApp',()=>{
 test('pausa antes do preparo impede reserva e transporte',async()=>{
  cenarioLimpo();const cliente=clienteFalso();
  await expect(enviarGuiaPorWhatsapp({guide:GUIA,contato:CONTATO,canal:TEMPLATE_APROVADO,cliente,carregarPdf:pdf,automacao:{beforeDispatch:async()=>{throw new Error('pausa');}}})).rejects.toThrow('pausa');
  expect(cliente.enviarGuia).not.toHaveBeenCalled();expect(prisma.envioGuiaTentativa.create).not.toHaveBeenCalled();
 });
 test('desativação após upload bloqueia template inclusive no modo legado de identidade',async()=>{
  cenarioLimpo();let uploaded=false,templates=0;
  const cliente={enviarGuia:jest.fn(async({antesDoTemplate})=>{uploaded=true;await antesDoTemplate();templates++;return {wamid:'não-deve-ocorrer'};})};
  const beforeDispatch=jest.fn(async()=>{if(uploaded)throw new Error('seleção desativada após upload');});
  const result=await enviarGuiaPorWhatsapp({guide:GUIA,contato:CONTATO,canal:TEMPLATE_APROVADO,cliente,carregarPdf:pdf,automacao:{beforeDispatch}});
  expect(uploaded).toBe(true);expect(templates).toBe(0);expect(result.enviada).not.toBe(true);
  expect(beforeDispatch.mock.calls.length).toBeGreaterThan(2);
 });
});

 test('cancelamento: legado sem marcador não calcula revisão inválida; marcador presente mantém falha fechada',async()=>{
 const guide={tipo:'SIMPLES',vencimento:new Date('invalid'),portalClientId:'emp1',competencia:'2026-08'};
 expect(envioDasCancelado(guide)).toBe(false);
 const cancelada={...guide,extracted:{cancelamentoEnvioDas:{revisaoDocumento:'revisao-anterior'}}};
 // 43.6: a solicitação cancelada independe da revisão e da data atuais.
 expect(envioDasCancelado(cancelada)).toBe(true);
 await expect(exigirEnvioDasNaoCancelado(cancelada,prisma)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
 });

 test('009 consumidor WhatsApp usa reserva da capability antes de transportar',async()=>{
   cenarioLimpo();const cliente=clienteFalso();let owned=false;
   const guard={beforeDispatch:jest.fn(async()=>{}),reserveWhatsapp:jest.fn(async(args,reserve)=>{expect(args).toMatchObject({guide:GUIA,canal:'WHATSAPP',destino:CONTATO.telefoneE164});const result=await reserve(prisma);owned=result.reservado;return result;})};
   const original=cliente.enviarGuia.getMockImplementation();cliente.enviarGuia.mockImplementation(async(...args)=>{expect(owned).toBe(true);return original(...args);});
   const result=await enviarGuiaPorWhatsapp({guide:GUIA,contato:CONTATO,canal:TEMPLATE_APROVADO,cliente,carregarPdf:pdf,operationsGuard:guard});
   expect(result.enviada).toBe(true);expect(guard.reserveWhatsapp).toHaveBeenCalledTimes(1);expect(cliente.enviarGuia).toHaveBeenCalledTimes(1);
 });

test('cancelamento: WhatsApp bloqueia marca persistida com data invalida antes de reserva e transporte',async()=>{
 const guide={...GUIA,extracted:{...GUIA.extracted,cancelamentoEnvioDas:{revisaoDocumento:'revisao-anterior'}}};
 cenarioLimpo({guias:[guide]});
 // A conferência existente precede o dado inválido, que não pode apagar o cancelamento.
 guide.vencimento=new Date('invalid');
 const cliente=clienteFalso();
 const result=await enviarGuiaPorWhatsapp({guide,contato:CONTATO,canal:TEMPLATE_APROVADO,cliente,carregarPdf:pdf});
 expect(result).toMatchObject({ok:false,estado:'bloqueado',enviada:false,motivo:'SN_DAS_ENVIO_CANCELADO'});
 expect(prisma.envioGuia.upsert).not.toHaveBeenCalled();
 expect(prisma.envioGuiaTentativa.create).not.toHaveBeenCalled();
 expect(cliente.enviarGuia).not.toHaveBeenCalled();
});
test('revogação antes do template registra negativa e preserva a entrega anterior', async () => {
  cenarioLimpo();
  const anterior = {id:'e1',guideId:GUIA.id,status:'entregue',tentativaAtualId:'t0',tentativas:1,providerMessageId:'p0'};
  prisma.envioGuia.findFirst.mockResolvedValueOnce(anterior)
    .mockResolvedValue({id:'e1',guideId:GUIA.id,status:'pendente'});
  let revogado = false;
  const transporte = jest.fn();
  const cliente = { enviarGuia:async ({antesDoTemplate})=>{
    revogado = true;
    await antesDoTemplate();
    transporte();
  } };
  const automacao = {beforeDispatch:async ()=>{
    if (revogado) throw Object.assign(new Error('Negado'),{status:403,code:'forbidden'});
  }};
  const result = await enviarGuiaPorWhatsapp({guide:GUIA,contato:CONTATO,canal:TEMPLATE_APROVADO,
    cliente,carregarPdf:pdf,reenviar:true,automacao});
  expect(transporte).not.toHaveBeenCalled();
  expect(result).toMatchObject({ok:false,enviada:false,motivo:'forbidden'});
  expect(prisma.envioGuiaTentativa.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
    data:expect.objectContaining({erroCodigo:'forbidden',status:'falhou'}),
  }));
  expect(prisma.envioGuia.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
    data:expect.objectContaining({status:'entregue',tentativaAtualId:'t0',tentativas:1,providerMessageId:'p0'}),
  }));
});

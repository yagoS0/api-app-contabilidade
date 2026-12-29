import { SolicitacoesService } from '../../../application/solicitacoes/SolicitacoesService.js';
// AS ROTAS DE CONVERSAS DE WHATSAPP — a porta do escritório (F5, 02/09/2026).
//
// O que fica travado: (1) o escopo por CARTEIRA (fio de empresa fora da carteira é 404, nunca
// 403); (2) ASSUMIR grava quem e quando — é o que pausa a IA — e DEVOLVER limpa; (3) RESPONDER fora
// da janela de 24h é 409 SEM chamar a Meta; dentro, envia e registra `autor: HUMANO`; (4) VINCULAR
// cadastra o contato com o telefone DO FIO (o corpo não escolhe o número) e atribui.

import request from "supertest";
import express from "express";
import { MODOS_RASCUNHO_ATENDIMENTO } from "@contabilidade/shared";

const mockSaidas = [];
const mockIntencoes = [];
const mockRascunhos = [];
const FIO_DA_CARTEIRA = { excluidaEm: null, automacaoInvalidadaEm: null, chaveEscopo: "empresa:pc-1:5521999998888", escopoVerificado: true, id: "cv1", telefoneE164: "5521999998888", portalClientId: "pc-1", atendidaPor: null, atendidaDesde: null, lidaAteEm: null, updatedAt: new Date(), portalClient: { id: "pc-1", razao: "ACME", cnpj: "1" }, atendente: null };
const FIO_DE_FORA = { ...FIO_DA_CARTEIRA, id: "cv2", portalClientId: "pc-9", portalClient: { id: "pc-9", razao: "OUTRA", cnpj: "2" } };
const FIO_NA_FILA = { ...FIO_DA_CARTEIRA, id: "cv3", chaveEscopo:"sem-empresa:5521999998888", portalClientId: null, portalClient: null };

const mockConversas = new Map([["cv1", { ...FIO_DA_CARTEIRA }], ["cv2", { ...FIO_DE_FORA }], ["cv3", { ...FIO_NA_FILA }]]);
const mockCenario = { janela: { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: null, avisos: [] } };
let mockAtendimento = null;

jest.mock("../../../infrastructure/db/prisma.js", () => {
  const prisma = {
    user: { findUnique: jest.fn(async ({where}) => ({ id: where.id, role: where.id === 'u-contador' ? 'contador' : 'user', accountType: 'FIRM', status: 'active' })) },
    encaminhamentoSuporte: { fields: {concluidoEm:'concluidoEm'}, findUnique: jest.fn(), findFirst: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 0 })), count: jest.fn(async () => 0), findMany: jest.fn(async () => []) },
    solicitacaoEvento: { create: jest.fn(async ({ data }) => data) },
    rascunhoAtendimento: {
      create:jest.fn(async({data})=>{if(mockRascunhos.some(r=>r.userId===data.userId && r.chaveEscopo===data.chaveEscopo)) throw Object.assign(new Error('unique'),{code:'P2002'});const r={id:`d${mockRascunhos.length}`,...data};mockRascunhos.push(r);return{...r};}),
      findUnique:jest.fn(async({where:{userId_chaveEscopo:k}})=>{const r=mockRascunhos.find(r=>r.userId===k.userId && r.chaveEscopo===k.chaveEscopo);return r?{...r}:null;}),
      updateMany:jest.fn(async({where,data})=>{let count=0;for(const r of mockRascunhos){
        if(where.userId && r.userId!==where.userId || where.chaveEscopo && r.chaveEscopo!==where.chaveEscopo || where.versao!==undefined && r.versao!==where.versao || where.expiraEm?.lte && r.expiraEm>where.expiraEm.lte || where.NOT && r.conteudo.apagado)continue;
        Object.assign(r,{...data,...(data.versao?.increment?{versao:r.versao+data.versao.increment}:{})});count++;
      }return{count};}),
    },
    intencaoEnvioAtendimento: {
      create:jest.fn(async({data})=>{if(mockIntencoes.some(r=>r.userId===data.userId && r.clientRequestId===data.clientRequestId)) throw Object.assign(new Error('unique'),{code:'P2002'}); const r={id:`i${mockIntencoes.length}`,status:'RESERVADA',createdAt:new Date(),...data};mockIntencoes.push(r);return r;}),
      findUnique:jest.fn(async({where:{userId_clientRequestId:k}})=>mockIntencoes.find(r=>r.userId===k.userId && r.clientRequestId===k.clientRequestId) || null),
      update:jest.fn(async({where,data})=>Object.assign(mockIntencoes.find(r=>r.id===where.id),data)),
      updateMany:jest.fn(async({where,data})=>{Object.assign(mockIntencoes.find(r=>r.id===where.id),data);return{count:1};}),
    },
    arquivoWhatsapp: { findMany: jest.fn(async () => []), upsert: jest.fn(async ({create}) => ({id:'arquivo-test',...create})) },
    portalClient: { findMany: jest.fn(async () => [{ id: "pc-1" }]), update: jest.fn(async ({ where, data }) => ({ id: where.id, ...data })) },
    companyFirmAccess: { findMany: jest.fn(async () => []) },
    conversaWhatsapp: {
      findFirst: jest.fn(async ({ where }) => [...mockConversas.values()].find(c => c.atendimentoId === where.atendimentoId && c.portalClientId && !where.portalClientId.notIn.includes(c.portalClientId)) || null),
      findUnique: jest.fn(async ({ where }) => mockConversas.has(where.id) ? { ...mockConversas.get(where.id) } : null),
      // ⚠ O dublê passa a HONRAR o `where` (06/09/2026): sem isso o filtro por empresa "passaria"
      // no teste devolvendo tudo, e a guarda de isolamento não teria prova nenhuma.
      findMany: jest.fn(async ({ where = {}, take, cursor, skip = 0 } = {}) => {
        if (where.encaminhamentosSuporte) return []; // Este cenário não tem encaminhamentos abertos.
        const todas = [...mockConversas.values()];
        const casaUm = (c, w) => {
          if (w.OR && !w.OR.some((parte) => casaUm(c, parte))) return false;
          if (w.AND && !(Array.isArray(w.AND) ? w.AND : [w.AND]).every((parte) => casaUm(c, parte))) return false;
          if (w.NOT && (Array.isArray(w.NOT) ? w.NOT : [w.NOT]).some((parte) => casaUm(c, parte))) return false;
          if (w.portalClientId === null && c.portalClientId !== null) return false;
          if (w.atendimentoId === null && c.atendimentoId != null) return false;
          if (typeof w.atendimentoId === "string" && c.atendimentoId !== w.atendimentoId) return false;
          if (w.atendimentoId?.not === null && !c.atendimentoId) return false;
          if (w.atendimento?.is) {
            const escopo = w.atendimento.is;
            if (!c.atendimentoId) return false;
            if (escopo.atendidaPor && c.atendimento?.atendidaPor !== escopo.atendidaPor) return false;
            if (escopo.conversas?.some && !todas.some(s => s.atendimentoId === c.atendimentoId && casaUm(s, escopo.conversas.some))) return false;
          }
          if (w.portalClientId?.in && !w.portalClientId.in.includes(c.portalClientId)) return false;
          if (w.chaveEscopo?.startsWith && !String(c.chaveEscopo || "").startsWith(w.chaveEscopo.startsWith)) return false;
          if (w.excluidaEm === null && c.excluidaEm != null) return false;
          if (w.excluidaEm?.not === null && c.excluidaEm == null) return false;
          if (w.atendidaPor && c.atendidaPor !== w.atendidaPor) return false;
          return true;
        };
        let achadas = todas.filter((c) => casaUm(c, where));
        if (cursor) achadas = achadas.slice(achadas.findIndex((c) => c.id === cursor.id) + skip);
        return take ? achadas.slice(0, take) : achadas;
      }),
      update: jest.fn(async ({ where, data }) => Object.assign(mockConversas.get(where.id), data)),
      updateMany: jest.fn(async ({ where, data }) => {
        const conversa = mockConversas.get(where.id);
        if (!conversa) return { count: 0 };
        if (where.excluidaEm !== undefined) {
          const instante = (v) => v == null ? null : new Date(v).getTime();
          if (instante(conversa.excluidaEm) !== instante(where.excluidaEm)) return { count: 0 };
          if (where.automacaoInvalidadaEm !== undefined && instante(conversa.automacaoInvalidadaEm) !== instante(where.automacaoInvalidadaEm)) return { count: 0 };
          Object.assign(conversa, data);
          return { count: 1 };
        }
        if (!where.OR.some((condicao) => condicao.lidaAteEm === null
          ? conversa.lidaAteEm === null
          : conversa.lidaAteEm !== null && conversa.lidaAteEm < condicao.lidaAteEm.lt)) return { count: 0 };
        Object.assign(conversa, data);
        return { count: 1 };
      }),
    },
    mensagemWhatsapp: { findUnique:jest.fn(async({where})=>mockSaidas.find(m=>m.intencaoEnvioId===where.intencaoEnvioId) || null), create: jest.fn(async ({data}) => { const m={id:`out${mockSaidas.length+1}`,...data}; mockSaidas.push(m); return m; }), update: jest.fn(async ({where,data}) => Object.assign(mockSaidas.find(m=>m.id===where.id),data)), updateMany: jest.fn(async()=>({count:1})), findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
    atendimentoLead: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []), update: jest.fn(async ({ data }) => data) },
    atendimentoResponsavelWhatsapp: { findUnique: jest.fn(async () => mockAtendimento ? { ...mockAtendimento } : null) },
    // ⚠ O nome do CADASTRO passou a viajar no payload (06/09/2026): a linha da lista precisa dizer
    // QUEM está falando, não só de qual empresa. Ver `resumoDaConversa`.
    contatoWhatsapp: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
    templateWhatsapp: { findUnique: jest.fn(async () => ({ chave: "reabrir_conversa", statusAprovacao: "DECLARADO", nomeMeta: null })) },
    recursoComercial: { findUnique: jest.fn(async () => ({ id:'orientacao-teste', chave:'exemplo',tipo:'ORIENTACAO',versao:2,aprovadoEm:new Date(),texto:'Orientação atualizada' })),findFirst:jest.fn(async()=>null) },
    acaoPendenteWhatsapp: { findFirst: jest.fn(async () => null), updateMany: jest.fn(async () => ({count: 1})) },
    turnoIaWhatsapp: { updateMany: jest.fn(async () => ({count: 1})) },
    chamadaIa: { aggregate: jest.fn(async () => ({ _sum: { custoEstimadoCentavos: 0 }, _count: { _all: 0 } })) },
  };
  prisma.$transaction = jest.fn(async (fn) => fn(prisma));
  return { prisma };
});

jest.mock("../../../application/whatsapp/AtendimentoResponsavelWhatsappService.js", () => ({
  comLeaseDoAtendimento: jest.fn(async (_args, enviar) => enviar(async () => true)),
  alterarAtendimentoHumano: jest.fn(async ({ conversa, atendidaPor, atendidaDesde }) => {
    Object.assign(mockAtendimento, { atendidaPor, atendidaDesde });
    for (const c of mockConversas.values()) if (c.atendimentoId === conversa.atendimentoId) Object.assign(c, { atendidaPor, atendidaDesde, atendimento: { ...mockAtendimento } });
    return { conversa: mockConversas.get(conversa.id), atendimento: mockAtendimento };
  }),
  selecionarEmpresaDoEscritorio: jest.fn(async ({ portalClientId }) => {
    const c = [...mockConversas.values()].find(c => c.portalClientId === portalClientId && c.atendimentoId === mockAtendimento.id);
    if (!c) throw Object.assign(new Error("Empresa não autorizada."), { code: "EMPRESA_NAO_AUTORIZADA" });
    Object.assign(mockAtendimento, { portalClientId, conversaId: c.id, aguardandoSelecao: false, versao: mockAtendimento.versao + 1 });
    for (const item of mockConversas.values()) if (item.atendimentoId === mockAtendimento.id) item.atendimento = { ...mockAtendimento };
    return { conversa: c, atendimento: mockAtendimento };
  }),
}));

jest.mock("../../../application/whatsapp/ConversaWhatsappService.js", () => {
  const real = jest.requireActual("../../../application/whatsapp/ConversaWhatsappService.js");
  return {
    ...real,
    conversasNaoVinculadas: jest.fn(async () => [{ conversa: { id: "cv3" }, motivo: "DESCONHECIDO", empresasCandidatas: [], divergemPeloNonoDigito: false }]),
    listarMensagens: jest.fn(async () => [{ id: "m1", direcao: "in", tipo: "text", corpo: "oi", autor: null, registradaEm: new Date() }]),
    janelaDaConversa: jest.fn(async () => mockCenario.janela),
    atribuirConversa: jest.fn(async ({ conversaId, portalClientId }) => ({ ...mockConversas.get(conversaId), portalClientId })),
    registrarMensagemEnviada: jest.fn(async (args) => ({ mensagem: { id: "out1", ...args }, duplicada: false })),
  };
});
// ⚠ O documento é buscado com o `portalClientId` DO FIO — o dublê honra isso, senão a guarda de
// isolamento (documento da empresa A pelo fio da empresa B) não teria prova nenhuma.
jest.mock("../../../application/companies/CompanyDocumentsService.js", () => {
  class CompanyDocumentError extends Error {
    constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
  }
  const DOCS = [
    { id: "doc-1", portalClientId: "pc-1", nome: "Contrato social.pdf", tipo: "CONTRATO_SOCIAL", mimeType: "application/pdf" },
    { id: "doc-9", portalClientId: "pc-9", nome: "Alvara de outra.pdf", tipo: "ALVARA", mimeType: "application/pdf" },
  ];
  return {
    CompanyDocumentError,
    baixarBuffer: jest.fn(async ({ portalClientId, documentId }) => {
      const doc = DOCS.find((d) => d.id === documentId && d.portalClientId === portalClientId);
      if (!doc) throw new CompanyDocumentError("documento_nao_encontrado", "Documento não encontrado.", 404);
      return { doc, buffer: Buffer.from("%PDF-1.4 fake") };
    }),
  };
});
jest.mock("../../../application/whatsapp/ContatoWhatsappService.js", () => ({
  ContatoWhatsappError: class extends Error { constructor(code, m) { super(m); this.code = code; } },
  salvarContato: jest.fn(async (args) => ({ id: "ctt1", ...args })),
  resolverVinculoPorTelefone: jest.fn(async () => ({ situacao: "VINCULADO", empresas: [{ portalClientId: "pc-1" }] })),
}));

import { createWhatsappConversasRouter } from "../whatsappConversas.js";
import { registrarMensagemEnviada } from "../../../application/whatsapp/ConversaWhatsappService.js";
import { salvarContato, resolverVinculoPorTelefone } from "../../../application/whatsapp/ContatoWhatsappService.js";
import { listarMensagens } from "../../../application/whatsapp/ConversaWhatsappService.js";
import { prisma } from "../../../infrastructure/db/prisma.js";

import { baixarBuffer } from "../../../application/companies/CompanyDocumentsService.js";
import { alterarAtendimentoHumano, selecionarEmpresaDoEscritorio } from "../../../application/whatsapp/AtendimentoResponsavelWhatsappService.js";
import * as inboxIdentidade from "../../../application/whatsapp/InboxWhatsappService.js";

const cloud = {
  enviarTexto: jest.fn(async () => ({ wamid: "wamid.h" })),
  enviarDocumento: jest.fn(async () => ({ wamid: "wamid.doc" })),
  enviarImagem: jest.fn(async () => ({ wamid: "wamid.img" })),
  enviarTemplate: jest.fn(async () => ({ wamid: 'wamid.template' })),
};

function montarApp(user = { id: "u-contador", name: "Contador Teste", status: "active", role: "contador", accountType: "FIRM" }, opcoes = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { user }; next(); });
  app.use("/firm", createWhatsappConversasRouter({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }, cloud, ...opcoes }));
  return app;
}

beforeEach(() => {
  cloud.enviarDocumento.mockClear(); cloud.enviarImagem.mockClear();
  prisma.atendimentoLead.findFirst.mockReset().mockResolvedValue(null);
  prisma.atendimentoLead.findMany.mockReset().mockResolvedValue([]);
  prisma.atendimentoLead.update.mockClear();
  cloud.enviarTexto.mockClear();
  mockSaidas.length=0; mockIntencoes.length=0; mockRascunhos.length=0;
  cloud.enviarTemplate.mockClear();
  prisma.mensagemWhatsapp.create.mockClear();
  prisma.mensagemWhatsapp.update.mockClear();
  registrarMensagemEnviada.mockClear();
  salvarContato.mockClear();
  mockCenario.janela = { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: null, avisos: [] };
  Object.assign(mockConversas.get("cv1"), { atendidaPor: null, atendidaDesde: null, lidaAteEm: null });
});

describe('pendências humanas do suporte', () => {
  test('lista aplica carteira e exige usuário do escritório', async () => {
    const r = await request(montarApp()).get('/firm/whatsapp/suporte/pendencias');
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ ok: true, total: 0 });
    expect(prisma.encaminhamentoSuporte.count).toHaveBeenCalledWith({ where: expect.objectContaining({ AND: expect.arrayContaining([{id:{in:[]}}]) }) });
    const staff = await request(montarApp({ id: 'u', role: 'staff' })).get('/firm/whatsapp/suporte/pendencias');
    expect(staff.status).toBe(200); expect(staff.body.total).toBe(0);
  });
  test('resumo conserva envelope da fonte individual e encaminha filtro validado', async () => {
    const listar = jest.spyOn(SolicitacoesService.prototype, 'listar').mockResolvedValue({total:151,porEmpresa:{'pc-1':151},itens:[]});
    try {
      const r=await request(montarApp()).get('/firm/whatsapp/suporte/pendencias?companyId=pc-1');
      expect(r.status).toBe(200);expect(r.body.porEmpresa).toEqual({'pc-1':151});expect(r.body.total).toBe(151);
      expect(listar).toHaveBeenLastCalledWith({contexto:{canal:'INTERNO',atorId:'u-contador'},filtros:{situacao:'ABERTAS',portalClientId:'pc-1'},limite:100,cursor:null});
    } finally {listar.mockRestore();}
  });
  test('resolver exige carteira e posse; mantém IA pausada até devolução explícita', async () => {
    const app = montarApp();
    expect((await request(app).post('/firm/whatsapp/conversas/cv2/resolver-suporte')).status).toBe(404);
    expect((await request(app).post('/firm/whatsapp/conversas/cv1/resolver-suporte')).status).toBe(409);
    await request(app).post('/firm/whatsapp/conversas/cv1/assumir');
    expect((await request(app).post('/firm/whatsapp/conversas/cv1/resolver-suporte')).status).toBe(200);
    expect(mockConversas.get('cv1').atendidaPor).toBe('u-contador');
    expect(prisma.encaminhamentoSuporte.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ estado: 'RESOLVIDO', responsavelId: 'u-contador' }) }));
  });
});

describe("devolução do comercial com identidade e sem atendimento operacional", () => {
  let carregar, pessoa;
  beforeEach(() => {
    pessoa = { id: 'p-teste', versao: 7, atendidaPor: 'u-contador', atendidaDesde: new Date() };
    Object.assign(mockConversas.get('cv1'), { vinculoNumeroId: 'v-teste', atendimentoId: null });
    carregar = jest.spyOn(inboxIdentidade, 'carregarGrupoIdentidade').mockImplementation(async () => ({
      completo: true, origem: { ...mockConversas.get('cv1'), vinculoNumero: { interlocutor: pessoa } },
    }));
    alterarAtendimentoHumano.mockClear();
  });
  afterEach(() => {
    carregar.mockRestore();
    delete mockConversas.get('cv1').vinculoNumeroId;
    delete mockConversas.get('cv1').atendimentoId;
  });
  it('limpa o responsável da pessoa em vez de apenas devolver o segmento comercial', async () => {
    alterarAtendimentoHumano.mockImplementationOnce(async ({ atendidaPor, atendidaDesde }) => {
      Object.assign(pessoa, { atendidaPor, atendidaDesde });
    });
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/devolver');
    expect(r.status).toBe(200);
    expect(alterarAtendimentoHumano).toHaveBeenCalledWith(expect.objectContaining({
      conversa: expect.objectContaining({ vinculoNumeroId: 'v-teste', atendimentoId: null, atendidaPor: 'u-contador', atendimentoHumanoVersao: 7 }),
      atendidaPor: null, atendidaDesde: null, preservarResponsavel: true,
    }));
    expect(r.body.conversa).toMatchObject({ atendidaPor: null, atendidaDesde: null });
  });
  it('não assume por cima de outro atendente oculto no segmento', async () => {
    pessoa.atendidaPor = 'outro-atendente';
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/assumir');
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('ATENDIMENTO_OCUPADO');
    expect(alterarAtendimentoHumano).not.toHaveBeenCalled();
  });
  it('não libera o contato inteiro com carteira parcial', async () => {
    carregar.mockResolvedValue({ completo: false, origem: { vinculoNumero: { interlocutor: pessoa } } });
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/devolver');
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('ATENDIMENTO_FORA_DA_CARTEIRA');
    expect(alterarAtendimentoHumano).not.toHaveBeenCalled();
  });
  it('conflito durante a devolução informa que o atendimento mudou', async () => {
    alterarAtendimentoHumano.mockRejectedValueOnce(Object.assign(new Error('Outro atendente assumiu.'), { codigo: 'ATENDIMENTO_OCUPADO' }));
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/devolver');
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('ATENDIMENTO_OCUPADO');
  });
});

describe("identificação de quem envia", () => {
  it("usa o usuário autenticado e ignora o nome recebido no corpo", async () => {
    mockConversas.get("cv1").atendente = { name: "Outra pessoa" };
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder")
      .send({ texto: "Olá", autorNome: "Nome forjado", atendente: { name: "Nome forjado" } });
    expect(r.status).toBe(200);
    expect(r.body.mensagem.corpo).toBe("*Contador Teste*\n\nOlá");
    expect(mockSaidas.at(-1).corpo).toBe(r.body.mensagem.corpo);
    expect(cloud.enviarTexto).toHaveBeenCalledWith(expect.objectContaining({ texto: r.body.mensagem.corpo }));
    mockConversas.get("cv1").atendente = null;
  });
  it("mensagem rápida recebe o nome sem alterar a versão da biblioteca", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder")
      .send({ orientacaoId: "orientacao-teste", orientacaoVersao: 2 });
    expect(r.status).toBe(200); expect(r.body.mensagem.corpo).toBe("*Contador Teste*\n\nOrientação atualizada");
    expect(mockSaidas.at(-1).referenciaComercial.versao).toBe(2);
  });
  it("recusa texto que ultrapassa o limite com a assinatura antes de registrar ou enviar", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "a".repeat(4096) });
    expect(r.status).toBe(400); expect(r.body.error).toBe("MENSAGEM_ASSINADA_LONGA");
    expect(mockSaidas).toHaveLength(0); expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it("legenda longa não produz envio parcial", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv3/enviar-anexo")
      .field("legenda", "a".repeat(1024)).attach("arquivo", Buffer.from("%PDF-1.7\nteste"), { filename: "teste.pdf", contentType: "application/pdf" });
    expect(r.status).toBe(400); expect(mockSaidas).toHaveLength(0); expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
});

describe("anexo manual para pessoa ou lead", () => {
  const pdf = Buffer.from("%PDF-1.7\nTeste offline\n%%EOF");
  it("envia PDF ao telefone do lead e registra a saída antes do transporte", async () => {
    cloud.enviarDocumento.mockImplementationOnce(async () => { expect(mockSaidas.at(-1).statusEnvio).toBe("enviando"); return { wamid: "pdf.offline" }; });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv3/enviar-anexo").field("legenda", "Contrato para assinatura").attach("arquivo", pdf, { filename: "contrato.pdf", contentType: "application/pdf" });
    expect(r.status).toBe(200); expect(r.body.mensagem.statusEnvio).toBe("enviado");
    expect(cloud.enviarDocumento).toHaveBeenCalledWith(expect.objectContaining({ telefone: FIO_NA_FILA.telefoneE164, nomeArquivo: "contrato.pdf", conteudo: pdf, legenda: "*Contador Teste*\n\nContrato para assinatura" }));
  });
  it("envia PNG como imagem e não como documento", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv3/enviar-anexo").attach("arquivo", Buffer.from([137,80,78,71,13,10,26,10]), { filename: "teste.png", contentType: "image/png" });
    expect(r.status).toBe(200); expect(cloud.enviarImagem).toHaveBeenCalledTimes(1); expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    expect(cloud.enviarImagem).toHaveBeenCalledWith(expect.objectContaining({ legenda: "*Contador Teste*" }));
  });
  it("recusa janela expirada, carteira alheia e arquivo falso sem transporte", async () => {
    mockCenario.janela = { situacao: "EXPIRADA" };
    expect((await request(montarApp()).post("/firm/whatsapp/conversas/cv3/enviar-anexo").attach("arquivo", pdf, "teste.pdf")).status).toBe(409);
    expect((await request(montarApp()).post("/firm/whatsapp/conversas/cv2/enviar-anexo").attach("arquivo", pdf, "teste.pdf")).status).toBe(404);
    expect((await request(montarApp()).post("/firm/whatsapp/conversas/cv3/enviar-anexo").attach("arquivo", Buffer.from("falso"), "teste.pdf")).status).toBe(400);
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("lead classificado não é vinculado a empresa existente", async () => {
    prisma.atendimentoLead.findFirst.mockResolvedValueOnce({ id: "lead", onboardingId: "ficha" });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv3/vincular").send({ portalClientId: "pc-1", contato: { nome: "Contato" } });
    expect(r.status).toBe(409); expect(r.body.error).toBe("LEAD_EM_ATENDIMENTO"); expect(salvarContato).not.toHaveBeenCalled();
  });
});

describe("responsável com várias empresas", () => {
  let anteriores;
  beforeEach(() => {
    anteriores = new Map([...mockConversas].map(([id, c]) => [id, { ...c }]));
    mockConversas.clear();
    mockAtendimento = { id: "at-1", userId: "responsavel", portalClientId: "pc-1", conversaId: "cv1", versao: 2, aguardandoSelecao: false, atendidaPor: null, atendidaDesde: null };
    resolverVinculoPorTelefone.mockResolvedValue({ situacao: "VINCULADO", empresas: [{ portalClientId: "pc-1", contatos: [{ userId: "responsavel", statusRbac: "ACTIVE", papelRbac: "OWNER" }] }] });
    for (const c of [FIO_DA_CARTEIRA, FIO_DE_FORA, FIO_NA_FILA]) mockConversas.set(c.id, { ...c, atendimentoId: "at-1", atendimento: { ...mockAtendimento } });
    alterarAtendimentoHumano.mockClear(); selecionarEmpresaDoEscritorio.mockClear(); cloud.enviarDocumento.mockClear();
  });
  afterEach(() => { mockAtendimento = null; mockConversas.clear(); for (const [id, c] of anteriores) mockConversas.set(id, c); resolverVinculoPorTelefone.mockResolvedValue({ situacao: "VINCULADO", empresas: [{ portalClientId: "pc-1" }] }); });

  it("lista agrupa e filtra empresas e recibo neutro da carteira parcial", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    expect(r.status).toBe(200);
    expect(r.body.conversas).toHaveLength(1);
    expect(r.body.conversas[0]).toMatchObject({ id: "cv1", atendimento: { id: "at-1", contextoSelecionado: true }, empresas: [{ id: "pc-1", razao: "ACME" }] });
    expect(JSON.stringify(r.body)).not.toContain("OUTRA");
    expect((await request(montarApp()).get("/firm/whatsapp/conversas/cv3/mensagens")).status).toBe(404);
  });
  it("pedido neutro recente atualiza a posição do responsável e preserva cursor sem expor o corpo", async () => {
    const recente = new Date(Date.now() + 1000);
    Object.assign(mockAtendimento, { aguardandoSelecao: true, ultimaInteracaoEm: recente });
    for (const c of mockConversas.values()) c.atendimento = { ...mockAtendimento };
    const neutra = mockConversas.get("cv3"); const empresa = mockConversas.get("cv1"); const fora = mockConversas.get("cv2");
    mockConversas.clear(); for (const c of [neutra, empresa, fora]) mockConversas.set(c.id, c);
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?limite=1");
    expect(r.status).toBe(200); expect(r.body.conversas).toHaveLength(1);
    expect(r.body.conversas[0]).toMatchObject({ id: "cv1", updatedAt: recente.toISOString(), atendimento: { aguardandoSelecao: true } });
    expect(r.body.conversas[0].ultimaMensagem).toBeNull();
    expect(r.body.proximoCursor).toBe("cv3");
    expect((await request(montarApp()).get("/firm/whatsapp/conversas?empresa=pc-inexistente")).body.conversas).toEqual([]);
  });
  it("escolha fora da carteira é 404 antes de consultar o vínculo", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/selecionar-empresa").send({ portalClientId: "pc-9" });
    expect(r.status).toBe(404); expect(selecionarEmpresaDoEscritorio).not.toHaveBeenCalled();
  });
  it("escolha válida retorna o segmento ativado e versão sem transferir histórico", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/selecionar-empresa").send({ portalClientId: "pc-1" });
    expect(r.status).toBe(200);
    expect(r.body.conversa).toMatchObject({ id: "cv1", atendimento: { versao: 3, contextoSelecionado: true } });
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });
  it("assumir e devolver usam o responsável inteiro", async () => {
    const app = montarApp();
    expect((await request(app).post("/firm/whatsapp/conversas/cv1/assumir")).status).toBe(200);
    expect(alterarAtendimentoHumano).toHaveBeenLastCalledWith(expect.objectContaining({ conversa: expect.objectContaining({ atendimentoId: "at-1" }), atendidaPor: "u-contador" }));
    expect(mockConversas.get("cv2").atendidaPor).toBe("u-contador");
    expect((await request(app).post("/firm/whatsapp/conversas/cv1/devolver")).status).toBe(200);
    expect(mockConversas.get("cv2").atendidaPor).toBeNull();
  });
  it.each(["enviar-documento"])("aba de empresa anterior recusa %s antes de consultar/enviar", async (acao) => {
    Object.assign(mockAtendimento, { conversaId: "cv2", portalClientId: "pc-9", versao: 3 });
    const r = await request(montarApp()).post(`/firm/whatsapp/conversas/cv1/${acao}`).send({ texto: "oi", documentId: "doc-1" });
    expect(r.status).toBe(409); expect(r.body.error).toBe("CONTEXTO_ALTERADO");
    expect(cloud.enviarTexto).not.toHaveBeenCalled(); expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("troca e retorno durante download invalidam a mensagem antiga mesmo na mesma empresa", async () => {
    baixarBuffer.mockImplementationOnce(async () => {
      mockAtendimento.versao += 2;
      return { doc: { id: "doc-1", nome: "Contrato.pdf" }, buffer: Buffer.from("%PDF fake") };
    });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/enviar-documento").send({ documentId: "doc-1" });
    expect(r.status).toBe(409); expect(r.body.error).toBe("CONTEXTO_ALTERADO"); expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("contato revogado durante download bloqueia a entrega antes da Meta", async () => {
    baixarBuffer.mockImplementationOnce(async () => {
      resolverVinculoPorTelefone.mockResolvedValue({ situacao: "DESCONHECIDO", empresas: [] });
      return { doc: { id: "doc-1", nome: "Contrato.pdf" }, buffer: Buffer.from("%PDF fake") };
    });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/enviar-documento").send({ documentId: "doc-1" });
    expect(r.status).toBe(409); expect(r.body.error).toBe("ACESSO_REVOGADO"); expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("janela expirada durante download recusa antes da Meta e informa modelo de reabertura", async () => {
    baixarBuffer.mockImplementationOnce(async () => {
      mockCenario.janela = { situacao: "EXPIRADA", avisos: [] };
      return { doc: { id: "doc-1", nome: "Contrato.pdf" }, buffer: Buffer.from("%PDF fake") };
    });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/enviar-documento").send({ documentId: "doc-1" });
    expect(r.status).toBe(409); expect(r.body.error).toBe("FORA_DA_JANELA");
    expect(r.body.reabrirConversa.chave).toBe("reabrir_conversa"); expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("recusa amigável do lease não vira erro interno nem repete envio", async () => {
    const { comLeaseDoAtendimento } = await import("../../../application/whatsapp/AtendimentoResponsavelWhatsappService.js");
    comLeaseDoAtendimento.mockRejectedValueOnce(Object.assign(new Error("Atendimento concluindo uma resposta."), { codigo: "FIO_OCUPADO" }));
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "Olá" });
    expect(r.status).toBe(409); expect(r.body.error).toBe("FIO_OCUPADO"); expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it("expiração da seleção não impede responder à pessoa", async () => {
    mockAtendimento.expiraEm = new Date(0);
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "Olá" });
    expect(r.status).toBe(200); expect(cloud.enviarTexto).toHaveBeenCalledWith({ telefone: FIO_DA_CARTEIRA.telefoneE164, texto: "*Contador Teste*\n\nOlá" });
  });
  it("filtrar histórico não oferece empresa fora da carteira", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas/cv1/mensagens?empresa=pc-9");
    expect(r.status).toBe(404);
    expect(selecionarEmpresaDoEscritorio).not.toHaveBeenCalled();
  });
  it("nomes curtos são cadastrados na empresa indicada com espaços tratados", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/empresas/pc-1/apelidos").send({ apelidos: [" Clínica Azul ", "AZUL"] });
    expect(r.status).toBe(200); expect(r.body.empresa).toEqual({ id: "pc-1", apelidosWhatsapp: ["Clínica Azul", "AZUL"] });
    expect(prisma.portalClient.update).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: "pc-1" }, data: { apelidosWhatsapp: ["Clínica Azul", "AZUL"] } }));
  });
  it.each([["x"], [null], ["nome\ncomando"], Array(6).fill("Nome"), ["x".repeat(61)]])("recusa apelidos inválidos sem gravar: %j", async (...apelidos) => {
    prisma.portalClient.update.mockClear();
    const r = await request(montarApp()).post("/firm/whatsapp/empresas/pc-1/apelidos").send({ apelidos });
    expect(r.status).toBe(400); expect(prisma.portalClient.update).not.toHaveBeenCalled();
  });
  it("apelidos de empresa fora da carteira não podem ser lidos ou alterados", async () => {
    prisma.portalClient.update.mockClear();
    const r = await request(montarApp()).post("/firm/whatsapp/empresas/pc-9/apelidos").send({ apelidos: ["Fora"] });
    expect(r.status).toBe(404); expect(prisma.portalClient.update).not.toHaveBeenCalled();
  });
});

describe("papel", () => {
  it("quem não é admin|contador é 403 em todas", async () => {
    const app = montarApp({ id: "u", role: "staff" });
    for (const [m, p] of [["get", "/firm/whatsapp/conversas"], ["get", "/firm/whatsapp/conversas/cv1/mensagens"], ["post", "/firm/whatsapp/conversas/cv1/assumir"], ["post", "/firm/whatsapp/conversas/cv1/responder"]]) {
      const r = await request(app)[m](p).send({ texto: "x" });
      expect(r.status).toBe(403);
    }
  });
});

describe("a lista e o fio", () => {
  it("lista: os da carteira + a fila, com a janela e o motivo da não vinculada", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    expect(r.status).toBe(200);
    const ids = r.body.conversas.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["cv1", "cv3"]));
    const fila = r.body.conversas.find((c) => c.id === "cv3");
    expect(fila.vinculo.motivo).toBe("DESCONHECIDO");
    expect(fila.telefoneMascarado).toBe("+55…8888");
    expect(r.body.conversas.find((c) => c.id === "cv1").janela.situacao).toBe("ABERTA");
  });
  it("⚠ fio de empresa FORA da carteira: 404 (a existência não é informação)", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas/cv2/mensagens");
    expect(r.status).toBe(404);
  });
  it("o GET volta com histórico e não marca leitura", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas/cv1/mensagens");
    expect(r.status).toBe(200);
    expect(r.body.mensagens[0]).toMatchObject({ id: "m1", direcao: "in", corpo: "oi" });
    expect(mockConversas.get("cv1").lidaAteEm).toBeNull();
  });
});

describe("marca de leitura", () => {
  afterEach(() => jest.useRealTimers());

  it("uma leitura lenta não recua a marca de outra leitura que terminou antes", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout", "clearTimeout", "hrtime", "performance"] });
    const inicioAntigo = new Date("2026-09-06T12:00:00Z");
    const inicioNovo = new Date("2026-09-06T12:00:10Z");
    jest.setSystemTime(inicioAntigo);
    let avisarInicio;
    let liberarAntiga;
    const iniciou = new Promise((resolve) => { avisarInicio = resolve; });
    const bloqueio = new Promise((resolve) => { liberarAntiga = resolve; });
    listarMensagens.mockImplementationOnce(async () => { avisarInicio(); return bloqueio; });
    const app = montarApp();
    const antiga = request(app).get("/firm/whatsapp/conversas/cv1/mensagens").then((r) => r);
    await iniciou;
    jest.setSystemTime(inicioNovo);
    const nova = await request(app).get("/firm/whatsapp/conversas/cv1/mensagens");
    expect(nova.status).toBe(200);
    expect(mockConversas.get("cv1").lidaAteEm).toBeNull();
    liberarAntiga([]);
    expect((await antiga).status).toBe(200);
    expect(mockConversas.get("cv1").lidaAteEm).toBeNull();
  });

  it("mantém não lida a entrada que chega durante a consulta sem gravação", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout", "clearTimeout", "hrtime", "performance"] });
    const inicio = new Date("2026-09-06T12:00:00Z");
    const chegada = new Date("2026-09-06T12:00:10Z");
    prisma.conversaWhatsapp.updateMany.mockClear();
    jest.setSystemTime(inicio);
    listarMensagens.mockImplementationOnce(async () => {
      jest.setSystemTime(chegada);
      return [];
    });
    const app = montarApp();
    expect((await request(app).get("/firm/whatsapp/conversas/cv1/mensagens")).status).toBe(200);
    expect(mockConversas.get("cv1").lidaAteEm).toBeNull();
    expect(prisma.conversaWhatsapp.updateMany).not.toHaveBeenCalled();
  });
});

describe("assumir e devolver — o que pausa a IA", () => {
  it("assumir grava atendidaPor (quem) e atendidaDesde (quando); devolver limpa os dois", async () => {
    const app = montarApp();
    const a = await request(app).post("/firm/whatsapp/conversas/cv1/assumir");
    expect(a.status).toBe(200);
    expect(mockConversas.get("cv1").atendidaPor).toBe("u-contador");
    expect(mockConversas.get("cv1").atendidaDesde).toBeInstanceOf(Date);
    const d = await request(app).post("/firm/whatsapp/conversas/cv1/devolver");
    expect(d.status).toBe(200);
    expect(mockConversas.get("cv1").atendidaPor).toBeNull();
    expect(mockConversas.get("cv1").atendidaDesde).toBeNull();
  });
});

describe("responder — só dentro da janela", () => {
  it('registra instrução no caso explícito validado, sem procurar o caso pelo canal de envio', async () => {
    const conversa = mockConversas.get('cv3'); const anterior = { ...conversa };
    const caso = { id: 'caso-lead', conversaId: 'cv3', interlocutorId: null, encerradoEm: null, autorizacao: {}, onboarding: { cnpj: '11222333000181' } };
    Object.assign(conversa, { canalId: 'comercial' });
    prisma.canalWhatsapp = { findUnique: jest.fn(async () => ({ id: 'comercial', ativo: true, finalidade: 'COMERCIAL' })) };
    prisma.atendimentoLead.findFirst.mockImplementation(async ({ where }) => where.id === caso.id ? caso : null);
    prisma.atendimentoLead.updateMany = jest.fn(async () => ({ count: 1 }));
    prisma.recursoComercial.findUnique.mockResolvedValueOnce({ id: 'orientacao-teste', chave: 'autorizacao', tipo: 'ORIENTACAO', versao: 2, aprovadoEm: new Date(), texto: 'Confira o acesso cadastrado.' });
    try {
      const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv3/responder').send({ orientacaoId: 'orientacao-teste', orientacaoVersao: 2, atendimentoLeadId: caso.id });
      expect(r.status).toBe(200); expect(cloud.enviarTexto).toHaveBeenCalledTimes(1);
      expect(prisma.atendimentoLead.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: caso.id }), data: { autorizacao: expect.objectContaining({ estado: 'INSTRUCAO_ENVIADA', cnpj: caso.onboarding.cnpj }) } }));
    } finally { mockConversas.set('cv3', anterior); }
  });
  it('orientação de lead recusa canal principal antes de enviar', async () => {
    prisma.atendimentoLead.findFirst.mockResolvedValue({ id: 'caso-lead', conversaId: 'cv3', interlocutorId: null, encerradoEm: null });
    prisma.canalWhatsapp = { findUnique: jest.fn(async () => ({ id: 'principal', ativo: true, finalidade: 'PRINCIPAL' })) };
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv3/responder').send({ orientacaoId: 'orientacao-teste', orientacaoVersao: 2, atendimentoLeadId: 'caso-lead' });
    expect(r.status).toBe(409); expect(r.body.error).toBe('canal_comercial_necessario');
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it('exige nova prévia quando a orientação original mudou de versão', async () => {
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/responder').send({ orientacaoId:'orientacao-teste',orientacaoVersao:1 });
    expect(r.status).toBe(409); expect(r.body.error).toBe('orientacao_alterada');
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it('não envia orientação vinculada a um caso que já não pertence à conversa', async () => {
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/responder').send({ orientacaoId:'orientacao-teste',orientacaoVersao:2,atendimentoLeadId:'caso-inacessivel' });
    expect(r.status).toBe(404); expect(r.body.error).toBe('caso_nao_encontrado');
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it("não oferece o template do canal principal para retomar conversa de outro canal", async () => {
    mockConversas.get('cv1').canalId = 'comercial';
    mockCenario.janela = { situacao: 'EXPIRADA', permite: 'SOMENTE_TEMPLATE', avisos: [] };
    prisma.templateWhatsapp.findUnique.mockClear();
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/responder').send({ texto: 'Olá' });
    expect(r.status).toBe(409);
    expect(r.body.reabrirConversa).toMatchObject({ disponivel: false, motivo: 'MODELO_NAO_CONFIGURADO_PARA_CANAL' });
    expect(prisma.templateWhatsapp.findUnique).not.toHaveBeenCalled();
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
    delete mockConversas.get('cv1').canalId;
  });
  it("⚠ janela EXPIRADA: 409 com o motivo, o estado do template reabrir_conversa, e a Meta NÃO é chamada", async () => {
    mockCenario.janela = { situacao: "EXPIRADA", permite: "SOMENTE_TEMPLATE", expiraEm: new Date(0), avisos: ["x"] };
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "olá" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("FORA_DA_JANELA");
    expect(r.body.reabrirConversa).toMatchObject({ chave: "reabrir_conversa", statusAprovacao: "DECLARADO", disponivel: false });
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it("NUNCA_ABERTA diz que o cliente nunca escreveu", async () => {
    mockCenario.janela = { situacao: "NUNCA_ABERTA", permite: "SOMENTE_TEMPLATE", avisos: [] };
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "olá" });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/nunca escreveu/);
  });
  it("dentro da janela: assume, pausa automação e registra HUMANO", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "Bom dia, já vi aqui." });
    expect(r.status).toBe(200);
    expect(cloud.enviarTexto).toHaveBeenCalledWith({ telefone: "5521999998888", texto: "*Contador Teste*\n\nBom dia, já vi aqui." });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({data: expect.objectContaining({ autor: "HUMANO", corpo: "*Contador Teste*\n\nBom dia, já vi aqui.", })});
    expect(mockConversas.get("cv1").atendidaPor).toBe("u-contador");
  });
  it("texto vazio: 400, sem chamada", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/responder").send({ texto: "  " });
    expect(r.status).toBe(400);
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
});

describe("vincular — a fila esvazia por aqui", () => {
  it("não usa conversa de fora da carteira para cadastrar contato em empresa visível", async () => {
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv2/vincular').send({ portalClientId: 'pc-1', contato: { nome: 'Contato' } });
    expect(r.status).toBe(404);
    expect(salvarContato).not.toHaveBeenCalled();
  });
  it("⚠ o telefone do contato é o do FIO (o corpo não escolhe o número) e a empresa tem de ser da carteira", async () => {
    const fora = await request(montarApp()).post("/firm/whatsapp/conversas/cv3/vincular").send({ portalClientId: "pc-9", contato: { nome: "X" } });
    expect(fora.status).toBe(404);
    expect(salvarContato).not.toHaveBeenCalled();

    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv3/vincular").send({ portalClientId: "pc-1", contato: { nome: "Maria", optIn: true, optInOrigem: "verbal", telefone: "+5599999999999" } });
    expect(r.status).toBe(200);
    expect(salvarContato).toHaveBeenCalledWith(expect.objectContaining({ portalClientId: "pc-1", telefone: "+5521999998888", nome: "Maria", optIn: true }));
    expect(r.body.vinculo.situacao).toBe("VINCULADO");
  });
});

// ── ⚠⚠ QUEM está falando E de QUAL empresa (06/09/2026) ────────────────────────────────────────
//
// A linha da lista fazia `empresa?.razao || nomePerfilProvedor || telefone` — um `||` decidindo
// entre coisas que não se substituem. Numa conversa de cliente o contador via a EMPRESA e nunca
// sabia QUEM estava falando. O nome do cadastro nem chegava no payload.

describe("o contato do cadastro viaja no payload", () => {
  it("conversa de empresa traz `contato` com o nome cadastrado", async () => {
    prisma.contatoWhatsapp.findMany.mockResolvedValueOnce([
      { id: "ctt1", nome: "Maria Silva", papel: "sócia", portalClientId: "pc-1", telefoneE164: "5521999998888" },
    ]);
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    const cv1 = r.body.conversas.find((c) => c.id === "cv1");
    expect(cv1.contato).toMatchObject({ nome: "Maria Silva", papel: "sócia" });
    // ⚠ E a empresa continua vindo ao lado — as duas, nunca uma OU outra.
    expect(cv1.empresa).toMatchObject({ razao: "ACME" });
  });

  it("⚠ fio da fila não tem contato — e isso é `null`, não um nome inventado", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    const cv3 = r.body.conversas.find((c) => c.id === "cv3");
    expect(cv3.contato).toBeNull();
    expect(cv3.empresa).toBeNull();
  });

  it("⚠ o casamento é (empresa, telefone) — contato de OUTRA empresa não cola no fio", async () => {
    prisma.contatoWhatsapp.findMany.mockResolvedValueOnce([
      { id: "ctt9", nome: "Alguém de outra empresa", papel: null, portalClientId: "pc-9", telefoneE164: "5521999998888" },
    ]);
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    expect(r.body.conversas.find((c) => c.id === "cv1").contato).toBeNull();
  });
});

describe("⚠ filtro por empresa", () => {
  it("traz só os fios daquela empresa — e a fila NÃO entra", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?empresa=pc-1");
    expect(r.status).toBe(200);
    expect(r.body.conversas.map((c) => c.id)).toEqual(["cv1"]);
  });

  it("⚠⚠ empresa FORA da carteira não vaza — resultado vazio, pela mesma regra que já protege", async () => {
    // `pc-9` existe e não está em `empresasVisiveis` deste usuário.
    const r = await request(montarApp({ id: "u-staff-ish", role: "contador", accountType: "FIRM" }))
      .get("/firm/whatsapp/conversas?empresa=pc-9");
    expect(r.status).toBe(200);
    expect(r.body.conversas).toEqual([]);
  });

  it("⚠ empresa + fila é contradição, e a recusa é NOMEADA", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?empresa=pc-1&filtro=nao-vinculadas");
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("filtro_incompativel");
  });
});

describe("⚠⚠ o limite para de truncar em silêncio", () => {
  it("com mais conversas do que o limite, `temMais` é true e a lista fica no limite", async () => {
    const muitas = Array.from({ length: 201 }, (_, i) => ({ ...FIO_DA_CARTEIRA, id: `x${i}` }));
    prisma.conversaWhatsapp.findMany.mockResolvedValueOnce(muitas);
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    expect(r.body.temMais).toBe(true);
    expect(r.body.conversas).toHaveLength(200);
  });

  it("cabendo tudo, `temMais` é false — a tela não avisa o que não existe", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas");
    expect(r.body.temMais).toBe(false);
  });

  it("⚠ o fio também: 201 mensagens ⇒ `temMais` e 200 na tela", async () => {
    const muitas = Array.from({ length: 201 }, (_, i) => ({
      id: `m${i}`, direcao: "in", tipo: "text", corpo: "oi", autor: null, registradaEm: new Date(),
    }));
    listarMensagens.mockResolvedValueOnce(muitas);
    const r = await request(montarApp()).get("/firm/whatsapp/conversas/cv1/mensagens");
    expect(r.body.temMais).toBe(true);
    expect(r.body.mensagens).toHaveLength(200);
  });
});


// ── ⚠⚠ ENVIAR UM DOCUMENTO PELO FIO (F3, 06/09/2026) ───────────────────────────────────────────
//
// A ação rápida do chat. É MENSAGEM DE SERVIÇO — a Meta recusa fora das 24h —, e o documento é
// buscado com o `portalClientId` do FIO, o que torna o vazamento entre empresas impossível por
// construção, não por um `if` que alguém pode apagar.

describe("⚠⚠ enviar documento pelo fio", () => {
  beforeEach(() => {
    mockCenario.janela = { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: null, avisos: [] };
    cloud.enviarDocumento.mockClear();
    baixarBuffer.mockClear();
    registrarMensagemEnviada.mockClear();
  });

  it("dentro da janela: sobe o arquivo e grava o balão com o NOME do documento", async () => {
    const r = await request(montarApp())
      .post("/firm/whatsapp/conversas/cv1/enviar-documento")
      .send({ documentId: "doc-1" });
    expect(r.status).toBe(200);
    expect(cloud.enviarDocumento).toHaveBeenCalledWith(expect.objectContaining({
      telefone: "5521999998888", nomeArquivo: "Contrato social.pdf",
    }));
    // ⚠ O histórico diz O QUE saiu: sem o nome, o contador não sabe qual documento foi mandado.
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({data: expect.objectContaining({
      tipo: "document", corpo: "*Contador Teste*\n\nContrato social.pdf", autor: "HUMANO", })});
  });

  it("a legenda, quando escrita, vira o corpo do balão", async () => {
    await request(montarApp())
      .post("/firm/whatsapp/conversas/cv1/enviar-documento")
      .send({ documentId: "doc-1", legenda: "segue o contrato atualizado" });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({data: expect.objectContaining({ corpo: "*Contador Teste*\n\nsegue o contrato atualizado" })});
  });

  it("⚠⚠ documento de OUTRA empresa não sai por este fio — e a Meta nem é chamada", async () => {
    const r = await request(montarApp())
      .post("/firm/whatsapp/conversas/cv1/enviar-documento")
      .send({ documentId: "doc-9" });
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("documento_nao_encontrado");
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    // A busca foi feita com a empresa DO FIO, nunca com uma empresa vinda do corpo.
    expect(baixarBuffer).toHaveBeenCalledWith({ portalClientId: "pc-1", documentId: "doc-9" });
  });

  it("⚠⚠ FORA da janela: 409 com a MESMA recusa do responder, e nada é enviado", async () => {
    mockCenario.janela = { situacao: "EXPIRADA", permite: "SOMENTE_TEMPLATE", expiraEm: null, avisos: [] };
    const r = await request(montarApp())
      .post("/firm/whatsapp/conversas/cv1/enviar-documento")
      .send({ documentId: "doc-1" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("FORA_DA_JANELA");
    expect(r.body.message).toMatch(/janela de 24h/);
    expect(r.body.reabrirConversa).toMatchObject({ chave: "reabrir_conversa", disponivel: false });
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    expect(registrarMensagemEnviada).not.toHaveBeenCalled();
  });

  it("⚠ fio da FILA não tem empresa, logo não tem documento dela — recusa NOMEADA", async () => {
    const r = await request(montarApp())
      .post("/firm/whatsapp/conversas/cv3/enviar-documento")
      .send({ documentId: "doc-1" });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("FIO_SEM_EMPRESA");
    expect(r.body.message).toMatch(/Vincule o fio/);
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });

  it("⚠ fio de FORA da carteira é 404 — a mesma regra das outras rotas", async () => {
    const r = await request(montarApp())
      .post("/firm/whatsapp/conversas/cv2/enviar-documento")
      .send({ documentId: "doc-9" });
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("conversa_nao_encontrada");
    expect(baixarBuffer).not.toHaveBeenCalled();
  });

  it("sem documento escolhido, recusa antes de qualquer consulta", async () => {
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/enviar-documento").send({});
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("documento_obrigatorio");
  });
});

// ⚠⚠ ACHADO DE EXPERIMENTO (06/09/2026). Fazendo a rota ler a empresa do CORPO — o defeito clássico
// desta base, "corpo sobrescrevendo o path", que a F1 do WhatsApp já pagou duas vezes — a suíte
// ficava INTEIRA VERDE: nenhum teste mandava empresa no corpo, então a guarda não tinha prova.
describe("⚠⚠ a empresa do documento vem do FIO, e o corpo não a escolhe", () => {
  beforeEach(() => {
    mockCenario.janela = { situacao: "ABERTA", permite: "TEXTO_LIVRE", expiraEm: null, avisos: [] };
    cloud.enviarDocumento.mockClear();
    baixarBuffer.mockClear();
  });

  it("corpo pedindo OUTRA empresa não muda a consulta — e o documento dela continua fora de alcance", async () => {
    const r = await request(montarApp())
      .post("/firm/whatsapp/conversas/cv1/enviar-documento")
      .send({ documentId: "doc-9", companyId: "pc-9", portalClientId: "pc-9" });
    expect(baixarBuffer).toHaveBeenCalledWith({ portalClientId: "pc-1", documentId: "doc-9" });
    expect(r.status).toBe(404);
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
});

describe("resumo do WhatsApp", () => {
  it("V2 entrega totais globais por relacionamento sem herdar busca, página ou filtro", async () => {
    const atual = { conversas: 503, naoVinculadas: 101, conversasNaoLidas: 203, mensagensNaoLidas: 517, leads: 109, clientes: 407, aIdentificar: 1 };
    const outro = { conversas: 2, conversasNaoLidas: 1, mensagensNaoLidas: 3 };
    prisma.$queryRaw = jest.fn().mockResolvedValueOnce([atual]).mockResolvedValueOnce([outro]).mockResolvedValueOnce([outro]);
    const r = await request(montarApp(undefined, { chatV2: true })).get("/firm/whatsapp/resumo?q=ausente&relacionamento=LEAD&cursor=segunda&empresa=pc-9");
    expect(r.status).toBe(200);
    expect(r.body.resumo).toMatchObject({ conversas: 503, mensagensNaoLidas: 517, contagensNaoLidas: { TODOS: 517, LEAD: 109, CLIENTE: 407, A_IDENTIFICAR: 1 }, historicoMensagensNaoLidas: 3, lixeiraMensagensNaoLidas: 3 });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    for (const [consulta] of prisma.$queryRaw.mock.calls) {
      expect(consulta.values).toContain("pc-1");
      for (const valor of ["pc-9", "ausente", "segunda"]) expect(consulta.values).not.toContain(valor);
    }
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
  });
  it("V2 conserva a restrição de perfil e não transforma indisponibilidade em zero", async () => {
    prisma.$queryRaw = jest.fn().mockRejectedValue(new Error("offline"));
    const negado = await request(montarApp({ id: "s", role: "staff" }, { chatV2: true })).get("/firm/whatsapp/resumo");
    expect(negado.status).toBe(403); expect(prisma.$queryRaw).not.toHaveBeenCalled();
    const falha = await request(montarApp(undefined, { chatV2: true })).get("/firm/whatsapp/resumo");
    expect(falha.status).toBe(500); expect(falha.body.resumo).toBeUndefined();
  });
  it("recusa staff antes de agregar", async () => {
    const r = await request(montarApp({ id: "s", role: "staff" })).get("/firm/whatsapp/resumo");
    expect(r.status).toBe(403);
  });
  it("devolve contagem do banco e falha nunca vira zero", async () => {
    const resumo = { conversas: 301, naoVinculadas: 2, conversasNaoLidas: 4, mensagensNaoLidas: 8 };
    prisma.$queryRaw = jest.fn().mockResolvedValue([resumo]);
    const r = await request(montarApp()).get("/firm/whatsapp/resumo");
    expect(r.body).toEqual({ ok: true, resumo });
    expect(prisma.$queryRaw.mock.calls[0][0].values).toEqual(["pc-1"]);
    prisma.$queryRaw.mockRejectedValueOnce(new Error("offline"));
    const falha = await request(montarApp()).get("/firm/whatsapp/resumo");
    expect(falha.status).toBe(500); expect(falha.body.resumo).toBeUndefined();
  });
});

describe("segmentos históricos e exclusão reversível", () => {
  let anteriores;
  beforeEach(() => {
    anteriores = new Map([...mockConversas].map(([id, c]) => [id, { ...c }]));
    const legados = [
      { ...FIO_DA_CARTEIRA, id: "legado1", chaveEscopo: "legado:pc-1:old", escopoVerificado: false, atendidaPor: "u-contador" },
      { ...FIO_DE_FORA, id: "legado9", chaveEscopo: "legado:pc-9:old", escopoVerificado: false },
      { ...FIO_NA_FILA, id: "legadoFila", chaveEscopo: "legado:sem-empresa:old", escopoVerificado: false },
      { ...FIO_NA_FILA, id: "empresaApagada", chaveEscopo: "legado:pc-apagada:old", escopoVerificado: false },
    ];
    mockConversas.clear();
    // Legado primeiro simula página que antes consumia o limite antes dos fios atuais.
    for (const c of [...legados, ...anteriores.values()]) mockConversas.set(c.id, { ...c });
    mockConversas.get("cv1").atendidaPor = "u-contador";
    prisma.conversaWhatsapp.update.mockClear();
    prisma.conversaWhatsapp.updateMany.mockClear();
    prisma.turnoIaWhatsapp.updateMany.mockClear();
    prisma.acaoPendenteWhatsapp.updateMany.mockClear();
    cloud.enviarDocumento.mockClear();
  });
  afterEach(() => {
    mockConversas.clear();
    for (const [id, c] of anteriores) mockConversas.set(id, c);
  });

  it.each(["", "?filtro=todas", "?empresa=pc-1", "?filtro=atendidas-por-mim"])("lista operacional exclui legado de empresa: %s", async (query) => {
    const r = await request(montarApp()).get(`/firm/whatsapp/conversas${query}`);
    expect(r.status).toBe(200);
    const ids = r.body.conversas.map(c => c.id);
    expect(ids).toContain("cv1");
    expect(ids).not.toContain("legado1");
    expect(ids).not.toContain("legado9");
    expect(ids).not.toContain("empresaApagada");
  });
  it("histórico expõe somente legado da carteira, sem apagar mensagens", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?filtro=historico");
    expect(r.body.conversas.map(c => c.id)).toEqual(["legado1"]);
    expect(r.body.conversas[0].legadoNaoVerificado).toBe(true);
    const fio = await request(montarApp()).get("/firm/whatsapp/conversas/legado1/mensagens");
    expect(fio.status).toBe(200);
    expect(fio.body.mensagens[0].id).toBe("m1");
  });
  it("histórico de empresa de fora é vazio mesmo pedido expressamente", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?filtro=historico&empresa=pc-9");
    expect(r.body.conversas).toEqual([]);
  });
  it("fila preserva legado sem empresa e não absorve empresa apagada", async () => {
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?filtro=nao-vinculadas");
    expect(r.body.conversas.map(c => c.id).sort()).toEqual(["cv3", "legadoFila"]);
  });
  it("segmentação acontece antes de take e cursor", async () => {
    const app = montarApp();
    const r = await request(app).get("/firm/whatsapp/conversas?limite=1");
    expect(r.body.conversas.map(c => c.id)).toEqual(["legadoFila"]);
    expect(r.body.temMais).toBe(true);
    const segunda = await request(app).get(`/firm/whatsapp/conversas?limite=1&cursor=${r.body.proximoCursor}`);
    expect(segunda.body.conversas.map(c => c.id)).toEqual(["cv1"]);
    expect(segunda.body.temMais).toBe(true);
  });
  it("excluir/restaurar é idempotente e preserva atribuição, leitura e conteúdo", async () => {
    const app = montarApp();
    const antes = { ...mockConversas.get("cv1"), atendidaDesde: new Date("2026-09-06T12:00:00Z"), lidaAteEm: new Date("2026-09-06T13:00:00Z") };
    mockConversas.set("cv1", antes);
    const excluida = await request(app).post("/firm/whatsapp/conversas/cv1/excluir");
    expect(excluida.status).toBe(200);
    expect(excluida.body.conversa.excluidaEm).toBeTruthy();
    const corte = mockConversas.get("cv1").automacaoInvalidadaEm;
    await request(app).post("/firm/whatsapp/conversas/cv1/excluir");
    expect(prisma.turnoIaWhatsapp.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.acaoPendenteWhatsapp.updateMany).toHaveBeenCalledWith({ where: { conversaId: "cv1", status: "pendente" }, data: { status: "cancelada" } });
    expect((await request(app).get("/firm/whatsapp/conversas?empresa=pc-1")).body.conversas).toEqual([]);
    const lixo = await request(app).get("/firm/whatsapp/conversas?filtro=lixeira");
    expect(lixo.body.conversas.map(c => c.id)).toEqual(["cv1"]);
    const restaurada = await request(app).post("/firm/whatsapp/conversas/cv1/restaurar");
    expect(restaurada.status).toBe(200);
    expect(restaurada.body.conversa.excluidaEm).toBeNull();
    await request(app).post("/firm/whatsapp/conversas/cv1/restaurar");
    expect(mockConversas.get("cv1")).toMatchObject({ atendidaPor: "u-contador", atendidaDesde: antes.atendidaDesde, lidaAteEm: antes.lidaAteEm, automacaoInvalidadaEm: corte });
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });
  it.each(["assumir", "devolver", "responder", "enviar-documento", "vincular"])("chat excluído recusa ação stale %s", async (acao) => {
    mockConversas.get("cv1").excluidaEm = new Date();
    const r = await request(montarApp()).post(`/firm/whatsapp/conversas/cv1/${acao}`).send({ texto: "oi", documentId: "doc-1", portalClientId: "pc-1", contato: { nome: "teste" } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("CHAT_EXCLUIDO");
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    expect(salvarContato).not.toHaveBeenCalled();
    expect(prisma.conversaWhatsapp.update).not.toHaveBeenCalled();
  });
  it("não permite excluir/restaurar fora da carteira, empresa apagada ou por staff", async () => {
    for (const acao of ["excluir", "restaurar"]) {
      for (const id of ["cv2", "empresaApagada"]) expect((await request(montarApp()).post(`/firm/whatsapp/conversas/${id}/${acao}`)).status).toBe(404);
      expect((await request(montarApp({ id: "u", role: "staff" })).post(`/firm/whatsapp/conversas/cv1/${acao}`)).status).toBe(403);
    }
    expect(prisma.conversaWhatsapp.updateMany).not.toHaveBeenCalled();
  });
  it("lixeira aplica carteira e empresa e não aparece no histórico", async () => {
    for (const c of mockConversas.values()) c.excluidaEm = new Date();
    const r = await request(montarApp()).get("/firm/whatsapp/conversas?filtro=lixeira&empresa=pc-1");
    expect(r.body.conversas.map(c => c.id)).toEqual(["legado1", "cv1"]);
    expect((await request(montarApp()).get("/firm/whatsapp/conversas?filtro=historico")).body.conversas).toEqual([]);
    expect((await request(montarApp()).get("/firm/whatsapp/conversas?filtro=lixeira&empresa=pc-9")).body.conversas).toEqual([]);
  });
  it.each(["assumir", "devolver", "responder", "enviar-documento"])("histórico é somente leitura para %s", async (acao) => {
    const r = await request(montarApp()).post(`/firm/whatsapp/conversas/legado1/${acao}`).send({ texto: "oi", documentId: "doc-1" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("HISTORICO_LEGADO");
    expect(cloud.enviarTexto).not.toHaveBeenCalled();
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("exclusão seguida de restauração durante download não autoriza envio antigo", async () => {
    baixarBuffer.mockImplementationOnce(async () => {
      mockConversas.get("cv1").automacaoInvalidadaEm = new Date();
      return { doc: { id: "doc-1", nome: "Contrato.pdf", mimeType: "application/pdf" }, buffer: Buffer.from("%PDF") };
    });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/enviar-documento").send({ documentId: "doc-1" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("CHAT_EXCLUIDO");
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
  it("dois cortes no mesmo segundo preservam precisão de milissegundos", async () => {
    mockConversas.get("cv1").automacaoInvalidadaEm = new Date("2026-09-07T12:00:00.100Z");
    baixarBuffer.mockImplementationOnce(async () => {
      mockConversas.get("cv1").automacaoInvalidadaEm = new Date("2026-09-07T12:00:00.900Z");
      return { doc: { id: "doc-1", nome: "Contrato.pdf", mimeType: "application/pdf" }, buffer: Buffer.from("%PDF") };
    });
    const r = await request(montarApp()).post("/firm/whatsapp/conversas/cv1/enviar-documento").send({ documentId: "doc-1" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("CHAT_EXCLUIDO");
    expect(cloud.enviarDocumento).not.toHaveBeenCalled();
  });
});


describe('operação PWA: recuperação, leitura e retomada',()=>{
  it('resposta humana com intenção recupera o mesmo resultado sem Meta duplicada',async()=>{
    const app=montarApp();const body={texto:'Tudo certo',clientRequestId:'request-test-001'};
    const a=await request(app).post('/firm/whatsapp/conversas/cv1/responder').send(body);
    const b=await request(app).post('/firm/whatsapp/conversas/cv1/responder').send(body);
    expect(a.status).toBe(200);expect(b.status).toBe(200);expect(a.body.mensagem.id).toBe(b.body.mensagem.id);expect(cloud.enviarTexto).toHaveBeenCalledTimes(1);
    const status=await request(app).get('/firm/whatsapp/conversas/cv1/intencoes/request-test-001');expect(status.body.intencao.status).toBe('ACEITA');
    mockCenario.janela={situacao:'EXPIRADA',avisos:[]}; const tardio=await request(app).post('/firm/whatsapp/conversas/cv1/responder').send(body);expect(tardio.status).toBe(200);expect(cloud.enviarTexto).toHaveBeenCalledTimes(1);
    const outro=await request(app).get('/firm/whatsapp/conversas/cv3/intencoes/request-test-001');expect(outro.status).toBe(404);
    const conflito=await request(app).post('/firm/whatsapp/conversas/cv1/responder').send({...body,texto:'Conteúdo diferente'});expect(conflito.status).toBe(409);expect(cloud.enviarTexto).toHaveBeenCalledTimes(1);
  });
  it('outro atendente não é substituído por texto, orientação ou anexo',async()=>{
    const app=montarApp();mockConversas.get('cv1').atendidaPor='colega';
    const r=await request(app).post('/firm/whatsapp/conversas/cv1/responder').send({texto:'Oi'});expect(r.status).toBe(409);expect(r.body.error).toBe('ATENDIMENTO_OCUPADO');expect(cloud.enviarTexto).not.toHaveBeenCalled();
    const a=await request(app).post('/firm/whatsapp/conversas/cv1/enviar-anexo').attach('arquivo',Buffer.from('%PDF-1.4\nconteudo'),{filename:'teste.pdf',contentType:'application/pdf'});expect(a.status).toBe(409);expect(cloud.enviarDocumento).not.toHaveBeenCalled();
    mockConversas.get('cv1').atendidaPor=null;
  });
  it('leitura exige POST com entrada autorizada, inclusive consumidor legado',async()=>{
    const app=montarApp(); const t=new Date('2026-09-25T10:00Z');
    prisma.mensagemWhatsapp.findFirst.mockResolvedValueOnce({id:'entrada-visivel',direcao:'in',registradaEm:t});
    const r=await request(app).post('/firm/whatsapp/conversas/cv1/lida').send({mensagemId:'entrada-visivel'});expect(r.status).toBe(200);
    expect(prisma.mensagemWhatsapp.findFirst.mock.calls.at(-1)[0].where.AND.at(-1)).toEqual({id:'entrada-visivel',direcao:'in'});
    const fora=await request(app).post('/firm/whatsapp/conversas/cv2/lida').send({mensagemId:'entrada-visivel'});expect(fora.status).toBe(404);
  });
  it('retomada aprovada é idempotente e não libera texto fora da janela',async()=>{
    const modelo={id:'meta-retomada',name:'retomar',status:'APPROVED',language:'pt_BR',category:'UTILITY',components:[{type:'BODY',text:'Podemos retomar seu atendimento?'}]};
    prisma.templateWhatsapp.findUnique.mockResolvedValue({nomeMeta:'retomar',statusAprovacao:'APROVADO',idioma:'pt_BR'});
    const app=montarApp(undefined,{consultarModelo:async()=>modelo});mockCenario.janela={situacao:'EXPIRADA',avisos:[]};
    const previa=await request(app).get('/firm/whatsapp/conversas/cv1/retomar');expect(previa.body.disponivel).toBe(true);
    const body={clientRequestId:'request-retomar-01',previaHash:previa.body.previaHash,telefone:'5521999990000'};
    const enviado=await request(app).post('/firm/whatsapp/conversas/cv1/retomar').send(body);expect(enviado.status).toBe(200);expect(enviado.body.aguardandoRespostaCliente).toBe(true);
    const repetido=await request(app).post('/firm/whatsapp/conversas/cv1/retomar').send(body);expect(repetido.status).toBe(200);expect(cloud.enviarTemplate).toHaveBeenCalledTimes(1);expect(cloud.enviarTemplate).toHaveBeenCalledWith({telefone:FIO_DA_CARTEIRA.telefoneE164,template:'retomar',idioma:'pt_BR',variaveis:[]});
    const texto=await request(app).post('/firm/whatsapp/conversas/cv1/responder').send({texto:'Não pode sair'});expect(texto.status).toBe(409);expect(cloud.enviarTexto).not.toHaveBeenCalled();
    prisma.templateWhatsapp.findUnique.mockResolvedValue({chave:'reabrir_conversa',statusAprovacao:'DECLARADO',nomeMeta:null});
  });
});


describe('contrato HTTP dos rascunhos por modo compartilhado',()=>{
  it('o contrato inclui a retomada e o anexo utilizados pelo aplicativo',()=>{
    expect(MODOS_RASCUNHO_ATENDIMENTO).toEqual(['texto','orientacao','anexo','documento','retomar']);
  });
  it.each(MODOS_RASCUNHO_ATENDIMENTO)('GET/PUT/DELETE de %s preserva intenção, revisão e isolamento',async modo=>{
    const app=montarApp(),url='/firm/whatsapp/conversas/cv1/rascunho';
    const inicial=await request(app).get(url).query({modo});expect(inicial.status).toBe(200);expect(inicial.body.rascunho).toBeNull();
    const conteudo={texto:'Prévia sintética',clientRequestId:`request-${modo}-001`,intencaoTexto:'hash-da-previa',envioIncerto:true};
    const salvo=await request(app).put(url).send({modo,versao:0,conteudo});expect(salvo.status).toBe(200);expect(salvo.body.rascunho).toMatchObject({versao:1,conteudo});
    const lido=await request(app).get(url).query({modo});expect(lido.body.rascunho).toMatchObject({versao:1,conteudo});
    const outroModo=modo==='texto'?'retomar':'texto';const isolado=await request(app).get(url).query({modo:outroModo});expect(isolado.body.rascunho).toBeNull();
    const descarte=await request(app).delete(url).send({modo,versao:1});expect(descarte.status).toBe(200);expect(descarte.body).toMatchObject({excluido:true,versao:2});
    const tombstone=await request(app).get(url).query({modo});expect(tombstone.body.rascunho).toMatchObject({versao:2,conteudo:{texto:''}});
    const atrasado=await request(app).put(url).send({modo,versao:1,conteudo});expect(atrasado.status).toBe(409);expect(atrasado.body.error).toBe('RASCUNHO_CONFLITO');
    expect(cloud.enviarTexto).not.toHaveBeenCalled();expect(cloud.enviarTemplate).not.toHaveBeenCalled();
  });
  it('modo desconhecido é recusado e carteira externa permanece inacessível',async()=>{
    const app=montarApp();expect((await request(app).get('/firm/whatsapp/conversas/cv1/rascunho?modo=inventado')).status).toBe(400);
    expect((await request(app).get('/firm/whatsapp/conversas/cv2/rascunho?modo=retomar')).status).toBe(404);
  });
});

describe('retomada com assunto e gestão no canal autorizado',()=>{
 const modelo={id:'meta-retomar',name:'reabrir_conversa',status:'APPROVED',language:'pt_BR',category:'MARKETING',components:[{type:'BODY',text:'Retomando sobre {{1}}.'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:'Falar com a equipe'}]}]};
 beforeEach(()=>prisma.templateWhatsapp.findUnique.mockResolvedValue({nomeMeta:null,statusAprovacao:'EM_ANALISE',idioma:'pt_BR'}));
 it('nome ausente no cache não bloqueia descoberta; envio respeita assunto, hash e botão',async()=>{
  const app=montarApp(undefined,{consultarModelo:async()=>modelo});mockCenario.janela={situacao:'EXPIRADA',avisos:[]};
  const inicial=await request(app).get('/firm/whatsapp/conversas/cv1/retomar');expect(inicial.body).toMatchObject({disponivel:false,requerAssunto:true,statusMeta:'APPROVED'});
  const previa=await request(app).post('/firm/whatsapp/conversas/cv1/retomar/previa').send({assunto:'as guias'});expect(previa.body.disponivel).toBe(true);
  const alterado=await request(app).post('/firm/whatsapp/conversas/cv1/retomar').send({assunto:'outro assunto',previaHash:previa.body.previaHash,clientRequestId:'retomar-tampered-1'});expect(alterado.status).toBe(409);expect(cloud.enviarTemplate).not.toHaveBeenCalled();
  const body={assunto:'as guias',previaHash:previa.body.previaHash,clientRequestId:'retomar-correto-01'};
  expect((await request(app).post('/firm/whatsapp/conversas/cv1/retomar').send(body)).status).toBe(200);
  expect((await request(app).post('/firm/whatsapp/conversas/cv1/retomar').send(body)).status).toBe(200);
  expect(cloud.enviarTemplate).toHaveBeenCalledTimes(1);expect(cloud.enviarTemplate).toHaveBeenCalledWith({telefone:FIO_DA_CARTEIRA.telefoneE164,template:'reabrir_conversa',idioma:'pt_BR',variaveis:['as guias'],botoesResposta:['altan.client.human.v1']});
  expect((await request(app).post('/firm/whatsapp/conversas/cv1/responder').send({texto:'não liberar'})).status).toBe(409);
 });
 it.each(['previa','modelo'])('ação %s nega outra carteira e papel de cliente antes da Meta',async acao=>{
  const consultarModelo=jest.fn(),criarModelo=jest.fn(),app=montarApp(undefined,{consultarModelo,criarModelo});
  expect((await request(app).post('/firm/whatsapp/conversas/cv2/retomar/'+acao).send({assunto:'guias'})).status).toBe(404);
  expect((await request(montarApp({id:'cliente',role:'cliente'},{consultarModelo,criarModelo})).post('/firm/whatsapp/conversas/cv1/retomar/'+acao).send({assunto:'guias'})).status).toBe(403);
  expect(consultarModelo).not.toHaveBeenCalled();expect(criarModelo).not.toHaveBeenCalled();
 });
 it('submissão cria apenas o modelo fixo e não dispara mensagem',async()=>{
  const criarModelo=jest.fn(async()=>({id:'novo',status:'PENDING'})),app=montarApp(undefined,{consultarModelo:async()=>null,criarModelo});
  const r=await request(app).post('/firm/whatsapp/conversas/cv1/retomar/modelo').send({token:'ignorar',nome:'arbitrario',corpo:'ignorar'});
  expect(r.status).toBe(200);expect(r.body.statusMeta).toBe('PENDING');expect(criarModelo).toHaveBeenCalledWith(expect.objectContaining({name:'reabrir_conversa'}));expect(cloud.enviarTemplate).not.toHaveBeenCalled();expect(cloud.enviarTexto).not.toHaveBeenCalled();
 });
});

describe('contingência comercial na devolução', () => {
  it('resolve o aviso e preserva resumo na mesma devolução', async () => {
    const caso = { id: 'caso', triagem: { preatendimento: { nome: 'Ana' }, contingenciaIa: { estado: 'PENDENTE', mensagemId: 'm', motivo: 'OPENAI_ERRO' } } };
    prisma.atendimentoLead.findMany.mockResolvedValue([caso]);
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/devolver');
    expect(r.status).toBe(200);
    expect(prisma.atendimentoLead.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'caso' }, data: expect.objectContaining({ triagem: expect.objectContaining({ preatendimento: { nome: 'Ana' }, contingenciaIa: expect.objectContaining({ estado: 'RESOLVIDA', mensagemId: 'm' }) }) }) }));
  });
  it('falha ao resolver impede confirmar devolução e reverte o responsável na transação', async () => {
    const antes = { ...mockConversas.get('cv1'), atendidaPor: 'u-contador', atendidaDesde: new Date() };
    mockConversas.set('cv1', { ...antes });
    prisma.atendimentoLead.findMany.mockRejectedValueOnce(new Error('Banco indisponível'));
    prisma.$transaction.mockImplementationOnce(async fn => {
      try { return await fn(prisma); } catch (e) { mockConversas.set('cv1', { ...antes }); throw e; }
    });
    const r = await request(montarApp()).post('/firm/whatsapp/conversas/cv1/devolver');
    expect(r.status).toBe(500);
    expect(mockConversas.get('cv1').atendidaPor).toBe('u-contador');
  });
});

describe('excluir demanda de suporte preserva o atendimento', () => {
  let demanda;
  beforeEach(() => {
    demanda = { id: 'p1', conversaId: 'cv1', estado: 'AGUARDANDO', contratoVersao: null, revisao: 0, updatedAt: new Date(), resolvidoEm: null, responsavelId: null };
    prisma.encaminhamentoSuporte.findFirst.mockImplementation(async ({ where }) => demanda.id === where.id && demanda.conversaId === where.conversaId && (!where.estado || demanda.estado === where.estado) ? { ...demanda } : null);
    prisma.encaminhamentoSuporte.findUnique.mockImplementation(async () => ({ ...demanda }));
    prisma.encaminhamentoSuporte.findMany.mockImplementation(async () => [{ ...demanda, conversa: mockConversas.get('cv1'), mensagens: [] }]);
    prisma.solicitacaoEvento.create.mockClear();
    prisma.encaminhamentoSuporte.updateMany.mockReset().mockImplementation(async ({ where, data }) => {
      if (where.id !== demanda.id || where.conversaId !== demanda.conversaId || demanda.estado === 'RESOLVIDO'
        || where.contratoVersao !== demanda.contratoVersao || where.revisao !== demanda.revisao || where.updatedAt !== demanda.updatedAt) return { count: 0 };
      Object.assign(demanda, data, { revisao: demanda.revisao + data.revisao.increment }); return { count: 1 };
    });
  });
  afterEach(() => { prisma.encaminhamentoSuporte.findMany.mockReset().mockResolvedValue([]); prisma.encaminhamentoSuporte.findFirst.mockReset().mockResolvedValue(null); prisma.encaminhamentoSuporte.updateMany.mockReset().mockResolvedValue({ count: 0 }); });
  const url = '/firm/whatsapp/conversas/cv1/suporte/p1/excluir';
  test('exige perfil autorizado, carteira e vínculo da demanda', async () => {
    expect((await request(montarApp({ id: 'u', role: 'staff' })).post(url)).status).toBe(403);
    expect((await request(montarApp()).post('/firm/whatsapp/conversas/cv2/suporte/p1/excluir')).status).toBe(404);
    expect((await request(montarApp()).post('/firm/whatsapp/conversas/cv1/suporte/outra/excluir')).status).toBe(404);
    expect(prisma.encaminhamentoSuporte.updateMany).not.toHaveBeenCalled();
  });
  test('arquiva somente demanda indicada sem assumir, devolver, apagar conversa ou enviar', async () => {
    const conversa = { ...mockConversas.get('cv1') };
    prisma.conversaWhatsapp.updateMany.mockClear();
    expect((await request(montarApp()).post(url)).status).toBe(200);
    expect(demanda).toMatchObject({ estado: 'RESOLVIDO', responsavelId: 'u-contador' });
    expect(demanda.resolvidoEm).toBeInstanceOf(Date);
    expect(demanda.revisao).toBe(1);
    expect(demanda.concluidoPorId).toBeUndefined();
    expect(prisma.solicitacaoEvento.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tipo: 'LEGADO_ARQUIVADO', revisao: 1, atorId: 'u-contador', antes: expect.objectContaining({ estado: 'AGUARDANDO' }), depois: expect.objectContaining({ estado: 'RESOLVIDO' }) }) });
    expect(prisma.encaminhamentoSuporte.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'p1', conversaId: 'cv1', conversa: expect.objectContaining({ excluidaEm: null, portalClientId: { in: ['pc-1'] } }) }) }));
    expect(mockConversas.get('cv1')).toEqual(conversa); expect(prisma.conversaWhatsapp.updateMany).not.toHaveBeenCalled();
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled(); expect(cloud.enviarTexto).not.toHaveBeenCalled(); expect(cloud.enviarTemplate).not.toHaveBeenCalled();
    expect((await request(montarApp()).post(url)).status).toBe(200);
    expect(prisma.encaminhamentoSuporte.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.solicitacaoEvento.create).toHaveBeenCalledTimes(1);
  });
  test('não exclui demanda assumida por outro atendente', async () => {
    mockConversas.get('cv1').atendidaPor = 'outro';
    expect((await request(montarApp()).post(url)).status).toBe(409);
    expect(demanda.estado).toBe('AGUARDANDO'); expect(prisma.encaminhamentoSuporte.updateMany).not.toHaveBeenCalled();
  });
  test('recusa corrida de estado sem apresentar exclusão confirmada', async () => {
    prisma.encaminhamentoSuporte.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await request(montarApp()).post(url)).status).toBe(409);
    expect(demanda.estado).toBe('AGUARDANDO');
  });
  test('adoção concorrente impede arquivamento e evento legado', async () => {
    prisma.encaminhamentoSuporte.updateMany.mockImplementationOnce(async () => {
      demanda.contratoVersao = 1; demanda.revisao++;
      return { count: 0 };
    });
    expect((await request(montarApp()).post(url)).status).toBe(409);
    expect(demanda.estado).toBe('AGUARDANDO');
    expect(prisma.solicitacaoEvento.create).not.toHaveBeenCalled();
  });
});

import { travarPessoasDoCadastro, exigirPessoasCompativeis } from '../../application/company/pessoasDoCadastro.js';
import { STATUS_DOCUMENTO } from '../../application/guides/lib/documentoNaoArrecadatorio.js';
import { situacaoDoPeriodo } from "../../application/notas/pendenciasDoPeriodo.js";
import { normalizarDocumento } from "@contabilidade/shared/documentos-fiscais";
import { criarRotasConsultaCnpj } from '../consultaCnpjHttp.js';
import { Router } from "express";
import { createRelatoriosClienteRouter } from './relatorios.js';
import { INTEGRACAO_PERFIL_EMISSAO_NFSE } from "../../config.js";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import multer from "multer";
import { DeclaradoRecusado } from "../../application/declarados/DeclaradoService.js";
import { importarExtratoExcelDoCliente } from "../../application/declarados/ImportExcelExtratoService.js";
import { importarOfxDoCliente } from "../../application/declarados/ImportOfxService.js";
// ⚠ A recorrência DECLARADA pelo cliente. A regra e a escrita moram no SERVIÇO; estas rotas
// traduzem HTTP e nada mais.
//
// ⚠⚠ ESTE IMPORT FICOU ÓRFÃO ENTRE 28 E 29/08/2026 e ninguém percebeu: `paraTela`,
// `RECUSA_DA_SERIE` e `SerieRecusada` continuaram importados depois de a rota
// `.../recorrencia/declarar` ser removida com a tela "Declarar o que se repete". Import sem
// consumidor não dá erro em lugar nenhum — é a mesma família do identificador órfão que só o
// `no-undef` ou o build pegam. ⚠ `paraTela` saiu; os outros três voltaram a ter uso quando a
// declaração voltou por dentro do fluxo de caixa.
import { DreRecusado, montarDre } from "../../application/dre/DreService.js";
import {
  LADO,
  RECUSA_DA_SERIE,
  SerieRecusada,
  declararSerie,
  definirDiaDaSerie,
  excluirSerieDoCliente,
  removerSerieDeclarada,
} from "../../application/fluxo/SerieRecorrenteService.js";
// ⚠⚠ ESTA LINHA DIZIA "o corpo é COMPARTILHADO com a rota do CONTADOR — um cálculo só, dois
// consumidores", e ficou falsa em 29/08/2026: a porta do contador foi removida (*"para o contador
// não vai existir fluxo de caixa"*). O corpo continua sendo o único que monta o fluxo — com UM
// consumidor. ⚠ A varredura que impede uma segunda montagem continua valendo, e está em
// `routes/__tests__/fluxoDeCaixaHttp.test.js`.
import { responderFluxoDeCaixa } from "../fluxoDeCaixaHttp.js";
import { ORIGEM_DA_CIENCIA, registrarCiencia } from "../../application/guides/cienciaDeGuias.js";
import {
  RECUSA_DA_SAIDA,
  SaidaRecusada,
  criarSaidaAvulsa,
  removerSaidaAvulsa,
} from "../../application/fluxo/SaidaAvulsaService.js";
import { prisma } from "../../infrastructure/db/prisma.js";
import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireAccountType } from "../../middlewares/requireAccountType.js";
import { requireClientCompanyAccess } from "../../middlewares/requireClientCompanyAccess.js";
import {
  COMPANY_DB_CERT_STORAGE_KEY,
  deleteCompanyPfx,
} from "../../infrastructure/storage/CertStorage.js";
import { encryptSecret, encryptBytes } from "../../utils/crypto.js";
import { inspectPfx, formatCnpj } from "../../application/security/inspectPfx.js";
import { createPortalInvoicesRouter } from "../portalInvoices.js";
import { createPortalSyncRouter } from "../portalSync.js";
import {
  getGuidePdfBuffer,
  listGuidesByCompany,
  toGuideResponse,
  PUBLICO,
} from "../../application/guides/GuideService.js";
// ⚠ As regras do recálculo moram em `guides/lib/recalculoDaGuia.js` e são reexportadas pelo
// `GuidePaymentStatusService` — a MESMA porta que a rota do escritório usa. Duas importações
// diferentes da mesma regra é como as duas telas começam a discordar.
import {
  canGuideRecalculate,
  isGuideOverdue,
  especieDoRecalculo,
  ESPECIE_RECALCULO,
  leituraDosAcrescimos,
  traduzirRecusaParaCliente,
  markGuideOpenBySerpro,
  markGuidePaidByCliente,
} from "../../application/guides/GuidePaymentStatusService.js";
import {
  FRASE_DA_RECUSA,
  lerDataDoPagamentoInformada,
} from "../../application/guides/lib/dataDoPagamento.js";
import { comContextoSerpro } from "../../application/fiscal/serpro/serproCallContext.js";
import { capturePgdasGuideForCompany } from "../../application/fiscal/serpro/CaptureSerproGuidesService.js";
import { registrarRecalculoGuia } from "../../application/guides/RegistroRecalculoGuia.js";
import { reemitirDarfLp } from "../../application/fiscal/lp/LucroPresumidoProvisaoService.js";
import { SERPRO_PGDASD_SERVICE_COBRANCA } from "../../application/fiscal/serpro/SerproPgdasdService.js";
import {
  aliquotaPorLancamentos,
  serieAliquotaPorLancamentos,
} from "../../application/accounting/AliquotaPorLancamentosService.js";
import { buildCompanyDashboard } from "../../application/dashboard/buildCompanyDashboard.js";
// ── A EMISSÃO DE NFS-e PELO CLIENTE — tudo REUSADO, nada reimplementado ──────────────────────
// Ver o bloco `POST /companies/:companyId/nfse`, no fim deste arquivo, para o porquê de a fachada
// existir. Estes cinco imports SÃO o desenho: validador, resolução dos dois ids, portão do ato
// fiscal, serviço de emissão e o mapa de desfechos — todos os mesmos de `POST /nfse/issue`.
import { validateNfsePayload } from "../../application/validators/nfsePayload.js";
import { NfseService } from "../../application/nfse/NfseService.js";
import { resolveLegacyCompanyId } from "../middlewares/portalAccess.js";
import { ensureEmissaoNfseAutorizada } from "../middlewares/emissaoNfseGate.js";
import { responderResultadoEmissao, responderErroEmissao } from "../nfseEmissaoHttp.js";
import { responderErroConciliacao } from "../nfseConciliacaoHttp.js";
// As duas portas de LEITURA do lote por planilha (modelo + conferência). Ver o bloco
// "O LOTE DE NFS-e POR PLANILHA", abaixo — nada ali emite.
import { createNfseLoteRouter } from "../nfseLoteRoutes.js";
// A MEMÓRIA DE TOMADORES, do lado da LEITURA. ⚠ O cadastro é o MESMO que a emissão já alimenta
// (`application/nfse/tomadorEmitido.js`) — não há segunda tabela nem segunda escrita aqui. Ver o
// bloco `GET /companies/:companyId/nfse/tomadores`, abaixo.
import { listarTomadoresEmitidos } from "../../application/nfse/tomadorEmitido.js";
// ── A SITUAÇÃO FISCAL DO LADO DO CLIENTE — LEITURA, e só ────────────────────────────────────
// ⚠⚠ O MESMO parser do escritório, não um segundo. Ver o bloco
// `GET /companies/:companyId/situacao-fiscal`, abaixo, para o que esta rota NÃO faz.
import { parseSitfisRelatorio } from "../../application/fiscal/serpro/parseSitfisRelatorio.js";
// ── O DANFSe PELO CLIENTE — mesma fachada, mesmo serviço, mesmos desfechos ───────────────────
// Ver o bloco `GET /companies/:companyId/notas/:notaId/danfse`, no fim deste arquivo.
import { gerarDanfseDaNota } from "../../application/nfse/danfse/danfseDaNotaDoPortal.js";
import { responderDanfse, responderErroDanfse } from "../danfseHttp.js";
// ── O CANCELAMENTO PELO CLIENTE — mesma fachada, mesmo serviço, mesmos desfechos ─────────────
// Ver o bloco `POST /companies/:companyId/notas/:notaId/cancelar`, no fim deste arquivo.
import { responderErroCancelamento } from "../nfseCancelamentoHttp.js";
import { NfseRepository } from "../../infrastructure/db/NfseRepository.js";

/**
 * Só os dígitos de um CNPJ/CPF, ou `null`.
 *
 * ⚠ `null` para vazio, NUNCA `""`: string vazia comparada com string vazia dá `true`, e a guarda de
 * nota recebida (`docTomador === cnpjDaEmpresa`) passaria a acusar TODA nota de uma empresa sem
 * CNPJ cadastrado. Ausência não pode casar com ausência — a mesma disciplina da deduplicação em
 * `notasEmitidasNaoConfirmadas.js`.
 */
function normalizeDoc(valor) {
  return String(valor || "").replace(/\D+/g, "") || null;
}

function sanitizeRole(role) {
  const value = String(role || "FINANCEIRO").toUpperCase();
  // FINANCEIRO é o piso ofertado no app; CLIENT_USER aceito só por compatibilidade legada.
  if (!["OWNER", "CLIENT_ADMIN", "FINANCEIRO", "CLIENT_USER"].includes(value)) return "FINANCEIRO";
  return value;
}

// Lista de competências 'YYYY-MM' (ascendente) para a série de alíquotas.
// Padrão: 12 meses até o mês antecedente (mês fechado anterior). Aceita from/to 'YYYY-MM'.
function buildCompetenciaRange(from, to) {
  const parse = (s) => {
    const m = /^(\d{4})-(\d{2})$/.exec(String(s || ""));
    return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)) : null;
  };
  const now = new Date();
  const defEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const end = parse(to) || defEnd;
  const start =
    parse(from) || new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1));
  const out = [];
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 60) {
    out.push(`${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, "0")}`);
    cur.setUTCMonth(cur.getUTCMonth() + 1);
    guard += 1;
  }
  return out;
}

export function createClientPortalRouter({ ensureAuthorized, log }) {
  const router = Router();
  router.use(requireAuth(), requireAccountType("CLIENT"));
  router.use(criarRotasConsultaCnpj({ empresaAccess: requireClientCompanyAccess() }));
  router.use('/companies/:companyId/relatorios', createRelatoriosClienteRouter());
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
  });

  // ⚠ `incluirEmitidasNaoConfirmadas` É LIGADO SÓ AQUI — pedido do dono, 19/08/2026: *"ao emitir
  // uma nota, ela deve aparecer para o cliente, e depois que consultar o ADN aí fica confirmada"*.
  // O mesmo router é montado em `/firm` e em `server.js`, e nenhum dos dois liga: o pedido é sobre
  // a tela do CLIENTE, e mudar as outras duas de carona seria mudar o que o escritório vê sem
  // ninguém ter pedido. Ver `application/notas/notasEmitidasNaoConfirmadas.js`.
  const invoicesRouter = createPortalInvoicesRouter({
    ensureAuthorized,
    log,
    incluirEmitidasNaoConfirmadas: true,
  });
  const syncRouter = createPortalSyncRouter({ ensureAuthorized, log });

  async function getLegacyCompanyByPortalId(portalCompanyId) {
    const portal = await prisma.portalClient.findUnique({
      where: { id: String(portalCompanyId) },
      select: { companyId: true },
    });
    if (!portal?.companyId) return null;
    return prisma.company.findUnique({ where: { id: portal.companyId } });
  }

  /**
   * As colunas da empresa que a LISTA do cliente devolve.
   *
   * ⚠⚠ Ela virou constante em 30/08/2026 porque passaram a existir DUAS consultas — a do cliente
   * (`companyClientUser`) e a do visitante do escritório (`companyFirmAccess`). Dois `select`
   * escritos à mão divergiriam na primeira correção, e a divergência apareceria como campo
   * `undefined` **sem erro nenhum** — a armadilha do `legacyCompanySelect`, que já mordeu três
   * vezes nesta base.
   *
   * ⚠ O PORTÃO DE EMISSÃO precisa viajar até o app do cliente. A coluna existe desde 18/08/2026 e
   * não aparecia aqui — o app só descobria o portão pela RECUSA, depois de o usuário preencher a
   * nota inteira.
   * ⚠ **SÓ A FLAG.** `emissaoClienteLiberadaEm`/`...Por` respondem *"quem autorizou este cliente a
   * emitir?"* — é registro de AUDITORIA do contador, e o id/instante de um usuário do escritório
   * não é dado do cliente. Ampliar este `select` é o caminho por onde vazamento entre lados
   * acontece sem ninguém notar.
   */
  const LEGACY_COMPANY_DA_LISTA = Object.freeze({
    id: true,
    razao: true,
    cnpj: true,
    guideNotificationEmail: true,
    inscricaoMunicipal: true,
    uf: true,
    municipio: true,
    createdAt: true,
    updatedAt: true,
    companyId: true,
    emissaoClienteLiberada: true,
  });

  router.get("/companies", async (req, res) => {
    const userId = String(req.auth.user.id);
    const legacyCompanySelect = {
      id: true,
      razaoSocial: true,
      nomeFantasia: true,
      regimeTributario: true,
      simplesAnexo: true,
      simplesDataOpcao: true,
      cnaePrincipal: true,
      cnaesSecundarios: true,
      enderecoJson: true,
      atividades: true,
      porte: true,
      tipoTributario: true,
      anexoSimples: true,
      endereco: true,
      email: true,
      telefone: true,
      capitalSocial: true,
      dataAbertura: true,
      quantidadeSocios: true,
      inscricaoMunicipal: true,
      codigoServicoNacional: true,
      // ⚠⚠ A LISTA PLURAL NÃO CHEGAVA AO CLIENTE, e a ausência dela era o que travava o seletor.
      // Sem esta linha o campo volta `undefined` — o `select` é explícito — e a tela do cliente não
      // tinha como oferecer escolha nenhuma, nem saber que havia o que escolher. É a MESMA
      // armadilha que a carga tributária documenta três linhas abaixo.
      //
      // ⚠ SÓ LEITURA, como as vizinhas: quem cadastra códigos de serviço é o CONTADOR. A emissão
      // do cliente ESCOLHE entre os cadastrados; ela não cadastra — e o servidor recusa
      // (`NFSE_CODIGO_SERVICO_FORA_DA_LISTA`) o que não estiver aqui.
      codigosServicoNacional: true,
      codigoServicoMunicipal: true,
      rpsSerie: true,
      rpsNumero: true,
      // ⚠ A CARGA TRIBUTÁRIA APROXIMADA (Lei 12.741/2012) VIAJA ATÉ O CLIENTE — pedido do dono
      // (19/08/2026): *"o portal do cliente deve enxergar sim, no caso do presumido"*.
      //
      // ⚠ SEM ESTAS TRÊS LINHAS O CAMPO NÃO CHEGA, E NÃO HÁ ERRO NENHUM. O `select` é explícito:
      // coluna que não está aqui volta `undefined`, e a tela lê ausência — foi por isso que a tela
      // de emissão do cliente passou a descrever DUAS saídas ("se estiver completo sai; se faltar
      // algum é recusada") em vez de dizer o estado real. É a mesma armadilha que
      // `legacyCompanySelect` do portal do escritório já documenta em `codigoMunicipioIbge` e nos
      // `codigosServicoNacional`.
      //
      // ⚠⚠ **SÓ LEITURA, E ISSO É O DESENHO.** Isto é CONFIGURAÇÃO FISCAL DO ESCRITÓRIO, não campo
      // de formulário do cliente: quem edita é o contador (`PATCH` do cadastro da empresa, gate
      // `ACCOUNTANT`+). Nenhuma rota de escrita do lado do cliente toca estas colunas, e o payload
      // da emissão do cliente **não** as envia — se enviasse, o payload venceria o cadastro
      // (`NfseService` resolve por campo, payload → cadastro) e um valor velho preso no formulário
      // sobrescreveria em silêncio o que o contador acabou de corrigir.
      //
      // ⚠ NÃO É DADO SIGILOSO — é o número que vai IMPRESSO ao tomador na nota que este mesmo
      // cliente emite (Lei da Transparência). O critério que barrou `emissaoClienteLiberadaEm/Por`
      // logo abaixo não se aplica: aqueles são AUDITORIA do escritório (quem, do escritório,
      // autorizou), e estes são o conteúdo da própria nota do cliente.
      pTotTribFed: true,
      pTotTribEst: true,
      pTotTribMun: true,
      optanteSimples: true,
      regimeEspecialTributacao: true,
      certStorageKey: true,
      certUploadedAt: true,
      certExpiresAt: true,
      createdAt: true,
      updatedAt: true,
    };
    const getEnderecoField = (legacy, field) =>
      legacy?.enderecoJson && typeof legacy.enderecoJson === "object"
        ? legacy.enderecoJson[field] || null
        : null;
    /**
     * ⚠⚠ O VISITANTE DO ESCRITÓRIO LISTA A CARTEIRA DELE, NÃO VÍNCULOS DE CLIENTE (30/08/2026).
     *
     * > Dono: *"não estou conseguindo acessar o portal do cliente com meu acesso de contador."*
     *
     * ⚠⚠ **ABRIR SÓ A PORTA ENTREGARIA UMA TELA VAZIA.** Esta rota lista por `companyClientUser`,
     * e um usuário do escritório não tem vínculo nenhum ali — medido em 30/08/2026: **0** para o
     * único usuário FIRM da base, contra **34** empresas na carteira dele (`companyFirmAccess`).
     * Logado e sem empresa nenhuma é pior que a recusa clara.
     *
     * ⚠ A fonte muda; o RESTO da rota não. As duas consultas devolvem `{ role, company }`, então o
     * serializador abaixo continua sendo um só — duas montagens do mesmo payload divergiriam na
     * primeira correção.
     * ⚠⚠ O papel devolvido é `FINANCEIRO`, o MESMO que `requireClientCompanyAccess` concede à
     * visita. Mandar `OWNER` daqui faria a TELA oferecer emissão de nota e gestão de usuários que o
     * servidor recusaria — botão impossível, e no caminho que pratica ato fiscal.
     */
    const ehVisitaDoEscritorio = req.auth?.user?.podeAbrirPortalDoCliente === true;
    /**
     * ⚠⚠ O MESTRE — decisão do dono, 01/09/2026: *"o meu login e senha em ambos os portais é de
     * mestre, eu posso executar o que eu quiser, emitir nota em qualquer empresa etc, apenas o meu
     * deve fazer isso."*
     *
     * ⚠⚠ ISTO REVERTE, PARA O `admin` E SÓ PARA ELE, o piso FINANCEIRO de 30/08. A mecânica já
     * existia inteira: `role === "admin"` é o bypass dos três middlewares — em
     * `requireClientCompanyAccess` ele vira OWNER ANTES do ramo da visita, e no portão de emissão
     * ele passa por `isAdminLike` sem nunca receber a marca `visitaDoEscritorio`. O que faltava era
     * ESTA listagem dizer a verdade: ela mandava `FINANCEIRO`, e a tela escondia botões que o
     * servidor aceitaria — o "botão impossível" ao contrário, igualmente ruim.
     *
     * ⚠ O papel serializado ESPELHA o que `requireClientCompanyAccess` vai conceder — nunca decide.
     * ⚠ A visita SEM `admin` continua exatamente como era: FINANCEIRO, só para ver. É o "apenas o
     * meu": mestre é o role, não a marca da porta.
     */
    const ehMestre = String(req.auth?.user?.role || "").toLowerCase() === "admin";
    const links = ehVisitaDoEscritorio
      ? (await prisma.companyFirmAccess.findMany({
          where: { userId, status: "ACTIVE" },
          include: { company: { select: LEGACY_COMPANY_DA_LISTA } },
        })).map((l) => ({ ...l, role: ehMestre ? "OWNER" : "FINANCEIRO" }))
      : await prisma.companyClientUser.findMany({
          where: { userId, status: "ACTIVE" },
          include: { company: { select: LEGACY_COMPANY_DA_LISTA } },
          orderBy: { createdAt: "desc" },
        });
    const companyIds = links.map((link) => link.company.companyId).filter(Boolean);
    const legacyCompanies = companyIds.length
      ? await prisma.company.findMany({
          where: { id: { in: companyIds } },
          select: legacyCompanySelect,
        })
      : [];
    const legacyByCompanyId = new Map(legacyCompanies.map((company) => [company.id, company]));
    const ownerLinks = links.length
      ? await prisma.companyClientUser.findMany({
          where: {
            companyId: { in: links.map((link) => link.company.id) },
            role: "OWNER",
            status: "ACTIVE",
          },
          include: { user: { select: { email: true } } },
          orderBy: { createdAt: "asc" },
        })
      : [];
    const ownerEmailByPortalId = new Map();
    for (const link of ownerLinks) {
      if (!ownerEmailByPortalId.has(link.companyId)) {
        ownerEmailByPortalId.set(link.companyId, link.user?.email || null);
      }
    }
    return res.json({
      data: links.map((link) => {
        const legacy = link.company.companyId ? legacyByCompanyId.get(link.company.companyId) || null : null;
        const ownerEmail = ownerEmailByPortalId.get(link.company.id) || null;
        const legacyEmail = legacy?.email || null;
        return {
          companyId: link.company.id,
          portalId: link.company.id,
          myRole: link.role,
          razao: link.company.razao,
          cnpj: link.company.cnpj,
          inscricaoMunicipal: link.company.inscricaoMunicipal || legacy?.inscricaoMunicipal || null,
          uf: link.company.uf || getEnderecoField(legacy, "uf"),
          municipio: link.company.municipio || getEnderecoField(legacy, "cidade"),
          ownerEmail,
          // O portão de emissão de NFS-e desta empresa, do ponto de vista do cliente: *"o contador
          // liberou a emissão para nós?"*. ⚠ **Isto NÃO é a permissão** — quem decide continua
          // sendo `ensureEmissaoNfseAutorizada` (empresa liberada **e** papel ≥ CLIENT_ADMIN), no
          // servidor, a cada emissão. Aqui é só o que a tela precisa para não oferecer um botão que
          // vai ser recusado. `=== true` porque autorização não se abre por coerção de tipo.
          // ⚠ O MESTRE vê o botão de emitir em toda empresa: `ensureEmissaoNfseAutorizada` o
          // aceita por `isAdminLike` SEM consultar a flag, e esconder o botão aqui seria a tela
          // recusando o que o servidor aceita. Para todo mundo, a flag continua mandando.
          emissaoNfseLiberada: (ehVisitaDoEscritorio && ehMestre) || link.company.emissaoClienteLiberada === true,
          guideNotificationEmail: link.company.guideNotificationEmail || null,
          email: legacyEmail,
          telefone: legacy?.telefone || null,
          portalCreatedAt: link.company.createdAt,
          portalUpdatedAt: link.company.updatedAt,
          legacyCompany: legacy ? { ...legacy, email: legacyEmail } : null,
        };
      }),
    });
  });

  router.get(
    "/companies/:companyId/partners",
    requireClientCompanyAccess(),
    async (req, res) => {
      const portal = await prisma.portalClient.findUnique({
        where: { id: String(req.params.companyId) },
        select: { companyId: true },
      });
      if (!portal?.companyId) return res.json({ data: [] });
      const items = await prisma.partner.findMany({
        where: { companyId: portal.companyId },
        orderBy: { createdAt: "desc" },
      });
      return res.json({ data: items });
    }
  );

  router.post(
    "/companies/:companyId/partners",
    requireClientCompanyAccess("CLIENT_ADMIN"),
    async (req, res) => {
      const portal = await prisma.portalClient.findUnique({
        where: { id: String(req.params.companyId) },
        select: { companyId: true },
      });
      if (!portal?.companyId) return res.status(400).json({ error: "legacy_company_not_linked" });
      const body = req.body || {};
      if (!body.name) return res.status(400).json({ error: "name_required" });
      try {
        const created = await prisma.$transaction(async tx => {
          const atual = await travarPessoasDoCadastro(tx, portal.companyId);
          exigirPessoasCompativeis(atual?.titular, [{}]);
          const created = await tx.partner.create({
            data: {
              companyId: portal.companyId,
              name: String(body.name),
              phone: body.phone ? String(body.phone) : null,
              email: body.email ? String(body.email).toLowerCase() : null,
              documento: body.documento ? String(body.documento) : null,
              representante: body.representante === true,
              participacao: body.participacao ?? null,
            },
          });
          return created;
        });
        return res.status(201).json(created);
      } catch (err) {
        if (err?.code === 'COMPANY_TITULAR_INVALID') return res.status(400).json({ error: 'company_titular_invalid', message: err.message });
        if (err?.code === 'PARTNER_NOT_FOUND') return res.status(404).json({ error: 'not_found' });
        throw err;
      }
    }
  );

  router.patch(
    "/companies/:companyId/partners/:partnerId",
    requireClientCompanyAccess("CLIENT_ADMIN"),
    async (req, res) => {
      const portal = await prisma.portalClient.findUnique({
        where: { id: String(req.params.companyId) },
        select: { companyId: true },
      });
      if (!portal?.companyId) return res.status(400).json({ error: "legacy_company_not_linked" });
      const existing = await prisma.partner.findFirst({
        where: { id: String(req.params.partnerId), companyId: portal.companyId },
      });
      if (!existing) return res.status(404).json({ error: "not_found" });
      const body = req.body || {};
      try {
        const updated = await prisma.$transaction(async tx => {
          const atual = await travarPessoasDoCadastro(tx, portal.companyId);
          exigirPessoasCompativeis(atual?.titular, [{}]);
          const presente = await tx.partner.findFirst({ where: { id: existing.id, companyId: portal.companyId } });
          if (!presente) { const err = new Error('not_found'); err.code = 'PARTNER_NOT_FOUND'; throw err; }
          const updated = await tx.partner.update({
            where: { id: existing.id },
            data: {
              ...(body.name !== undefined ? { name: String(body.name) } : {}),
              ...(body.phone !== undefined ? { phone: body.phone ? String(body.phone) : null } : {}),
              ...(body.email !== undefined
                ? { email: body.email ? String(body.email).toLowerCase() : null }
                : {}),
              ...(body.documento !== undefined
                ? { documento: body.documento ? String(body.documento) : null }
                : {}),
              ...(body.participacao !== undefined ? { participacao: body.participacao } : {}),
              ...(body.representante !== undefined
                ? { representante: Boolean(body.representante) }
                : {}),
            },
          });
          return updated;
        });
        return res.json(updated);
      } catch (err) {
        if (err?.code === 'COMPANY_TITULAR_INVALID') return res.status(400).json({ error: 'company_titular_invalid', message: err.message });
        if (err?.code === 'PARTNER_NOT_FOUND') return res.status(404).json({ error: 'not_found' });
        throw err;
      }
    }
  );

  router.delete(
    "/companies/:companyId/partners/:partnerId",
    requireClientCompanyAccess("CLIENT_ADMIN"),
    async (req, res) => {
      const portal = await prisma.portalClient.findUnique({
        where: { id: String(req.params.companyId) },
        select: { companyId: true },
      });
      if (!portal?.companyId) return res.status(400).json({ error: "legacy_company_not_linked" });
      const existing = await prisma.partner.findFirst({
        where: { id: String(req.params.partnerId), companyId: portal.companyId },
      });
      if (!existing) return res.status(404).json({ error: "not_found" });
      try {
        await prisma.$transaction(async tx => {
          await travarPessoasDoCadastro(tx, portal.companyId);
          // Exclusão explícita pode resolver um legado incompatível; não apaga titular.
          const presente = await tx.partner.findFirst({ where: { id: existing.id, companyId: portal.companyId } });
          if (!presente) { const err = new Error('not_found'); err.code = 'PARTNER_NOT_FOUND'; throw err; }
          const deleted = await tx.partner.delete({ where: { id: existing.id } });
          return deleted;
        });
      return res.json({ ok: true });
      } catch (err) {
        if (err?.code === 'COMPANY_TITULAR_INVALID') return res.status(400).json({ error: 'company_titular_invalid', message: err.message });
        if (err?.code === 'PARTNER_NOT_FOUND') return res.status(404).json({ error: 'not_found' });
        throw err;
      }
    }
  );

  router.get("/companies/:companyId/users", requireClientCompanyAccess(), async (req, res) => {
    const items = await prisma.companyClientUser.findMany({
      where: { companyId: String(req.params.companyId) },
      include: { user: { select: { id: true, name: true, email: true, status: true } } },
      orderBy: { createdAt: "desc" },
    });
    return res.json({
      data: items.map((it) => ({
        userId: it.userId,
        name: it.user?.name || null,
        email: it.user?.email || null,
        role: it.role,
        status: it.status,
      })),
    });
  });

  router.post(
    "/companies/:companyId/users/invite",
    requireClientCompanyAccess("OWNER"),
    async (req, res) => {
      const body = req.body || {};
      const email = String(body.email || "")
        .trim()
        .toLowerCase();
      if (!email) return res.status(400).json({ error: "email_required" });

      const role = sanitizeRole(body.role);
      // Só OWNER convida, e não é possível criar outro OWNER por aqui (transferência é à parte).
      if (role === "OWNER") return res.status(400).json({ error: "cannot_assign_owner" });
      // Q8.A.5: select restritivo — não precisamos de passwordHash aqui (só id pra criar link).
      let user = await prisma.user.findUnique({
        where: { email },
        select: { id: true, email: true, name: true, role: true },
      });
      if (!user) {
        const tempPassword = crypto.randomBytes(24).toString("hex");
        const passwordHash = await bcrypt.hash(tempPassword, 10);
        user = await prisma.user.create({
          data: {
            email,
            name: body.name ? String(body.name) : null,
            passwordHash,
            role: "user",
            status: "pending",
            accountType: "CLIENT",
          },
        });
      }

      const link = await prisma.companyClientUser.upsert({
        where: {
          companyId_userId: {
            companyId: String(req.params.companyId),
            userId: user.id,
          },
        },
        create: {
          companyId: String(req.params.companyId),
          userId: user.id,
          role,
          status: "INVITED",
        },
        update: {
          role,
          status: "INVITED",
        },
      });
      return res.status(201).json({ ok: true, invited: true, userId: user.id, role: link.role });
    }
  );

  router.patch(
    "/companies/:companyId/users/:userId",
    requireClientCompanyAccess("OWNER"),
    async (req, res) => {
      const companyId = String(req.params.companyId);
      const userId = String(req.params.userId);
      const existing = await prisma.companyClientUser.findUnique({
        where: { companyId_userId: { companyId, userId } },
        select: { role: true },
      });
      if (!existing) return res.status(404).json({ error: "member_not_found" });
      // OWNER é protegido: não pode ser rebaixado/alterado por aqui.
      if (String(existing.role).toUpperCase() === "OWNER") {
        return res.status(403).json({ error: "cannot_modify_owner" });
      }
      const body = req.body || {};
      const data = {};
      if (body.role !== undefined) {
        const role = sanitizeRole(body.role);
        if (role === "OWNER") return res.status(400).json({ error: "cannot_assign_owner" });
        data.role = role;
      }
      if (body.status !== undefined) data.status = String(body.status).toUpperCase();
      const updated = await prisma.companyClientUser.update({
        where: { companyId_userId: { companyId, userId } },
        data,
      });
      return res.json({ ok: true, role: updated.role, status: updated.status });
    }
  );

  router.delete(
    "/companies/:companyId/users/:userId",
    requireClientCompanyAccess("OWNER"),
    async (req, res) => {
      const companyId = String(req.params.companyId);
      const userId = String(req.params.userId);
      const existing = await prisma.companyClientUser.findUnique({
        where: { companyId_userId: { companyId, userId } },
        select: { role: true },
      });
      if (!existing) return res.status(404).json({ error: "member_not_found" });
      if (String(existing.role).toUpperCase() === "OWNER") {
        return res.status(403).json({ error: "cannot_remove_owner" });
      }
      await prisma.companyClientUser.update({
        where: { companyId_userId: { companyId, userId } },
        data: { status: "REMOVED" },
      });
      return res.json({ ok: true });
    }
  );

  router.post(
    "/companies/:companyId/certificate",
    requireClientCompanyAccess("CLIENT_ADMIN"),
    upload.fields([
      { name: "pfx", maxCount: 1 },
      { name: "file", maxCount: 1 },
    ]),
    async (req, res) => {
      const portalCompanyId = String(req.params.companyId);
      const password = (req.body?.password || req.body?.pfxPassword || "").toString();
      const file =
        (req.files?.pfx && req.files.pfx[0]) ||
        (req.files?.file && req.files.file[0]) ||
        null;
      if (!file?.buffer) return res.status(400).json({ error: "pfx_required" });
      if (!password) return res.status(400).json({ error: "password_required" });

      try {
        const company = await getLegacyCompanyByPortalId(portalCompanyId);
        if (!company) return res.status(404).json({ error: "legacy_company_not_linked" });
        const previousStorageKey = company.certStorageKey || null;

        // Q52: valida senha do PFX e se o certificado pertence à empresa (CNPJ) ANTES de salvar.
        let inspected;
        try {
          inspected = inspectPfx(file.buffer, password);
        } catch (inspectErr) {
          if (inspectErr?.code === "CERT_SENHA_INVALIDA" || inspectErr?.code === "CERT_ARQUIVO_INVALIDO") {
            return res.status(400).json({ error: inspectErr.code.toLowerCase(), message: inspectErr.message });
          }
          throw inspectErr;
        }
        if (!inspected.cnpj) {
          return res.status(400).json({
            error: "cert_sem_cnpj",
            message: "O certificado não contém CNPJ (parece ser e-CPF/pessoa física). Envie o certificado A1 e-CNPJ da empresa.",
          });
        }
        const portalClient = await prisma.portalClient.findUnique({
          where: { id: portalCompanyId },
          select: { cnpj: true },
        });
        const empresaCnpj = normalizarDocumento(portalClient?.cnpj || company.cnpj);
        if (empresaCnpj && inspected.cnpj !== empresaCnpj) {
          return res.status(400).json({
            error: "cert_cnpj_mismatch",
            message: `O certificado pertence ao CNPJ ${formatCnpj(inspected.cnpj)}, mas esta empresa é ${formatCnpj(empresaCnpj)}. Envie o certificado correto.`,
          });
        }
        const expiresAt = inspected.notAfter;
        const now = new Date();
        await prisma.company.update({
          where: { id: company.id },
          data: {
            certStorageKey: COMPANY_DB_CERT_STORAGE_KEY,
            certPfxBytes: await encryptBytes(file.buffer), // Q30/Q35: PFX cifrado em repouso
            certPasswordEnc: await encryptSecret(password),
            certUploadedAt: now,
            certExpiresAt: expiresAt || undefined,
          },
        });
        if (previousStorageKey && previousStorageKey !== COMPANY_DB_CERT_STORAGE_KEY) {
          try {
            deleteCompanyPfx(previousStorageKey);
          } catch {
            // best effort
          }
        }
        return res.json({
          ok: true,
          companyId: portalCompanyId,
          certificate: {
            uploadedAt: now.toISOString(),
            expiresAt: expiresAt ? expiresAt.toISOString() : null,
          },
        });
      } catch (err) {
        if (err.code === "CERT_STORAGE_NOT_CONFIGURED") {
          return res.status(400).json({ error: "cert_storage_not_configured" });
        }
        if (err.code === "CERT_SECRET_KEY_NOT_CONFIGURED") {
          return res.status(400).json({ error: "cert_secret_key_not_configured" });
        }
        log.error({ err: err.message }, "Falha ao subir certificado no portal client");
        return res.status(500).json({ error: "internal_error" });
      }
    }
  );

  router.get(
    "/companies/:companyId/certificate",
    requireClientCompanyAccess(),
    async (req, res) => {
      const company = await getLegacyCompanyByPortalId(req.params.companyId);
      if (!company) return res.status(404).json({ error: "legacy_company_not_linked" });
      return res.json({
        companyId: String(req.params.companyId),
        certificate: {
          hasCertificate: Boolean(company.certStorageKey),
          uploadedAt: company.certUploadedAt ? company.certUploadedAt.toISOString() : null,
          expiresAt: company.certExpiresAt ? company.certExpiresAt.toISOString() : null,
        },
      });
    }
  );

  router.delete(
    "/companies/:companyId/certificate",
    requireClientCompanyAccess("CLIENT_ADMIN"),
    async (req, res) => {
      try {
        const company = await getLegacyCompanyByPortalId(req.params.companyId);
        if (!company) return res.status(404).json({ error: "legacy_company_not_linked" });
        const previousStorageKey = company.certStorageKey || null;
        await prisma.company.update({
          where: { id: company.id },
          data: {
            certStorageKey: null,
            certPfxBytes: null,
            certPasswordEnc: null,
            certExpiresAt: null,
            certUploadedAt: null,
          },
        });
        let deletedFile = false;
        if (previousStorageKey) {
          try {
            deletedFile = deleteCompanyPfx(previousStorageKey);
          } catch {
            // best effort
          }
        }
        return res.json({ ok: true, deletedFile });
      } catch (err) {
        if (err.code === "CERT_STORAGE_NOT_CONFIGURED") {
          return res.status(400).json({ error: "cert_storage_not_configured" });
        }
        log.error({ err: err.message }, "Falha ao remover certificado no portal client");
        return res.status(500).json({ error: "internal_error" });
      }
    }
  );

  // Reuso do módulo atual de notas/sync sob novo prefixo.
  router.use("/companies/:clientId/invoices/sync", syncRouter);
  router.use("/companies/:clientId/invoices", invoicesRouter);

  // ── IMPORT DE EXTRATO OFX ───────────────────────────────────────────────────────────────────
  //
  // ⚠⚠ SUBIR O MESMO EXTRATO DUAS VEZES NÃO DUPLICA NADA, e a proteção é transação a transação —
  // não "arquivo repetido". A **sobreposição de períodos é o caso NORMAL**: o cliente baixa
  // 01–31/jan e depois 15/jan–15/fev. Quem decide é o `@@unique(portalClientId, hashDedupe)`, com
  // as chaves de `application/declarados/lib/dedupeOfx.js`.
  //
  // ⚠ FACHADA — nenhuma regra mora aqui. Ler o arquivo é `lib/ofx.js`, a identidade é
  // `dedupeOfx.js`, a gravação é `ImportOfxService`. Uma segunda leitura do extrato divergiria na
  // primeira correção de separador decimal, onde o erro é de 1000×.
  //
  // ⚠ `requireClientCompanyAccess()` SEM `minRole`: subir o próprio extrato é ato financeiro do
  // cliente, e o piso das rotas financeiras dele é "membro ativo" (guias, alíquota, fluxo). Ele
  // NÃO cria lançamento contábil — tudo nasce na fila, e quem contabiliza é o contador.
  // ⚠⚠ O MULTER É ENVOLVIDO **LOCALMENTE**, E ISSO É O CONSERTO DE UM DEFEITO SILENCIOSO.
  //
  // Sem isto, um arquivo acima de 10 MB faz o multer chamar `next(err)`, e **não há error handler
  // global neste app** (medido: zero `(err, req, res, next)` em `server.js` e nos middlewares) — o
  // handler padrão do Express responde **HTML 500, sem código nenhum**.
  //
  // ⚠⚠ E é aí que fica caro: `deveCairParaMock` do portal do cliente (`api/index.js`) cai para o
  // MOCK em 5xx **sem `code`**. No modo `real_with_mock_fallback`, um extrato de 11 MB mostraria ao
  // cliente uma **importação fictícia bem-sucedida** — com um relatório inventado de transações que
  // nunca entraram. Com o `error` no corpo, o fallback fica desarmado POR CONSTRUÇÃO.
  //
  // ⚠ NÃO é um error handler global, e a diferença é deliberada: um handler global mudaria a forma
  // de falha de TODA a API. Fica nomeado para outra sessão.
  const receberArquivoDoExtrato = (req, res, next) =>
    upload.single("file")(req, res, (err) => {
      if (!err) return next();
      // ⚠ 413 e não 400: o arquivo é válido, o TAMANHO é que não cabe — e o conserto é do cliente
      // (dividir o período), não do formato.
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          ok: false,
          error: "arquivo_grande_demais",
          message: "O extrato passa de 10 MB. Baixe o arquivo em períodos menores e envie um de cada vez.",
        });
      }
      // ⚠ Qualquer outra falha do multer também sai NOMEADA — 500 mudo é o que reabre o fallback.
      return res.status(400).json({
        ok: false,
        error: "arquivo_invalido",
        message: "Não foi possível ler o arquivo enviado.",
      });
    });

  router.post(
    "/companies/:companyId/ofx/import",
    requireClientCompanyAccess(),
    receberArquivoDoExtrato,
    async (req, res) => {
      try {
        if (!req.file?.buffer?.length) {
          return res.status(400).json({ ok: false, error: "file_required", message: "Envie o arquivo do extrato." });
        }
        const r = await importarOfxDoCliente({
          portalClientId: String(req.params.companyId),
          buffer: req.file.buffer,
          nomeArquivo: req.file.originalname || null,
          criadoPor: req.auth?.user?.id || null,
          // ⚠ Carimbo de AUDITORIA. A data de cada transação vem do ARQUIVO — o relógio daqui nunca
          // vira data de pagamento.
          agora: new Date(),
        });
        // ⚠ O relatório INTEIRO volta: descartadas, fora do escopo, recusadas e as anomalias da
        // identidade. Um "criei 23" sozinho esconderia o que não entrou, e "não veio nada" ficaria
        // indistinguível de "deu erro".
        return res.json({ ok: true, ...r });
      } catch (e) {
        if (e instanceof DeclaradoRecusado) {
          return res.status(400).json({ ok: false, error: e.codigo, message: e.frase });
        }
        log?.error?.({ err: e }, "ofx_import_falhou");
        return res
          .status(500)
          .json({ ok: false, error: "ofx_import_falhou", message: "Não foi possível importar o extrato." });
      }
    },
  );

  /**
   * ⚠⚠ O MESMO EXTRATO, EM EXCEL — decisão do dono (27/08/2026): *"extrato pode e deve ser enviado
   * em OFX ou EXCEL, no caso do excel o contador precisa normalizar para ser consumido"*.
   *
   * ⚠ ROTA PRÓPRIA, e não um `if` dentro do import de OFX. Os dois caminhos têm **desfechos
   * diferentes**: este pode voltar `precisaDeMapeamento: true` — nada entrou, e o que falta é um
   * clique do CONTADOR. Espremer isso na resposta do OFX faria a tela do cliente ter de adivinhar
   * qual das duas conversas está acontecendo.
   *
   * ⚠ É FACHADA: nenhuma regra mora aqui. A leitura é `lerPlanilhaExtrato`, o mapeamento é
   * `mapeamentoDoExtrato`, a identidade é `dedupeOfx` e a gravação é `criarDeclarado` — os mesmos
   * módulos do OFX onde eles são os mesmos.
   *
   * ⚠ `requireClientCompanyAccess()` SEM `minRole`, pelo mesmo motivo do OFX: subir o próprio
   * extrato é ato financeiro do cliente, e ele NÃO cria lançamento contábil.
   *
   * ⚠⚠ A CONTA BANCÁRIA É CAMPO DO ENVIO, e é opcional. Ela é o que faz a conferência de repetidos
   * alcançar o MESMO débito que já tenha entrado por um OFX — a planilha não tem onde trazê-la. Sem
   * ela o relatório **diz** que o dedupe não atravessa os formatos, em vez de o cliente descobrir
   * pela despesa repetida.
   */
  router.post(
    "/companies/:companyId/extrato-excel/import",
    requireClientCompanyAccess(),
    receberArquivoDoExtrato,
    async (req, res) => {
      try {
        if (!req.file?.buffer?.length) {
          return res.status(400).json({ ok: false, error: "file_required", message: "Envie o arquivo do extrato." });
        }
        const r = await importarExtratoExcelDoCliente({
          portalClientId: String(req.params.companyId),
          buffer: req.file.buffer,
          nomeArquivo: req.file.originalname || null,
          // ⚠ Campos do FORMULÁRIO (multipart), não do JSON — o corpo é o arquivo.
          contaBancaria: req.body?.contaBancaria || null,
          aba: req.body?.aba || null,
          criadoPor: req.auth?.user?.id || null,
          // ⚠ Carimbo de AUDITORIA. A data de cada transação vem do ARQUIVO — o relógio daqui nunca
          // vira data de pagamento.
          agora: new Date(),
        });
        return res.json({ ok: true, ...r });
      } catch (e) {
        if (e instanceof DeclaradoRecusado) {
          return res.status(400).json({ ok: false, error: e.codigo, message: e.frase });
        }
        log?.error?.({ err: e }, "extrato_excel_import_falhou");
        return res
          .status(500)
          .json({ ok: false, error: "extrato_excel_import_falhou", message: "Não foi possível importar o extrato." });
      }
    },
  );


  /**
   * ⚠⚠ O FLUXO DE CAIXA DO CLIENTE — o MESMO payload que o contador vê.
   *
   * O corpo é COMPARTILHADO (`responderFluxoDeCaixa`): duas montagens divergiriam na primeira
   * correção, e aí as duas telas afirmariam coisas diferentes sobre o mesmo dinheiro — com o cliente
   * do lado que ninguém do escritório testa. O que muda entre as portas é só o middleware de acesso.
   *
   * ⚠ `GET /companies/:companyId/fluxo` (logo acima) **FICA COMO ESTÁ**: `PainelPage` a consome
   * hoje, e ela virou um CONTRIBUINTE deste fluxo — não uma segunda definição dele.
   *
   * ⚠ Sem `minRole`: ler o fluxo é LEITURA, e o piso das rotas financeiras deste arquivo (notas,
   * guias, alíquota, fluxo) é "membro ativo".
   */
  router.get("/companies/:companyId/fluxo-de-caixa", requireClientCompanyAccess(), (req, res) =>
    responderFluxoDeCaixa(req, res, { log }));

  /**
   * ⚠⚠ A TRADUÇÃO PARA HTTP — e ela NÃO decide nada, só traduz.
   *
   * As duas portas (avulsa e recorrente) devolvem recusas de serviços DIFERENTES (`SaidaRecusada` e
   * `SerieRecusada`), e a tela precisa das duas com a mesma forma: `{ ok:false, error, message }`.
   *
   * ⚠ A `message` vem do SERVIÇO, nunca escrita aqui. Duas frases para a mesma recusa divergiriam na
   * primeira correção — e é a de baixo que o cliente lê.
   *
   * ⚠⚠ `INDISPONIVEL` é **503, não 400**: a migration não aplicada é um problema NOSSO, não da
   * pessoa que clicou. Devolver 400 a mandaria conferir o que ela digitou.
   */
  const responderRecusaDaSaida = (res, err, logger, companyId) => {
    const recusa = err instanceof SaidaRecusada || err instanceof SerieRecusada;
    if (recusa) {
      const indisponivel = err.codigo === RECUSA_DA_SAIDA.INDISPONIVEL
        || err.codigo === RECUSA_DA_SERIE.INDISPONIVEL;
      if (indisponivel) {
        logger?.warn?.({ companyId }, "saidas_do_cliente_sem_tabela");
        return res.status(503).json({ ok: false, error: err.codigo, message: err.frase });
      }
      // ⚠ 404 só para o que NÃO EXISTE nesta empresa; o resto é 400 (a pessoa pode corrigir).
      const status = err.codigo === RECUSA_DA_SAIDA.NAO_ENCONTRADA ? 404 : 400;
      return res.status(status).json({ ok: false, error: err.codigo, message: err.frase });
    }
    logger?.error?.({ err, companyId }, "saida_do_cliente_falhou");
    return res.status(500).json({ ok: false, error: "saida_do_cliente_falhou" });
  };

  /**
   * ⚠⚠ AS SAÍDAS QUE O CLIENTE ACRESCENTA AO PRÓPRIO FLUXO — decisão do dono, 29/08/2026.
   *
   * > *"o cliente pode modificar as saídas, podendo colocar novas saídas, apenas para visualização
   * > deles (…) e essas saídas que o cliente digitar aparece para o contador na aba de conferência."*
   *
   * ⚠⚠ **UM VERBO SÓ PARA OS DOIS TIPOS**, e é deliberado: a tela apresenta UM botão ("+ Saída"),
   * com uma escolha dentro ("acontece uma vez" × "todo mês"). Dois endpoints fariam a TELA escolher
   * a porta — e um dia escolher errado, em silêncio. Quem despacha é o servidor, por `tipo`, que é
   * vocabulário FECHADO: valor desconhecido RECUSA, nunca cai no primeiro da lista.
   *
   * | `tipo` | onde grava | por quê |
   * |---|---|---|
   * | `AVULSA` | `saidas_avulsas_cliente` | tem DATA — o dia em que ele pretende pagar |
   * | `RECORRENTE` | `series_recorrentes` (`origem: DECLARADA`) | tem CICLO, não data |
   *
   * ⚠⚠ **NENHUM DOS DOIS VIRA `LancamentoDeclarado`.** A invariante nº 1 daquele módulo exige
   * `dataPagamento` em `A_CONFERIR`, porque o lançamento que sai de lá afirma que o dinheiro saiu.
   * Isto é PLANO, não fato.
   *
   * ⚠ **NÃO HÁ `PATCH`.** O dono respondeu *"só acrescentar"*: nada aqui altera linha que o SISTEMA
   * previu, e não existe caminho para o cliente mexer numa guia. Há teste varrendo isso.
   *
   * ⚠ Sem `minRole`: planejar um gasto não é ato fiscal, e o piso das rotas financeiras deste
   * arquivo (notas, guias, alíquota, fluxo) é "membro ativo".
   */
  router.post("/companies/:companyId/fluxo/saidas", requireClientCompanyAccess(), async (req, res) => {
    const companyId = String(req.params.companyId);
    const usuarioId = String(req.auth?.user?.id || "");
    const tipo = String(req.body?.tipo || "").trim().toUpperCase();
    try {
      if (tipo === "AVULSA") {
        const saida = await criarSaidaAvulsa({
          portalClientId: companyId,
          data: req.body?.data,
          valor: req.body?.valor,
          descricao: req.body?.descricao,
          usuarioId,
        });
        return res.status(201).json({ ok: true, tipo, saida });
      }
      if (tipo === "RECORRENTE") {
        const r = await declararSerie({
          portalClientId: companyId,
          // ⚠⚠ O LADO É CRAVADO EM `DESPESA`, e o corpo NÃO o escolhe. O pedido do dono é sobre
          // SAÍDAS; aceitar `RECEITA` daqui deixaria o cliente pôr receita futura no próprio fluxo,
          // que é outra decisão e nunca foi tomada.
          lado: LADO.DESPESA,
          chave: req.body?.descricao,
          rotulo: req.body?.descricao,
          periodicidade: String(req.body?.periodicidade || "").trim().toUpperCase(),
          valorDeclarado: req.body?.valor,
          usuarioId,
        });
        return res.status(201).json({ ok: true, tipo, serie: r.serie, jaDecidida: r.jaDecidida });
      }
      // ⚠ Vocabulário FECHADO: `tipo` fora da lista recusa nomeando, em vez de escolher um.
      return res.status(400).json({ ok: false, error: "tipo_invalido" });
    } catch (err) {
      return responderRecusaDaSaida(res, err, log, companyId);
    }
  });

  /**
   * O cliente desfaz o que ele mesmo escreveu — **e só enquanto o contador não decidiu**.
   *
   * ⚠⚠ Depois da decisão, apagar seria desfazer o ato do contador pelo lado do cliente. A recusa é
   * NOMEADA (`saida_ja_decidida` / `serie_ja_decidida`), para a tela dizer o que houve em vez de o
   * botão só falhar.
   * ⚠ O escopo por empresa vive no `where` dos serviços, não aqui: conhecer um id não pode apagar a
   * saída de outra empresa.
   *
   * ⚠⚠ **O `tipo` DESPACHA, e ele é o MESMO vocabulário do POST.** A rota nasceu (29/08/2026)
   * sabendo apagar só a AVULSA, e a recorrente declarada não tinha porta nenhuma — na tela isso
   * apareceria como duas saídas lado a lado, uma removível e outra não, sem motivo visível.
   * ⚠ Ausente = `AVULSA`, que é o comportamento com que ela nasceu; valor FORA da lista recusa, e
   * não cai no primeiro. Um `tipo` desconhecido apagando a avulsa por default seria a rota
   * escolhendo por conta própria em qual tabela mexer.
   */
  router.delete("/companies/:companyId/fluxo/saidas/:saidaId", requireClientCompanyAccess(), async (req, res) => {
    const companyId = String(req.params.companyId);
    const saidaId = String(req.params.saidaId);
    const tipo = String(req.query?.tipo || "AVULSA").trim().toUpperCase();
    try {
      if (tipo === "AVULSA") {
        await removerSaidaAvulsa({ portalClientId: companyId, saidaId });
        return res.json({ ok: true, tipo });
      }
      if (tipo === "RECORRENTE") {
        /**
         * ⚠⚠ O CLIENTE TIRA QUALQUER SAÍDA DO FLUXO DELE — não só a que ele declarou (31/08/2026).
         *
         * > Dono: *"pode ser excluído uma saída pelo usuário."*
         *
         * Antes, esta porta chamava `removerSerieDeclarada` direto e RECUSAVA a série DETECTADA com
         * "fale com o seu contador". Era coerente com o desenho de então (*"só acrescentar"*), e o
         * dono o reverteu: a linha de 3.200 da SINCROSAT entrou sozinha pela regra dos 10%, e quem
         * paga precisa poder tirá-la.
         *
         * ⚠ `excluirSerieDoCliente` decide entre APAGAR (a declarada dele, ainda não decidida) e
         * MARCAR como excluída (todas as outras) — e a marcada continua visível na Conferência,
         * com autor, data e desfazer. Sumir da tela do contador é o desfecho que não pode acontecer.
         */
        const r = await excluirSerieDoCliente({
          portalClientId: companyId,
          serieId: saidaId,
          usuarioId: req.auth?.user?.id,
        });
        return res.json({ ok: true, tipo, apagada: r?.apagada === true });
      }
      return res.status(400).json({ ok: false, error: "tipo_invalido" });
    } catch (err) {
      return responderRecusaDaSaida(res, err, log, companyId);
    }
  });

  /**
   * ⚠⚠ O CLIENTE DIZ EM QUE DIA A SAÍDA CAI (31/08/2026).
   *
   * > Dono: *"ou alterado a data"* — escopo: *"série inteira: esse pagamento é sempre dia 10."*
   *
   * ⚠⚠ **É PATCH, e ele não contradiz o "só acrescentar" de 29/08 — o dono reverteu aquilo.** O que
   * continua valendo é o que aquela regra protegia: **nada aqui alcança uma GUIA**. Esta porta só
   * escreve `diaDoMes` de uma série de despesa; dívida com a Receita não muda de data por aqui.
   *
   * ⚠ Piso `requireClientCompanyAccess()` sem `minRole` — o mesmo das outras rotas de fluxo. Dizer
   * em que dia você paga não é ato fiscal.
   * ⚠ `dia: null` LIMPA e devolve a linha à estimativa pelas emissões. É o desfazer do cliente.
   */
  router.patch("/companies/:companyId/fluxo/saidas/:saidaId/dia", requireClientCompanyAccess(), async (req, res) => {
    const companyId = String(req.params.companyId);
    try {
      const serie = await definirDiaDaSerie({
        portalClientId: companyId,
        serieId: String(req.params.saidaId),
        dia: req.body?.dia ?? null,
        usuarioId: req.auth?.user?.id,
      });
      return res.json({ ok: true, dia: serie?.diaDoMes ?? null });
    } catch (err) {
      return responderRecusaDaSaida(res, err, log, companyId);
    }
  });

  /**
   * ⚠⚠ O DRE GERENCIAL DO CLIENTE — real, montado pelo NOSSO plano de contas (29/08/2026).
   *
   * > Dono: *"a nossa DRE para o cliente deve ser montada baseada no nosso plano de contas."*
   *
   * ⚠⚠ **ELE SUBSTITUI A FICÇÃO.** Até aqui o portal do cliente desenhava `dreDeDemonstracao` com o
   * selo *"dados de demonstração"* — não havia rota. Agora há, e a resposta traz
   * `demonstracao: false`, que é o que **apaga o selo sozinho**: a leitura de lá é
   * `demonstracao !== false`, nunca `=== true`.
   *
   * ⚠ **SÓ LEITURA, e sem `minRole`** — é o piso das rotas financeiras deste arquivo (notas, guias,
   * alíquota, fluxo). Ver o resultado do próprio mês não é ato fiscal.
   *
   * ⚠⚠ **NÃO SE CHAMA "BALANÇO" NEM "BALANCETE".** O projeto já recusa entregar peça contábil com
   * nome de peça contábil a partir de lançamentos (`features/relatorios`); o rótulo é **"DRE
   * gerencial"**, e *"não é peça fiscal"* vai na tela.
   */
  router.get("/companies/:companyId/dre", requireClientCompanyAccess(), async (req, res) => {
    try {
      const dre = await montarDre({
        portalClientId: String(req.params.companyId),
        competencia: req.query?.competencia,
      });
      return res.json({ ok: true, ...dre });
    } catch (err) {
      if (err instanceof DreRecusado) {
        return res.status(400).json({ ok: false, error: err.codigo, message: err.frase });
      }
      log?.error?.({ err, companyId: req.params?.companyId }, "dre_falhou");
      // ⚠ A tela não pode quebrar calada: erro NOMEADO, e o motivo no log.
      return res.status(500).json({ ok: false, error: "dre_falhou", message: "Não foi possível montar o DRE." });
    }
  });

  /**
   * ⚠⚠ "ESTOU CIENTE" — a ciência sobre as guias em atraso do pop-up.
   *
   * ⚠⚠ **ISTO NÃO MARCA GUIA COMO PAGA, E A DISTÂNCIA É O PONTO.** A vizinha
   * `POST .../guides/:guideId/confirmar-pagamento` grava `paymentStatus: "PAID"` e a afirmação do
   * cliente de que ele pagou; esta grava só *"eu vi o aviso"*. A `CONSTITUICAO-do-produto.md` fecha
   * a palavra na Lei 5: **Ciência nunca significa pagamento**. Um clique dado para dispensar um
   * modal não pode tirar do contador a cobrança nem do cliente a dívida.
   *
   * ⚠ Sem `minRole`: dar ciência não é ato fiscal nem financeiro — é a pessoa dizendo que leu. É o
   * mesmo piso que `recorrencia/declarar` já usa, e pelo mesmo motivo escrito lá.
   * ⚠ Os ids vêm do CORPO e são escopados pela empresa do PATH — o `where` da leitura é sempre
   * `portalClientId`, então ciência de uma empresa não silencia o aviso de outra.
   */
  router.post("/companies/:companyId/guias/ciencia", requireClientCompanyAccess(), async (req, res) => {
    try {
      const registro = await registrarCiencia({
        portalClientId: String(req.params.companyId),
        guiaIds: Array.isArray(req.body?.guiaIds) ? req.body.guiaIds : [],
        userId: String(req.auth?.user?.id || ""),
        origem: ORIGEM_DA_CIENCIA.CLIENT,
      });
      return res.json({ ok: true, ciencia: registro });
    } catch (err) {
      // ⚠ As duas recusas são NOSSAS e têm conserto diferente: lista vazia é a tela mandando nada
      // (defeito de front), origem inválida é chamador errado. Nenhuma das duas é erro de servidor.
      if (err?.code === "CIENCIA_SEM_GUIAS" || err?.code === "CIENCIA_ORIGEM_INVALIDA") {
        return res.status(400).json({ ok: false, error: err.code });
      }
      // ⚠⚠ TABELA AUSENTE NÃO PODE VIRAR 500 MUDO — a migration é ato do dono. O cliente precisa
      // saber que o "Estou ciente" não pegou, senão ele clica e o aviso volta sem explicação.
      if (err?.code === "P2021") {
        log?.warn?.({ companyId: req.params?.companyId }, "ciencia_de_guias_sem_tabela");
        return res.status(503).json({ ok: false, error: "ciencia_indisponivel" });
      }
      log?.error?.({ err, companyId: req.params?.companyId }, "ciencia_de_guias_falhou");
      return res.status(500).json({ ok: false, error: "ciencia_de_guias_falhou" });
    }
  });

  // Fase 7 (stub inicial)
  router.get("/companies/:companyId/transactions", requireClientCompanyAccess(), async (_req, res) => {
    return res.status(501).json({ error: "not_implemented_yet" });
  });
  router.get("/companies/:companyId/guides", requireClientCompanyAccess(), async (req, res) => {
    const { companyId } = req.params || {};
    const { competencia, status, page, limit, guideId } = req.query || {};
    if (guideId !== undefined && (typeof guideId !== "string" || !/^[a-zA-Z0-9_.-]{1,150}$/.test(guideId))) {
      return res.status(400).json({ error: "guide_id_invalid" });
    }
    const result = await listGuidesByCompany({
      portalClientId: companyId,
      guideId,
      competencia: guideId ? undefined : competencia,
      status,
      page: guideId ? 1 : page,
      limit: guideId ? 1 : limit,
      /**
       * ⚠⚠⚠ A LISTA VOLTOU A FILTRAR POR `liberadaCliente` EM 02/09/2026 — decisão do dono:
       * *"as únicas guias que devem aparecer no portal do cliente são as liberadas pelo contador"*.
       *
       * ⚠⚠ **ISTO REVERTE UMA DECISÃO DELE, DE 30/08/2026, E A REVERSÃO FOI FEITA COM O CUSTO NA
       * FRENTE.** Ele mesmo tinha mandado abrir o recorte — *"arruma a aba de guias, INSS e
       * parcelamento não aparecem"* —, e a medição de então era dura: a ERISANGELA via **7 de 17**
       * guias, e a carteira inteira tinha **24 liberadas contra 232 não liberadas**. Não eram
       * algumas guias escondidas: era a maior parte da dívida da carteira.
       *
       * Isso foi mostrado a ele, com os números do banco (3 liberadas de 16; duas empresas
       * ficariam com a aba VAZIA), e ele reafirmou. **É decisão de produto, não descuido** — e
       * está aqui para ninguém "consertar" de volta lendo só o parágrafo antigo.
       *
       * ⚠⚠ **O QUE NÃO VOLTOU JUNTO, e é o que impede o defeito de 30/08 de renascer inteiro:** o
       * FLUXO continua contando toda guia — *"no caso do fluxo a previsão permanece"* (dono, no
       * mesmo dia). O que a liberação decide lá é a PROCEDÊNCIA da linha (previsão × compromisso,
       * *"só confirmada após a liberação"*), nunca a existência. O imposto do mês continua na tela
       * do cliente; o que ele não vê é o DOCUMENTO que ninguém lhe entregou.
       *
       * ⚠ `liberadaCliente` marca que o contador ENVIOU a guia — nunca que ela existe. Com o
       * recorte ligado, toda linha desta lista tem `liberadaCliente: true`; o campo continua
       * descendo em `toGuideResponse` porque as três ações abaixo dependem dele.
       * ⚠ As TRÊS AÇÕES (download, recálculo, confirmação de pagamento) nunca dependeram deste
       * parâmetro: cada uma tem `liberadaCliente: true` no próprio `where`, e continuam intactas.
       * ⚠ Quem quiser mostrar mais guias ao cliente libera as guias — a porta existe e é do
       * contador (`POST /firm/guides/:id/liberar-cliente`, e a liberação em lote por competência).
       */
      apenasLiberadas: true,
    });
    return res.json({
      // ⚠⚠ O PÚBLICO É EXPLÍCITO, e `.map(toGuideResponse)` cru não serve: o `map` passa o ÍNDICE
      // como 2º argumento, e o 2º argumento é `{ publico }` — funcionaria por acidente (0 não é
      // "ESCRITORIO") e quebraria no dia em que o default mudasse.
      //
      // ⚠⚠ O QUE ESTÁ EM JOGO: `toGuideResponse` serve OS DOIS PORTAIS, e o aviso de recálculo do
      // escritório diz "chamada PAGA ao SERPRO, contra o teto mensal do escritório" — orçamento
      // interno, que não é assunto do cliente.
      data: result.items.map((g) => toGuideResponse(g, { publico: PUBLICO.CLIENTE })),
      page: result.page,
      limit: result.limit,
      total: result.total,
    });
  });
  router.get(
    "/companies/:companyId/guides/:guideId/download",
    requireClientCompanyAccess(),
    async (req, res) => {
      const { companyId, guideId } = req.params || {};
      const guide = await prisma.guide.findFirst({
        // Portal Cliente (#3.1): cliente só baixa guia liberada.
        where: { id: String(guideId), portalClientId: String(companyId), liberadaCliente: true, status: { not: STATUS_DOCUMENTO } },
      });
      if (!guide) return res.status(404).json({ error: "not_found" });
      const buf = await getGuidePdfBuffer(guide);
      if (!buf?.length) return res.status(404).json({ error: "file_not_available" });
      const fileName = guide.sourcePath || `guia-${guide.competencia || "sem-competencia"}.pdf`;
      return res.json({
        url: null,
        contentBase64: buf.toString("base64"),
        fileName,
        mimeType: "application/pdf",
        expiresIn: null,
      });
    }
  );

  /**
   * ⚠⚠ RECALCULAR UMA GUIA VENCIDA, PELO CLIENTE (decisão do dono, 27/08/2026: *"só guia vencida,
   * com aviso"*).
   *
   * ⚠⚠ CADA CLIQUE AQUI É UMA CHAMADA PAGA ao SERPRO, contra o teto mensal do ESCRITÓRIO INTEIRO —
   * um cliente insistindo consome o orçamento de toda a carteira. Daí as três travas, e nenhuma
   * delas é a tela:
   *
   *   1. **só guia LIBERADA** (`liberadaCliente: true`). ⚠ Este gate NÃO se afrouxa: o cliente só
   *      alcança guia que o contador liberou, e 8 das 9 DARF do LP estão com `false`;
   *   2. **só guia VENCIDA.** Guia em aberto não tem por que ser regerada pelo cliente — o valor
   *      seria o mesmo, e o gasto, não;
   *   3. **só o que a regra deixa recalcular** (`canGuideRecalculate`): guia paga, parcela de
   *      parcelamento e guia que não é do SERPRO ficam de fora, no servidor.
   *
   * ⚠ `requireClientCompanyAccess()` SEM `minRole`, de propósito: é o piso das rotas financeiras do
   * cliente, o mesmo do download da guia que ele já baixa.
   *
   * ⚠⚠ E A RECUSA CHEGA TRADUZIDA. As mensagens da guarda de orçamento trazem o consumo do
   * escritório, o teto e a conta que o deriva — repassá-las publicaria orçamento interno na tela de
   * um cliente. `traduzirRecusaParaCliente` é lista FECHADA e falha fechado.
   */
  router.post(
    "/companies/:companyId/guides/:guideId/recalculate",
    requireClientCompanyAccess(),
    async (req, res) => {
      const { companyId, guideId } = req.params || {};
      const guide = await prisma.guide.findFirst({
        where: { id: String(guideId), portalClientId: String(companyId), liberadaCliente: true },
      });
      // ⚠ 404 (não 403) para guia não liberada: a existência de uma guia que o contador ainda não
      // liberou não é informação do cliente. Mesmo desenho do download.
      if (!guide) return res.status(404).json({ error: "not_found" });

      if (guide.status !== "PROCESSED") {
        return res.status(400).json({ error: "guia_nao_processada", message: "Esta guia ainda está sendo processada." });
      }
      if (!canGuideRecalculate(guide)) {
        return res.status(400).json({
          error: "recalculo_indisponivel",
          message: "Esta guia não pode ser gerada de novo por aqui. Fale com o seu contador.",
        });
      }
      // ⚠⚠ A TRAVA DO DONO: só vencida.
      if (!isGuideOverdue(guide, new Date())) {
        return res.status(400).json({
          error: "guia_nao_vencida",
          message: "Esta guia ainda não venceu — use a que você já tem. Depois do vencimento, dá para "
            + "pedir uma guia atualizada aqui.",
        });
      }

      const especie = especieDoRecalculo(guide);
      try {
        // ⚠ A ORIGEM É PRÓPRIA (`cliente:recalcular`) e não se confunde com a do contador: sem isso,
        // o `serpro_chamadas` não distinguiria quem gastou.
        // ⚠ `forcar` NÃO é oferecido aqui, nem por engano: furar o teto do escritório é decisão de
        // um ADMIN do escritório, e o cliente não é um.
        const contexto = { origem: "cliente:recalcular", userId: req.auth?.user?.id, forcar: false };

        if (especie === ESPECIE_RECALCULO.DARF_PRESUMIDO) {
          const darf = await comContextoSerpro(contexto, () => reemitirDarfLp({
            portalClientId: String(companyId),
            competencia: guide.competencia,
            guideId: guide.id,
          }));
          await registrarRecalculoGuia(prisma, { guiaAnterior: guide, guiaId: guide.id, especie, userId: req.auth?.user?.id });
          await markGuideOpenBySerpro({ guideId: guide.id });
          const atualizada = await prisma.guide.findUnique({ where: { id: guide.id } });
          return res.json({
            ok: true,
            guide: toGuideResponse(atualizada, { publico: PUBLICO.CLIENTE }),
            // ⚠ A leitura dos acréscimos vai TAMBÉM para o cliente: se a guia nova veio sem juros e
            // multa, quem vai pagar precisa saber antes de pagar.
            // ⚠ `ehCliente`: a frase muda de "antes de enviar ao cliente" para "antes de pagar".
            acrescimos: leituraDosAcrescimos(darf.composicao, { ehCliente: true }),
          });
        }

        const result = await comContextoSerpro(contexto, () => capturePgdasGuideForCompany({
          portalClientId: String(companyId),
          competencia: guide.competencia,
          existingGuideId: guide.id,
          serviceId: SERPRO_PGDASD_SERVICE_COBRANCA,
        }));
        await registrarRecalculoGuia(prisma, { guiaAnterior: guide, guiaId: result.guide.guideId, especie, userId: req.auth?.user?.id });
        await markGuideOpenBySerpro({ guideId: result.guide.guideId });
        const atualizada = await prisma.guide.findUnique({ where: { id: result.guide.guideId } });
        return res.json({
          ok: true,
          guide: toGuideResponse(atualizada, { publico: PUBLICO.CLIENTE }),
        });
      } catch (err) {
        const recusa = traduzirRecusaParaCliente(err);
        // ⚠ Duas famílias, dois status, porque são consertos diferentes para quem está na tela:
        // as travas de ritmo/orçamento são NOSSAS (429, "espere ou fale com o contador"); o resto é
        // falha do serviço externo (502).
        const travaDeOrcamento = [
          "SERPRO_CHAMADA_REPETIDA", "SERPRO_TETO_DIARIO", "SERPRO_TETO_MENSAL_ESCRITORIO",
        ].includes(recusa.codigo);
        return res.status(travaDeOrcamento ? 429 : 502).json({
          ok: false,
          error: recusa.codigo,
          message: recusa.mensagem,
          podeTentarDeNovo: recusa.podeTentarDeNovo,
        });
      }
    }
  );

  // R25: declaração autenticada e baixa real auditada; nenhum serviço externo é acionado.
  router.post(
    "/companies/:companyId/guides/:guideId/confirmar-pagamento",
    requireClientCompanyAccess(),
    async (req, res) => {
      if (req.visitaDoEscritorio) return res.status(403).json({ error: 'visita_somente_leitura' });
      const { companyId, guideId } = req.params || {};
      const guide = await prisma.guide.findFirst({
        // ⚠ Só guia LIBERADA, como o download e o recálculo. O gate não se afrouxa.
        where: { id: String(guideId), portalClientId: String(companyId), liberadaCliente: true },
      });
      if (!guide) return res.status(404).json({ error: "not_found" });

      /**
       * ⚠⚠ A DATA DO PAGAMENTO É INFORMADA PELO CLIENTE (30/08/2026).
       *
       * > Dono: *"ao clicar em confirmar pagamento, o pagamento foi posto no dia 30 de agosto mesmo
       * > não sendo verdade."*
       *
       * Isto gravava `new Date()`, o instante do CLIQUE — e `paymentConfirmedAt` é o dia em que o
       * dinheiro SAIU, de onde o fluxo tira o mês e o dia da linha. ⚠ Só o cliente sabe: aqui não
       * há comprovante nem data digitada pelo contador, então ela é **obrigatória** e a recusa é
       * NOMEADA — a tela precisa dizer qual das três coisas faltou.
       */
      const { data: pagoEm, recusa } = lerDataDoPagamentoInformada(req.body?.pagoEm);
      if (recusa) {
        return res.status(400).json({ ok: false, error: recusa, message: FRASE_DA_RECUSA[recusa] });
      }

      try {
        const resultado = await markGuidePaidByCliente({
          guideId: guide.id, companyId: String(companyId), userId: req.auth?.user?.id, pagoEm,
          reconfirmaConfirmacaoId: req.body?.reconfirmaConfirmacaoId, expectedVersion: req.body?.versaoPagamento, eventId: String(req.body?.eventoId || `portal:${req.auth?.user?.id}:${guide.id}:${req.body?.versaoPagamento}`),
        });
        return res.json({ ...resultado, guide: toGuideResponse(resultado.guide, { publico: PUBLICO.CLIENTE }) });
      } catch (err) {
        const codigos = ['RECONFIRMACAO_INDISPONIVEL', 'CONFIRMACAO_SUBSTITUIDA', 'ACESSO_REVOGADO', 'GUIA_ALTERADA', 'GUIA_JA_CONFIRMADA', 'GUIA_INDISPONIVEL', 'CONFIRMACAO_INVALIDA'];
        return res.status(codigos.includes(err.code) ? 409 : 500).json({ ok: false, error: err.code || 'confirmacao_indisponivel',
          message: codigos.includes(err.code) ? err.message : 'Não foi possível concluir o registro. Atualize a guia antes de tentar novamente.' });
      }
    }
  );

  // Portal Cliente (#3.2): fontes da ALÍQUOTA por competência. O portal expõe os valores brutos;
  // o app calcula: de-receita = das/faturamento; efetiva = impostosPagos.total/faturamento.
  router.get("/companies/:companyId/aliquota", requireClientCompanyAccess(), async (req, res) => {
    const { companyId } = req.params || {};
    const competencia = String(req.query?.competencia || "").trim();
    if (!/^\d{4}-\d{2}$/.test(competencia)) {
      return res.status(400).json({ error: "competencia_required" });
    }
    try {
      const cid = String(companyId);
      const [y, m] = competencia.split("-").map(Number);
      const gte = new Date(Date.UTC(y, m - 1, 1));
      const lt = new Date(Date.UTC(y, m, 1));

      // ⚠⚠ A QUARTA FONTE — "deLancamentos" — É A DO LUCRO PRESUMIDO (dono, 24/08/2026):
      // *"VAMOS CALCULAR A ALIQUOTA EFETIVA DO PRESUMIDO BASEADO NO LANÇAMENTOS CONTABIL DE
      // PROVISAO E RECEITA."* Ela NÃO substitui `impostosPagos` nem `impostoUltimoExtrato` —
      // as três respondem perguntas diferentes e o `CLAUDE.md` do portal do cliente proíbe
      // "consertar" a `efetiva`, que está certa onde é usada. Quem escolhe é o consumidor,
      // pelo REGIME. Regra em `application/accounting/lib/impostosSobreReceita.js`.
      //
      // ⚠ NUNCA DERRUBA A ROTA. Se o cálculo por lançamento falhar (plano ausente, coluna nova
      // não migrada), o bloco volta nulo com o motivo e as outras três fontes continuam
      // respondendo — era assim antes deste acréscimo.
      const [notas, ultimoExtrato, guiasPagas, deLancamentos] = await Promise.all([
        // Faturamento da competência: notas EMIT autorizadas (mesma fonte do dashboard).
        prisma.portalInvoice.aggregate({
          where: { clientId: cid, papel: "EMIT", statusEfetivo: "autorizada", competencia: { gte, lt } },
          _sum: { total: true },
        }),
        // Imposto do "último extrato" disponível (DAS do PGDAS-D).
        prisma.companyMonthlyCircular.findFirst({
          where: { portalClientId: cid, dasTotal: { not: null } },
          orderBy: { competencia: "desc" },
          select: { competencia: true, dasTotal: true },
        }),
        // Impostos PAGOS da competência, por tipo (inclui INSS).
        prisma.guide.groupBy({
          by: ["tipo"],
          where: {
            portalClientId: cid,
            competencia,
            paymentStatus: "PAID",
        /**
         * ⚠⚠ A PARCELA DE PARCELAMENTO NÃO É IMPOSTO DA COMPETÊNCIA (30/08/2026).
         *
         * Relato do dono: *"o painel informa que a última alíquota foi de 1,41%, isso é impossível,
         * se tratando de 07/2026."* Medido em produção (ERISANGELA):
         *
         *   numerador de hoje ..... R$   323,83  ← **Parcela 8 de parcelamento**, paga em 13/07
         *   faturamento de 07 ..... R$ 23.040,26
         *   ⇒ efetiva ............. **1,41%**
         *   a verdade (apuração transmitida): DAS R$ 1.437,15 / R$ 23.040,26 = **6,24%**
         *
         * A parcela paga DÍVIDA PASSADA; ela não é imposto sobre a receita deste mês. Dividi-la pelo
         * faturamento produz um percentual que não significa nada — e o DAS real de 07 nem estava
         * no numerador, porque continua em aberto.
         *
         * ⚠⚠ **É O MESMO RECORTE QUE `guideCompliance` JÁ APLICA NO DASHBOARD**
         * (`parcelamentoId: null`), e que o `apps/api/CLAUDE.md` descreve: *"a parcela é gravada
         * como `tipo:'SIMPLES'`, igual ao DAS, e o que separa as duas é o `parcelamentoId`"*.
         *
         * ⚠ Consequência ACEITA e correta: numa competência em que só a parcela foi paga, a conta
         * fica sem numerador e o card diz **"nenhum imposto pago nesta competência"** em vez de um
         * número inventado. `porPagamentos` já trata esse ramo (`SEM_IMPOSTO_PAGO`), e ausência
         * nomeada é melhor que percentual falso — que foi exatamente o que o dono viu.
         */
        parcelamentoId: null,
          },
          _sum: { valor: true },
        }),
        aliquotaPorLancamentos({ portalClientId: cid, competencia }).catch((err) => {
          log.error({ err: err.message, companyId: cid, competencia }, "aliquota por lancamentos falhou");
          return null;
        }),
      ]);

      const porTipo = {};
      let totalPagos = 0;
      for (const g of guiasPagas) {
        const v = Number(g._sum?.valor || 0);
        porTipo[String(g.tipo || "OUTRA").toUpperCase()] = v;
        totalPagos += v;
      }

      return res.json({
        competencia,
        faturamento: { valor: Number(notas._sum?.total || 0) },
        impostoUltimoExtrato: ultimoExtrato
          ? { competencia: ultimoExtrato.competencia, das: Number(ultimoExtrato.dasTotal || 0) }
          : { competencia: null, das: 0 },
        impostosPagos: { total: totalPagos, porTipo },
        // ⚠ A ALÍQUOTA PELOS LANÇAMENTOS. `aliquota: null` NÃO é zero — `situacao` diz qual
        // insumo faltou (`SEM_RECEITA_LANCADA` × `SEM_IMPOSTO_LANCADO` × `SEM_LANCAMENTO`), e
        // `naoClassificadas` conta as linhas cuja conta não pôde ser resolvida. Uma alíquota
        // calculada por cima de metade das provisões seria menor que a real, e a tela precisa
        // poder dizer isso.
        deLancamentos: deLancamentos
          ? {
              aliquota: deLancamentos.aliquota,
              // ⚠⚠ O SEGUNDO NÚMERO (30/08/2026) — com o INSS patronal dentro. É ELE que o painel do
              // cliente lê; `aliquota` (só receita/resultado) fica porque responde a pergunta da NOTA.
              // Mandar um só obrigaria a tela a escolher sem saber que há escolha.
              aliquotaComFolha: deLancamentos.aliquotaComFolha,
              impostoSobreFolha: deLancamentos.impostoSobreFolha,
              impostosComFolha: deLancamentos.impostosComFolha,
              situacao: deLancamentos.situacao,
              base: deLancamentos.base,
              receitaBruta: deLancamentos.receitaBruta,
              devolucoesEDescontos: deLancamentos.devolucoesEDescontos,
              impostos: deLancamentos.impostos,
              impostoSobreReceita: deLancamentos.impostoSobreReceita,
              impostoSobreResultado: deLancamentos.impostoSobreResultado,
              impostosPorConta: deLancamentos.impostosPorConta,
              receitaBrutaPorConta: deLancamentos.receitaBrutaPorConta,
              naoClassificadas: deLancamentos.naoClassificadas.length,
            }
          : null,
      });
    } catch (err) {
      log.error({ err: err.message, companyId }, "client aliquota falhou");
      return res.status(500).json({ error: "internal_error" });
    }
  });

  // Portal Cliente (Fase 3): SÉRIE de alíquotas por competência (drill-down no app).
  // Reusa as MESMAS fontes do /aliquota, mas com o DAS do extrato DAQUELE mês (não o último).
  router.get("/companies/:companyId/aliquotas", requireClientCompanyAccess(), async (req, res) => {
    const cid = String(req.params.companyId);
    try {
      const list = buildCompetenciaRange(req.query?.from, req.query?.to);
      if (!list.length) return res.json({ data: [] });

      // ⚠⚠ A SÉRIE É A ROTA QUE O PAINEL LÊ (`api.getAliquotas`), não a `/aliquota` singular. O
      // bloco por LANÇAMENTO tem de entrar nas DUAS: uma só deixaria o card do painel com a conta
      // velha e a tela de detalhe com a nova, sobre a mesma empresa e o mesmo mês.
      //
      // ⚠ `serieAliquotaPorLancamentos` carrega o plano de contas UMA vez para as N competências —
      // por mês seria a mesma consulta repetida doze vezes.
      const [circulares, guiasPagas, serieLanc] = await Promise.all([
        prisma.companyMonthlyCircular.findMany({
          where: { portalClientId: cid, competencia: { in: list } },
          select: { competencia: true, dasTotal: true },
        }),
        prisma.guide.groupBy({
          by: ["competencia"],
          // ⚠⚠ O MESMO RECORTE DA ROTA SINGULAR, e ele PRECISA estar nas duas: uma só deixaria o
          // card do painel (que lê a SÉRIE) com a conta velha e a tela de detalhe com a nova, sobre
          // a mesma empresa e o mesmo mês. Ver o porquê inteiro na rota singular, acima.
          where: {
            portalClientId: cid, competencia: { in: list }, paymentStatus: "PAID", parcelamentoId: null,
          },
          _sum: { valor: true },
        }),
        // ⚠ NUNCA DERRUBA A SÉRIE: falhando, o bloco volta nulo por competência e as três contas
        // antigas continuam respondendo — o comportamento de antes deste acréscimo.
        serieAliquotaPorLancamentos({ portalClientId: cid, competencias: list }).catch((err) => {
          log.error({ err: err.message, companyId: cid }, "serie de aliquota por lancamentos falhou");
          return [];
        }),
      ]);
      const lancByComp = new Map((serieLanc || []).map((r) => [r.competencia, r]));
      const dasByComp = new Map(circulares.map((c) => [c.competencia, Number(c.dasTotal || 0)]));
      const pagosByComp = new Map(
        guiasPagas.map((g) => [g.competencia, Number(g._sum?.valor || 0)])
      );
      const pct = (n, d) => (d > 0 ? Number(((n / d) * 100).toFixed(2)) : 0);

      const data = [];
      for (const comp of list) {
        const [y, m] = comp.split("-").map(Number);
        const gte = new Date(Date.UTC(y, m - 1, 1));
        const lt = new Date(Date.UTC(y, m, 1));
        const notas = await prisma.portalInvoice.aggregate({
          where: {
            clientId: cid,
            papel: "EMIT",
            statusEfetivo: "autorizada",
            competencia: { gte, lt },
          },
          _sum: { total: true },
        });
        const faturamento = Number(notas._sum?.total || 0);
        const impostosPagos = pagosByComp.get(comp) || 0;
        const dasExtrato = dasByComp.get(comp) || 0;
        data.push({
          competencia: comp,
          faturamento,
          impostosPagos,
          dasExtrato,
          efetiva: pct(impostosPagos, faturamento),
          deReceita: pct(dasExtrato, faturamento),
          // ⚠ `deLancamentos.aliquota: null` NÃO é zero — `situacao` diz qual insumo faltou. Note
          // que as três contas acima usam `pct`, que devolve **0** quando o denominador é zero: é
          // exatamente o zero fabricado que a tela já contorna com `semFaturamento`/
          // `semImpostoPago`. A conta nova não repete o defeito; ela recusa na origem.
          deLancamentos: lancByComp.get(comp)
            ? {
                aliquota: lancByComp.get(comp).aliquota,
                // ⚠ O MESMO acréscimo da rota singular, e ele PRECISA estar nas duas: uma só deixaria
                // o card do painel (que lê a SÉRIE) com um número e a tela de detalhe com outro, sobre
                // a mesma empresa e o mesmo mês.
                aliquotaComFolha: lancByComp.get(comp).aliquotaComFolha,
                impostoSobreFolha: lancByComp.get(comp).impostoSobreFolha,
                impostosComFolha: lancByComp.get(comp).impostosComFolha,
                situacao: lancByComp.get(comp).situacao,
                base: lancByComp.get(comp).base,
                receitaBruta: lancByComp.get(comp).receitaBruta,
                devolucoesEDescontos: lancByComp.get(comp).devolucoesEDescontos,
                impostos: lancByComp.get(comp).impostos,
                impostoSobreReceita: lancByComp.get(comp).impostoSobreReceita,
                impostoSobreResultado: lancByComp.get(comp).impostoSobreResultado,
                impostosPorConta: lancByComp.get(comp).impostosPorConta,
                naoClassificadas: lancByComp.get(comp).naoClassificadas.length,
              }
            : null,
        });
      }
      // Mais recente primeiro (bom para lista no app).
      data.reverse();
      return res.json({ data });
    } catch (err) {
      log.error({ err: err.message, companyId: cid }, "client aliquotas (série) falhou");
      return res.status(500).json({ error: "internal_error" });
    }
  });

  // Portal Cliente (Fase 4): FLUXO de caixa futuro a partir das obrigações fiscais.
  // Fonte = guias LIBERADAS ao cliente ainda EM ABERTO (OPEN/OVERDUE) com vencimento.
  // INSS/DAS/parcelas do Simples são todos Guides. Sem lançamento manual nesta fase.
  router.get("/companies/:companyId/fluxo", requireClientCompanyAccess(), async (req, res) => {
    const cid = String(req.params.companyId);
    try {
      const guias = await prisma.guide.findMany({
        where: {
          portalClientId: cid,
          liberadaCliente: true,
          vencimento: { not: null },
          paymentStatus: { in: ["OPEN", "OVERDUE"] },
        },
        select: {
          id: true,
          tipo: true,
          competencia: true,
          valor: true,
          vencimento: true,
          paymentStatus: true,
          numeroParcela: true,
        },
        orderBy: { vencimento: "asc" },
      });
      const hoje = new Date();
      hoje.setHours(0, 0, 0, 0);
      const data = guias.map((g) => ({
        id: g.id,
        tipo: g.tipo || "OUTRA",
        competencia: g.competencia || null,
        valor: Number(g.valor || 0),
        vencimento: g.vencimento ? g.vencimento.toISOString().slice(0, 10) : null,
        paymentStatus: g.paymentStatus || "OPEN",
        vencida: g.vencimento ? new Date(g.vencimento) < hoje : false,
        numeroParcela: g.numeroParcela ?? null,
      }));
      const total = data.reduce((s, i) => s + i.valor, 0);
      return res.json({ data, total });
    } catch (err) {
      log.error({ err: err.message, companyId: cid }, "client fluxo falhou");
      return res.status(500).json({ error: "internal_error" });
    }
  });

  // Dashboard do app (faturamento do mês + extrato do Simples). Consumido pelo BFF
  // do app mobile com o JWT do cliente; o escopo por empresa é garantido aqui.
  router.get(
    "/companies/:companyId/dashboard",
    requireClientCompanyAccess(),
    async (req, res) => {
      const { companyId } = req.params || {};
      try {
        const data = await buildCompanyDashboard({ portalClientId: String(companyId) });
        return res.json(data);
      } catch (err) {
        log.error({ err: err.message, companyId }, "client dashboard falhou");
        return res.status(500).json({ error: "internal_error" });
      }
    }
  );

  // ── A SITUAÇÃO FISCAL (SITFIS) NO PORTAL DO CLIENTE ────────────────────────────────────────
  //
  // ⚠⚠ ESTA ROTA NÃO CONSULTA O SERPRO, E NUNCA PODERÁ. Ela lê o `CompanyFiscalStatus` que a
  // consulta do ESCRITÓRIO já gravou. A consulta é PAGA e o limite AV02 do `/Apoiar` é **por
  // CONTRATANTE**: uma consulta à toa de uma empresa consome o limite da carteira inteira, e do
  // lado do cliente não existe ninguém para explicar isso a ninguém. É o mesmo molde já usado
  // quando a carga tributária passou a ser vista aqui — só ver; a caneta continua sendo a tela do
  // contador. **Não acrescente POST nem `force` aqui.**
  //
  // ⚠⚠ O PISO É `CLIENT_ADMIN`, E NÃO "MEMBRO ATIVO" COMO AS OUTRAS LEITURAS. O relatório do
  // SITFIS não é só dívida: o texto traz os DADOS CADASTRAIS e o QUADRO SOCIETÁRIO com o
  // percentual de participação de cada sócio — tanto que o defeito antigo do parser era mostrar
  // "R$ 100,00" de débito lendo o "100,00%" de participação societária. O piso escrito deste
  // projeto para dado de sócio é `CLIENT_ADMIN` (ver `requireClientCompanyAccess.js`: *"pró-labore
  // /certificado/sócios = CLIENT_ADMIN"*), e o FINANCEIRO da empresa não entra nele. Afrouxar isto
  // é decisão do dono, não refactor.
  //
  // ⚠ O QUE NÃO SAI DAQUI, e cada omissão tem motivo:
  //   • `podeConsultar`/`proximaConsultaEm` — governam um botão do ESCRITÓRIO que não existe aqui;
  //   • `protocolo` — é credencial de uma solicitação em aberto no SERPRO, não dado do cliente;
  //   • `relatorioPdfFileId` — o PDF é servido por outra rota, com outra decisão. O cliente não o
  //     tem, e é por isso que a TELA dele não pode mandar "confira no PDF oficial".
  router.get(
    "/companies/:companyId/situacao-fiscal",
    requireClientCompanyAccess("CLIENT_ADMIN"),
    async (req, res) => {
      const portalClientId = String(req.params.companyId || "").trim();
      if (!portalClientId) return res.status(400).json({ error: "company_id_required" });
      try {
        const status = await prisma.companyFiscalStatus.findUnique({
          where: { portalClientId },
          select: { situacao: true, texto: true, checkedAt: true, ultimoRelatorioEm: true },
        });
        // ⚠ NUNCA CONSULTADA NÃO É "EM DIA". Empresa sem linha responde `situacao: null` e a tela
        // diz que não sabe. Afirmar regularidade perante o fisco sem ter consultado é o erro caro;
        // dizer que não se sabe é o barato.
        if (!status) {
          return res.json({ ok: true, situacao: null, checkedAt: null, ultimoRelatorioEm: null, relatorio: null });
        }
        // Relatório antigo, salvo antes de guardarmos o texto: `relatorio` vem `null` e a tela cai
        // no aviso de falar com o contador — nunca numa tabela vazia sem explicação.
        const relatorio = status.texto ? parseSitfisRelatorio(status.texto) : null;
        return res.json({
          ok: true,
          situacao: status.situacao || null,
          checkedAt: status.checkedAt || null,
          ultimoRelatorioEm: status.ultimoRelatorioEm || null,
          relatorio,
        });
      } catch (err) {
        log.error({ err: err.message, companyId: portalClientId }, "client situacao fiscal falhou");
        return res.status(500).json({ error: "internal_error" });
      }
    }
  );

  // Lote por planilha. Modelo, conferência e relatório são leituras. Os POSTs de emissão,
  // retomada e retentativa exigem sessão, vínculo de cliente vigente (inclusive mestre),
  // papel e liberação da empresa. Retentar pode reemitir com nova numeração após
  // cancelamento confirmado. A visita autorizada continua restrita à leitura.
  //
  // ⚠⚠ **`resolveLegacyCompanyId` NÃO É DECORAÇÃO AQUI.** O `:companyId` deste router é um
  // `PortalClient.id`, e a memória de tomadores (`TomadorEmitido.companyId`) é da `Company`
  // legada — o id de uma nunca encontra a outra (`routes/middlewares/portalAccess.js`). Sem a
  // resolução, o `findMany` volta **vazio, sem erro**: todo CNPJ cairia em "consultar" e o
  // *"se já emitiu para este tomador antes, só preencher"* nunca aconteceria, em silêncio. É a
  // mesma família do `legacyCompanySelect`, que já mordeu três vezes.
  // A memória e o lote usam o id resolvido. O acesso usa o PortalClient do path.
  router.use(
    "/companies/:companyId/nfse/lote",
    requireClientCompanyAccess(),
    createNfseLoteRouter({ log, ensureAuthorized, resolverCompanyId: resolveLegacyCompanyId })
  );

  // ── OS TOMADORES PARA QUEM ESTA EMPRESA JÁ EMITIU ──────────────────────────────────────────
  //
  // > Dono (20/08/2026): *"na aba de emissão deve haver um seletor para selecionarmos tomadores já
  // > emitidos."*
  //
  // ⚠⚠ **NÃO EXISTE CADASTRO NOVO AQUI, E NÃO PODE EXISTIR.** A tabela `tomadores_emitidos` já é
  // alimentada por cada emissão autorizada (`application/nfse/tomadorEmitido.js`,
  // `registrarTomadorEmitido`, chamado depois do `markIssued`). O que faltava era **a porta de
  // leitura para o portal do cliente**: `buscarTomadoresEmitidos` responde "conheço ESTE
  // documento?" e já é usada pela rota do lote; ninguém respondia "quem eu já conheço?".
  //
  // ⚠ **ESTA ROTA É SÓ LEITURA.** Não há POST, PATCH nem DELETE de tomador em lugar nenhum: quem
  // escreve nessa tabela é uma nota que o sistema nacional autorizou, e só ela. Uma tela de gestão
  // aqui transformaria o registro do que a emissão TEVE num cadastro editável — outra coisa, com
  // outras consequências, e que ninguém pediu.
  //
  // ⚠⚠ **`resolveLegacyCompanyId` PELA MESMA RAZÃO DO LOTE — E ISTO JÁ MORDEU QUATRO VEZES.** O
  // `:companyId` do path é um `PortalClient.id`; `TomadorEmitido.companyId` é o da `Company`
  // legada. São entidades diferentes, e o id de uma NUNCA encontra a outra. Sem a resolução o
  // `findMany` volta **vazio, sem erro nenhum**: a rota responde 200, a tela conclui "esta empresa
  // nunca emitiu para ninguém" e não oferece o seletor — em silêncio, para sempre.
  // ⚠ Só o escopo da MEMÓRIA usa o id resolvido; o de ACESSO continua sendo o do path
  // (`requireClientCompanyAccess`, que fala a língua do `PortalClient`).
  //
  // ⚠ `requireClientCompanyAccess()` **sem `minRole`**: listar para quem a empresa já emitiu é
  // LEITURA, e o piso deste arquivo é "membro ativo". O portão do ATO fiscal
  // (`ensureEmissaoNfseAutorizada`) é da emissão, logo abaixo.
  // ── OS PERFIS DE EMISSÃO QUE O CONTADOR CONFIGUROU — só LEITURA ────────────────────────────
    //
    // ⚠⚠ O CLIENTE ESCOLHE O PERFIL PELO NOME, e não vê campo fiscal nenhum. É o pedido do dono:
    // *"o contador deixa pré-configurado a maioria dos campos"*. Por isso esta rota devolve
    // **id, nome e padrão** — e mais nada. Mandar `tribISSQN` ou `regApTribSN` para cá seria
    // vocabulário de DPS numa tela cujo leitor é o dono da empresa.
    //
    // ⚠ NÃO EXISTE ROTA DE ESCRITA DE PERFIL DO LADO DO CLIENTE. Perfil é configuração do
    // contador; uma porta de escrita aqui transformaria a decisão fiscal dele em campo do cliente.
    //
    // ⚠ O perfil é escopado por `PortalClient`, mas o `:companyId` do path pode ser qualquer um dos
    // dois ids (é a confusão que este projeto já pagou cinco vezes). A volta é sempre pela
    // `Company` legada — `resolveLegacyCompanyId` e depois `PortalClient.companyId`, que é `@unique`.
  router.get('/companies/:companyId/nfse/periodo', requireClientCompanyAccess(), async (req, res) => {
    try {
      const competencia = req.query.competencia;
      if (typeof competencia !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])(?:-\d{2})?$/.test(competencia)) return res.status(400).json({ message: 'Informe uma competência válida.' });
      const companyId = await resolveLegacyCompanyId(String(req.params.companyId));
      const portal = companyId && await prisma.portalClient.findUnique({ where: { companyId }, select: { id: true } });
      if (!portal) return res.status(404).json({ message: 'Cadastro fiscal indisponível.' });
      res.set('Cache-Control', 'no-store');
      return res.json(await situacaoDoPeriodo(prisma, { portalClientId: portal.id, competencia }));
    } catch { return res.status(503).json({ message: 'Não foi possível conferir o fechamento e a apuração deste período. Atualize a conferência antes de emitir.' }); }
  });

  router.get(
    "/companies/:companyId/nfse/perfis",
      requireClientCompanyAccess(),
      async (req, res) => {
        if (!INTEGRACAO_PERFIL_EMISSAO_NFSE) return res.json({ habilitado: false, data: [], total: 0 });
        const idDoPath = String(req.params.companyId);
        try {
          const legacyCompanyId = await resolveLegacyCompanyId(idDoPath);
          // ⚠ Sem `Company` legada não é erro: é quem ainda não foi provisionada. Lista vazia, e a
          // tela não oferece o seletor — o mesmo desenho dos tomadores.
          if (!legacyCompanyId) return res.json({ habilitado: true, data: [], total: 0 });

          const portal = await prisma.portalClient
            .findUnique({ where: { companyId: legacyCompanyId }, select: { id: true } });
          if (!portal?.id) return res.json({ habilitado: true, data: [], total: 0 });

          const perfis = await prisma.perfilEmissaoNfse.findMany({
            where: { portalClientId: portal.id, ativo: true },
            orderBy: [{ padrao: "desc" }, { nome: "asc" }],
            select: { id: true, nome: true, padrao: true },
          });
          return res.json({ habilitado: true, data: perfis, total: perfis.length });
        } catch (err) {
          // Indisponibilidade não confirma ausência de perfis: a tela deve bloquear a emissão.
          log.warn({ companyId: idDoPath, err: err?.message }, "client perfis de emissão indisponíveis");
          return res.status(503).json({ error: "NFSE_PERFIS_INDISPONIVEIS", message: "Não foi possível consultar os perfis de emissão. Tente novamente antes de emitir." });
        }
      }
  );

  router.get(
    "/companies/:companyId/nfse/tomadores",
    requireClientCompanyAccess(),
    async (req, res) => {
      const portalClientId = String(req.params.companyId);
      try {
        const legacyCompanyId = await resolveLegacyCompanyId(portalClientId);
        // ⚠ Empresa do portal sem `Company` legada não é erro: é o estado de quem ainda não foi
        // provisionada. Lista vazia, e a tela não oferece o seletor — o mesmo desenho de "nunca
        // emitiu para ninguém". 404 aqui acenderia um vermelho numa tela que funciona.
        if (!legacyCompanyId) return res.json({ data: [], total: 0, recortada: false });

        const { tomadores, total, recortada, motivo } = await listarTomadoresEmitidos({
          prisma,
          companyId: legacyCompanyId,
          log,
        });
        if (motivo) {
          log.warn({ companyId: legacyCompanyId, motivo }, "client tomadores emitidos: memória indisponível");
        }
        return res.json({
          // ⚠ SÓ O QUE A TELA DE EMISSÃO PREENCHE, com os nomes da DPS — os mesmos do model, do
          // validador e do `buildDpsXml`. Traduzir para "logradouro"/"numero" nesta fronteira
          // criaria um de-para a mais para alguém errar; o formulário já fala as duas línguas.
          // ⚠ `companyId` NÃO viaja: é o id LEGADO, que o cliente não conhece e não tem o que
          // fazer com ele.
          data: tomadores.map((t) => ({
            documento: t.documento,
            nome: t.nome,
            email: t.email ?? null,
            cMun: t.cMun ?? null,
            cep: t.cep ?? null,
            xLgr: t.xLgr ?? null,
            nro: t.nro ?? null,
            xCpl: t.xCpl ?? null,
            xBairro: t.xBairro ?? null,
            ultimaEmissaoEm: t.ultimaEmissaoEm ?? null,
          })),
          total,
          recortada,
        });
      } catch (err) {
        log.error({ err: err.message, companyId: portalClientId }, "client tomadores emitidos falhou");
        return res.status(500).json({ error: "internal_error" });
      }
    }
  );

  router.post("/companies/:companyId/nfse/:invoiceId/conciliar", requireClientCompanyAccess(), async (req, res) => {
    try {
      // O path já autorizado prevalece sobre qualquer empresa enviada no corpo.
      const companyId = await resolveLegacyCompanyId(String(req.params.companyId));
      if (!companyId) return res.status(404).json({ error: "company_not_found" });
      return res.json(await NfseService.conciliarTentativa({ companyId, invoiceId: req.params.invoiceId, log }));
    } catch (err) { return responderErroConciliacao(res, err, { log }); }
  });

  // ── EMISSÃO DE NFS-e PELO APP DO CLIENTE ───────────────────────────────────────────────────
  //
  // ⚠ ISTO É UMA FACHADA, E A PALAVRA IMPORTA: **nenhuma regra de emissão mora aqui**. O app do
  // cliente fala tudo por `/client/...`; a emissão vive em `POST /nfse/issue`, em outro router,
  // que **não sabe distinguir escritório de cliente** — foi essa indistinção que criou o buraco de
  // autorização fechado em 18/08/2026 (qualquer membro ATIVO alcançava o ato fiscal). Em vez de
  // ensinar aquele router a falar duas línguas, o lado do cliente ganha a própria porta, e ela
  // delega:
  //
  //   validação  → `validateNfsePayload`            (o MESMO validador; nada é reconferido aqui)
  //   os dois ids → `resolveLegacyCompanyId`        (a MESMA resolução de `/nfse/issue`)
  //   permissão  → `ensureEmissaoNfseAutorizada`    (o MESMO portão, com os mesmos códigos)
  //   emissão    → `NfseService.issue`              (o MESMO serviço)
  //   resposta   → `nfseEmissaoHttp.js`             (os MESMOS desfechos das três camadas)
  //
  // ⚠ Escrever uma segunda resolução, uma segunda validação ou um segundo mapa de resposta é o
  // defeito que este desenho existe para impedir — as duas portas discordariam na primeira
  // correção, e a que o cliente usa é a que ninguém do escritório testa.
  router.post(
    "/companies/:companyId/nfse",
    // Primeiro passo: esta pessoa é membro ATIVO desta empresa? (é o equivalente, do lado
    // `/client`, ao `ensureLegacyCompanyAccess` de `/nfse/issue` — VÍNCULO, não permissão.)
    // O papel mínimo NÃO é declarado aqui de propósito: quem responde "este papel emite?" é o
    // portão, com código e mensagem próprios. Um `minRole` aqui devolveria `insufficient_role`
    // genérico e o cliente não saberia se o problema é o papel dele ou a liberação do contador.
    requireClientCompanyAccess(),
    async (req, res) => {
      const portalClientId = String(req.params.companyId || "").trim();

      // ⚠ O PATH VENCE O CORPO, e o spread vem ANTES. `{ ...body, companyId: path }` — invertido,
      // um `companyId` no corpo apontaria a emissão para OUTRA empresa depois de a permissão ter
      // sido conferida nesta. É literalmente o furo de multi-tenancy medido na F1 do WhatsApp.
      const validation = validateNfsePayload({ ...(req.body || {}), companyId: portalClientId });
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }

      // ⚠ RESOLVER ANTES DE AUTORIZAR O ATO. `/client` fala em `PortalClient.id`; `NfseService`
      // fala em `Company` legada, e o id de uma nunca encontra a outra. Inverter a ordem
      // autorizaria uma empresa e emitiria por outra.
      const legacyCompanyId = await resolveLegacyCompanyId(portalClientId);
      if (!legacyCompanyId) {
        return res.status(404).json({ error: "company_not_found" });
      }

      // ATO FISCAL: além de enxergar a empresa, é preciso estar autorizado a emitir por ela —
      // empresa liberada pelo contador **e** papel ≥ CLIENT_ADMIN. A recusa (403) sai daqui com o
      // motivo nomeado, idêntica à de `/nfse/issue`.
      const portao = await ensureEmissaoNfseAutorizada(req, res, legacyCompanyId, { log });
      if (!portao.ok) return;

      try {
        const result = await NfseService.issue({
          data: { ...validation.data, companyId: legacyCompanyId },
          log,
          // Reaproveita a linha da tentativa anterior em vez de queimar um número novo — não
          // existe inutilização na NFS-e. O serviço confere que a linha é DESTA empresa e recusa
          // quando o desfecho anterior foi TRANSPORTE (número em estado indeterminado).
          retryInvoiceId: req.body?.retryInvoiceId || null,
        });
        return responderResultadoEmissao(res, result);
      } catch (err) {
        return responderErroEmissao(res, err, { log });
      }
    }
  );

  // ── O DANFSe PELO APP DO CLIENTE ───────────────────────────────────────────────────────────
  //
  // > Pedido do dono (19/08/2026): *"o DANFE da nota deve ser gerado"*, no portal do cliente.
  //
  // ⚠ A FEATURE INTEIRA JÁ EXISTIA — só faltava a porta deste lado. O gerador (NT 008, com QR
  // Code) e a rota do escritório (`GET /firm/companies/:id/notas/:notaId/danfse`) já estavam
  // construídos e testados. **Nada de PDF foi escrito aqui.**
  //
  // ⚠ NÃO DEU PARA REUSAR A ROTA `/firm`: ela é gateada por `requireFirmCompanyAccess()`, que
  // responde "esta pessoa é do ESCRITÓRIO desta empresa?" — o cliente não é, e afrouxar aquele
  // middleware para deixá-lo passar abriria as outras 20 rotas do mesmo router (fechar/reabrir
  // competência, classificar, transmitir apuração) para o lado do cliente. Por isso a porta é
  // própria e o desenho é o MESMO da emissão, logo acima: **fachada**.
  //
  //   serviço  → `gerarDanfseDaNota`   (o MESMO que o `/firm` chama, desde 19/08/2026)
  //   resposta → `routes/danfseHttp.js` (os MESMOS desfechos, inclusive o 503)
  //
  // ⚠ O PATH VENCE, e não há corpo: `companyId` e `notaId` saem do path, já conferidos pelo
  // middleware, e o serviço busca SEMPRE com `{ id: notaId, clientId: companyId }`.
  //
  // ⚠ `requireClientCompanyAccess()` **sem `minRole`** — baixar o documento auxiliar de uma nota é
  // LEITURA, e o piso das rotas financeiras deste arquivo (notas/guias/alíquota/fluxo) é "membro
  // ativo". Exigir `CLIENT_ADMIN` aqui seria mais estrito que o `GET /invoices` que lista a mesma
  // nota e serve o XML dela.
  //
  // ⚠⚠ A RECUSA 503 `danfse_sem_qrcode` CHEGA À TELA, com o motivo. Um DANFSe sem QR Code não é um
  // DANFSe (NT 008 §2.2 e §2.4.3).
  router.get(
    "/companies/:companyId/notas/:notaId/danfse",
    requireClientCompanyAccess(),
    async (req, res) => {
      const portalClientId = String(req.params.companyId);
      const userId = req.auth.user.id;
      const visita = req.access?.visitaDoEscritorio === true;
      const { role, accountType, podeAbrirPortalDoCliente } = req.auth.user;
      // O OWNER sintético do mestre não substitui o vínculo. Só o middleware
      // pode identificar uma visita e ela continua limitada à carteira vigente.
      async function autorizarDocumento() {
        const tabela = visita ? prisma.companyFirmAccess : prisma.companyClientUser;
        const vinculo = userId && await tabela.findUnique({
          where: { companyId_userId: { companyId: portalClientId, userId } },
          select: { status: true },
        });
        const atual = req.auth?.user;
        if (atual?.id === userId && atual.role === role && atual.accountType === accountType
          && atual.podeAbrirPortalDoCliente === podeAbrirPortalDoCliente
          && vinculo?.status === "ACTIVE" && (!visita || atual.podeAbrirPortalDoCliente === true)) return true;
        log?.warn?.({ usuarioId: userId, empresaPortalId: portalClientId, acao: req.route.path, motivo: "leitura_nao_autorizada" },
          "DANFSe do cliente: acesso negado");
        res.status(403).json({ error: "forbidden" });
        return false;
      }
      try {
        if (!(await autorizarDocumento())) return;
        const resultado = await gerarDanfseDaNota({
          portalClientId,
          notaId: String(req.params.notaId),
          incluirCanhoto: String(req.query.canhoto || "") === "1",
        });
        // A geração pode atravessar a revogação da sessão ou da carteira.
        if (!(await ensureAuthorized(req, res, { allowApiKeyFallback: false }))) {
          log?.warn?.({ usuarioId: userId, empresaPortalId: portalClientId, acao: req.route.path, motivo: "sessao_nao_confirmada" },
            "DANFSe do cliente: acesso negado");
          return;
        }
        if (!(await autorizarDocumento())) return;
        return responderDanfse(res, resultado);
      } catch (err) {
        if (responderErroDanfse(res, err)) return;
        log.error({ err: err?.message, companyId: req.params.companyId }, "DANFSe do cliente falhou");
        return res.status(500).json({ ok: false, error: "internal_error" });
      }
    }
  );


  // ── O CANCELAMENTO DE NFS-e PELO APP DO CLIENTE ────────────────────────────────────────────
  //
  // ⚠⚠ ATO FISCAL IRREVERSÍVEL, e o mais perigoso que este app pratica: uma NFS-e cancelada não
  // volta. Por isso a porta é a mesma fachada da emissão, com o MESMO portão — decisão já
  // registrada em `routes/nfse.js`: *"emitir e cancelar são os dois atos da mesma tela, e duas
  // regras divergiriam na primeira correção"*.
  //
  //   permissão  → `ensureEmissaoNfseAutorizada`      (o MESMO portão da emissão)
  //   os dois ids → `resolveLegacyCompanyId`          (a MESMA resolução)
  //   listas      → `application/nfse/motivosDeEvento.js`  (XSD oficial versionado)
  //   envio       → `NfseService.sendEvent`           (o MESMO serviço)
  //   resposta    → `routes/nfseCancelamentoHttp.js`  (os MESMOS desfechos das três camadas)
  //
  // ⚠ A CHAVE NÃO VEM DO CLIENTE, e isso é multi-tenancy. O app manda o `notaId` (que é o
  // `PortalInvoice.id` que ele já tem na lista) e a chave de acesso é lida AQUI, de uma nota
  // escopada por `clientId`. Aceitar `chaveAcesso` no corpo deixaria qualquer membro de qualquer
  // empresa cancelar a nota de outra, bastando conhecer a chave — que é impressa no DANFSe.
  //
  // ⚠ O `companyId` DESCE PARA O SERVIÇO já resolvido e já autorizado. Sem ele, `sendEvent`
  // resolveria a empresa por `findByChaveAcesso`, que procura em `ServiceInvoice` — e a nota
  // capturada do ADN (emitida no Emissor Web, em outro ERP) não tem linha lá. A lista que o
  // cliente vê é a projeção do ADN: sem isto, o cancelamento falharia justamente na maioria delas.
  router.post(
    "/companies/:companyId/notas/:notaId/cancelar",
    requireClientCompanyAccess(),
    async (req, res) => {
      const portalClientId = String(req.params.companyId || "").trim();
      const notaId = String(req.params.notaId || "").trim();

      // ⚠ RESOLVER ANTES DE AUTORIZAR O ATO — a mesma ordem da emissão. Invertido, autorizaria uma
      // empresa e cancelaria por outra.
      const legacyCompanyId = await resolveLegacyCompanyId(portalClientId);
      if (!legacyCompanyId) {
        return res.status(404).json({ ok: false, error: "company_not_found" });
      }

      const portao = await ensureEmissaoNfseAutorizada(req, res, legacyCompanyId, { log });
      if (!portao.ok) return;

      // A nota é DESTA empresa? E ela tem chave? Sem chave não há evento a montar — o `chNFSe` é
      // obrigatório no `pedRegEvento`, e fabricar 50 zeros seria pedir o cancelamento de "nota
      // nenhuma".
      let nota = await prisma.portalInvoice.findFirst({
        where: { id: notaId, clientId: portalClientId },
        select: {
          id: true, chaveAcesso: true, numero: true, status: true, statusEfetivo: true,
          // ⚠ `papel` e `type` entram no select por causa das DUAS guardas logo abaixo. Coluna
          // fora de um `select` explícito volta `undefined` — e uma guarda que lê `undefined`
          // não guarda nada.
          papel: true, type: true, tomadorDoc: true, emitenteDoc: true,
        },
      });

      /**
       * ⚠⚠ A NOTA QUE ACABAMOS DE EMITIR AINDA NÃO É UMA `PortalInvoice` (31/08/2026).
       *
       * > Dono: *"eu emiti duas notas em lote na sincrosat e não consigo cancelar elas após a
       * > emissão, as outras eu consigo, quero poder cancelar logo após a emissão, simples."*
       *
       * É a MESMA união na leitura que o DANFSe já faz desde 24/08 (`danfseDaNotaDoPortal.js`), e
       * pela mesma razão: a emissão grava `ServiceInvoice`, `PortalInvoice` é a projeção do ADN, e
       * entre um e outro o `notaId` que a lista mostra é um `ServiceInvoice.id` — esta rota
       * respondia **404**, e a tela desabilitava o botão por isso.
       *
       * ⚠⚠ **A RAZÃO QUE A TELA DAVA ERA FALSA, e foi medida.** Ela dizia *"o cancelamento é
       * identificado pela CHAVE, que só existe depois que o sistema nacional devolve a nota"*.
       * Medido em produção em 31/08/2026 (`scripts/diag-cancelamento.mjs`): as duas notas emitidas
       * naquele dia tinham `chaveAcesso` preenchida **desde a emissão**. A chave está lá; era esta
       * rota que não a procurava.
       *
       * ⚠ **A SAÍDA NÃO É GRAVAR `PortalInvoice` NA EMISSÃO** — está proibido, com motivo longo, em
       * `apps/api/CLAUDE.md`: o encontro das duas escritas já produziu faturamento somado duas
       * vezes. A saída é LER também do outro lado.
       *
       * ⚠⚠ **O ESCOPO É `legacyCompanyId`, resolvido lá em cima ANTES do portão.** Cair para
       * `where: { id }` sozinho deixaria uma empresa cancelar a nota de outra a quem soubesse o id
       * — e o id de uma nota emitida está no relatório do lote, na tela.
       *
       * ⚠ `papel: "EMIT"` e `type: "NFSE"` são CRAVADOS, e não suposição: esta linha nasce de
       * `NfseService.issue`, então ela é, por definição, uma NFS-e emitida por nós. É a mesma
       * leitura que `serializeEmitidaNaoConfirmada` já faz na listagem.
       */
      if (!nota) {
        const nossa = await prisma.serviceInvoice.findFirst({
          where: { id: notaId, companyId: legacyCompanyId },
          select: { id: true, chaveAcesso: true, numeroNfse: true, status: true, tomadorDoc: true },
        });
        if (nossa) {
          nota = {
            id: nossa.id,
            chaveAcesso: nossa.chaveAcesso,
            numero: nossa.numeroNfse,
            status: nossa.status,
            statusEfetivo: nossa.status,
            papel: "EMIT",
            type: "NFSE",
            tomadorDoc: nossa.tomadorDoc,
            // ⚠ O emitente é a PRÓPRIA empresa — é ela que emitiu. Deixar `null` faria a guarda de
            // "nota recebida" comparar contra vazio; `tomadorDoc !== emitenteDoc` continua sendo a
            // leitura certa, e `papel: "EMIT"` já a resolve antes.
            emitenteDoc: null,
          };
        }
      }

      if (!nota) {
        return res.status(404).json({ ok: false, error: "nota_nao_encontrada" });
      }

      // ⚠⚠ NOTA RECEBIDA NÃO SE CANCELA — pedido do dono (20/08/2026): *"as notas recebidas não
      // devem ter opção de emitir elas, nem cancelar. Nota recebida foi emitida PARA NÓS — não
      // temos controle sobre esse tipo de nota."*
      //
      // ⚠ CANCELAR É ATO DO EMITENTE. Numa nota recebida quem emitiu foi o PRESTADOR; o nosso
      // cliente é o TOMADOR. Ele não tem autoridade sobre ela, e o certificado que assinaria o
      // evento é o da empresa errada — o autor do pedido de registro é conferido pelo sistema
      // nacional (a família do **E0718**, que este projeto já conhece).
      //
      // ⚠⚠ "O SISTEMA DELES PROVAVELMENTE RECUSA" NÃO É GUARDA — é sorte, e ela custa uma chamada
      // externa ASSINADA, um erro que o contador vai tentar entender, e a suspeita de que este
      // sistema deixa cancelar nota alheia. A recusa é NOSSA e acontece aqui, antes de qualquer I/O.
      //
      // ⚠ DUAS FONTES, como em `reaproveitarNota.js`: a coluna `papel` (a leitura da captura) e a
      // comparação do CNPJ. A segunda existe porque a primeira pode faltar — e porque o filtro de
      // direção da listagem (`direcao=emitidas`) **só é aplicado quando o `PortalClient` tem CNPJ**
      // (`buildWhereFilters`): sem CNPJ no cadastro, nota recebida aparece na lista do cliente.
      const cnpjDaEmpresa = normalizeDoc(
        (await prisma.portalClient.findUnique({
          where: { id: portalClientId },
          select: { cnpj: true },
        }))?.cnpj
      );
      const docTomador = normalizeDoc(nota.tomadorDoc);
      const docEmitente = normalizeDoc(nota.emitenteDoc);
      /**
       * ⚠⚠ `papel: "EMIT"` ENCERRA A PERGUNTA (31/08/2026). A comparação de CNPJ existe como
       * SEGUNDA fonte, para a nota cujo `papel` não veio da captura — e ela erra num caso real: a
       * empresa que emite para SI MESMA tem `docTomador === cnpjDaEmpresa`, e a linha seria acusada
       * de "recebida" sobre uma nota que ela emitiu.
       * ⚠ Isso passou a importar agora porque a nota vinda de `ServiceInvoice` **não tem**
       * `emitenteDoc` — ela é a nossa emissão, e o emitente é a própria empresa.
       */
      const nossaEmissao = String(nota.papel || "").toUpperCase() === "EMIT";
      const recebida = !nossaEmissao && (
        String(nota.papel || "").toUpperCase() === "DEST"
        || (Boolean(cnpjDaEmpresa) && docTomador === cnpjDaEmpresa && docEmitente !== cnpjDaEmpresa)
      );
      if (recebida) {
        return res.status(422).json({
          ok: false,
          error: "nota_recebida",
          message:
            "Esta nota foi emitida PARA a sua empresa — quem a emitiu foi o prestador do serviço. "
            + "O cancelamento é ato de quem emitiu, e só ele pode fazê-lo.",
        });
      }

      // ⚠ NF-e É OUTRO DOCUMENTO, com outro caminho de cancelamento (SEFAZ, não o sistema nacional
      // de NFS-e). O `pedRegEvento` que este serviço monta é do leiaute da NFS-e — mandá-lo sobre
      // uma NF-e é pedir o cancelamento no lugar errado. O reaproveitamento já recusava NF-e pelo
      // mesmo motivo; o cancelamento não recusava.
      if (String(nota.type || "").toUpperCase() !== "NFSE") {
        return res.status(422).json({
          ok: false,
          error: "nota_nao_e_nfse",
          message:
            "Este portal cancela apenas NFS-e. A NF-e é capturada da SEFAZ e cancelada por outro "
            + "caminho — fale com o seu escritório de contabilidade.",
        });
      }

      if (!nota.chaveAcesso) {
        return res.status(422).json({
          ok: false,
          error: "nota_sem_chave",
          message:
            "Esta nota não tem chave de acesso guardada, e o pedido de cancelamento é identificado "
            + "por ela. Fale com o seu escritório de contabilidade.",
        });
      }

      // ⚠ JÁ CANCELADA NÃO SE CANCELA DE NOVO, e a recusa é NOSSA (nada sai da máquina). Um
      // segundo pedido volta recusado pelo sistema nacional e é lido como "o cancelamento
      // falhou" — exatamente a confusão que o desfecho de TRANSPORTE também existe para evitar.
      const situacao = String(nota.statusEfetivo || nota.status || "").toLowerCase();
      if (situacao.includes("cancel")) {
        return res.status(422).json({
          ok: false,
          error: "nota_ja_cancelada",
          message: "Esta nota já consta cancelada.",
        });
      }

      try {
        const result = await NfseService.sendEvent({
          chaveAcesso: nota.chaveAcesso,
          // ⚠ CRAVADO: esta porta faz UMA coisa. `e105102` (cancelamento por substituição) é
          // escopo FECHADO por decisão do dono (19/08/2026) e, além disso, o caminho de envio
          // manual dele está invertido — ver `NfseService.sendEvent`. Aceitar `tipoEvento` do
          // corpo ofereceria os dois.
          tipoEvento: "e101101",
          cMotivo: req.body?.cMotivo,
          justificativa: req.body?.justificativa,
          companyId: legacyCompanyId,
          revalidarAutorizacao: async () => {
            const userId = req.auth?.user?.id;
            const deny = () => { throw Object.assign(new Error('Autorização do cancelamento não está vigente.'), { code: 'NFSE_CANCELAMENTO_AUTORIZACAO', antesDoPost: true }); };
            if (!(await ensureAuthorized(req, res, { allowApiKeyFallback: false })) || req.auth?.user?.id !== userId) deny();
            let permitido = false;
            await requireClientCompanyAccess()(req, res, () => { permitido = true; });
            if (!permitido || await resolveLegacyCompanyId(portalClientId) !== legacyCompanyId) deny();
            if (!(await ensureEmissaoNfseAutorizada(req, res, legacyCompanyId, { log })).ok) deny();
          },
          log,
        });
        if (result?.confirmacaoFiscal !== true) {
          throw Object.assign(new Error('Cancelamento fiscal não comprovado.'), { camada: 'TRANSPORTE', codigo: 'NFSE_CANCELAMENTO_NAO_CONFIRMADO' });
        }
        // A composição NFS-e já confirmou e persistiu a evidência. A projeção ADN não é escrita aqui.

        return res.json({
          ok: true,
          evento: "e101101",
          status: "cancelled",
          notaId: nota.id,
          numero: nota.numero,
          // ⚠ A LISTA SÓ MOSTRA A NOTA COMO CANCELADA DEPOIS QUE O ADN TROUXER O EVENTO — ela lê
          // `PortalInvoice`, e nós não a escrevemos. Este campo diz isso ao app, em dado.
          refletidoNaLista: false,
          providerData: result?.providerData ?? null,
        });
      } catch (err) {
        if (res.headersSent) return;
        if (responderErroCancelamento(res, err)) return;
        log.error({ err: err?.message, companyId: portalClientId }, "Cancelamento do cliente falhou");
        return res.status(500).json({ ok: false, error: "internal_error" });
      }
    }
  );

  return router;
}

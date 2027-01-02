// ENVIO DE GUIAS POR WHATSAPP — as rotas do escritório. Mount: `/firm`.
//
// ⚠ ESTE É O LADO DE SAÍDA. O webhook (entrada, eventos de status e mensagens recebidas) é outro
// arquivo e outro roteador — o único público do sistema. Aqui tudo está atrás de
// `requireAuth`/`requireAccountType("FIRM")` (aplicados no roteador pai) e do escopo por empresa.
//
// ── ⚠ MULTI-TENANCY ────────────────────────────────────────────────────────────────────────────
// Individual: `requireFirmCompanyAccess()` sobre a empresa do PATH, e a guia é buscada com
// `portalClientId` no `where` (nunca só pelo id — foi assim que os dois furos da F1 aconteceram).
// Lote: não há empresa no path, então o escopo é `empresasVisiveis(req)` — o mesmo critério do
// calendário e das obrigações — e o que o corpo pedir é INTERSECTADO com ele, nunca somado.
//
// ── ⚠ ATO DE CONSEQUÊNCIA ──────────────────────────────────────────────────────────────────────
// Enviar guia ao cliente é irreversível. O lote exige `conferencia` repetindo os números da prévia
// (`CONFERENCIA_OBRIGATORIA` / `CONFERENCIA_DIVERGENTE`), no mesmo padrão do `totalConferido` da
// baixa de parcela e do estorno.

import { Router } from "express";
import { respondWithTask, contextoPedidoManualEnvio } from "../../application/tasks/ManualTaskService.js";
import { prisma } from "../../infrastructure/db/prisma.js";
import { requireFirmCompanyAccess } from "../../middlewares/requireFirmCompanyAccess.js";
import { empresasVisiveis } from "./empresasVisiveis.js";
import {
  EnvioGuiaWhatsappError,
  SELECT_GUIA_PARA_ENVIO,
  carregarCanal,
  enviarParaTodosOsDestinatarios,
  executarLote,
  preverLote,
} from "../../application/whatsapp/EnvioGuiaWhatsappService.js";
import { avaliarLinha } from "../../application/whatsapp/elegibilidadeEnvioGuia.js";
import { enviosPorGuia, foiEnviadaComLegado, STATUS_TERMINAL } from "../../application/guides/EnvioGuiaService.js";
import { createGuideReleaseBatchService } from "../../application/guides/GuideReleaseBatchService.js";
import { runGuideEmailWorkerSelected } from "../../workers/guideEmailWorker.js";
import { sendCompanyGuidesEmail } from "../../application/guides/GuideCompanyEmailService.js";
import {
  destinatarioWhatsapp,
  destinatariosDeEnvio,
} from "../../application/whatsapp/ContatoWhatsappService.js";

export function createWhatsappGuiasRouter({ log } = {}) {
  const router = Router({ mergeParams: true });
  const liberacao = createGuideReleaseBatchService();

  for (const [sufixo, executar] of [["/previa", false], ["", true]]) {
    router.post(`/guides/liberacao/lote${sufixo}`, contextoPedidoManualEnvio, async (req, res) => {
      if (!somenteAdminOuContador(req, res)) return undefined;
      try {
        const input = { items: req.body?.items, assinatura: req.body?.assinatura,
          permitidas: await empresasVisiveis(req), userId: req.auth?.user?.id, log };
        if (!executar) return res.json(await liberacao.prever(input));
        const companyIds = [...new Set((input.items || []).map(i => i.portalClientId))];
        if (companyIds.some(id => !input.permitidas.includes(id))) return res.status(404).json({ ok: false, error: "not_found" });
        return respondWithTask(req, res, { kind: "envio-guias", companyIds, total: companyIds.length, fingerprint: "liberacao-lote" }, async (res, progress) => {
          try { return res.json(await liberacao.executar({ ...input, onProgress: progress })); }
          catch (err) { return falhar(res, err, { acao: "liberar_guias" }); }
        });
      } catch (err) { return falhar(res, err, { acao: "liberar_guias" }); }
    });
  }

  function falhar(res, err, contexto) {
    const conhecido = err instanceof EnvioGuiaWhatsappError || ["CONFERENCIA_DIVERGENTE", "MES_VENCIMENTO_INVALIDO"].includes(err.code);
    if (!conhecido) log?.error?.({ err: err?.message || err, ...contexto }, "Falha no envio de guia por WhatsApp");
    return res.status(conhecido ? err.status : 500).json({
      ok: false,
      error: conhecido ? err.code : "erro_interno",
      message: conhecido ? err.message : "Erro interno.",
      ...(conhecido && err.resumo ? { resumo: err.resumo } : {}),
      ...(conhecido && err.conferencia ? { conferencia: err.conferencia } : {}),
    });
  }

  function somenteAdminOuContador(req, res) {
    const appRole = String(req.auth?.user?.role || "").toLowerCase();
    if (["admin", "contador"].includes(appRole)) return true;
    res.status(403).json({ ok: false, error: "forbidden_admin_or_contador_only" });
    return false;
  }

  /**
   * O ESTADO DO CANAL — uma pergunta só, respondida antes de a tela oferecer o botão.
   *
   * ⚠ Serve para a interface dizer POR QUE o WhatsApp não está disponível (flag desligada, template
   * ainda não aprovado na Meta) em vez de oferecer um botão que sempre recusa.
   */
  router.get("/guides/whatsapp/canal", async (_req, res) => {
    try {
      return res.json({ ok: true, canal: await carregarCanal() });
    } catch (err) {
      return falhar(res, err, {});
    }
  });

  /**
   * ENVIO INDIVIDUAL — a guia de UMA empresa.
   *
   * ⚠ A recusa é 422 COM MOTIVO NOMEADO, nunca 500 nem "não foi possível". Sem contato, sem opt-in,
   * template não aprovado e integração desligada são consertos diferentes, e a tela precisa dizer
   * qual é. E a guia continua podendo ir por e-mail — a resposta traz `canalSugerido`.
   */
  router.post("/companies/:companyId/guides/:guideId/enviar-whatsapp", requireFirmCompanyAccess({ minRole:"ACCOUNTANT" }), contextoPedidoManualEnvio, createIndividualGuideHandler({ log }));
  /**
   * A PRÉVIA DO LOTE — a tabela que o contador confere. NÃO ENVIA NADA.
   *
   * Body: `{ competencia, portalClientIds?, guideIds? }`.
   */
  router.post("/guides/whatsapp/lote/previa", async (req, res) => {
    if (!somenteAdminOuContador(req, res)) return undefined;
    try {
      const escopo = await escopoDoLote(req);
      const previa = await preverLote({
        portalClientIds: escopo,
        ...(req.body?.mesVencimento ? { mesVencimento: req.body.mesVencimento } : {}),
        competencia: req.body?.competencia,
        guideIds: Array.isArray(req.body?.guideIds) ? req.body.guideIds : null,
      });
      return res.json({ ok: true, ...previa });
    } catch (err) {
      return falhar(res, err, { competencia: req.body?.competencia });
    }
  });

  /**
   * O LOTE. Body: `{ competencia, portalClientIds?, guideIds?, conferencia: { total, porWhatsapp,
   * porEmail }, enviarPorEmail? }`.
   *
   * ⚠ AS QUE NÃO PUDERAM IR POR WHATSAPP VÃO POR E-MAIL, pelo caminho de e-mail que já existe
   * (`runGuideEmailWorkerSelected`) — a mesma função que o "liberar ao cliente" usa. Elas não somem
   * do lote e não viram uma segunda implementação de envio de e-mail aqui dentro.
   * `enviarPorEmail: false` desliga essa parte (o contador quis só o canal novo).
   */
  router.post("/guides/whatsapp/lote", contextoPedidoManualEnvio, async (req, res) => {
    if (!somenteAdminOuContador(req, res)) return undefined;
    try {
      const escopo = await escopoDoLote(req);
      return respondWithTask(req, res, { kind: "envio-guias", companyIds: escopo, total: 0, competencia: req.body?.competencia,
        description: "Envio de guias por WhatsApp", fingerprint: req.body }, async (res) => {
      try {
      const resultado = await executarLote({
        portalClientIds: escopo,
        ...(req.body?.mesVencimento ? { mesVencimento: req.body.mesVencimento, assinatura: req.body.assinatura } : {}),
        competencia: req.body?.competencia,
        guideIds: Array.isArray(req.body?.guideIds) ? req.body.guideIds : null,
        conferencia: req.body?.conferencia || null,
        log,
      });

      let email = { ...resultado.email, executado: false };
      if (req.body?.enviarPorEmail !== false && resultado.email.guideIds.length) {
        let r;
        if (req.body?.mesVencimento) {
          const results = [];
          for (const portalClientId of [...new Set(resultado.email.linhas.map((l) => l.portalClientId))]) {
            const selectedGuideIds = resultado.email.linhas.filter((l) => l.portalClientId === portalClientId).map((l) => l.guideId);
            try {
              const sent = await sendCompanyGuidesEmail({ portalClientId, mesVencimento: req.body.mesVencimento,
                selectedGuideIds, assinatura: resultado.email.assinaturasPorEmpresa?.[portalClientId] });
              results.push(...selectedGuideIds.map((guideId) => ({ guideId, status: sent.status === "sent" ? "SENT" : "ERROR" })));
            } catch (err) {
              results.push(...selectedGuideIds.map((guideId) => ({ guideId, status: "ERROR", reason: err.message, code: err.code })));
            }
          }
          r = { sent: results.filter((x) => x.status === "SENT").length, errors: results.filter((x) => x.status === "ERROR").length, results };
        } else r = await runGuideEmailWorkerSelected({ guideIds: resultado.email.guideIds });
        email = {
          ...resultado.email,
          executado: !r?.skipped,
          // `skipped` = o lock global do envio de e-mail está preso. Não há fila que retome: dizer
          // que "ficará em fila" é a promessa falsa que `guideEmailCopy` documenta.
          motivo: r?.skipped ? r.reason : null,
          enviadas: Number(r?.sent || 0),
          erros: Number(r?.errors || 0),
          resultados: r?.results || [],
        };
      }

      // A seleção pode ter mudado durante os envios. Não devolver dados de contato
      // nem identificadores descobertos pelo servidor depois da revogação.
      const atuais = new Set(await empresasVisiveis(req));
      const negada = { ok:false, motivo:'forbidden', enviada:false };
      const visivel = linha => atuais.has(linha.portalClientId) ? linha : negada;
      const whatsapp = resultado.whatsapp;
      whatsapp.resultados = whatsapp.resultados.map(visivel);
      whatsapp.falhas = whatsapp.falhas.map(visivel);
      const permitidas = email.linhas.filter(l => atuais.has(l.portalClientId));
      const ids = new Set(permitidas.map(l => l.guideId));
      email.linhas = email.linhas.map(visivel);
      email.guideIds = email.guideIds.filter(id => ids.has(id));
      if (email.resultados) email.resultados = email.resultados.map(r => ids.has(r.guideId)
        ? r : {status:'ERROR',code:'forbidden',willRetry:false});
      if (email.assinaturasPorEmpresa) email.assinaturasPorEmpresa = Object.fromEntries(
        Object.entries(email.assinaturasPorEmpresa).filter(([id]) => atuais.has(id)));
      return res.json({ ok: true, ...resultado, email });
      } catch (err) { return falhar(res, err, { competencia: req.body?.competencia }); }
      });
    } catch (err) {
      return falhar(res, err, { competencia: req.body?.competencia });
    }
  });

  /**
   * ⚠ O ESCOPO É INTERSEÇÃO, NUNCA UNIÃO. O corpo pode PEDIR empresas; quem decide quais existem
   * para este usuário é `empresasVisiveis`. Pedir uma empresa fora do escopo simplesmente não a
   * traz — e pedir nenhuma significa "a carteira que eu enxergo".
   */
  async function escopoDoLote(req) {
    const visiveis = await empresasVisiveis(req);
    const pedidas = Array.isArray(req.body?.portalClientIds)
      ? req.body.portalClientIds.map((v) => String(v || "").trim()).filter(Boolean)
      : [];
    if (!pedidas.length) return visiveis;
    const permitidas = new Set(visiveis);
    return pedidas.filter((id) => permitidas.has(id));
  }

  return router;
}

export function createIndividualGuideHandler({ log } = {}) { return async (req, res) => {
      if (!["admin", "contador"].includes(String(req.auth?.user?.role || "").toLowerCase())) return res.status(403).json({ ok: false, error: "forbidden" });
      const { companyId, guideId } = req.params || {};
      try {
        const guide = await prisma.guide.findFirst({
          // ⚠ `portalClientId` no `where`: escolher a guia só pelo id deixaria a guia de outra
          // empresa dentro do acesso do chamador.
          where: { id: String(guideId), portalClientId: String(companyId) },
          select: SELECT_GUIA_PARA_ENVIO,
        });
        if (!guide) return res.status(404).json({ ok: false, error: "guide_not_found" });
        if (req.operationsGuard) await req.operationsGuard.beforeDispatch({ guide, canal: 'WHATSAPP' });

        const canal = await carregarCanal();
        const envios = (await enviosPorGuia([guide.id])).get(guide.id) || [];
        const { telefones } = await destinatariosDeEnvio(companyId);
        const complementar = req.body?.complementar === true;
        const jaRecebeu = c => envios.some(e => e.canal === "WHATSAPP" && e.destino === c.telefoneE164 && STATUS_TERMINAL.includes(e.status));
        // O recibo pertence ao destino: um contato antigo não impede o primeiro envio ao novo.
        const jaEnviada = complementar
          ? telefones.length > 0 && telefones.every(jaRecebeu)
          : foiEnviadaComLegado(envios, guide);
        // ⚠ REENVIAR É PEDIDO EXPLÍCITO (decisão do dono, 05/09/2026): a tela avisa que a guia já foi
        // enviada, e só com o `reenviar` no corpo é que a recusa `GUIA_JA_ENVIADA` deixa de valer.
        // ⚠ O LOTE NÃO TEM ESTA PORTA — lá a recusa continua sendo o primeiro corte, e é o que
        // impede a carteira inteira de sair duas vezes num clique.
        const reenviar = req.body?.reenviar === true;
        const apenasFalhos = req.body?.apenasFalhos === true;
        const destinatario = await destinatarioWhatsapp(companyId);
        const avaliacao = avaliarLinha({ canal, guide, destinatario, envios, jaEnviada: jaEnviada && !reenviar && !apenasFalhos });

        if (!avaliacao.pode) {
          return res.status(422).json({
            ok: false,
            error: avaliacao.motivo,
            message: avaliacao.mensagem,
            canalSugerido: avaliacao.canalSugerido,
            guideId: guide.id,
          });
        }

        // ⚠⚠ O MESMO CAMINHO DO LOTE (05/09/2026). Este laço vivia aqui, e o lote tinha o dele —
        // a MESMA guia saía para gente diferente conforme o botão. Agora quem sabe "para quem esta
        // guia vai" é `enviarParaTodosOsDestinatarios`, num lugar só.
        const alvos = apenasFalhos ? telefones.filter((c) => envios.some((e) => e.canal === "WHATSAPP" && e.destino === c.telefoneE164 && e.status === "falhou"))
          : complementar && !reenviar ? telefones.filter(c => !jaRecebeu(c)) : telefones;
        if (!alvos.length) return res.status(422).json({ ok: false, error: "SEM_DESTINATARIOS_PARA_TENTAR", message: "Nenhum destinatário com falha confirmada está disponível para esta tentativa." });
        const resultado = await enviarParaTodosOsDestinatarios({
          guide,
          linha: { destino: avaliacao.contato?.telefoneE164 || null, contatoNome: avaliacao.contato?.nome || null },
          destinatarios: alvos,
          canal,
          log,
          reenviar: reenviar && !apenasFalhos,
          operationsGuard: req.operationsGuard || null,
        });

        // ⚠⚠ A FALHA PARCIAL PARA DE SUMIR. A resposta era o spread de `resultados[0]`: com dois
        // destinatários, o primeiro falhando e o segundo indo, saía HTTP 200 com um corpo que dizia
        // `ok: false` — e o motivo era o de UM deles, sem dizer qual. Agora o desfecho parcial é
        // dito com todas as letras, e `enviarParaTodosOsDestinatarios` já traz o motivo de quem
        // falhou (não o de quem deu certo).
        if (resultado.motivo === 'forbidden' || resultado.resultados?.some(r => r.motivo === 'forbidden'))
          return res.status(403).json({ok:false,error:'forbidden'});
        const status = resultado.ok ? 200 : 422;
        return res.status(status).json({
          ...resultado,
          error: resultado.ok ? undefined : resultado.motivo,
        });
      } catch (err) {
        if (err.status === 403) return res.status(403).json({ok:false,error:'forbidden'});
        log?.error?.({ err: err?.message, companyId, guideId }, "Falha no envio de guia");
        return res.status(err instanceof EnvioGuiaWhatsappError ? err.status : 500).json({ ok: false, error: err.code || "erro_interno", message: err instanceof EnvioGuiaWhatsappError ? err.message : "Erro interno." });
      }
    }; }

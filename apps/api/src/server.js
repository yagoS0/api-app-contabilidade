import { FS12_CUSTODY_CONFIG } from './config.js';
import { inicializarCustodiaFiscalFs12 } from './composition/inicializarCustodiaFiscalFs12.js';
import { identificarChamada } from './application/fiscal/serpro/SerproCallGuard.js';
import { runSimplesEnvioGuiasWorkerLoop } from './workers/simplesEnvioGuiasWorker.js';
import { runSimplesColetaCalculoWorkerLoop } from "./workers/simplesColetaCalculoWorker.js";
import { encerrarPoolEmissaoLocks } from './infrastructure/db/prismaEmissaoLocks.js';
import { createPublicOnboardingRouter } from "./routes/publicOnboarding.js";
// src/server.js
import express from "express";
import { iniciarWorkerNfseRecorrencia } from './workers/nfseRecorrenciaWorker.js';
import { iniciarWorkerWhatsappDuravel, pararWorkerWhatsappDuravel } from "./workers/whatsappDurableWorker.js";
import { iniciarWorkerArquivosWhatsapp, pararWorkerArquivosWhatsapp } from "./workers/whatsappArquivosWorker.js";
import { iniciarWorkerAtendimento, pararWorkerAtendimento } from "./workers/atendimentoManutencaoWorker.js";
import cors from "cors";
import { log, INTEGRACAO_WHATSAPP, API_KEYS, SERPRO_PGDASD_WORKER_ENABLED, SERPRO_DCTFWEB_WORKER_ENABLED, SERPRO_PAYMENT_CONFIRMATION_WORKER_ENABLED, CONFERENCIA_ADN_WORKER_ENABLED, CERT_SECRET_KEY, CERT_SECRET_KEY_MIN_LENGTH } from "./config.js";
import { runSerproPaymentConfirmationWorkerLoop } from "./workers/serproPaymentConfirmationWorker.js";
import { runGuideWhatsappReminderLoop } from './workers/guideWhatsappReminderWorker.js';
import { UserRepository } from "./infrastructure/db/UserRepository.js";
import { AuthService } from "./application/auth/AuthService.js";
import { createEnsureAuthorized, serializeUser } from "./routes/middlewares/auth.js";
import { createAuthRouter } from "./routes/auth.js";
import { createAdminRouter } from "./routes/admin.js";
import { createPortalClientsRouter } from "./routes/portalClients.js";
import { createPortalInvoicesRouter } from "./routes/portalInvoices.js";
import { createPortalSyncRouter } from "./routes/portalSync.js";
import { createClientPortalRouter } from "./routes/client/index.js";
import { createFirmPortalRouter } from "./routes/firm/index.js";
import { createStatusRouter } from "./routes/status.js";
import { createInvoicesRouter } from "./routes/invoices.js";
import { createNfseRouter } from "./routes/nfse.js";
import { createAdnRouter } from "./routes/adn.js";
import { createInternalRouter } from "./routes/internal.js";
import { createWhatsappWebhookRouter, CAMINHO_WEBHOOK_WHATSAPP } from "./routes/webhooks/whatsapp.js";
import { runSerproPgdasdWorkerLoop } from "./workers/serproPgdasdWorker.js";
import { runSerproDctfwebWorkerLoop } from "./workers/serproDctfwebWorker.js";
import { runConferenciaAdnWorkerLoop } from "./workers/conferenciaAdnWorker.js";
import { runColetaDocumentalAdnWorkerLoop } from "./workers/coletaDocumentalAdnWorker.js";
import { iniciarWorkerVarreduraNotasLocal, pararWorkerVarreduraNotasLocal } from "./workers/varreduraNotasLocalWorker.js";
import { seedParcelamentoFunctions } from "./application/accounting/ParcelamentoSeeds.js";
import { seedMapaContaTributoGlobal } from "./application/accounting/parcelamento/MapaContaTributoSeeds.js";
import { seedDeparaAnexoGlobal } from "./application/notas/apuracao/DeparaAnexoSeeds.js";
// Q14 — Refundação da apuração: novos seeders (alíquotas SN, CNAEs, regras v2)
import { seedAliquotaSimplesNacional } from "./application/notas/apuracao/v2/seeds/AliquotaSimplesNacionalSeeds.js";
import { seedCnaeAnexo } from "./application/notas/apuracao/v2/seeds/CnaeAnexoSeeds.js";
import { seedRegraClassificacaoGlobal } from "./application/notas/apuracao/v2/seeds/RegraClassificacaoSeeds.js";
import { seedAtividadePgdasd } from "./application/notas/apuracao/v2/seeds/AtividadePgdasdSeeds.js";
import { prisma } from "./infrastructure/db/prisma.js";

const app = express();

// ⚠⚠ O WEBHOOK DO WHATSAPP É MONTADO **ANTES** DO `express.json()`, E ISSO NÃO É ESTILO.
// A assinatura `X-Hub-Signature-256` é um HMAC do corpo EXATO que a Meta enviou. Montado depois da
// linha abaixo, `req.body` chegaria como objeto já parseado, o HMAC seria calculado sobre um
// `JSON.stringify` NOSSO — que não é o mesmo texto — e a assinatura **nunca** conferiria: 403 em
// todo evento, com um sintoma que não parece com a causa. O router traz o próprio `express.raw`,
// então a ordem aqui é a única coisa que precisa ser respeitada.
// Nesta rota pública, a assinatura é a autenticação. O formulário público usa token próprio.
// Ver `routes/webhooks/whatsapp.js`.
app.use(CAMINHO_WEBHOOK_WHATSAPP, createWhatsappWebhookRouter());


// Q8.A.2: CORS — em produção exige whitelist via env CORS_ALLOWED_ORIGINS (CSV).
// Em dev (NODE_ENV !== "production") aceita qualquer origem (vite + ferramentas).
// Exemplo de var: CORS_ALLOWED_ORIGINS=https://app.dominio.com,https://staging.dominio.com
const isProd = process.env.NODE_ENV === "production";
const allowedOrigins = String(process.env.CORS_ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const corsOriginPolicy = isProd
  ? (origin, cb) => {
      // origin === undefined em chamadas server-to-server / mesma origem — liberar
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      return cb(new Error(`CORS bloqueado: origem "${origin}" não está em CORS_ALLOWED_ORIGINS`));
    }
  : true;
if (isProd && allowedOrigins.length === 0) {
  log.warn(
    { hint: "Defina CORS_ALLOWED_ORIGINS=https://seu-dominio.com no .env de produção" },
    "Q8.A.2: NODE_ENV=production mas CORS_ALLOWED_ORIGINS está vazio — todas as origens com cabeçalho Origin serão bloqueadas"
  );
}
app.use(
  cors({
    origin: corsOriginPolicy,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["content-type", "x-api-key", "authorization", "prefer", "idempotency-key"],
    credentials: true,
  })
);

// O formulário público precisa do limitador antes de ler o corpo e do seu próprio teto de 64kb.
// Montar após express.json() faria prevalecer o parser global de 100kb. CORS já foi aplicado.
app.use("/public", createPublicOnboardingRouter());
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

const USER_STATUSES = ["pending", "active", "rejected"];
const USER_ROLES = ["user", "admin", "contador"];

const ensureAuthorized = createEnsureAuthorized({ AuthService, API_KEYS, log });
app.locals.ensureAuthorized = ensureAuthorized;

const authRouter = createAuthRouter({ AuthService, UserRepository, log, ensureAuthorized });
const adminRouter = createAdminRouter({
  ensureAuthorized,
  UserRepository,
  log,
  USER_STATUSES,
  USER_ROLES,
  serializeUser,
});
const portalClientsRouter = createPortalClientsRouter({ ensureAuthorized, log });
const portalInvoicesRouter = createPortalInvoicesRouter({ ensureAuthorized, log });
const portalSyncRouter = createPortalSyncRouter({ ensureAuthorized, log });
const clientPortalRouter = createClientPortalRouter({ ensureAuthorized, log });
const firmPortalRouter = createFirmPortalRouter({ ensureAuthorized, log });
const statusRouter = createStatusRouter({ ensureAuthorized });
const invoicesRouter = createInvoicesRouter({
  ensureAuthorized,
  log,
});
const nfseRouter = createNfseRouter({
  ensureAuthorized,
  log,
});
const adnRouter = createAdnRouter({
  ensureAuthorized,
  log,
});
const internalRouter = createInternalRouter({ ensureAuthorized, log });

app.use("/auth", authRouter);
app.use("/admin", adminRouter);
app.use("/clients", portalClientsRouter);
app.use("/clients/:clientId/invoices/sync", portalSyncRouter);
app.use("/clients/:clientId/invoices", portalInvoicesRouter);
app.use("/client", clientPortalRouter);
app.use("/firm", firmPortalRouter);
app.use("/invoices", invoicesRouter);
app.use("/nfse", nfseRouter);
app.use("/api", adnRouter);
app.use("/internal", internalRouter);
app.use("/", statusRouter);

// Q30 Fase 1: fail-fast — a API não sobe sem uma CERT_SECRET_KEY dedicada e forte (>= 32 chars).
// Sem ela, os certificados não podem ser cifrados/lidos com segurança. (Antes caía no JWT_SECRET.)
if (!CERT_SECRET_KEY || CERT_SECRET_KEY.length < CERT_SECRET_KEY_MIN_LENGTH) {
  log.error(
    `CERT_SECRET_KEY ausente ou curta (< ${CERT_SECRET_KEY_MIN_LENGTH} chars). `
    + "Defina-a no ambiente (ex.: openssl rand -base64 48). A API não vai subir sem ela.",
  );
  process.exit(1);
}

await inicializarCustodiaFiscalFs12({config:FS12_CUSTODY_CONFIG,db:prisma,identificarEnvelope:identificarChamada,log});
const servidor = app.listen(PORT, HOST, () => {
  log.info({ port: PORT, host: HOST }, "Servidor iniciado");
  // Q9 seeds: cria/atualiza templates globais de parcelamento (Simples, INSS, ...).
  seedParcelamentoFunctions({ logger: log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed de funções de parcelamento falhou");
  });
  // Q21 seeds: contas sugeridas (global) por papel de linha do parcelamento (MapaContaTributo).
  seedMapaContaTributoGlobal(prisma, { log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed MapaContaTributo falhou");
  });
  // Q12.C.1 seeds: tabela De/Para Anexo Simples Nacional (LC116 → III/IV/V) [LEGADO]
  seedDeparaAnexoGlobal(prisma, { log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed DeparaAnexo falhou");
  });
  // Q14.1.b seeds: tabela de alíquotas SN (5 anexos × 6 faixas, vigência LC 155/16)
  seedAliquotaSimplesNacional(prisma, { log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed AliquotaSimplesNacional falhou");
  });
  // Q14.1.c seeds: tabela CNAE → TipoReceita sugerido (apoio pro cadastro fiscal)
  seedCnaeAnexo(prisma, { log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed CnaeAnexo falhou");
  });
  // Q14.1.d seeds: regras de classificação GLOBAL (LC116 itens + capítulos)
  seedRegraClassificacaoGlobal(prisma, { log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed RegraClassificacao falhou");
  });
  // Q15.2 seeds: de-para idAtividade do PGDAS-D (⚠ confirmar IDs no trial)
  seedAtividadePgdasd(prisma, { log }).catch((err) => {
    log.warn({ err: err?.message || err }, "Seed AtividadePgdasd falhou");
  });
});

iniciarWorkerWhatsappDuravel();
iniciarWorkerArquivosWhatsapp();
iniciarWorkerAtendimento();
iniciarWorkerVarreduraNotasLocal();
const pararRecorrencia = iniciarWorkerNfseRecorrencia(log);
process.once('SIGTERM', pararRecorrencia);
process.once('SIGINT', pararRecorrencia);
let encerrando = false;
async function encerrarWhatsapp() {
  if (encerrando) return;
  encerrando = true;
  // Let in-flight durable claims settle; a killed process is recovered by lease expiry.
  const limite = setTimeout(() => process.exit(0), 35000);
  limite.unref();
  servidor.close();
  await Promise.allSettled([pararWorkerWhatsappDuravel(), pararWorkerArquivosWhatsapp(), pararWorkerVarreduraNotasLocal(), pararWorkerAtendimento()]);
  await encerrarPoolEmissaoLocks();
  await prisma.$disconnect();
  process.exit(0);
}
process.once("SIGTERM", encerrarWhatsapp);
process.once("SIGINT", encerrarWhatsapp);

// Q55: worker de e-mail em loop REMOVIDO (nada roda sozinho). O envio de guias por e-mail
// é 100% manual (página BatchEmail / POST /firm/guides/emails/send-pending|send-selected).

if (SERPRO_PGDASD_WORKER_ENABLED) {
  runSerproPgdasdWorkerLoop().catch((err) => {
    log.error({ err: err?.message || err }, "serproPgdasdWorker loop fatal");
  });
}

if (SERPRO_DCTFWEB_WORKER_ENABLED) {
  runSerproDctfwebWorkerLoop().catch((err) => {
    log.error({ err: err?.message || err }, "serproDctfwebWorker loop fatal");
  });
}

// Q40: worker do cron próprio de confirmação de pagamento (PAGTOWEB). Opt-in via env;
// dentro do loop ainda respeita paymentConfirmationEnabled + o cron configurado nas settings.
if (INTEGRACAO_WHATSAPP) {
  runGuideWhatsappReminderLoop().catch(err => log.error({ error: err.message }, 'Rotina de avisos WhatsApp interrompida'));
}
if (SERPRO_PAYMENT_CONFIRMATION_WORKER_ENABLED) {
  runSerproPaymentConfirmationWorkerLoop().catch((err) => {
    log.error({ err: err?.message || err }, "serproPaymentConfirmationWorker loop fatal");
  });
}

// DFe/ADN não inicia consultas no boot. O laço legado usava intervalos de ambiente,
// sem agenda nem seleção de empresas salvas na interface. Até existir essa configuração,
// a captura permanece sob comando explícito (tela de Notas ou CLI --once).

// Confere o faturamento da competência contra o ADN nacional no dia 1 do mês seguinte — pega nota
if (process.env.COLETA_DOCUMENTAL_ADN_WORKER_ENABLED === '1') {
  runColetaDocumentalAdnWorkerLoop().catch(err => log.error({ code: err?.code || 'ADN_WORKER_FAILED' }, 'Coleta documental ADN interrompida'));
}

// A conferência conserva flag, seleção e agenda próprias.
// que falta e nota que o cliente cancelou no nacional (e que aqui ainda somava). Opt-in.
if (CONFERENCIA_ADN_WORKER_ENABLED) {
  runConferenciaAdnWorkerLoop().catch((err) => {
    log.error({ err: err?.message || err }, "conferenciaAdnWorker loop fatal");
  });
}

// Q55: worker de transmissão de apuração em loop REMOVIDO. Ele transmitia declarações à RFB
// SOZINHO (loop de 30s, drenava a fila global) — causa do incidente de apurações zeradas
// "enviadas sozinhas". A transmissão em lote agora é 100% sob clique: POST
// /firm/apuracao/batch/:jobId/run-now (síncrono, escopado por jobId). Nada apura/transmite sozinho.

// Opt-in explicito: publicar nao habilita coleta nem calculo.
if (process.env.SIMPLES_COLETA_CALCULO_WORKER_ENABLED === "1") {
  runSimplesColetaCalculoWorkerLoop().catch(err => log.error({ error: err.message }, "Ciclo do Simples interrompido"));
}

if (process.env.SIMPLES_ENVIO_GUIAS_WORKER_ENABLED === "1") {
  runSimplesEnvioGuiasWorkerLoop().catch(err => log.error({ error: err.message }, "Envio automático de guias interrompido"));
}

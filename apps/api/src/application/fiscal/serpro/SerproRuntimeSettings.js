import forge from "node-forge";
import { prisma } from "../../../infrastructure/db/prisma.js";
import {
  deleteCompanyPfx,
  isDatabaseCertificateStorageKey,
} from "../../../infrastructure/storage/CertStorage.js";
import { decryptSecret, encryptSecret, encryptBytes } from "../../../utils/crypto.js";
import { auditCertAccess } from "../../security/CertAccessAudit.js";
import { getSerproConfig } from "./SerproConfig.js";

const APP_SETTING_KEY = "serpro_runtime_settings";
const SERPRO_DB_CERT_STORAGE_KEY = "db:serpro-pfx";

function normalizeCron(value) {
  const raw = String(value || "").trim();
  return raw || "0 7 5 * *";
}

function clampInt(value, min, max, fallback) {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

// Extrai dia do mês de uma cron expression (campo 3). Default 5.
function parseDayFromCron(cronStr) {
  const parts = String(cronStr || "").trim().split(/\s+/);
  if (parts.length < 5) return 5;
  const dayField = parts[2];
  const n = Number(dayField);
  return Number.isFinite(n) ? clampInt(n, 1, 31, 5) : 5;
}

// Extrai hora de uma cron expression (campo 2). Default 7.
function parseHourFromCron(cronStr) {
  const parts = String(cronStr || "").trim().split(/\s+/);
  if (parts.length < 5) return 7;
  const hourField = parts[1];
  const n = Number(hourField);
  return Number.isFinite(n) ? clampInt(n, 0, 23, 7) : 7;
}

function resolveFetchDay(stored) {
  if (stored.fetchDay != null) return clampInt(stored.fetchDay, 1, 31, 5);
  return parseDayFromCron(stored.fetchCron);
}

function resolveFetchHour(stored) {
  if (stored.fetchHour != null) return clampInt(stored.fetchHour, 0, 23, 7);
  return parseHourFromCron(stored.fetchCron);
}

// Q40: cron próprio de confirmação de pagamento (PAGTOWEB). Independente da captura (fetch*).
function resolvePaymentConfirmationEnabled(stored) {
  return stored.paymentConfirmationEnabled === true;
}

function resolvePaymentConfirmationDay(stored) {
  return clampInt(stored.paymentConfirmationDay, 1, 31, 10);
}

function resolvePaymentConfirmationHour(stored) {
  return clampInt(stored.paymentConfirmationHour, 0, 23, 8);
}

// Uma agenda mensal autoriza somente o dia escolhido, sem tentativas em dias extras.
function deriveMonthlyCron(day, hour) {
  return `0 ${hour} ${day} * *`;
}

// Vocabulário REAL do SERPRO — o mesmo das "Funções em lote" (OP_DEFS no frontend).
// PIS/COFINS/CSLL/IRPJ NÃO entram aqui: não existem como consulta separada. Os quatro vêm
// juntos de uma única chamada (a do `presumido`, Consultar Declaração Completa DCTFWeb) e são
// separados localmente por código de receita — ver parseDctfwebDeclaracao.js.
export const ROTINA_KEYS = ["das", "inss", "extrato", "presumido", "parcelamento", "pagamento", "conferencia"];

export const AGENDA_KEYS = [...ROTINA_KEYS, "avisos_guias_whatsapp", "simples_coleta_calculo", "simples_envio_guias", "coleta_documental_adn"];

// Sugestões de preenchimento não autorizam execução nem herdam a agenda global.
const SUGESTOES_POR_ROTINA = { simples_envio_guias: { day: 1, hour: 8 }, simples_coleta_calculo: { day: 8, hour: 7 }, avisos_guias_whatsapp: { day: 1, hour: 8 }, conferencia: { day: 1, hour: 6 }, pagamento: { day: 10, hour: 8 } };
const objeto = value => value != null && typeof value === "object" && !Array.isArray(value);
function inteiroExplicito(value, min, max) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
function frequenciaValida(key, value) {
  if (key === "simples_coleta_calculo") return value === "DAILY_UNTIL_DAY";
  if (["avisos_guias_whatsapp", "simples_envio_guias", "coleta_documental_adn"].includes(key)) return value === undefined || value === "DAILY";
  return value === undefined || value === "MONTHLY" || (key === "pagamento" && value === "DAILY");
}
function resolveRotinas(stored) {
  const salvas = objeto(stored.rotinas) ? stored.rotinas : {};
  return Object.fromEntries(AGENDA_KEYS.map(key => {
    const salva = objeto(salvas[key]) ? salvas[key] : {};
    const sugestao = SUGESTOES_POR_ROTINA[key] || { day: 5, hour: 7 };
    const diaSalvo = inteiroExplicito(salva.day, key === "simples_coleta_calculo" ? 8 : 1, key === "simples_coleta_calculo" ? 8 : 31);
    const horaSalva = inteiroExplicito(salva.hour, 0, key === "simples_coleta_calculo" ? 11 : 23);
    const day = diaSalvo ?? sugestao.day, hour = horaSalva ?? sugestao.hour;
    const frequency = key === "simples_coleta_calculo" ? "DAILY_UNTIL_DAY" : ["avisos_guias_whatsapp", "simples_envio_guias", "coleta_documental_adn"].includes(key) || (key === "pagamento" && salva.frequency === "DAILY") ? "DAILY" : "MONTHLY";
    return [key, { enabled: salva.enabled === true && diaSalvo !== null && horaSalva !== null && frequenciaValida(key, salva.frequency),
      day, hour, frequency, timeZone: "America/Sao_Paulo",
      ...(key === 'coleta_documental_adn' ? { revision: salva.revision ?? null } : {}),
      cron: frequency === "DAILY_UNTIL_DAY" ? `0 ${hour} 1-8 * *` : frequency === "DAILY" ? `0 ${hour} * * *` : deriveMonthlyCron(day, hour) }];
  }));
}
function erroAgenda(key, field) {
  return Object.assign(new Error(`Confira a configuração da rotina ${key}: ${field}.`), { code: "SERPRO_ROTINA_AGENDA_INVALIDA", status: 400, rotina: key, campo: field });
}
function atualizarRotinas(stored, input) {
  if (input.rotinas === undefined) return stored.rotinas;
  if (!objeto(input.rotinas)) throw erroAgenda("rotinas", "informe um objeto de rotinas");
  const next = objeto(stored.rotinas) ? { ...stored.rotinas } : {};
  for (const [key, entrada] of Object.entries(input.rotinas)) {
    if (key === 'coleta_documental_adn') throw erroAgenda(key, 'use o salvamento exclusivo e versionado da coleta documental');
    if (!AGENDA_KEYS.includes(key)) throw erroAgenda(key, "rotina desconhecida");
    if (!objeto(entrada)) throw erroAgenda(key, "configuração inválida");
    const atual = objeto(next[key]) ? next[key] : {};
    const merged = { ...atual };
    if (entrada.enabled !== undefined) {
      if (typeof entrada.enabled !== "boolean") throw erroAgenda(key, "enabled deve ser verdadeiro ou falso");
      merged.enabled = entrada.enabled;
    }
    for (const [field, min, max] of [["day", 1, 31], ["hour", 0, 23]]) {
      if (entrada[field] === undefined) continue;
      const n = inteiroExplicito(entrada[field], min, max);
      if (n === null) throw erroAgenda(key, field === "day" ? "dia deve ser um inteiro entre 1 e 31" : "hora deve ser um inteiro entre 0 e 23");
      merged[field] = n;
    }
    if (entrada.frequency !== undefined) {
      if (!frequenciaValida(key, entrada.frequency)) throw erroAgenda(key, "frequência inválida");
      merged.frequency = entrada.frequency;
    }
    if (merged.enabled === true && (inteiroExplicito(merged.day, 1, 31) === null || inteiroExplicito(merged.hour, 0, 23) === null || !frequenciaValida(key, merged.frequency))) {
      throw erroAgenda(key, "habilitar exige dia e hora válidos explicitamente informados");
    }
    if (key === "simples_coleta_calculo" && ((merged.day !== undefined && merged.day !== 8) || (merged.hour !== undefined && merged.hour > 11))) throw erroAgenda(key, "coleta exige dias 1 a 8 e horário matinal entre 0 e 11");
    next[key] = merged;
  }
  return next;
}

// A rota valida antes de mudar a seleção das empresas. Recebe dados persistidos,
// nunca as sugestões de formulário devolvidas por resolveRotinas.
export function validarAgendaRotinas(agenda, stored = {}) {
  return atualizarRotinas(stored, { rotinas: agenda });
}

function normalizeTimeout(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1000, parsed);
}

function getStoredValue(setting) {
  return setting?.value && typeof setting.value === "object" ? setting.value : {};
}

function normalizeUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function joinUrl(base, path) {
  const normalizedBase = normalizeUrl(base);
  const normalizedPath = String(path || "").trim();
  if (!normalizedBase) return "";
  if (!normalizedPath) return normalizedBase;
  if (/^https?:\/\//i.test(normalizedPath)) return normalizeUrl(normalizedPath);
  return `${normalizedBase}/${normalizedPath.replace(/^\/+/, "")}`;
}

function resolveStoredAuthUrl(stored, config) {
  if (stored.authUrl) return normalizeUrl(stored.authUrl);
  if (config.authUrl) return normalizeUrl(config.authUrl);
  const normalizedStoredBase = normalizeUrl(stored.baseUrl);
  const normalizedLegacyApiPath = String(stored.integraContadorPath || "").trim().replace(/^\/+/, "");
  if (!normalizedStoredBase) return "";
  if (normalizedLegacyApiPath && normalizedStoredBase.includes(normalizedLegacyApiPath)) return "";
  return joinUrl(normalizedStoredBase, stored.tokenPath || "");
}

function resolveStoredApiBaseUrl(stored, config) {
  if (stored.baseUrl) {
    const normalizedStoredBase = normalizeUrl(stored.baseUrl);
    const normalizedLegacyPath = String(stored.integraContadorPath || "").trim().replace(/^\/+/, "");
    if (normalizedLegacyPath && !normalizedStoredBase.includes(normalizedLegacyPath)) {
      return joinUrl(normalizedStoredBase, normalizedLegacyPath);
    }
    return normalizedStoredBase;
  }
  return normalizeUrl(config.baseUrl);
}

function parsePfxExpiry(pfxBuffer, password) {
  try {
    const p12Asn1 = forge.asn1.fromDer(pfxBuffer.toString("binary"));
    const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password);
    const certBag = p12.getBags({ bagType: forge.pki.oids.certBag })?.[forge.pki.oids.certBag]?.[0];
    const cert = certBag?.cert;
    if (!cert || !cert.validity?.notAfter) return null;
    return cert.validity.notAfter;
  } catch {
    return null;
  }
}

function parsePfxDocument(pfxBuffer, password) {
  try {
    const p12Asn1 = forge.asn1.fromDer(pfxBuffer.toString("binary"));
    const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password);
    const certBag = p12.getBags({ bagType: forge.pki.oids.certBag })?.[forge.pki.oids.certBag]?.[0];
    const cert = certBag?.cert;
    const attributes = Array.isArray(cert?.subject?.attributes) ? cert.subject.attributes : [];
    const candidates = [
      ...attributes
        .filter((item) => item?.name === "serialNumber" || item?.type === "2.5.4.5")
        .map((item) => item?.value),
      ...attributes
        .filter((item) => item?.name === "commonName" || item?.shortName === "CN")
        .map((item) => item?.value),
      ...attributes
        .filter((item) => item?.name === "organizationalUnitName" || item?.shortName === "OU")
        .map((item) => item?.value),
    ];

    for (const candidate of candidates) {
      const matches = String(candidate || "").match(/\d{14}/g);
      const raw = matches?.[matches.length - 1] || "";
      if (raw.length === 14) return raw;
    }

    return null;
  } catch {
    return null;
  }
}

// Mesma resolução da agenda pública, sem ler/descriptografar credenciais.
export function resolverAutorizacaoRotinaDas(stored = {}) {
  return { enabled: stored.enabled ?? getSerproConfig().enabled, agenda: resolveRotinas(stored).das };
}

export async function getSerproRuntimeSettings() {
  const coletaAdn = await prisma.appSetting.findUnique({ where: { key: 'coleta_documental_adn_agenda' } });
  const config = getSerproConfig();
  const setting = await prisma.appSetting.findUnique({ where: { key: APP_SETTING_KEY } });
  const stored = getStoredValue(setting);
  const consumerSecret = stored.consumerSecretEnc
    ? await decryptSecret(stored.consumerSecretEnc)
    : String(config.consumerSecret || "");

  return {
    enabled: stored.enabled ?? config.enabled,
    environment: String(stored.environment || config.environment || "homolog"),
    authUrl: resolveStoredAuthUrl(stored, config),
    baseUrl: resolveStoredApiBaseUrl(stored, config),
    consumerKey: String(stored.consumerKey || config.consumerKey || ""),
    consumerSecret,
    consumerSecretConfigured: Boolean(stored.consumerSecretEnc || config.consumerSecret),
    scope: String(stored.scope || config.scope || ""),
    timeoutMs: normalizeTimeout(stored.timeoutMs, config.timeoutMs),
    fetchDay: resolveFetchDay(stored),
    fetchHour: resolveFetchHour(stored),
    fetchCron: deriveMonthlyCron(resolveFetchDay(stored), resolveFetchHour(stored)),
    // Q40: cron próprio de confirmação de pagamento (dia/hora configuráveis + on/off).
    paymentConfirmationEnabled: resolvePaymentConfirmationEnabled(stored),
    paymentConfirmationDay: resolvePaymentConfirmationDay(stored),
    paymentConfirmationHour: resolvePaymentConfirmationHour(stored),
    paymentConfirmationCron: deriveMonthlyCron(resolvePaymentConfirmationDay(stored), resolvePaymentConfirmationHour(stored)),
    // Agenda por rotina (das|inss|extrato|presumido|parcelamento|pagamento). QUEM faz cada
    // rotina fica no model CompanyRotina — aqui é só QUANDO.
    rotinas: resolveRotinas({ ...stored, rotinas: { ...stored.rotinas, coleta_documental_adn: coletaAdn?.value ?? {} } }),
    certificate: {
      hasCertificate: Boolean(stored.certPfxBase64 || stored.certStorageKey),
      storageKey: stored.certStorageKey || (stored.certPfxBase64 ? SERPRO_DB_CERT_STORAGE_KEY : null),
      originalName: stored.certOriginalName || null,
      uploadedAt: stored.certUploadedAt || null,
      expiresAt: stored.certExpiresAt || null,
      document: stored.certDocument || null,
      passwordConfigured: Boolean(stored.certPasswordEnc),
    },
    source: {
      usingEnvAuthUrl: !stored.authUrl && Boolean(config.authUrl),
      usingEnvBaseUrl: !stored.baseUrl && Boolean(config.baseUrl),
      usingEnvConsumerKey: !stored.consumerKey && Boolean(config.consumerKey),
      usingEnvConsumerSecret: !stored.consumerSecretEnc && Boolean(config.consumerSecret),
    },
  };
}

export async function getResolvedSerproCredentials() {
  const setting = await prisma.appSetting.findUnique({ where: { key: APP_SETTING_KEY } });
  const stored = getStoredValue(setting);
  const settings = await getSerproRuntimeSettings();
  const certPassword = settings.certificate.passwordConfigured
    ? await decryptSecret(stored.certPasswordEnc)
    : null;
  const credentials = {
    enabled: Boolean(settings.enabled),
    environment: settings.environment,
    authUrl: settings.authUrl,
    baseUrl: settings.baseUrl,
    consumerKey: settings.consumerKey,
    consumerSecret: settings.consumerSecret,
    scope: settings.scope,
    timeoutMs: settings.timeoutMs,
    fetchDay: settings.fetchDay,
    fetchHour: settings.fetchHour,
    fetchCron: settings.fetchCron,
    certificate: {
      ...settings.certificate,
      pfxBase64: stored.certPfxBase64 || null,
      password: certPassword,
    },
  };

  if (!credentials.enabled) {
    const err = new Error("serpro_pgdasd_disabled");
    err.code = "SERPRO_PGDASD_DISABLED";
    throw err;
  }
  if (!credentials.baseUrl) {
    const err = new Error("serpro_base_url_not_configured");
    err.code = "SERPRO_BASE_URL_NOT_CONFIGURED";
    throw err;
  }
  if (!credentials.authUrl) {
    const err = new Error("serpro_auth_url_not_configured");
    err.code = "SERPRO_AUTH_URL_NOT_CONFIGURED";
    throw err;
  }
  if (!credentials.consumerKey) {
    const err = new Error("serpro_consumer_key_not_configured");
    err.code = "SERPRO_CONSUMER_KEY_NOT_CONFIGURED";
    throw err;
  }
  if (!credentials.consumerSecret) {
    const err = new Error("serpro_consumer_secret_not_configured");
    err.code = "SERPRO_CONSUMER_SECRET_NOT_CONFIGURED";
    throw err;
  }

  // Q30: trilha de auditoria (best-effort) quando a senha do cert do escritório foi descriptografada.
  if (credentials.certificate?.passwordConfigured) {
    await auditCertAccess({ certKind: "OFFICE_SERPRO", action: "DECRYPT", consumer: "getResolvedSerproCredentials" });
  }

  return credentials;
}

export async function updateSerproRuntimeSettings(input = {}) {
  const setting = await prisma.appSetting.findUnique({ where: { key: APP_SETTING_KEY } });
  const stored = getStoredValue(setting);
  const config = getSerproConfig();

  // Resolve fetchDay/fetchHour priorizando entrada explícita; cai pra stored, e por
  // último deriva do fetchCron salvo (compat com bancos antigos).
  const nextFetchDay = input.fetchDay !== undefined
    ? clampInt(input.fetchDay, 1, 31, 5)
    : resolveFetchDay(stored);
  const nextFetchHour = input.fetchHour !== undefined
    ? clampInt(input.fetchHour, 0, 23, 7)
    : resolveFetchHour(stored);

  // Q40: cron de confirmação de pagamento (independente do fetch*).
  const nextPaymentEnabled = input.paymentConfirmationEnabled !== undefined
    ? Boolean(input.paymentConfirmationEnabled)
    : resolvePaymentConfirmationEnabled(stored);
  const nextPaymentDay = input.paymentConfirmationDay !== undefined
    ? clampInt(input.paymentConfirmationDay, 1, 31, 10)
    : resolvePaymentConfirmationDay(stored);
  const nextPaymentHour = input.paymentConfirmationHour !== undefined
    ? clampInt(input.paymentConfirmationHour, 0, 23, 8)
    : resolvePaymentConfirmationHour(stored);

  // Valida a agenda salva, nunca as sugestões devolvidas para o formulário.
  const nextRotinas = atualizarRotinas(stored, input);

  const next = {
    ...stored,
    enabled: input.enabled === undefined ? stored.enabled ?? config.enabled ?? false : Boolean(input.enabled),
    environment: input.environment === undefined ? stored.environment || "homolog" : String(input.environment || "homolog").trim().toLowerCase(),
    authUrl: input.authUrl === undefined ? resolveStoredAuthUrl(stored, { authUrl: "", baseUrl: "" }) : normalizeUrl(input.authUrl),
    baseUrl: input.baseUrl === undefined ? resolveStoredApiBaseUrl(stored, { baseUrl: "" }) : normalizeUrl(input.baseUrl),
    consumerKey: input.consumerKey === undefined ? stored.consumerKey || "" : String(input.consumerKey || "").trim(),
    scope: input.scope === undefined ? stored.scope || "" : String(input.scope || "").trim(),
    timeoutMs: input.timeoutMs === undefined ? normalizeTimeout(stored.timeoutMs, 30000) : normalizeTimeout(input.timeoutMs, 30000),
    fetchDay: nextFetchDay,
    fetchHour: nextFetchHour,
    // Q54: fetchCron derivado = mensal no dia+hora escolhidos — não armazena cron arbitrário.
    fetchCron: deriveMonthlyCron(nextFetchDay, nextFetchHour),
    // Q40: cron próprio de confirmação de pagamento.
    paymentConfirmationEnabled: nextPaymentEnabled,
    paymentConfirmationDay: nextPaymentDay,
    paymentConfirmationHour: nextPaymentHour,
    ...(nextRotinas === undefined ? {} : { rotinas: nextRotinas }),
  };

  if (input.consumerSecret !== undefined) {
    const nextSecret = String(input.consumerSecret || "").trim();
    if (nextSecret) {
      next.consumerSecretEnc = await encryptSecret(nextSecret);
    }
  }

  await prisma.appSetting.upsert({
    where: { key: APP_SETTING_KEY },
    create: { key: APP_SETTING_KEY, value: next },
    update: { value: next },
  });

  return getSerproRuntimeSettings();
}

export async function uploadSerproCertificate({ file, password }) {
  if (!file?.buffer) {
    const err = new Error("pfx_required");
    err.code = "PFX_REQUIRED";
    throw err;
  }
  if (!password) {
    const err = new Error("password_required");
    err.code = "PASSWORD_REQUIRED";
    throw err;
  }

  const setting = await prisma.appSetting.findUnique({ where: { key: APP_SETTING_KEY } });
  const stored = getStoredValue(setting);
  const previousStorageKey = stored.certStorageKey || null;
  const expiresAt = parsePfxExpiry(file.buffer, password);
  const now = new Date();

  const next = {
    ...stored,
    // First-time setup usually starts with the certificate upload. If the office
    // has not explicitly disabled the integration, enable it automatically.
    enabled: stored.enabled ?? true,
    certStorageKey: SERPRO_DB_CERT_STORAGE_KEY,
    certPfxBase64: (await encryptBytes(file.buffer)).toString("base64"), // Q30/Q35: PFX cifrado em repouso

    certOriginalName: String(file.originalname || "certificado-serpro.pfx"),
    certPasswordEnc: await encryptSecret(password),
    certUploadedAt: now.toISOString(),
    certExpiresAt: expiresAt ? expiresAt.toISOString() : null,
    certDocument: parsePfxDocument(file.buffer, password),
  };

  await prisma.appSetting.upsert({
    where: { key: APP_SETTING_KEY },
    create: { key: APP_SETTING_KEY, value: next },
    update: { value: next },
  });

  if (previousStorageKey && !isDatabaseCertificateStorageKey(previousStorageKey)) {
    try {
      deleteCompanyPfx(previousStorageKey);
    } catch {
      // best effort
    }
  }

  await auditCertAccess({ certKind: "OFFICE_SERPRO", action: "UPLOAD", consumer: "uploadSerproCertificate" });
  return getSerproRuntimeSettings();
}

export async function deleteSerproCertificate() {
  const setting = await prisma.appSetting.findUnique({ where: { key: APP_SETTING_KEY } });
  const stored = getStoredValue(setting);
  const previousStorageKey = stored.certStorageKey || null;
  const next = {
    ...stored,
    certStorageKey: null,
    certPfxBase64: null,
    certOriginalName: null,
    certPasswordEnc: null,
    certUploadedAt: null,
    certExpiresAt: null,
    certDocument: null,
  };

  await prisma.appSetting.upsert({
    where: { key: APP_SETTING_KEY },
    create: { key: APP_SETTING_KEY, value: next },
    update: { value: next },
  });

  let deletedFile = false;
  if (previousStorageKey && !isDatabaseCertificateStorageKey(previousStorageKey)) {
    try {
      deletedFile = deleteCompanyPfx(previousStorageKey);
    } catch {
      deletedFile = false;
    }
  }

  await auditCertAccess({ certKind: "OFFICE_SERPRO", action: "DELETE", consumer: "deleteSerproCertificate" });
  return {
    deletedFile,
    settings: await getSerproRuntimeSettings(),
  };
}

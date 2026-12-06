import { mockLerAgendaEventos, mockSalvarAgendaEventos } from './agendaEventosMock';
const copy = value => JSON.parse(JSON.stringify(value));
const keys = ["das", "inss", "extrato", "presumido", "parcelamento", "pagamento", "conferencia", "avisos_guias_whatsapp", "simples_coleta_calculo", "simples_envio_guias", "coleta_documental_adn"];
const labels = ["DAS", "INSS", "Extrato", "Presumido", "Parcelamento", "Pagamento", "Conferência ADN", "Lembretes de guias no WhatsApp", "Coleta e cálculo do Simples", "Envio automático de guias", "Coleta documental ADN diária"];
let savedCompanies = null;
let pausa = { paused: false, version: 0, legacy: true, reason: null, actor: null, changedAt: null, resumedAt: null };
export function mockLerPausaCicloFiscal() { return { ok: true, policy: copy(pausa) }; }
export function mockSalvarPausaCicloFiscal(input) {
  if (input.version !== pausa.version) throw new Error('A configuração mudou. Atualize antes de confirmar.');
  if (typeof input.paused !== 'boolean' || !input.reason?.trim() || input.reason.trim().length > 1000) throw new Error('Informe motivo válido.');
  if (input.paused !== pausa.paused) {
    const changedAt = new Date().toISOString();
    pausa = { paused: input.paused, version: pausa.version + 1, reason: input.reason.trim(), actor: { id: 'demo', name: 'Demonstração' }, changedAt, resumedAt: input.paused ? pausa.resumedAt : changedAt, legacy: false };
  }
  return mockLerPausaCicloFiscal();
}
let agenda = Object.fromEntries(keys.map(key => [key, { enabled: key !== "avisos_guias_whatsapp", day: key === "conferencia" ? 1 : 10,
  hour: ["pagamento", "avisos_guias_whatsapp"].includes(key) ? 8 : 7, frequency: key === "avisos_guias_whatsapp" ? "DAILY" : "MONTHLY", timeZone: "America/Sao_Paulo" }]));
agenda.simples_envio_guias = { enabled: false, frequency: 'DAILY', day: 1, hour: 8, timeZone: 'America/Sao_Paulo' };
agenda.simples_coleta_calculo = { enabled: false, frequency: 'DAILY_UNTIL_DAY', day: 8, hour: 7, timeZone: 'America/Sao_Paulo' };
agenda.coleta_documental_adn = { enabled: false, frequency: 'DAILY', day: 1, hour: 7, revision: null, timeZone: 'America/Sao_Paulo' };

export function mockExecucoesRotinas() {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(now).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  return keys.map(routine => {
    const cfg = agenda[routine];
    const lastDay = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
    let next = new Date(Date.UTC(parts.year, parts.month - 1, cfg.frequency === "DAILY" ? parts.day : Math.min(cfg.day, lastDay), cfg.hour + 3));
    if (next <= now) next = cfg.frequency === "DAILY" ? new Date(+next + 86400000)
      : new Date(Date.UTC(parts.year, parts.month, Math.min(cfg.day, new Date(Date.UTC(parts.year, parts.month + 1, 0)).getUTCDate()), cfg.hour + 3));
    if (cfg.frequency === 'DAILY_UNTIL_DAY') {
      next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, cfg.hour + 3));
      if (next <= now) next = new Date(+next + 86400000);
      if (parts.day > 8 || next.getUTCDate() > 8) next = new Date(Date.UTC(parts.year, parts.month, 1, cfg.hour + 3));
    }
    const failed = routine === "parcelamento";
    return { routine, enabled: cfg.enabled, workerEnabled: true, integrationEnabled: true,
      alive: routine !== "conferencia", heartbeatAt: routine === "conferencia" ? null : now.toISOString(),
      nextAt: next.toISOString(), overdue: routine === "conferencia", retryExhausted: failed, maxAttempts: 1,
      lastRun: failed ? { status: "FAILED", attempts: 1, scheduledAt: new Date(+now - 3600000).toISOString(),
        finishedAt: new Date(+now - 1800000).toISOString(), result: { parcelaResults: [{ razao: "Empresa de demonstração", status: "erro", reason: "Procuração precisa ser conferida (simulação)." }] } }
        : routine === "pagamento" ? { status: "SUCCEEDED", attempts: 1, finishedAt: new Date(+now - 3600000).toISOString(), result: { results: [{ razao: "Empresa de demonstração", status: "Pagamento conferido (simulação)" }] } } : null };
  });
}

export function mockCarregarRotinas(companies) {
  return { ok: true, agendaEventos:mockLerAgendaEventos(), rotinas: keys.map((key, i) => ({ key, label: labels[i] })), agenda: copy(agenda),
    executions: mockExecucoesRotinas(), empresas: companies.map(c => {
      const regime = c.regimeTributario || c.tipoTributario || c.legacyCompany?.regimeTributario || null;
      return { companyId: c.companyId, razao: c.razao, cnpj: c.cnpj,
      status: "ATIVA", regime,
      envioGuias: savedCompanies?.find(e => e.companyId === c.companyId)?.envioGuias || { enabled: false },
      cicloSimples: savedCompanies?.find(e => e.companyId === c.companyId)?.cicloSimples || { enabled: false, fontes: [] },
      coletaDocumentalAdn: savedCompanies?.find(e => e.companyId === c.companyId)?.coletaDocumentalAdn || { enabled: false },
      rotinas: savedCompanies?.find(e => e.companyId === c.companyId)?.rotinas || { das: regime === 'SIMPLES', inss: true, extrato: regime === 'SIMPLES', presumido: regime === 'LUCRO_PRESUMIDO', parcelamento: regime === 'SIMPLES', pagamento: true, conferencia: true } }; }) };
}

export function mockSalvarRotinas(input) {
  if (input.coletaDocumentalAdn !== undefined) {
    const config = input.coletaDocumentalAdn;
    if (Object.keys(input).some(k => !['requestId', 'coletaDocumentalAdn'].includes(k)) || config.expectedRevision !== agenda.coleta_documental_adn.revision) throw Object.assign(new Error('Recarregue a agenda documental.'), { status: 409 });
    if (typeof config.enabled !== 'boolean' || !Number.isInteger(config.hour) || config.hour < 0 || config.hour > 23) throw Object.assign(new Error('Confira o horário.'), { status: 422 });
    agenda.coleta_documental_adn = { enabled: config.enabled, hour: config.hour, day: 1, frequency: 'DAILY', revision: crypto.randomUUID() };
    return { ok: true, coletaDocumentalAdn: copy(agenda.coleta_documental_adn) };
  }
  if(input.agendaEventos!==undefined){
    if(Object.keys(input).some(key=>!['requestId','agendaEventos'].includes(key))||!input.agendaEventos||Object.keys(input.agendaEventos).some(key=>!['expectedRevision','patch'].includes(key)))throw Object.assign(new Error('Salve os parâmetros separadamente da agenda.'),{status:422});
    return {ok:true,agendaEventos:mockSalvarAgendaEventos(null,{requestId:input.requestId,...input.agendaEventos})};
  }
  const envio = input.agenda?.simples_envio_guias;
  if (envio && (typeof envio.enabled !== 'boolean' || envio.frequency !== 'DAILY' || !Number.isInteger(envio.hour) || envio.hour < 0 || envio.hour > 23)) throw new Error('Envio de guias exige agenda diária válida.');
  const ciclo = input.agenda?.simples_coleta_calculo;
  if (ciclo && (typeof ciclo.enabled !== 'boolean' || ciclo.frequency !== 'DAILY_UNTIL_DAY' || ciclo.day !== 8 || !Number.isInteger(ciclo.hour) || ciclo.hour < 0 || ciclo.hour > 11)) throw new Error('Coleta do Simples exige coleta até o dia 8 e horário matinal.');
  agenda = { ...agenda, ...copy(input.agenda || {}) };
  if (Array.isArray(input.empresas)) savedCompanies = copy(input.empresas);
  return { ok: true, atualizadas: savedCompanies?.length || 0, agenda: copy(agenda) };
}

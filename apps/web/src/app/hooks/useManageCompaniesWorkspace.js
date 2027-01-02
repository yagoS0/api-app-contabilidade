import { avisosDeclaracaoLp } from '../../features/guides/lib/avisosDeclaracaoLp';
import { avisoGuiaExtrato, recusaExtrato, resultadoExtrato, resultadoPagamento, resultadoDocumento } from "../../features/fiscal/serpro/lib/consultaResultado";
import { useEffect, useRef, useState } from "react";
import { detalhesDaConfirmacaoDoResponsavel } from "../../lib/portal/responsavelCompartilhado";
import { useLocation, useNavigate } from "react-router-dom";
import { useCompanies } from "../../features/companies/list/hooks/useManageCompanies";
import { useCompanyGuides } from "../../features/guides/list/hooks/useManageCompanyGuides";
// ⚠ OS DOIS MAPAS SAÍRAM DAQUI (19/08/2026) e viraram `features/companies/detail/lib/rotasDaEmpresa.js`.
// Motivo: eles ganharam um SEGUNDO consumidor. A aba do header virou `<a href>` de verdade (para o
// Ctrl+clique abrir em nova guia), e o `href` tem de sair da MESMA fonte que a navegação usa —
// duas construções da mesma URL divergem na primeira correção, e aí o link leva a um lugar e o
// clique a outro. Os nomes e o conteúdo não mudaram; só o endereço.
import { SEGMENT_TO_TAB, TAB_TO_SEGMENT, companyTabPath } from "../../features/companies/detail/lib/rotasDaEmpresa";
// "Liberar ao cliente" com os dois canais (e-mail sempre; WhatsApp conforme o canal padrão da empresa).
import { liberarSelecao } from "../../features/guides/lib/liberarSelecao";
import {
  getInitialCompanyFormState,
  mapCompanyToEditForm,
  useCompanyForm,
} from "../../features/companies/form/hooks/useManageCompanyForm";

// Q8.C.3: tabs do CompanyDetail viraram sub-rotas — `companyDetailTab` agora é derivado da URL.
// Mantém a API legada `setCompanyDetailTab(name)` por compat — só faz navigate().
// Q17: competência default do dashboard = mês civil anterior.
function dashboardPrevMonth() {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * A EMPRESA da URL. `/companies/<id>/<aba>` → `<id>`; qualquer outra rota → "".
 *
 * ⚠ Isto conserta uma classe inteira de bug, não um caso: a ABA sempre veio da URL, mas a EMPRESA
 * era estado solto (`useCompanies`). Duas fontes de verdade para a mesma tela, e a URL mudava sem
 * o estado acompanhar — clicava-se numa empresa e aparecia outra, a anterior (ou a primeira da
 * carteira, por causa do auto-seleciona do `loadCompanies`). Acontecia em navegação por link,
 * botão voltar do browser e refresh.
 */
function deriveCompanyIdFromPath(pathname) {
  const m = String(pathname || "").match(/^\/companies\/([^/]+)/);
  const seg = m?.[1] || "";
  return seg && seg !== "new" ? seg : "";
}

function deriveCompanyDetailTab(pathname) {
  // Q17: Lançamentos é a aba default ao abrir uma empresa.
  const match = pathname.match(/^\/companies\/[^/]+\/([^/]+)/);
  // Default = Anotações: se a empresa tem alguma particularidade, ela precisa ser lida ANTES de
  // mexer em qualquer número. Antes o default era Lançamentos, e a anotação só era vista por quem
  // fosse procurá-la.
  if (!match) return "anotacoes";
  return SEGMENT_TO_TAB[match[1]] || "anotacoes";
}

export function useManageCompaniesWorkspace({ api, page, setPage, feedback, onInssSynced, onPgdasSynced, onGuidePaymentConfirmed, getCompetenciaAtual }) {
  const location = useLocation();
  const navigate = useNavigate();
  const telaAtual = useRef(location.key);
  telaAtual.current = location.key;
  const feedbackAtual = useRef(feedback);
  feedbackAtual.current = feedback;
  useEffect(() => { feedbackAtual.current.clearFeedback(); }, [location.key]);
  const companiesState = useCompanies();
  const guidesState = useCompanyGuides();
  const createCompanyForm = useCompanyForm(getInitialCompanyFormState());
  const editCompanyForm = useCompanyForm(getInitialCompanyFormState());

  // Q8.C.3: companyDetailTab derivado da URL. setCompanyDetailTab vira adapter pra navigate.
  const companyDetailTab = deriveCompanyDetailTab(location.pathname);

  // A URL MANDA na empresa, como já mandava na aba. Sem isto, as duas discordavam: a URL apontava
  // para uma empresa e a tela renderizava outra — a que estava no estado. Um `setSelectedCompanyId`
  // esquecido em qualquer ponto de navegação (link, voltar do browser, refresh) reproduzia o bug.
  const companyIdDaUrl = deriveCompanyIdFromPath(location.pathname);
  const empresaAtualGuias = useRef(null);
  empresaAtualGuias.current = page === "login" ? null : companyIdDaUrl || companiesState.selectedCompanyId;
  const leituraGuias = useRef(0);
  const cargaInicialGuias = useRef(false);
  const [empresaDasGuias, setEmpresaDasGuias] = useState(null);
  const guiasVigentes = useRef(null);
  guiasVigentes.current = { companyId: empresaDasGuias, guides: guidesState.guides, loading: guidesState.loadingGuides };
  const recalculoEmCurso = useRef(false);
  const envioGuiasEmCurso = useRef(false);
  const [envioGuiasProgresso, setEnvioGuiasProgresso] = useState(null);
  useEffect(() => {
    if (companyIdDaUrl && companyIdDaUrl !== companiesState.selectedCompanyId) {
      companiesState.setSelectedCompanyId(companyIdDaUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyIdDaUrl]);
  /**
   * Abre uma aba de uma empresa ESPECÍFICA. Use esta quando estiver trocando de empresa.
   *
   * ⚠ O `setCompanyDetailTab` abaixo resolve a empresa sozinho, e é aí que mora a armadilha: quem
   * fazia `setSelectedCompanyId(novaEmpresa)` e logo em seguida `setCompanyDetailTab("x")` navegava
   * para a empresa ANTERIOR — o `set` do React não é visível no mesmo closure, então a segunda
   * chamada ainda lia o valor velho. Era exatamente o "clico na ERISANGELA e abre a CHAYM".
   */
  function openCompanyTab(companyId, tab) {
    const segment = TAB_TO_SEGMENT[tab];
    if (!segment) {
      console.warn(`[openCompanyTab] tab desconhecida: ${tab}`);
      return;
    }
    if (!companyId) {
      console.warn("[openCompanyTab] sem companyId — não é possível navegar");
      return;
    }
    // ⚠ A URL SAI DE `companyTabPath`, o MESMO construtor que alimenta o `href` das abas do
    // header. Enquanto era uma template string aqui, havia duas construções da mesma URL: a
    // primeira correção numa delas faria o Ctrl+clique abrir uma tela e o clique normal outra.
    navigate(companyTabPath(companyId, tab));
  }

  function setCompanyDetailTab(tab) {
    // Resolve pela URL primeiro: ela é a fonte de verdade e nunca está atrasada em relação a um
    // `setState` que ainda não renderizou. O estado fica só como retaguarda para quem chama isto
    // de fora de uma página de empresa.
    openCompanyTab(companyIdDaUrl || companiesState.selectedCompanyId, tab);
  }
  const [submittingCompany, setSubmittingCompany] = useState(false);
  // Q17: competência do dashboard (default = mês anterior). Trocar recarrega a lista.
  const [dashboardCompetencia, setDashboardCompetenciaState] = useState(() => {
    const params = new URLSearchParams(location.search);
    const requested = location.pathname === '/companies' && (params.get('competencia') || params.get('operacoesCompetencia'));
    return /^20\d{2}-(0[1-9]|1[0-2])$/.test(requested || '') ? requested : dashboardPrevMonth();
  });
  const leituraEmpresas = useRef(0);
  const competenciaEmpresas = useRef(dashboardCompetencia);
  const contextoEmpresas = useRef(null);
  contextoEmpresas.current = { api, page, companyIdDaUrl };
  useEffect(() => () => { ++leituraEmpresas.current; }, [api]);
  function changeDashboardCompetencia(comp) {
    const next = comp || dashboardPrevMonth();
    competenciaEmpresas.current = next;
    setDashboardCompetenciaState(next);
    loadCompanies(next);
  }
  const [submittingCompanyEdit, setSubmittingCompanyEdit] = useState(false);
  const [jobEnabled, setJobEnabled] = useState(false);
  const [guideSettings, setGuideSettings] = useState(null);
  const [serproSettingsStatus, setSerproSettingsStatus] = useState("idle");
  const [serproSettingsError, setSerproSettingsError] = useState("");
  const settingsRead = useRef(0);
  const consultaGuiaAtiva = useRef(false);
  useEffect(() => () => { ++settingsRead.current; }, [api]);
  const [savingSerproSettings, setSavingSerproSettings] = useState(false);
  const [uploadingSerproCertificate, setUploadingSerproCertificate] = useState(false);
  const [deletingSerproCertificate, setDeletingSerproCertificate] = useState(false);
  const [checkingSerproProcuration, setCheckingSerproProcuration] = useState(false);
  const [capturingSerproPgdasd, setCapturingSerproPgdasd] = useState(false);
  const [syncingSerproPgdas, setSyncingSerproPgdas] = useState(false);
  const [capturingSerproLp, setCapturingSerproLp] = useState(false);
  const [syncingSerproInss, setSyncingSerproInss] = useState(false);
  const [recalcInssBusy, setRecalcInssBusy] = useState(false); // Q53: recálculo explícito do INSS na aba Guias
  const [liberarGuiasBusy, setLiberarGuiasBusy] = useState(false); // Portal Cliente (#3.1): liberar/revogar guias ao cliente
  const [serproProcurationStatus, setSerproProcurationStatus] = useState(null);
  const [serproWorkerStatus, setSerproWorkerStatus] = useState(null);
  const [runningSerproCron, setRunningSerproCron] = useState(false);
  const [serproCronRunResult, setSerproCronRunResult] = useState(null);
  const [pendingGuides, setPendingGuides] = useState([]);
  const [selectedPendingGuideIds, setSelectedPendingGuideIds] = useState([]);
  const [loadingPendingGuides, setLoadingPendingGuides] = useState(false);
  const [sendingSelectedPending, setSendingSelectedPending] = useState(false);
  const [uploadingCompanyGuide, setUploadingCompanyGuide] = useState(false);
  // Página "Envio de e-mails em lote"
  const [batchEmailReport, setBatchEmailReport] = useState(null);
  const [loadingBatchEmailReport, setLoadingBatchEmailReport] = useState(false);
  const [sendingBatchEmails, setSendingBatchEmails] = useState(false);
  const [batchEmailSendResult, setBatchEmailSendResult] = useState(null);
  // Status do plano de contas global — pré-requisito para criar empresas
  const [globalChartStatus, setGlobalChartStatus] = useState(null);

  const selectedCompany = companyIdDaUrl && companyIdDaUrl !== companiesState.selectedCompanyId
    ? null : companiesState.selectedCompany;
  const [companiesLoadStatus, setCompaniesLoadStatus] = useState("idle");
  const [companiesLoadError, setCompaniesLoadError] = useState("");

  async function loadCompanies(competenciaArg) {
    if (contextoEmpresas.current.page === 'login' || api !== contextoEmpresas.current.api) return;
    const competencia = competenciaArg || competenciaEmpresas.current;
    if (competencia !== competenciaEmpresas.current) return;
    const leitura = ++leituraEmpresas.current;
    const vigente = () => leitura === leituraEmpresas.current && api === contextoEmpresas.current.api
      && contextoEmpresas.current.page !== 'login' && competencia === competenciaEmpresas.current;
    companiesState.setLoadingCompanies(true);
    setCompaniesLoadStatus("loading");
    setCompaniesLoadError("");
    feedback.clearFeedback();
    try {
      const data = await api.listCompanies(competencia);
      if (!vigente()) return;
      companiesState.setCompanies(data);
      setCompaniesLoadStatus("ready");
      // ⚠ NUNCA auto-selecionar quando a URL já diz qual empresa é. Este atalho ("nenhuma
      // selecionada → pega a primeira da lista") era a causa direta do caso mais visível: abrir
      // `/companies/<X>/apuracao` por link ou refresh começa com o estado vazio, a lista carrega, e
      // o app escolhia a PRIMEIRA empresa da carteira — que não tem nada a ver com a URL. Fora de
      // uma página de empresa o atalho segue valendo, que é para o que ele existe.
      if (!contextoEmpresas.current.companyIdDaUrl && !companiesState.selectedCompanyId && data.length > 0) {
        companiesState.setSelectedCompanyId(data[0].companyId);
      }
    } catch (err) {
      if (!vigente()) return;
      setCompaniesLoadStatus("error");
      setCompaniesLoadError(err?.message || "Falha ao carregar empresas");
      feedback.setError(err?.message || "Falha ao carregar empresas");
    } finally {
      if (vigente()) companiesState.setLoadingCompanies(false);
    }
  }

  async function loadGuides(companyId = companiesState.selectedCompanyId, { background = false } = {}) {
    if (!companyId || companyId !== empresaAtualGuias.current) return;
    // Releituras de entrega preservam linhas, seleção e o desfecho do envio.
    // Não podem substituir a primeira carga de uma empresa ainda em andamento.
    if (background && (cargaInicialGuias.current || guiasVigentes.current?.loading)) return;
    const telaOrigem = telaAtual.current;
    const leitura = ++leituraGuias.current;
    const vigente = () => leitura === leituraGuias.current && companyId === empresaAtualGuias.current;
    if (!background) {
      cargaInicialGuias.current = true;
      guidesState.setLoadingGuides(true);
      feedback.clearFeedback();
    }
    try {
      const items = await api.getCompanyGuides(companyId);
      if (!vigente()) return;
      guidesState.setGuides(items);
      setEmpresaDasGuias(companyId);
      return { ok: true };
    } catch (err) {
      if (!vigente()) return;
      const error = err?.message || "Falha ao carregar guias";
      if (!background) {
        if (telaAtual.current === telaOrigem) feedback.setError(error);
        guidesState.setGuides([]);
        setEmpresaDasGuias(companyId);
      }
      return { ok: false, error };
    } finally {
      if (!background && vigente()) {
        cargaInicialGuias.current = false;
        guidesState.setLoadingGuides(false);
      }
    }
  }

  async function loadGuideSettings() {
    if (page === "login") return;
    const read = ++settingsRead.current;
    setSerproSettingsStatus("loading");
    setSerproSettingsError("");
    try {
      const settings = await api.getSerproSettings();
      if (read !== settingsRead.current) return;
      if (!settings || typeof settings.enabled !== "boolean") throw new Error("Resposta de configuração incompleta.");
      setGuideSettings(settings);
      setJobEnabled(settings.enabled);
      setSerproSettingsStatus("ready");
    } catch (err) {
      if (read !== settingsRead.current) return;
      setSerproSettingsStatus("error");
      setSerproSettingsError(err?.message || "Não foi possível verificar a configuração SERPRO.");
    }
  }

  async function loadSerproWorkerStatus() {
    if (page === "login") return null;
    try {
      const payload = await api.getSerproStatus();
      setSerproWorkerStatus(payload || null);
      return payload || null;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao carregar status do worker SERPRO.");
      return null;
    }
  }

  // Dispara manualmente o cron SERPRO (DAS PGDAS-D + INSS DCTFWeb).
  // Mesmo fluxo que o cron automático rodaria, mas iniciado pelo botão.
  async function handleRunSerproCron(input = {}) {
    if (page === "login") return null;
    setRunningSerproCron(true);
    feedback.clearFeedback();
    try {
      const result = await api.runSerproCron(input);
      setSerproCronRunResult(result || null);
      feedback.setMessage("Retorno da captura recebido. Confira os resultados.");
      // atualiza o card "última execução" automaticamente
      await loadSerproWorkerStatus();
      return result;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao executar cron SERPRO.");
      setSerproCronRunResult(null);
      return null;
    } finally {
      setRunningSerproCron(false);
    }
  }

  // Carrega a matriz "empresa × tipo de guia" para a página de envio em lote.
  async function handleLoadBatchEmailReport(competencia, { preservarFeedback = false } = {}) {
    if (page === "login") return null;
    setLoadingBatchEmailReport(true);
    if (!preservarFeedback) feedback.clearFeedback();
    try {
      const result = await api.getBatchEmailReport(competencia);
      setBatchEmailReport(result || null);
      return result;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao carregar matriz de envio em lote.");
      setBatchEmailReport(null);
      return null;
    } finally {
      setLoadingBatchEmailReport(false);
    }
  }

  // Dispara envio em lote de 1 e-mail por empresa (com todas as guias da competência anexadas).
  async function handleSendBatchEmails(items) {
    if (page === "login" || !Array.isArray(items) || !items.length) return null;
    setSendingBatchEmails(true);
    setBatchEmailSendResult(null);
    feedback.clearFeedback();
    try {
      const result = await api.sendBatchEmails(items);
      setBatchEmailSendResult(result || null);
      const sent = Number(result?.sent || 0);
      if (sent > 0) {
        const incompleto = [...(batchEmailReport?.simples || []), ...(batchEmailReport?.presumidos || []), ...(batchEmailReport?.outros || [])]
          .some((r) => items.some((it) => it.portalClientId === r.portalClientId) && r.faltantes?.length);
        feedback.setMessage(`${sent} e-mail${sent === 1 ? "" : "s"} enviado${sent === 1 ? "" : "s"}.${incompleto ? " Há parcelas sem guia: o lote continua incompleto." : ""}`);
      } else {
        feedback.setError("Nenhum e-mail foi enviado.");
      }
      const falhas = (result?.results || []).filter((r) => !r.ok);
      if (falhas.length) feedback.setError(`${falhas.length} empresa(s) sem envio: ${falhas.map((r) => r.message || r.error).join("; ")}`);
      // Recarrega o report para refletir o novo estado (linhas enviadas somem).
      if (batchEmailReport?.competencia) {
        await handleLoadBatchEmailReport(batchEmailReport.mesVencimento ? { mesVencimento: batchEmailReport.mesVencimento, competencia: batchEmailReport.competenciaFiltro } : batchEmailReport.competencia, { preservarFeedback: true });
      }
      return result;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao enviar e-mails em lote.");
      return null;
    } finally {
      setSendingBatchEmails(false);
    }
  }

  async function handleSaveSerproSettings(input) {
    if (!guideSettings || serproSettingsStatus !== "ready") return false;
    const read = ++settingsRead.current;
    setSavingSerproSettings(true);
    feedback.clearFeedback();
    try {
      const payload = await api.updateSerproSettings(input);
      if (read !== settingsRead.current) return false;
      if (!payload?.settings || typeof payload.settings.enabled !== "boolean") {
        await loadGuideSettings();
        return false;
      }
      setGuideSettings(payload.settings);
      setSerproSettingsStatus("ready");
      feedback.setMessage("Configuração SERPRO salva com sucesso.");
      return true;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao salvar configuração SERPRO.");
      return false;
    } finally {
      setSavingSerproSettings(false);
    }
  }

  async function handleUploadSerproCertificate({ file, password }) {
    if (!file || !password) {
      feedback.setError("Selecione o certificado e informe a senha.");
      return false;
    }
    setUploadingSerproCertificate(true);
    feedback.clearFeedback();
    try {
      await api.uploadSerproCertificate({ file, password });
      feedback.setMessage("Certificado SERPRO enviado com sucesso.");
      await loadGuideSettings();
      return true;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao enviar certificado SERPRO.");
      return false;
    } finally {
      setUploadingSerproCertificate(false);
    }
  }

  async function handleDeleteSerproCertificate() {
    setDeletingSerproCertificate(true);
    feedback.clearFeedback();
    try {
      await api.deleteSerproCertificate();
      feedback.setMessage("Certificado SERPRO removido.");
      await loadGuideSettings();
    } catch (err) {
      feedback.setError(err?.message || "Falha ao remover certificado SERPRO.");
    } finally {
      setDeletingSerproCertificate(false);
    }
  }

  async function loadSerproCompanyProcuration(companyId) {
    if (!companyId) {
      setSerproProcurationStatus(null);
      return null;
    }
    try {
      const payload = await api.getSerproCompanyProcuration(companyId);
      setSerproProcurationStatus(payload?.result || null);
      return payload?.result || null;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao carregar status da procuração SERPRO.");
      return null;
    }
  }

  async function handleCheckSerproProcuration(companyId, input = {}) {
    if (!companyId) {
      feedback.setError("Selecione uma empresa para consultar a procuração.");
      return false;
    }
    setCheckingSerproProcuration(true);
    feedback.clearFeedback();
    try {
      const payload = await api.checkSerproCompanyProcuration(companyId, input);
      setSerproProcurationStatus(payload?.result || null);
      feedback.setMessage("Procuração SERPRO consultada com sucesso.");
      return true;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao consultar procuração SERPRO.");
      return false;
    } finally {
      setCheckingSerproProcuration(false);
    }
  }

  async function handleBuscarGuiaSerpro(tipo, companyId, competencia) {
    if (!["das", "inss"].includes(tipo) || consultaGuiaAtiva.current || !companyId || companyId !== empresaAtualGuias.current || !/^\d{4}-\d{2}$/.test(competencia || "")) return false;
    consultaGuiaAtiva.current = true;
    const tela = telaAtual.current;
    const vigente = () => companyId === empresaAtualGuias.current && tela === telaAtual.current;
    try {
      const response = tipo === "das"
        ? await api.captureSerproPgdasd(companyId, { competencia })
        : await api.syncSerproInss(companyId, { competencia });
      if (vigente()) {
        await loadGuides(companyId);
        if (vigente()) {
          const resultado = resultadoDocumento(tipo, response);
          const documentoConfirmado = response?.ok === true && (tipo === "inss"
            ? ["EMITTED", "REUSED"].includes(response?.result?.inss?.status)
            : response?.result?.guide?.status === "PROCESSED" && Boolean(response.result.guide.guideId || response.result.guide.id));
          if (!resultado.ok) feedback.setError(resultado.message);
          if (resultado.ok || (documentoConfirmado && response?.result?.warnings?.some(item => item?.code === "MES_FECHADO"))) {
            feedback.setMessage(mensagemDaGuia(response?.result, resultado.message, companyId));
          }
        }
      }
      return response;
    } catch (err) {
      if (vigente()) feedback.setError(err?.message || "Não foi possível consultar a guia.");
      return false;
    } finally {
      consultaGuiaAtiva.current = false;
    }
  }

  async function handleCaptureSerproPgdasd(companyId, input = {}) {
    if (!companyId) {
      feedback.setError("Selecione uma empresa para capturar a guia PGDAS-D.");
      return false;
    }
    setCapturingSerproPgdasd(true);
    feedback.clearFeedback();
    try {
      const payload = await api.captureSerproPgdasd(companyId, input);
      // ⚠ DEPOIS do reload: `loadGuides` abre com `feedback.clearFeedback()` e engolia esta
      // mensagem — o clique terminava mudo.
      if (companiesState.selectedCompanyId === companyId) {
        await loadGuides(companyId);
      }
      feedback.setMessage("Guia PGDAS-D capturada com sucesso.");
      return payload?.result || null;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao capturar guia PGDAS-D.");
      return false;
    } finally {
      setCapturingSerproPgdasd(false);
    }
  }

  async function handleSyncSerproPgdas(companyId, input = {}) {
    if (!companyId) {
      feedback.setError("Selecione uma empresa para sincronizar o PGDAS-D.");
      return false;
    }
    const competencia = String(input?.competencia || "").trim();
    if (!competencia) {
      feedback.setError("Informe a competência para sincronizar o PGDAS-D.");
      return false;
    }
    const telaInicio = telaAtual.current;
    const stillCurrent = () => telaAtual.current === telaInicio && (!getCompetenciaAtual || getCompetenciaAtual() === competencia);
    setSyncingSerproPgdas(true);
    feedback.clearFeedback();
    try {
      const payload = await api.syncPgdasCircular(companyId, competencia, {
        contratanteCnpj: input?.contratanteCnpj || undefined,
        atualizar: input?.atualizar === true,
      });
      const resumo = resultadoExtrato(payload);
      if (stillCurrent() && typeof onPgdasSynced === "function") {
        try {
          await onPgdasSynced(companyId, payload?.result || null);
        } catch {
          // best-effort refresh
        }
      }
      if (stillCurrent()) {
        if (resumo.ok) feedback.setMessage(resumo.message);
        else feedback.setError(resumo.message);
      }
      return { ...payload?.result, ...resumo };
    } catch (err) {
      const recusa = recusaExtrato(err);
      if (stillCurrent()) feedback.setError(recusa?.message || err?.message || "Falha ao sincronizar o PGDAS-D.");
      return recusa || false;
    } finally {
      setSyncingSerproPgdas(false);
    }
  }

  /**
   * Busca os tributos do Lucro Presumido da competência (PIS, COFINS, IRPJ e CSLL numa consulta).
   *
   * Espelha `handleSyncSerproPgdas` de propósito: mesmo feedback, mesmo refresh. Antes disto o
   * único caminho era `runSerproOp("presumido")`, da página Consultas — que devolve `{ok,message}`
   * e não toca no feedback nem recarrega a tela da empresa.
   *
   * "DCTFWeb ainda não transmitida" é estado NORMAL, não erro: a rota devolve 200 com `ok:false`,
   * e tratar isso como falha faria o contador procurar problema onde não há.
   */
  async function handleCaptureSerproLp(companyId, input = {}) {
    if (!companyId) {
      feedback.setError("Selecione uma empresa para buscar os tributos do Presumido.");
      return { ok: false, tentativaEnviada: false };
    }
    const competencia = String(input?.competencia || "").trim();
    if (!competencia) {
      feedback.setError("Informe a competência para buscar os tributos do Presumido.");
      return { ok: false, tentativaEnviada: false };
    }
    const telaInicio = telaAtual.current;
    const stillCurrent = () => telaAtual.current === telaInicio && (!getCompetenciaAtual || getCompetenciaAtual() === competencia);
    setCapturingSerproLp(true);
    feedback.clearFeedback();
    try {
      const payload = await api.captureSerproLp(companyId, { competencia });
      if (payload?.ok === false) {
        if (stillCurrent()) feedback.setError(payload?.message || "Nada a buscar nesta competência.");
        return { ok: false, message: payload?.message || "Nada a buscar nesta competência.", tentativaEnviada: true, resultadoIncerto: false };
      }
      if (!payload?.result || !Array.isArray(payload.result.debitos)) throw new Error("Resposta sem confirmação. Confira os tributos antes de repetir a consulta paga.");
      const qtd = payload.result.debitos.length;
      if (stillCurrent() && typeof onPgdasSynced === "function") {
        try { await onPgdasSynced(companyId, payload?.result || null); } catch { /* best-effort */ }
      }
      const aviso = mensagemDaGuia(payload.result, qtd
        ? `Tributos do Presumido buscados: ${qtd} débito(s) na competência; confira as provisões.`
        : "Consulta feita, mas não havia débito nesta competência.", companyId, competencia);
      const indefinida = payload.result.skipped === "ordem_indefinida" || payload.result.warnings?.some(item => item?.code === "LP_ORDEM_DECLARACAO_INDEFINIDA");
      const message = indefinida && (aviso.texto || "Não foi possível identificar a declaração vigente.");
      if (stillCurrent()) feedback.setMessage(indefinida && !aviso.texto ? message : aviso);
      return { ...payload.result, ...(indefinida ? { ok: false, message } : {}), tentativaEnviada: payload.result.reutilizado !== true, resultadoIncerto: false };
    } catch (err) {
      if (stillCurrent()) feedback.setError(err?.message || "Falha ao buscar os tributos do Presumido.");
      return { ok: false, message: err?.message || "Falha ao buscar os tributos do Presumido.", tentativaEnviada: true, resultadoIncerto: true };
    } finally {
      setCapturingSerproLp(false);
    }
  }

  async function handleSyncSerproInss(companyId, input = {}) {
    if (!companyId) {
      feedback.setError("Selecione uma empresa para sincronizar o INSS.");
      return false;
    }
    const telaOrigem = telaAtual.current;
    const vigente = () => telaAtual.current === telaOrigem;
    setSyncingSerproInss(true);
    feedback.clearFeedback();
    try {
      const payload = await api.syncSerproInss(companyId, input);
      if (vigente() && typeof onInssSynced === "function") {
        try {
          await onInssSynced(companyId, payload?.result || null);
        } catch {
          // best-effort refresh
        }
      }
      if (vigente()) {
        const resultado = resultadoDocumento("inss", payload);
        if (!resultado.ok) feedback.setError(resultado.message);
        if (resultado.ok || (payload?.ok === true && ["EMITTED", "REUSED"].includes(payload?.result?.inss?.status) && payload?.result?.warnings?.some(item => item?.code === "MES_FECHADO"))) {
          feedback.setMessage(mensagemDaGuia(payload?.result, "INSS sincronizado com sucesso.", companyId));
        }
      }
      return payload?.result || null;
    } catch (err) {
      if (vigente()) feedback.setError(err?.message || "Falha ao sincronizar INSS.");
      return false;
    } finally {
      setSyncingSerproInss(false);
    }
  }

  // Q36: executa UMA operação SERPRO (das|inss|extrato|parcelamento|procuracao) para uma empresa
  // (e competência quando aplicável). Retorna { ok, message } SEM mexer no feedback global — a página
  // de configuração orquestra o loop (empresas × meses) e mostra o resultado por linha ao vivo.
  async function runSerproOp(op, companyId, competencia) {
    try {
      if (!companyId) return { ok: false, message: "Empresa não informada." };
      if (["conciliar", "das", "inss", "extrato", "presumido", "pagamento"].includes(op) && !/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia || "")) return { ok: false, message: "Informe uma competência válida." };
      switch (op) {
        case "procuracao": {
          const payload = await api.checkSerproCompanyProcuration(companyId, {});
          const procuracao = payload?.result;
          if (payload?.ok === false || !procuracao?.status) return { ok: false, message: payload?.message || "Procuração sem resultado confirmado." };
          return { ok: true, procuracao, message: procuracao?.status === "AUSENTE" ? "Sem procuração ativa. Regularize a autorização antes de conciliar." : "Procuração consultada." };
        }
        case "conciliar": {
          const payload = await api.syncPgdasCircular(companyId, competencia, { somenteDocumentos: true });
          const aviso = avisoGuiaExtrato(payload);
          if (aviso || payload?.ok === false) return { ok: false, message: aviso || payload?.message || "Documentação não confirmada. Confira o resultado na Apuração." };
          const circular = payload?.result?.circular;
          const completa = circular?.pgdasNumeroDeclaracao && circular?.pgdasDeclaracaoFileId && circular?.pgdasReciboFileId;
          return { ok: Boolean(completa), message: completa ? "Entrega confirmada; extrato e recibo disponíveis." : "Documentação não confirmada. Confira o resultado na Apuração." };
        }
        case "parcelamento":
        case "das":
        case "inss": {
          const r = op === "parcelamento" ? await api.captureSerproParcelamento(companyId)
            : op === "das" ? await api.captureSerproPgdasd(companyId, { competencia })
              : await api.syncSerproInss(companyId, { competencia });
          const resultado = resultadoDocumento(op, r);
          if (op === "parcelamento" || r?.ok !== true) return resultado;
          const mensagem = mensagemDaGuia(r.result, resultado.message, companyId);
          return { ...resultado, message: typeof mensagem === "string" ? mensagem : `${resultado.message} ${mensagem.texto}` };
        }
        case "extrato":
          return resultadoExtrato(await api.syncPgdasCircular(companyId, competencia, { atualizar: false }));
        case "presumido": {
          // Módulo Fiscal M2 — Lucro Presumido (DCTFWeb → provisão + split + reconciliação).
          const r = await api.captureSerproLp(companyId, { competencia });
          if (r?.ok === false) return { ok: false, message: r?.message || "DCTFWeb não transmitida" };
          if (!Array.isArray(r?.result?.debitos)) return { ok: false, message: "Resposta sem confirmação. Confira os tributos antes de repetir." };
          if (r.result.skipped === "ordem_indefinida" || r.result.warnings?.some(item => item?.code === "LP_ORDEM_DECLARACAO_INDEFINIDA")) {
            const aviso = mensagemDaGuia(r.result, "", companyId, competencia);
            return { ok: false, message: aviso.texto || "Não foi possível identificar a declaração vigente." };
          }
          const tot = r?.result?.totais?.principal;
          const reconciliacao = r.result.reconciliacao;
          const itens = reconciliacao?.reconciliacao;
          const confirmada = reconciliacao?.alerta === false && itens?.PIS?.status === "ok" && itens?.COFINS?.status === "ok"
            && Object.values(itens).every(item => item?.status === "ok");
          const base = tot != null ? `Presumido: R$ ${Number(tot).toFixed(2)}` : "Presumido capturado";
          const resultado = { ok: confirmada, message: base + (reconciliacao?.alerta
            ? ". Divergência entre cálculo e DCTFWeb. Confira a reconciliação e as provisões."
            : confirmada ? ". Valores reconciliados; confira as provisões."
            : ". Reconciliação não confirmada. Confira a reconciliação e as provisões.") };
          const mensagem = mensagemDaGuia(r.result, resultado.message, companyId, competencia);
          if (typeof mensagem === "string") return resultado;
          return { ok: false, message: confirmada ? mensagem.texto : `${resultado.message} ${mensagem.texto}` };
        }
        case "pagamento": {
          // Q40/Q43: confirma pagamento das guias OPEN (via PAGTOWEB). competencia é opcional.
          const r = await api.confirmarPagamentoSerpro(companyId, competencia ? { competencia } : {});
          return resultadoPagamento(r);
        }
        case "sitfis": {
          // Q40: relatório de situação fiscal.
          const r = await api.getSitfis(companyId);
          return { ok: true, message: r?.processando ? "Processando (tente novamente)" : "Relatório consultado", data: r };
        }
        default:
          return { ok: false, message: `Operação desconhecida: ${op}` };
      }
    } catch (err) {
      if (op === "extrato" || op === "conciliar") {
        const recusa = recusaExtrato(err);
        if (recusa) return recusa;
      }
      return { ok: false, code: err?.code || err?.payload?.error, message: err?.message || "Falha na operação SERPRO." };
    }
  }

  async function loadPendingGuidesReport() {
    setLoadingPendingGuides(true);
    feedback.clearFeedback();
    try {
      const report = await api.getPendingGuidesReport({ page: 1, limit: 200 });
      setPendingGuides(Array.isArray(report?.data) ? report.data : []);
      setSelectedPendingGuideIds([]);
    } catch (err) {
      feedback.setError(err?.message || "Falha ao carregar relatório de pendências.");
      setPendingGuides([]);
    } finally {
      setLoadingPendingGuides(false);
    }
  }

  function handleToggleJob() {
    feedback.setMessage(
      "Para adicionar um PDF, abra a empresa e use o upload na aba Guias."
    );
  }

  async function handleCreateCompany(event) {
    event.preventDefault();
    setSubmittingCompany(true);
    feedback.clearFeedback();
    try {
      await api.createCompany(createCompanyForm.form);
      createCompanyForm.reset();
      setPage("companies");
      await loadCompanies();
      feedback.setMessage("Empresa cadastrada com sucesso.");
    } catch (err) {
      feedback.setError(err?.message || "Falha ao cadastrar empresa");
    } finally {
      setSubmittingCompany(false);
    }
  }

  // ⚠⚠ TROCAR O E-MAIL DO RESPONSÁVEL PODE CRIAR UM ACESSO NOVO, e o contador tem de ver isso
  // ANTES. Quando a conta atual atende VÁRIAS empresas, o servidor recusa com 409
  // `owner_email_conta_compartilhada` e devolve os dados do ato; guardamos esses dados aqui, a
  // tela os repete, e só então o MESMO formulário é reenviado com `confirmarNovoAcesso: true`.
  // Defeito que isto fecha: um login enxergando nove empresas (produção, 19/08/2026).
  const [confirmacaoAcessoProprio, setConfirmacaoAcessoProprio] = useState(null);
  const [acessoProprioCriado, setAcessoProprioCriado] = useState(null);
  const [vinculoCriado, setVinculoCriado] = useState(null);

  async function salvarEdicaoDaEmpresa({ confirmarNovoAcesso } = {}) {
    if (!companiesState.selectedCompanyId) return;
    setSubmittingCompanyEdit(true);
    feedback.clearFeedback();
    try {
      const resposta = await api.updateCompany(
        companiesState.selectedCompanyId,
        editCompanyForm.form,
        { confirmarNovoAcesso: confirmarNovoAcesso === true }
      );
      setConfirmacaoAcessoProprio(null);
      // ⚠ A conta nova nasce SEM SENHA. Sem este aviso o contador troca o e-mail, avisa o cliente,
      // e o cliente não consegue entrar — sem ninguém saber por quê.
      // ⚠ Os DOIS desfechos, e eles dizem coisas diferentes: `acessoNovo` = conta CRIADA (nasce
      //   sem senha, e o aviso é o que impede o cliente de ficar de fora); `acessoVinculado` =
      //   esta empresa passou a pertencer a uma conta que JÁ EXISTIA (nada a definir).
      setAcessoProprioCriado(resposta?.acessoNovo || null);
      setVinculoCriado(resposta?.acessoVinculado || null);
      // ⚠⚠ O FORMULARIO ACEITA O QUE O SERVIDOR GRAVOU. Ele e um `useState` re-semeado SO quando
      //   muda `companyId` (linha ~1030), entao depois de salvar ele continuava com o que foi
      //   DIGITADO — e a ficha, lida do servidor, com o valor velho. As duas telas discordavam
      //   sempre que a gravacao nao acontecia, e o formulario "ja alterado" PARECIA prova de que
      //   tinha salvo. Era metade do relato do dono.
      // ⚠ DO RETORNO DO PATCH, nunca de um `useEffect`: o comentario de `:1023-1027` explica por
      //   que a dependencia e `companyId` — um efeito ligado a lista apagaria edicao nao salva a
      //   cada refresh de fundo.
      // ⚠⚠ E SO NO SUCESSO. No erro o valor digitado TEM de permanecer, senao o contador perde o
      //   que escreveu justamente quando precisa corrigi-lo (ver o `catch`).
      if (resposta?.company) editCompanyForm.replace(mapCompanyToEditForm(resposta.company));
      await loadCompanies();
      // ⚠ A MENSAGEM VEM DEPOIS DA CARGA: `loadCompanies` abre com `feedback.clearFeedback()`
      //   (linha ~152), entao setada antes ela era APAGADA antes de aparecer — o "salvou" que
      //   ninguem via. Mesma ordem que `handleCreateCompany` ja usa.
      feedback.setMessage("Cadastro da empresa atualizado com sucesso.");
      // ⚠ Com acesso novo criado a tela NÃO troca de aba: o aviso de "defina a senha" some junto,
      // e ele é a única coisa que impede o cliente de ficar de fora sem explicação.
      // ⚠ Com QUALQUER dos dois avisos a tela NÃO troca de aba — o aviso some junto com ela.
      if (!resposta?.acessoNovo && !resposta?.acessoVinculado) setCompanyDetailTab("lancamentos");
    } catch (err) {
      const detalhes = detalhesDaConfirmacaoDoResponsavel(err);
      if (detalhes) {
        // Não é erro do contador: é um ato de consequência esperando confirmação.
        setConfirmacaoAcessoProprio(detalhes);
        return;
      }
      setConfirmacaoAcessoProprio(null);
      feedback.setError(err?.message || "Falha ao atualizar cadastro da empresa.");
    } finally {
      setSubmittingCompanyEdit(false);
    }
  }

  async function handleUpdateCompany(event) {
    event.preventDefault();
    setAcessoProprioCriado(null);
    setVinculoCriado(null);
    // ⚠ O salvar normal NUNCA confirma. A confirmação vale para UM clique, o do painel — se ela
    // viajasse daqui, reabrir a tela e salvar de novo criaria acesso novo sem ninguém ter lido nada.
    await salvarEdicaoDaEmpresa({ confirmarNovoAcesso: false });
  }

  async function confirmarAcessoProprio() {
    if (!confirmacaoAcessoProprio) return;
    await salvarEdicaoDaEmpresa({ confirmarNovoAcesso: true });
  }

  function cancelarAcessoProprio() {
    setConfirmacaoAcessoProprio(null);
  }

  async function executarEnvioGuias(items, { reenvio = false, lote = false } = {}) {
    const companyId = companyIdDaUrl || companiesState.selectedCompanyId;
    if (!companyId || companyId !== empresaAtualGuias.current || !items?.length || envioGuiasEmCurso.current) return [];
    const telaOrigem = telaAtual.current;
    const vigente = () => telaAtual.current === telaOrigem && companyId === empresaAtualGuias.current;
    const empresa = companiesState.companies.find(c => c.companyId === companyId);
    const contexto = { activityId: `envio-${Date.now()}`, serverTask: Boolean(api.sendGuidesTask), companyId, companyName: empresa?.nomeFantasia || empresa?.razaoSocial || empresa?.razao || "Empresa", total: items.length };
    envioGuiasEmCurso.current = true;
    setEnvioGuiasProgresso({ ...contexto, status: "running", completed: 0, resultados: [] });
    setLiberarGuiasBusy(true);
    if (reenvio) guidesState.setResendingGuideId(items[0].guideId);
    feedback.clearFeedback();
    let resultados = [];
    try {
      resultados = await liberarSelecao({ api, companyId, items, onProgress: (concluidos) => {
        setEnvioGuiasProgresso({ ...contexto, status: "running", completed: concluidos.length, resultados: concluidos });
      } });
      const falhas = resultados.filter(r => !r.ok);
      const pendente = resultados.some(r => r.tom === "pendente");
      const texto = resultados.map(r => lote ? r.rotulo + ": " + r.texto : r.texto).join("\n");
      // O resultado continua disponível no topo mesmo depois de navegar para outra empresa.
      // Somente a tabela de origem pode receber a releitura, sem esconder suas linhas.
      const atualizacao = vigente() ? await loadGuides(companyId, { background: true }) : null;
      setEnvioGuiasProgresso({ ...contexto, status: falhas.length ? "error" : pendente ? "pending" : "done",
        completed: resultados.length, resultados,
        refreshError: atualizacao?.ok === false ? "Não foi possível atualizar os status da tabela. O resultado do envio foi preservado; confira o histórico antes de reenviar." : null });
      if (vigente()) {
        if (falhas.length) feedback.setError(lote ? falhas.length + " de " + resultados.length + " guias com falha.\n" + texto : texto);
        else feedback.setMessage(pendente ? { texto, tom: "pendente" } : texto);
      }
      return resultados;
    } catch (erro) {
      const texto = erro?.message || "Não foi possível confirmar o envio. Confira o histórico antes de repetir.";
      setEnvioGuiasProgresso({ ...contexto, status: "error", completed: resultados.length, resultados, error: texto });
      if (vigente()) feedback.setError(texto);
      return resultados;
    } finally {
      envioGuiasEmCurso.current = false;
      setLiberarGuiasBusy(false);
      guidesState.setResendingGuideId("");
    }
  }

  function handleResendGuide(guideId) {
    if (!guideId) return;
    return executarEnvioGuias([{ guideId, rotulo: "Guia", reenviarConfirmado: true }], { reenvio: true });
  }

  async function handleConfirmGuidePayment(guideId, versao) {
    const telaOrigem = telaAtual.current;
    const vigente = () => telaAtual.current === telaOrigem;
    if (!guideId) {
      feedback.setError("guide_id_not_found");
      return;
    }
    guidesState.setConfirmingGuideId(guideId);
    feedback.clearFeedback();
    try {
      const res = await api.confirmGuidePayment(guideId, versao);
      // ⚠ O RELOAD VEM PRIMEIRO. `loadGuides` abre com `feedback.clearFeedback()`, e enquanto ele
      // rodava DEPOIS todas as mensagens abaixo eram apagadas antes de aparecer — inclusive as que
      // pedem uma ação do contador ("Lance a baixa na Circular", "nenhuma provisão correspondente
      // foi encontrada"). O clique terminava mudo.
      if (!vigente()) return;
      await loadGuides();
      if (!vigente()) return;
      // Q23: guia de parcela gera a baixa do pagamento; mensagem reflete o resultado.
      // A resposta diz se a Circular foi atualizada — não afirmamos "✅ na Circular" sem ter sido.
      // Comprovante do SERPRO: quando `aplicado`, a baixa saiu com a DATA e os VALORES reais.
      const comp = res?.comprovante;
      if (comp?.aplicado) {
        const partes = [`pago em ${comp.dataArrecadacao}`];
        if (comp.juros > 0 || comp.multa > 0) {
          partes.push(`principal R$ ${Number(comp.principal).toFixed(2)}`);
          if (comp.juros > 0) partes.push(`juros R$ ${Number(comp.juros).toFixed(2)}`);
          if (comp.multa > 0) partes.push(`multa R$ ${Number(comp.multa).toFixed(2)}`);
        }
        // A baixa NÃO é feita aqui — o lançamento acontece na Circular, num único lugar.
        feedback.setMessage(
          `Pagamento confirmado pelo SERPRO — ${partes.join(" · ")}. Lance a baixa na Circular (já vem preenchida).`,
        );
      } else if (res?.comprovanteAviso) {
        // Guia marcada como paga, mas o lançamento saiu com os dados presumidos: avisa pra conferir.
        feedback.setMessage(`Guia marcada como paga. ${res.comprovanteAviso}`);
      } else if (res?.circular?.atualizada === false) {
        feedback.setMessage(
          "Guia marcada como paga, mas nenhuma provisão correspondente foi encontrada na Circular — "
          + "a célula do mês pode continuar em aberto."
        );
      } else if (res?.parcelaBaixa?.pagamentoId) {
        feedback.setMessage("Parcela paga — lançamento de baixa gerado.");
      } else {
        feedback.setMessage("Guia marcada como paga. Lance a baixa na Circular.");
      }
      // A Circular lê AccountingEntry.statusPagamento, que acabou de mudar — sem este reload a
      // aba mostrava dado velho (antes só as guias eram recarregadas).
      await onGuidePaymentConfirmed?.();
    } catch (err) {
      if (!vigente()) return;
      const msg = String(err?.message || "");
      if (msg.includes("MES_FECHADO")) {
        feedback.setError("Mês contábil fechado — reabra o mês antes de marcar a parcela como paga.");
      } else {
        feedback.setError(err?.message || "Falha ao confirmar pagamento da guia");
      }
    } finally {
      guidesState.setConfirmingGuideId("");
    }
  }

  async function handleRecalculateGuide(guideId) {
    if (!guideId) {
      feedback.setError("guide_id_not_found");
      return;
    }
    const companyId = companyIdDaUrl || companiesState.selectedCompanyId;
    const telaOrigem = telaAtual.current;
    const contextoAtual = () => telaAtual.current === telaOrigem && companyId && companyId === empresaAtualGuias.current;
    if (!contextoAtual() || recalculoEmCurso.current) return;
    const lista = guiasVigentes.current;
    const guia = lista?.companyId === companyId && !lista.loading
      ? lista.guides.find((item) => (item.guideId || item.id) === guideId) : null;
    if (!guia || guia.paymentStatus === "PAID" || guia.parcelamentoId || !guia.canRecalculate) {
      feedback.setError("Esta guia não está disponível para recálculo nesta empresa. Atualize a lista de guias.");
      return;
    }
    recalculoEmCurso.current = true;
    guidesState.setRecalculatingGuideId(guideId);
    feedback.clearFeedback();
    try {
      const payload = await api.recalculateGuide(guideId);
      const skipped = Boolean(payload?.emailDispatch?.skipped);
      const enviadas = Number(payload?.emailDispatch?.sent || 0);

      // ⚠⚠ A GUIA VENCIDA PODE TER VOLTADO SEM JUROS E MULTA, e isso vem ANTES do estado do e-mail.
      //
      // Não está confirmado que o `GERARGUIA31` (a DARF do Presumido) gere a versão com acréscimos
      // — o PGDAS-D tem serviço próprio para isso; a DCTFWeb, até onde o projeto sabe, tem um só.
      // O backend devolve o que se VIU na composição do documento, com três respostas, e as duas
      // que não são "vieram" precisam chegar ao contador: mandar ao cliente uma guia a menor faz
      // ele pagar errado e continuar devendo a diferença, sem ninguém perceber.
      //
      // ⚠ "Não deu para ler a composição" também entra — ausência de leitura não é prova de
      // ausência de juros, e o silêncio aqui seria lido como confirmação.
      const acrescimos = payload?.acrescimos;
      const alertaAcrescimo = payload?.vencida && acrescimos && acrescimos.estado !== "presentes"
        ? `${acrescimos.texto} `
        : "";
      // ⚠ `loadGuides` limpa o feedback — a mensagem tem que vir DEPOIS dele, senão some.
      if (!contextoAtual()) return;
      await loadGuides(companyId);
      if (!contextoAtual()) return;
      // ⚠ Dizia "enviada para a fila de e-mail" / "o envio automático está ocupado". Não há fila e
      // não há envio automático (Q55). O recálculo dispara o envio SÍNCRONO da guia nova; o que a
      // tela pode afirmar é se ele saiu, e o que fazer quando não saiu.
      if (skipped) {
        feedback.setError(
          alertaAcrescimo
          + "Guia recalculada, mas o e-mail NÃO foi enviado: há outro envio em andamento (ou um envio "
          + "anterior que travou). Nada tenta de novo sozinho — use 'Liberar ao cliente' em até 5 minutos.",
        );
      } else if (enviadas > 0) {
        // ⚠ Com ressalva de acréscimo, o desfecho NÃO é verde: a guia saiu, e é justamente por isso
        // que o contador precisa conferi-la antes que o cliente pague.
        if (alertaAcrescimo) feedback.setError(`${alertaAcrescimo}A guia recalculada já foi enviada ao cliente.`);
        else feedback.setMessage("Guia recalculada e enviada ao cliente.");
      } else {
        feedback.setError(
          alertaAcrescimo
          + "Guia recalculada, mas o e-mail NÃO foi enviado. Nada tenta de novo sozinho — "
          + "use 'Liberar ao cliente' para tentar agora.",
        );
      }
    } catch (err) {
      if (contextoAtual()) feedback.setError(err?.message || "Falha ao recalcular guia");
    } finally {
      recalculoEmCurso.current = false;
      guidesState.setRecalculatingGuideId("");
    }
  }

  // Q53: recálculo/traga EXPLÍCITO da guia de INSS de uma competência (botão na aba Guias).
  // Reusa /serpro/inss/sync — o backend bloqueia se a guia da competência já estiver paga.
  async function handleRecalcularInss(competencia) {
    const companyId = companyIdDaUrl || companiesState.selectedCompanyId;
    if (!companyId) {
      feedback.setError("Selecione uma empresa para recalcular o INSS.");
      return;
    }
    if (!/^\d{4}-\d{2}$/.test(String(competencia || ""))) {
      feedback.setError("Selecione uma competência (AAAA-MM) para recalcular o INSS.");
      return;
    }
    const telaOrigem = telaAtual.current;
    const contextoAtual = () => telaAtual.current === telaOrigem && companyId === empresaAtualGuias.current;
    if (!contextoAtual() || recalculoEmCurso.current) return;
    const lista = guiasVigentes.current;
    const guia = lista?.companyId === companyId && !lista.loading
      ? lista.guides.find((item) => item.tipo === "INSS" && item.competencia === competencia && !item.parcelamentoId && item.paymentStatus !== "PAID") : null;
    if (!guia) {
      feedback.setError("Não há guia de INSS disponível para recálculo nesta empresa e competência.");
      return;
    }
    recalculoEmCurso.current = true;
    setRecalcInssBusy(true);
    feedback.clearFeedback();
    try {
      const payload = await api.syncSerproInss(companyId, { competencia, atualizar: true });
      if (!contextoAtual()) return;
      // ⚠ DEPOIS do reload — `loadGuides` limpa o feedback (mesmo defeito dos vizinhos).
      await loadGuides(companyId);
      if (!contextoAtual()) return;
      // HTTP 200 também pode informar declaração não transmitida, guia não encontrada ou
      // documento reaproveitado. Só EMITTED com a guia retornada confirma o recálculo.
      if (!payload?.result?.guide?.guideId || payload?.result?.inss?.status !== "EMITTED") {
        feedback.setError(`Não houve confirmação de recálculo do INSS de ${competencia}. A consulta não retornou uma nova guia emitida.`);
        return;
      }
      feedback.setMessage(mensagemDaGuia(payload.result, `INSS de ${competencia} recalculado/atualizado.`, companyId));
    } catch (err) {
      if (contextoAtual()) feedback.setError(err?.message || "Falha ao recalcular o INSS.");
    } finally {
      recalculoEmCurso.current = false;
      setRecalcInssBusy(false);
    }
  }

  // Portal Cliente: libera SÓ a guia selecionada ao cliente e envia SÓ ela por e-mail
  // (página da empresa). O empacotamento DAS+INSS fica no envio em lote da página principal.
  function handleLiberarGuia(guideId, { reenviarConfirmado = false } = {}) {
    if (!guideId) return;
    return executarEnvioGuias([{ guideId, rotulo: "Guia", reenviarConfirmado }]);
  }

  function handleLiberarGuias(items) {
    return executarEnvioGuias(items, { lote: true });
  }

  async function handleDeleteGuide(guideId) {
    const telaOrigem = telaAtual.current;
    const vigente = () => telaAtual.current === telaOrigem;
    const companyId = companiesState.selectedCompanyId;
    feedback.clearFeedback();
    try {
      await api.deleteGuide(guideId);
      if (!vigente()) return;
      await loadGuides(companyId);
      if (!vigente()) return;
      feedback.setMessage("Guia excluída com sucesso.");
    } catch (err) {
      if (!vigente()) return;
      feedback.setError(err?.message || "Falha ao excluir guia.");
    }
  }

  function mensagemDaGuia(result, sucesso, companyId, competenciaLp) {
    const avisos = competenciaLp ? avisosDeclaracaoLp(result, companyId, competenciaLp) : (Array.isArray(result?.warnings) ? result.warnings : []).filter(item => item?.code === "MES_FECHADO");
    if (!avisos.length) return sucesso;
    const empresa = companiesState.companies.find(item => item.companyId === companyId);
    const texto = avisos.map(item => {
      if (item.companyId !== companyId || !item.competencia || !item.message) {
        throw new Error("Não foi possível confirmar o aviso desta empresa. Atualize a página.");
      }
      return `${empresa?.razao || empresa?.nome || companyId} · ${item.competencia}: ${item.message}`;
    }).join("\n");
    return { tom: "pendente", texto };
  }

  async function handleCompanyGuideUpload(file, metadata) {
    const companyId = companiesState.selectedCompanyId;
    const telaOrigem = telaAtual.current;
    const vigente = () => telaAtual.current === telaOrigem && empresaAtualGuias.current === companyId;
    if (!companyId || !vigente()) return null;
    setUploadingCompanyGuide(true);
    feedback.clearFeedback();
    try {
      const result = await api.uploadCompanyGuide(companyId, file, metadata);
      if (!vigente()) return result;
      if (result?.needsMetadata) return result;
      if (result?.ok !== false) {
        await loadGuides(companyId);
        if (!vigente()) return result;
        const emailMsg = result?.emailStatus === "SENT"
          ? "E-mail enviado ao cliente com sucesso."
          : "Guia salva. E-mail pendente de envio.";
        feedback.setMessage(mensagemDaGuia(result, `Guia salva com sucesso. ${emailMsg}`, companyId));
      } else {
        feedback.setError(result.message || "A guia não pôde ser validada. Confira o documento.");
      }
      return result;
    } catch (err) {
      if (vigente()) feedback.setError(err?.message || "Falha ao enviar guia.");
      return null;
    } finally {
      setUploadingCompanyGuide(false);
    }
  }

  // Identifica/completa metadados de uma guia já existente (status ERROR ou faltando tipo/competência).
  async function handleIdentifyGuide(guideId, metadata) {
    const companyId = companiesState.selectedCompanyId;
    const telaOrigem = telaAtual.current;
    const vigente = () => telaAtual.current === telaOrigem && empresaAtualGuias.current === companyId;
    if (!companyId || !guideId || !vigente()) return { ok: false };
    feedback.clearFeedback();
    try {
      const result = await api.identifyGuide(companyId, guideId, metadata);
      if (!vigente()) return result;
      if (result?.ok !== false) {
        await loadGuides(companyId);
        if (!vigente()) return result;
        feedback.setMessage(mensagemDaGuia(result, "Guia identificada e processada com sucesso.", companyId));
      } else {
        feedback.setError(result.message || "A guia não pôde ser identificada. Confira o documento.");
      }
      return result;
    } catch (err) {
      if (vigente()) feedback.setError(err?.message || "Falha ao identificar guia.");
      return { ok: false, message: err?.message };
    }
  }

  // Baixa o PDF de uma guia como Blob para visualização em iframe (com auth Bearer).
  async function handleFetchGuidePdf(guideId) {
    const companyId = companiesState.selectedCompanyId;
    if (!companyId || !guideId) {
      throw new Error("Empresa ou guia não selecionada.");
    }
    return api.fetchGuidePdfBlob(companyId, guideId);
  }

  function togglePendingGuideSelection(guideId) {
    setSelectedPendingGuideIds((old) => (old.includes(guideId) ? old.filter((id) => id !== guideId) : [...old, guideId]));
  }

  function toggleAllPendingGuides() {
    setSelectedPendingGuideIds((old) => {
      if (old.length === pendingGuides.length) return [];
      return pendingGuides.map((guide) => guide.guideId).filter(Boolean);
    });
  }

  async function handleSendSelectedPending() {
    if (!selectedPendingGuideIds.length) {
      feedback.setError("Selecione pelo menos uma guia pendente.");
      return;
    }
    setSendingSelectedPending(true);
    feedback.clearFeedback();
    try {
      const payload = await api.sendSelectedPendingEmails(selectedPendingGuideIds);
      const result = payload?.result || {};
      const sent = Number(result?.sent || 0);
      const failed = Number(result?.failed || 0);
      const totalRequested = Number(result?.totalRequested || selectedPendingGuideIds.length);
      feedback.setMessage(`Reenvio concluído: ${sent} enviadas, ${failed} falhas (total ${totalRequested}).`);
      await loadPendingGuidesReport();
    } catch (err) {
      feedback.setError(err?.message || "Falha ao reenviar guias selecionadas.");
    } finally {
      setSendingSelectedPending(false);
    }
  }

  function resetWorkspace() {
    ++leituraEmpresas.current;
    companiesState.setLoadingCompanies(false);
    setCompaniesLoadStatus("idle");
    setCompaniesLoadError("");
    leituraGuias.current += 1;
    cargaInicialGuias.current = false;
    setEnvioGuiasProgresso(null);
    empresaAtualGuias.current = null;
    setEmpresaDasGuias(null);
    guidesState.setLoadingGuides(false);
    companiesState.setCompanies([]);
    companiesState.setSelectedCompanyId("");
    guidesState.setGuides([]);
    guidesState.setResendingGuideId("");
    guidesState.setConfirmingGuideId("");
    guidesState.setRecalculatingGuideId("");
    createCompanyForm.reset();
    editCompanyForm.reset();
    // NÃO navega. Isto roda no logout e na sessão expirada, logo depois de `clearSession()` mandar
    // para /login — um navigate aqui desfaria o redirect e jogaria o usuário DESLOGADO de volta
    // numa página de empresa. E não há aba a resetar: ela é derivada da URL.
    setGuideSettings(null);
    setJobEnabled(false);
    setSerproProcurationStatus(null);
    setSerproWorkerStatus(null);
    setPendingGuides([]);
    setSelectedPendingGuideIds([]);
  }

  useEffect(() => {
    if (page === "companyDetail" && companiesState.selectedCompanyId) {
      loadGuides(companiesState.selectedCompanyId);
      // Q17/Q49: aba default (Lançamentos) SÓ quando a URL ainda não tem segmento de aba
      // (ex.: /companies/:id). Antes forçava sempre → refresh em /companies/:id/circular era
      // jogado pra /lancamentos e o navigate (push) empilhava histórico, quebrando o Voltar.
      // replace: o redirect default não vira entrada de histórico.
      const temAba = /^\/companies\/[^/]+\/[^/]+/.test(location.pathname);
      if (!temAba) {
        navigate(`/companies/${companiesState.selectedCompanyId}/lancamentos`, { replace: true });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, companiesState.selectedCompanyId]);

  // Remapeia o form APENAS ao trocar de empresa (por companyId) — NÃO a cada refresh da lista.
  // Antes dependia de [selectedCompany]: qualquer reload em background trocava a referência do
  // objeto e resetava o form, apagando edições não salvas (ex.: "empresa zerada = Sim" voltava
  // pra "Não" sozinho antes de salvar). Agora edições ficam preservadas até salvar/trocar de empresa.
  useEffect(() => {
    if (selectedCompany) {
      editCompanyForm.replace(mapCompanyToEditForm(selectedCompany));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCompany?.companyId]);

  useEffect(() => {
    if (page === "companies" || page === "guideSettings") {
      loadCompanies();
      loadSerproWorkerStatus();
    } else if (page === "pendingReport") {
      loadPendingGuidesReport();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  useEffect(() => {
    if (["companies", "guideSettings", "serproFuncoes", "rotinas"].includes(page)) loadGuideSettings();
    if (page === "login") {
      ++settingsRead.current;
      setGuideSettings(null);
      setSerproSettingsStatus("idle");
      setSerproSettingsError("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Q49: auto-carga da lista de empresas. Refresh direto em /companies/:id/*, /funcoes-serpro,
  // /download-notas ou /apuracao deixava companies=[] (a lista só carregava na home) → header
  // caía no fallback "Empresa" (empresa fantasma) e as tabelas de seleção ficavam vazias.
  // Carrega uma vez quando qualquer página autenticada monta sem a lista.
  useEffect(() => {
    if (page !== "login" && companiesState.companies.length === 0 && !companiesState.loadingCompanies) {
      loadCompanies();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Carrega status do plano de contas global ao entrar em telas relevantes (home, criar empresa).
  // Usado pelo banner de aviso + bloqueio do botão "Nova empresa".
  async function loadGlobalChartStatus() {
    if (page === "login") return;
    if (typeof api?.getGlobalChartStatus !== "function") return;
    try {
      const result = await api.getGlobalChartStatus();
      setGlobalChartStatus(result || null);
    } catch {
      setGlobalChartStatus(null);
    }
  }

  useEffect(() => {
    if (page === "companies" || page === "createCompany") {
      loadGlobalChartStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // O PORTÃO DA EMISSÃO PELO CLIENTE (18/08/2026) — liga/desliga por empresa.
  //
  // ⚠ NÃO passa pelo "Salvar alterações" do cadastro, de propósito: no backend é rota própria, com
  // gate ACCOUNTANT+ e auditoria de quem/quando. Um campo a mais no formulário faria o ato fiscal
  // viajar junto de trocas de telefone e endereço, e a confirmação perderia o sentido.
  const [emissaoClienteSaving, setEmissaoClienteSaving] = useState(false);

  async function handleSetEmissaoCliente(companyId, liberada) {
    if (!companyId) return { ok: false };
    setEmissaoClienteSaving(true);
    feedback.clearFeedback();
    try {
      const res = await api.setEmissaoClienteNfse(companyId, liberada);
      // Recarrega a carteira: o estado vem do payload da empresa, e sem isto a tela ficaria
      // mostrando o valor anterior até a próxima navegação.
      await loadCompanies();
      feedback.setMessage(
        liberada
          ? "Emissão de NFS-e liberada para os usuários CLIENT_ADMIN e OWNER desta empresa."
          : "Emissão de NFS-e pelo cliente revogada. Só o escritório emite por esta empresa."
      );
      return res;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao alterar a liberação de emissão.");
      throw err;
    } finally {
      setEmissaoClienteSaving(false);
    }
  }

  // ── O SALVAR PRÓPRIO DA ABA DE EMISSÃO DE NFS-e (dono, 19/08/2026) ──────────────────────────
  //
  // ⚠ NÃO É O `handleUpdateCompany`, e a diferença é a razão de a rota existir. Aquele manda a
  // empresa INTEIRA (`buildCompanyPayload`), e a rota do cadastro exige CNPJ, razão social, CNAE e
  // endereço — de uma aba que só tem os campos de emissão, ela responderia 400, e os campos que
  // ela aceita e não recebesse seriam zerados. Esta chama `PATCH .../emissao-nfse`, que aceita só
  // os sete campos e trata ausente como "não mexer".
  const [emissaoNfseSaving, setEmissaoNfseSaving] = useState(false);

  async function handleUpdateEmissaoNfse(companyId, campos) {
    if (!companyId) return { ok: false };
    const tela = telaAtual.current;
    setEmissaoNfseSaving(true);
    feedback.clearFeedback();
    try {
      const res = await api.updateEmissaoNfse(companyId, campos);
      if (res?.ok !== true || !res.emissaoNfse) throw new Error("A gravação da configuração de emissão não foi confirmada.");
      if (contextoEmpresas.current.page === "login" || contextoEmpresas.current.api !== api) return res;
      if (empresaAtualGuias.current !== companyId) {
        await loadCompanies();
        return res;
      }
      // ⚠ O FORMULÁRIO DO CADASTRO É ATUALIZADO JUNTO, e sem isto haveria um jeito de desfazer o
      // que acabou de ser salvo: o `editCompanyForm` é remapeado só quando MUDA DE EMPRESA, então
      // ele continuaria segurando a série antiga — e o "Salvar alterações" da aba Cadastro, que
      // manda a empresa inteira, gravaria o valor velho por cima. Os dois passam a concordar aqui.
      const salvo = res?.emissaoNfse || {};
      const texto = (v) => (v != null ? String(v) : "");
      editCompanyForm.setForm((old) => ({
        ...old,
        codigoServicoNacional: texto(salvo.codigoServicoNacional),
        codigosServicoNacional: Array.isArray(salvo.codigosServicoNacional)
          ? salvo.codigosServicoNacional
          : old.codigosServicoNacional,
        codigoServicoMunicipal: texto(salvo.codigoServicoMunicipal),
        rpsSerie: texto(salvo.rpsSerie),
        pTotTribFed: texto(salvo.pTotTribFed),
        pTotTribEst: texto(salvo.pTotTribEst),
        pTotTribMun: texto(salvo.pTotTribMun),
        // ⚠ O BENEFÍCIO MUNICIPAL PRECISA ESTAR AQUI PELO MESMO MOTIVO, e aqui o preço é maior:
        // sem estas três linhas, salvar o benefício pela aba e depois clicar em "Salvar
        // alterações" no cadastro mandaria os campos VELHOS (vazios) e APAGARIA o benefício — em
        // silêncio, porque nada na tela mudaria de aparência.
        beneficioMunicipalNumero: texto(salvo.beneficioMunicipalNumero),
        beneficioMunicipalTipoReducao: texto(salvo.beneficioMunicipalTipoReducao),
        beneficioMunicipalPRedBC: texto(salvo.beneficioMunicipalPRedBC),
      }));
      // A aba lê o que está gravado a partir do payload da empresa — sem recarregar, ela mostraria
      // o valor anterior até a próxima navegação.
      await loadCompanies();
      if (telaAtual.current === tela) feedback.setMessage("Configuração de emissão de NFS-e salva.");
      return res;
    } catch (err) {
      if (telaAtual.current === tela) feedback.setError(err?.message || "Falha ao salvar a configuração de emissão de NFS-e.");
      throw err;
    } finally {
      setEmissaoNfseSaving(false);
    }
  }

  // Q11.1: suspender / reativar / excluir empresa
  const [companyDangerSaving, setCompanyDangerSaving] = useState(false);

  async function handleSuspendCompany(companyId, reason) {
    if (!companyId) return { ok: false };
    setCompanyDangerSaving(true);
    feedback.clearFeedback();
    try {
      const res = await api.suspendCompany(companyId, reason);
      await loadCompanies();
      feedback.setMessage("Empresa suspensa. Workers SERPRO não vão processá-la.");
      return res;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao suspender.");
      throw err;
    } finally {
      setCompanyDangerSaving(false);
    }
  }

  async function handleResumeCompany(companyId) {
    if (!companyId) return { ok: false };
    setCompanyDangerSaving(true);
    feedback.clearFeedback();
    try {
      const res = await api.resumeCompany(companyId);
      await loadCompanies();
      feedback.setMessage("Empresa reativada.");
      return res;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao reativar.");
      throw err;
    } finally {
      setCompanyDangerSaving(false);
    }
  }

  async function handleDeleteCompany(companyId, { confirmCnpj }) {
    if (!companyId) return { ok: false };
    setCompanyDangerSaving(true);
    feedback.clearFeedback();
    try {
      const res = await api.deleteCompany(companyId, { confirmCnpj });
      // Após apagar, sai da empresa e recarrega lista
      companiesState.setSelectedCompanyId(null);
      await loadCompanies();
      setPage("companies");
      feedback.setMessage("Empresa excluída com sucesso.");
      return res;
    } catch (err) {
      feedback.setError(err?.message || "Falha ao excluir.");
      throw err;
    } finally {
      setCompanyDangerSaving(false);
    }
  }

  return {
    envioGuiasProgresso,
    fecharEnvioGuiasProgresso: () => { if (!envioGuiasEmCurso.current) setEnvioGuiasProgresso(null); },
    companiesState,
    guidesState: {
      ...guidesState,
      guides: empresaDasGuias === empresaAtualGuias.current ? guidesState.guides : [],
      loadingGuides: guidesState.loadingGuides || Boolean(empresaAtualGuias.current && empresaDasGuias !== empresaAtualGuias.current),
    },
    createCompanyForm,
    editCompanyForm,
    companyDetailTab,
    setCompanyDetailTab,
    // Trocando de empresa? Use esta, com o id explícito — `setCompanyDetailTab` resolve a empresa
    // sozinho e leva para a anterior quando o `setSelectedCompanyId` ainda não renderizou.
    openCompanyTab,
    companiesLoadStatus,
    companiesLoadError,
    submittingCompany,
    submittingCompanyEdit,
    jobEnabled,
    handleBuscarGuiaSerpro,
    guideSettings,
    serproSettingsStatus,
    serproSettingsError,
    loadGuideSettings,
    savingSerproSettings,
    uploadingSerproCertificate,
    deletingSerproCertificate,
    checkingSerproProcuration,
    capturingSerproPgdasd,
    syncingSerproPgdas,
    capturingSerproLp,
    syncingSerproInss,
    serproProcurationStatus,
    serproWorkerStatus,
    runningSerproCron,
    serproCronRunResult,
    handleRunSerproCron,
    batchEmailReport,
    loadingBatchEmailReport,
    sendingBatchEmails,
    batchEmailSendResult,
    handleLoadBatchEmailReport,
    handleSendBatchEmails,
    handleSaveSerproSettings,
    handleUploadSerproCertificate,
    handleDeleteSerproCertificate,
    loadSerproCompanyProcuration,
    handleCheckSerproProcuration,
    handleCaptureSerproPgdasd,
    handleSyncSerproPgdas,
    handleCaptureSerproLp,
    handleSyncSerproInss,
    runSerproOp,
    loadSerproWorkerStatus,
    pendingGuides,
    selectedPendingGuideIds,
    loadingPendingGuides,
    sendingSelectedPending,
    selectedCompany,
    loadCompanies,
    dashboardCompetencia,
    changeDashboardCompetencia,
    loadGuides,
    loadPendingGuidesReport,
    handleToggleJob,
    handleCreateCompany,
    handleUpdateCompany,
    // ⚠ Os três viajam JUNTOS e a tela precisa dos três: sem `confirmacaoAcessoProprio` o salvar
    // fica mudo depois do 409 (parece que "não fez nada"), e sem `acessoProprioCriado` a conta
    // nova nasce sem senha e ninguém avisa.
    confirmacaoAcessoProprio,
    confirmarAcessoProprio,
    cancelarAcessoProprio,
    acessoProprioCriado,
    // ⚠ Sai ao lado do irmão porque são desfechos EXCLUSIVOS e com consequências opostas:
    //   um cria conta sem senha (é preciso definir uma); o outro só muda de dono (nada a fazer).
    vinculoCriado,
    handleResendGuide,
    handleConfirmGuidePayment,
    handleRecalculateGuide,
    handleRecalcularInss,
    recalcInssBusy,
    handleLiberarGuia,
    handleLiberarGuias,
    liberarGuiasBusy,
    handleDeleteGuide,
    handleCompanyGuideUpload,
    handleIdentifyGuide,
    handleFetchGuidePdf,
    uploadingCompanyGuide,
    togglePendingGuideSelection,
    toggleAllPendingGuides,
    handleSendSelectedPending,
    resetWorkspace,
    globalChartStatus,
    loadGlobalChartStatus,
    // Portão da emissão de NFS-e pelo cliente
    emissaoClienteSaving,
    handleUpdateEmissaoNfse,
    emissaoNfseSaving,
    handleSetEmissaoCliente,
    // Q11.1: ações destrutivas na empresa
    companyDangerSaving,
    handleSuspendCompany,
    handleResumeCompany,
    handleDeleteCompany,
  };
}

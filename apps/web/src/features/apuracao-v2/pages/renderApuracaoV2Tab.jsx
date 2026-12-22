import { EnvioPendenteRetificacao, bloqueioEnvioRetificacao } from "../../apuracao/components/EnvioPendenteRetificacao";
import { HistoricoPgdas } from "../components/HistoricoPgdas";
import { ComposicaoRbt12 } from "../components/ComposicaoRbt12";
// Grupo "Fiscal" da empresa → aba "Apuração". É onde a empresa é FECHADA para apuração,
// transmitida e retificada — tudo por dentro da própria empresa.
//
// ⚠⚠ ESTA ABA TINHA TRÊS SEÇÕES INTERNAS (Apuração · Perfil fiscal · Sugestão) ATÉ 24/08/2026 — um
// TERCEIRO nível de navegação, sem URL, depois de grupo → sub-aba. O dono, olhando a tela como
// contador: *"está confusa, sem tabela do anexo e muitas abas"*. As seções morreram:
//
//   · **Perfil fiscal** virou aba própria do grupo **Empresa** (`renderPerfilFiscalTab.jsx`) — é
//     CADASTRO (atividades permitidas por CNAE), não o trabalho do mês;
//   · **Sugestão** virou MODAL, aberto pelo botão de pendências que já existia nesta barra;
//   · **Apuração** ficou sendo a página inteira, e ganhou a TABELA DO ANEXO que faltava.
//
// ⚠ E isto continua a limpeza que o próprio dono começou: foi ele quem removeu a sub-aba "Motor
// local" no commit `cc1670e4` ("removidos Motor local, Produtos/Servicos…"). Ele tirou a ABA, não a
// INFORMAÇÃO — por isso a tabela volta como CONTEÚDO desta página, e não como uma quarta seção.
//
// O fluxo de calcular/fechar/transmitir/retificar reaproveita o FechamentoModal (o MESMO da tela de
// lote), aberto por um botão — então a lógica validada não muda. A tela de lote (renderApuracaoPage)
// virou só "selecionar as fechadas e apurar em lote".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";




import { ResolverPendenciaModal } from "../components/ResolverPendenciaModal";
import { SugestaoAnexoTabela } from "../components/SugestaoAnexoPanel";
import { SugestaoModal } from "../components/SugestaoModal";
import { baseTabelaAnexo } from "../lib/baseTabelaAnexo";
import { ResumoIndividual, AnexosIndividual, versaoLocalDivergente } from "../components/ApuracaoIndividualViews";

import { FechamentoModal } from "../../apuracao/components/FechamentoModal";
import { FluxoPgdasPanel, rotuloDocumentoPgdas } from "../../apuracao/components/FluxoPgdasPanel";
import { RelatorioFaturamentoPanel } from "../components/RelatorioFaturamentoPanel";
import { estadoDaClassificacao, kpiDasApurado } from "../lib/relatorioFaturamento";
import { companyTabPath } from "../../companies/detail/lib/rotasDaEmpresa";
import { oNavegadorAssumeOClique } from "../../../components/ui/cliqueDeLink";
import { Aviso } from "../../../components/ui/Aviso";
import { Modal } from "../../../components/ui/Modal";
import { Button } from "../../../components/ui/Button";

function competenciaAnterior() {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function ApuracaoV2Tab({
  panel, api, companyId, feedback, razao, myRole,
  competencia: competenciaGlobal,
  // ⚠ Quem navega é a PÁGINA (ela tem o `switchTab`); esta aba só sabe para onde. Sem o retorno
  // de chamada o `<a href>` continua funcionando — só recarrega a página inteira em vez de navegar
  // por dentro do app.
  onAbrirPerfilFiscal = null,
}) {
  // ⚠ Era `const [secao, setSecao] = useState("apuracao")` — o estado do terceiro nível de abas.
  // Sobrou só a pergunta que ele de fato respondia: a classificação está aberta ou não.
  const [relatorioAberto, setRelatorioAberto] = useState(false);
  const [sugestaoAberta, setSugestaoAberta] = useState(false);
  const [resolvendo, setResolvendo] = useState(null);
  // ⚠ A COMPETÊNCIA É DA EMPRESA, não desta aba — vem do seletor do header.
  // Era `useState(competenciaAnterior())`: sair de Lançamentos em maio e entrar aqui mostrava
  // junho, sem nada indicar a troca. A apuração é o ato fiscal do mês; apurar a competência errada
  // por causa de dois seletores discordando é o erro mais caro que esta tela pode produzir.
  // O fallback local cobre a aba montada fora da página de detalhe (não há chamador assim hoje).
  const competencia = competenciaGlobal || competenciaAnterior();

  const contexto = useMemo(() => ({ companyId, competencia }), [companyId, competencia]);
  const contextoAtual = useRef(contexto);
  contextoAtual.current = contexto;
  useEffect(() => {
    contextoAtual.current = contexto;
    return () => { if (contextoAtual.current === contexto) contextoAtual.current = null; };
  }, [contexto]);

  // ── Apuração (fechamento) ─────────────────────────────────────────────
  const [fechDados, setFechDados] = useState(null);
  const [fechLoading, setFechLoading] = useState(false);
  const [fechErro, setFechErro] = useState(null);
  const leituraApuracao = useRef(0);
  const [snap, setSnap] = useState(null);
  const [fechando, setFechando] = useState(null); // { retificar } → abre o FechamentoModal
  const [confirmarRetificacao, setConfirmarRetificacao] = useState(false);
  const [bloqueioEnvio, setBloqueioEnvio] = useState(null);
  const [confirmarDocumentos, setConfirmarDocumentos] = useState(null);
  const [resultadoDocumentos, setResultadoDocumentos] = useState(null);
  const recuperacaoEmCurso = useRef(false);
  const [motivoRetificacao, setMotivoRetificacao] = useState('');
  const [reabrindo, setReabrindo] = useState(false);
  const reaberturaEmCurso = useRef(false);
  const reaberturaConfirmada = useRef(null);
  const [aguardandoReleitura, setAguardandoReleitura] = useState(false);
  // Extrato do Simples (o que realmente foi pra Receita) — botão explícito (bate no SERPRO).
  const [extrato, setExtrato] = useState(null);
  const [historicoAberto, setHistoricoAberto] = useState(false);
  const [extratoLoading, setExtratoLoading] = useState(false);
  // Relatório de faturamento salvo desta competência (GET; nunca gera sozinho).
  const [relatorio, setRelatorio] = useState(null);
  const [relatorioLoading, setRelatorioLoading] = useState(false);
  const [relatorioGerando, setRelatorioGerando] = useState(false);
  const [relatorioErro, setRelatorioErro] = useState(null);

  const [localState, setLocalState] = useState(null);
  const localSeq = useRef(0);
  const consultarLocal = useCallback(async () => {
    if (typeof api?.getRevisaoLocalSn !== 'function') return { ok: true, local: null };
    const seq = ++localSeq.current;
    setLocalState({ contexto, loading: true });
    try {
      const out = await api.getRevisaoLocalSn(companyId, competencia);
      if (contextoAtual.current !== contexto || seq !== localSeq.current) return null;
      if (out?.ok !== true || !Object.prototype.hasOwnProperty.call(out, 'local')) throw new Error();
      if (out.local && (out.local.portalClientId !== companyId || out.local.competencia !== competencia || !['MATRIZ', 'FILIAL'].includes(out.local.papel))) throw new Error();
      setLocalState({ contexto, ...out });
      return out;
    } catch {
      if (contextoAtual.current === contexto && seq === localSeq.current) setLocalState({ contexto, erro: true });
      return null;
    }
  }, [api, companyId, competencia, contexto]);
  const localAtual = localState?.contexto === contexto ? localState : null;
  const local = localAtual?.local;
  const localBloqueado = typeof api?.getRevisaoLocalSn === 'function' && (!localAtual || localAtual.loading || localAtual.erro);
  const filial = local?.grupo === true && local.papel === 'FILIAL';
  async function abrirEtapa(etapa) {
    if (localBloqueado || (filial && etapa !== 'calcular')) return;
    if (etapa === 'transmitir') {
      const out = await consultarLocal();
      if (!out || contextoAtual.current !== contexto || out.local?.papel === 'FILIAL' || out.local?.pendencias?.length) return;
    }
    setFechando({ retificar: !filial && fechDados?.calculoRecuperavel?.intencao === 'RETIFICACAO', etapa });
  }

  const carregarApuracao = useCallback(async () => {
    if (!api || !companyId || !/^\d{4}-\d{2}$/.test(competencia)) return;
    void consultarLocal();
    const leitura = ++leituraApuracao.current;
    setFechLoading(true);
    try {
      if (typeof api.getFechamento !== 'function') throw new Error('Leitura da apuração indisponível.');
      const [fech, snapshot] = await Promise.all([
        api.getFechamento(companyId, competencia),
        api.getApuracaoSnapshot?.(companyId, competencia).catch(() => null),
      ]);
      if (contextoAtual.current !== contexto || leitura !== leituraApuracao.current) return;
      if (!fech || fech.ok === false) throw new Error(fech?.message || fech?.error || 'Resposta da apuração indisponível.');
      const dados = fech?.dados || fech;
      if (reaberturaConfirmada.current === contexto && dados?.estado !== 'aberta') {
        throw new Error('A leitura ainda não confirma a competência aberta.');
      }
      setFechDados(dados);
      setExtrato((fech?.dados || fech)?.entregaPgdas?.extratoSalvo || null);
      setSnap(snapshot?.snapshot || snapshot || dados.snapshot || null);
      setFechErro(null);
      if (reaberturaConfirmada.current === contexto) {
        reaberturaConfirmada.current = null;
        setAguardandoReleitura(false);
        feedback?.notifySuccess?.("Apuração reaberta para retificação.");
        setFechando({ retificar: true });
      }
    } catch (err) {
      if (contextoAtual.current !== contexto || leitura !== leituraApuracao.current) return;
      // ⚠ FALHA DE BACKEND NÃO PODE SE PARECER COM "EMPRESA SEM FATURAMENTO".
      //
      // Era `catch { setFechDados(null); }`: sem `notifyError`, sem log, sem estado de erro. Os
      // KPIs renderizavam "—" e a competência ficava indistinguível de um mês zerado — que é
      // justamente a leitura que a tela toda existe para não deixar acontecer (a mesma classe do
      // zero fabricado e do "0 pendências" verde). O dado some do mesmo jeito, mas agora a tela
      // diz POR QUE ele sumiu.
      setFechDados(null);
      setSnap(null);
      setFechErro(reaberturaConfirmada.current === contexto
        ? `Reabertura confirmada; falta conferir o estado atualizado. ${err?.message || 'Falha de leitura.'}`
        : err?.message || "Falha ao carregar a apuração desta competência.");
      feedback?.notifyError?.(err?.message || "Falha ao carregar a apuração desta competência.");
      // eslint-disable-next-line no-console
      console.error("[apuracao-v2] falha ao carregar a apuração", { companyId, competencia, err });
    } finally {
      if (contextoAtual.current === contexto && leitura === leituraApuracao.current) setFechLoading(false);
    }
  }, [api, companyId, competencia, contexto, feedback, consultarLocal]);

  // ⚠ LER NÃO GERA. Abrir a aba mostra a FOTO SALVA (ou o vazio, com o botão) — um GET que gerasse
  // recalcularia a competência inteira a cada visita, e o relatório tem data de geração impressa.
  const carregarRelatorio = useCallback(async () => {
    if (!api?.getRelatorioFaturamento || !companyId || !/^\d{4}-\d{2}$/.test(competencia)) return;
    setRelatorioLoading(true);
    try {
      const out = await api.getRelatorioFaturamento(companyId, competencia);
      if (contextoAtual.current !== contexto) return;
      if (out?.ok === false) throw new Error(out?.message || out?.error || "Falha ao ler o relatório");
      setRelatorio(out?.relatorio || null);
      setRelatorioErro(null);
    } catch (err) {
      if (contextoAtual.current !== contexto) return;
      setRelatorio(null);
      setRelatorioErro(err?.message || "Falha ao ler o relatório de faturamento salvo.");
    } finally {
      if (contextoAtual.current === contexto) setRelatorioLoading(false);
    }
  }, [api, companyId, competencia, contexto]);

  async function gerarRelatorio() {
    if (!api?.gerarRelatorioFaturamento) return;
    setRelatorioGerando(true);
    try {
      const out = await api.gerarRelatorioFaturamento(companyId, competencia);
      if (contextoAtual.current !== contexto) return;
      if (out?.ok === false) throw new Error(out?.message || out?.error || "Falha ao gerar o relatório");
      setRelatorio(out?.relatorio || null);
      setRelatorioErro(null);
      feedback?.notifySuccess?.(`Relatório de faturamento de ${competencia} gerado e salvo.`);
    } catch (err) {
      if (contextoAtual.current !== contexto) return;
      setRelatorioErro(err?.message || "Falha ao gerar o relatório de faturamento.");
      feedback?.notifyError?.(err?.message || "Falha ao gerar o relatório de faturamento.");
    } finally {
      if (contextoAtual.current === contexto) setRelatorioGerando(false);
    }
  }

  // ⚠⚠ ESTES DOIS EFEITOS AINDA LIAM `secao`, QUE DEIXOU DE EXISTIR — e o resultado foi
  // `ReferenceError: secao is not defined` **em produção**, com a aba Apuração inteira caindo no
  // ErrorBoundary. (Relatado pelo dono em 25/08/2026, logo depois do deploy.)
  //
  // ⚠ O terceiro nível de abas foi removido: não há mais "seção", a aba SEMPRE mostra a apuração.
  // Então a condição não tem mais o que decidir — some, e o efeito passa a rodar sempre.
  //
  // ⚠⚠ POR QUE NADA PEGOU ISSO: `ReferenceError` é erro de RUNTIME. O `npm run build` compila sem
  // reclamar (o bundler não resolve identificadores livres) e o `npm test` não monta esta aba. É
  // exatamente a lacuna que o `apps/web/CLAUDE.md` já nomeia para o JSX — só que aqui nem o build
  // salva. Quem pegaria é o ESLint com `no-undef`, ou um teste que monte o componente.
  useEffect(() => {
    setExtrato(null); setFechDados(null); setSnap(null); setSugData(null); setSugErro(null); setSugLoading(false);
    setExtratoLoading(false);
    carregarApuracao();
  }, [carregarApuracao]);

  // O relatório também alimenta a leitura de "0 pendências" (o botão de classificação e o modal) — por isso ele é
  // carregado sempre, e não só onde é desenhado.
  useEffect(() => {
    setRelatorio(null); setRelatorioErro(null); setRelatorioGerando(false);
    setSugestaoAberta(false); setResolvendo(null); setClassificando(false);
    carregarRelatorio();
  }, [carregarRelatorio]);

  useEffect(() => {
    reaberturaEmCurso.current = false; reaberturaConfirmada.current = null;
    setReabrindo(false); setAguardandoReleitura(false); setConferindoEnvio(false);
    setFechando(null); setConfirmarRetificacao(false); setBloqueioEnvio(null); setRelatorioAberto(false); setHistoricoAberto(false); }, [contexto]);
  const [conferindoEnvio, setConferindoEnvio] = useState(false);
  async function conferirEnvio() {
    if (conferindoEnvio) return;
    setConferindoEnvio(true);
    try {
      const out = await api.conferirTransmissaoFechamento(companyId, competencia);
      if (contextoAtual.current !== contexto) return;
      if (!out?.ok) throw new Error(out?.message || 'Falha ao conferir envio');
      if (out.result?.confirmada) feedback?.notifySuccess?.(out.result.mensagem);
      else feedback?.notifyError?.(out.result?.mensagem || 'Entrega ainda não confirmada.');
      await carregarApuracao();
    } catch (err) { if (contextoAtual.current === contexto) feedback?.notifyError?.(err?.message || 'Falha ao conferir envio'); }
    finally { if (contextoAtual.current === contexto) setConferindoEnvio(false); }
  }

  async function cancelarRetificacao() {
    const externa = fechDados?.fluxoPgdas?.transmissao?.retificacaoExterna;
    const revisao = externa?.estado === 'PENDENTE' ? externa.revisao : snap?.idempotencyKey;
    if (reaberturaEmCurso.current || !revisao) return;
    reaberturaEmCurso.current = true; setReabrindo(true);
    try {
      const r = await api.cancelarRetificacao(companyId, competencia, { revisaoEsperada: revisao, confirmCompetencia: competencia, confirmarValidadeAnterior: true });
      if (contextoAtual.current !== contexto) return;
      if (r?.ok !== true || (externa?.estado === 'PENDENTE' ? r?.retificacaoExterna?.estado !== 'CANCELADA' || r?.retificacaoExterna?.revisao !== revisao : r?.snapshot?.estado !== 'transmitida')) throw new Error(r?.message || 'Cancelamento não confirmado. Atualize a apuração.');
      setConfirmarRetificacao(false); reaberturaConfirmada.current = null;
      await carregarApuracao();
    } catch (err) { if (contextoAtual.current === contexto) feedback?.notifyError?.(err?.message || 'Falha ao cancelar retificação.'); }
    finally { if (contextoAtual.current === contexto) { reaberturaEmCurso.current = false; setReabrindo(false); } }
  }

  async function abrirRetificar() {
    if (reaberturaEmCurso.current || reaberturaConfirmada.current === contexto || !motivoRetificacao.trim()) return;
    reaberturaEmCurso.current = true;
    setReabrindo(true);
    try {
      if (typeof api?.reabrirFechamento !== 'function') throw new Error('Reabertura indisponível. Atualize a página e tente novamente.');
      const externa = estado !== 'transmitida';
      const numero = fechDados?.fluxoPgdas?.numeroDeclaracao;
      const r = externa
        ? await api.reabrirFechamento(companyId, competencia, motivoRetificacao.trim(), { externa:true, numeroDeclaracaoEsperado:numero })
        : await api.reabrirFechamento(companyId, competencia, motivoRetificacao.trim());
      if (contextoAtual.current !== contexto) return;
      if (externa) {
        if (r?.ok !== true || r?.result?.retificacaoExterna?.estado !== 'PENDENTE'
          || r.result.retificacaoExterna.numeroDeclaracaoAnterior !== numero || !r.result.retificacaoExterna.revisao)
          throw new Error('Indicação de retificação não confirmada. Atualize a apuração.');
        setConfirmarRetificacao(false);
        await carregarApuracao();
        return;
      }
      if (r?.ok !== true || r?.result?.snapshot?.estado !== 'aberta') throw new Error(r?.message || r?.error || "Não foi possível confirmar a reabertura. Confira o estado antes de tentar novamente.");
      reaberturaConfirmada.current = contexto;
      setAguardandoReleitura(true);
      setConfirmarRetificacao(false);
      await carregarApuracao();
    } catch (err) {
      if (contextoAtual.current === contexto) {
        const bloqueio = bloqueioEnvioRetificacao(err);
        if (bloqueio) setBloqueioEnvio(bloqueio);
        else feedback?.notifyError?.(err?.message || "Falha ao reabrir para retificar");
      }
    } finally {
      if (contextoAtual.current === contexto) {
        reaberturaEmCurso.current = false;
        setReabrindo(false);
      }
    }
  }

  async function recuperarDocumentos() {
    if (recuperacaoEmCurso.current || confirmarDocumentos !== contexto) return;
    recuperacaoEmCurso.current = true;
    setExtratoLoading(true);
    try {
      const out = await api.recuperarDocumentosPgdas(companyId, competencia, ...(divergencia ? [{ reconciliarVersao: true }] : []));
      if (contextoAtual.current !== contexto) return;
      const resultado = out?.result || out;
      if (!resultado?.documentos) throw new Error(out?.message || 'Recuperação documental não confirmada.');
      setResultadoDocumentos({ contexto, ...resultado.documentos, pendencias: resultado.pendencias, consultaOficial: resultado.consultaOficial });
      setConfirmarDocumentos(null);
      await carregarApuracao();
    } catch (err) {
      if (contextoAtual.current === contexto) feedback?.notifyError?.(err?.message || 'Falha ao recuperar documentos.');
    } finally {
      recuperacaoEmCurso.current = false;
      if (contextoAtual.current === contexto) setExtratoLoading(false);
    }
  }

  // O PDF vem por blob autenticado, não por `<a href>`: a rota exige o token no header, e a URL
  // gravada no banco é `file:///…` quando o storage é LOCAL.
  async function abrirExtratoPdf(tipo) {
    try {
      const documento = fechDados?.fluxoPgdas?.documentos?.extrato?.disponibilidade?.[tipo];
      if (documento?.ok !== true || !/^[a-f0-9]{64}$/.test(documento.versao || '')) throw new Error('Consulte novamente a disponibilidade desta versão do documento.');
      const blob = await api.fetchPgdasPdfBlob?.(companyId, competencia, tipo, documento.versao);
      if (!blob || contextoAtual.current !== contexto) return;
      if (!documento.hash || !globalThis.crypto?.subtle) throw new Error('Não foi possível conferir o conteúdo desta versão do documento.');
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
      if (hash !== documento.hash) throw new Error('O conteúdo do documento mudou. Consulte novamente antes de abrir.');
      if (contextoAtual.current !== contexto) return;
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      if (contextoAtual.current === contexto) feedback?.notifyError?.(err?.message || "O arquivo não está mais no armazenamento.");
    }
  }

  // ── Sugestão (state no pai → sobrevive à troca de sub-aba) ─────────────
  const [sugData, setSugData] = useState(null);
  const [sugLoading, setSugLoading] = useState(false);
  const [sugErro, setSugErro] = useState(null);
  const [classificando, setClassificando] = useState(false);

  async function sugerir() {
    setSugLoading(true); setSugErro(null);
    try {
      const out = await panel.getSugestao(competencia);
      if (contextoAtual.current !== contexto) return;
      if (!out?.ok) throw new Error(out?.message || "Falha");
      setSugData(out);
    } catch (e) {
      if (contextoAtual.current !== contexto) return;
      setSugErro(e?.message || "Erro"); setSugData(null);
    } finally { if (contextoAtual.current === contexto) setSugLoading(false); }
  }

  async function classificar(opcoes = {}) {
    setClassificando(true);
    try {
      await panel.classificarV2({ competencia, ...opcoes });
      if (contextoAtual.current !== contexto) return;
      await Promise.all([carregarApuracao(), gerarRelatorio()]);
      if (contextoAtual.current === contexto && sugData) await sugerir();
    } finally { if (contextoAtual.current === contexto) setClassificando(false); }
  }

  const pendencias = panel.pendencias || [];

  /* `btnPrimary`/`btnGhost` foram removidos: eram o `Button` redesenhado à mão com raio 6 e
     altura 31 — a mesma dupla primário/secundário, dois pixels fora. */

  const estado = fechDados?.estado || snap?.estado;
  // ⚠ O KPI CARREGA A PROCEDÊNCIA. Era `dasRetornadoSerpro ?? dasCalculadoLocal` sob o rótulo
  // único "DAS apurado": o número do nosso motor e o da Receita saíam com o MESMO nome. Hoje o
  // backend separa os três (transmitido · simulado · nosso motor) e o rótulo diz qual é.
  // O estado "procedência ambígua" continua existindo — para os snapshots gravados ANTES da
  // separação, cuja procedência não pôde ser provada pela própria linha.
  const das = kpiDasApurado(snap);
  const divergencia = versaoLocalDivergente(fechDados);
  const classificacaoAlterada = String(snap?.idempotencyKey || '').startsWith('reclassificada:');
  const calculoDesatualizado = classificacaoAlterada || Boolean(fechDados?.calculoSalvo && !fechDados?.calculoRecuperavel && fechDados?.calculoRecuperacaoMotivo);
  const motivoCalculoDesatualizado = classificacaoAlterada
    ? 'A classificação foi alterada. O DAS exibido pertence ao cálculo anterior; calcule novamente antes de fechar ou transmitir.'
    : fechDados?.calculoRecuperacaoMotivo;
  const classificacao = estadoDaClassificacao({ pendencias, relatorio });

  return (
    <div className="ap-individual">
      <ResumoIndividual dados={fechDados} local={local} localBloqueado={localBloqueado} competencia={competencia} das={das}
        loading={fechLoading || aguardandoReleitura} erro={fechErro}
        desatualizado={calculoDesatualizado} onEtapa={abrirEtapa} />
      {localBloqueado && <p role="status">Revisão local indisponível ou em consulta. <a href={companyTabPath(companyId, 'perfilFiscal')}>Conferir cadastro fiscal</a></p>}
      {filial && <p>Transmissão, retificação e DAS consolidados pela matriz.</p>}
      {!!local?.pendencias?.length && <section aria-label="Pendências da consolidação"><h3>Pendências da consolidação</h3>{local.pendencias.map((p, i) => <p key={i}>{p.motivo === 'CONSOLIDACAO_ACESSO_INCOMPLETO' ? 'Acesso incompleto à consolidação.' : <>{p.identificacao} · {p.motivo === 'VIGENCIA_A_CONFERIR' ? 'Vigência a conferir' : 'Revisão local pendente'} {p.portalClientId && <a href={companyTabPath(encodeURIComponent(p.portalClientId), 'cadastroFiscal') + '?competencia=' + encodeURIComponent(competencia)}>Abrir apuração</a>}</>}</p>)}</section>}
      {divergencia && <Aviso tom="atencao" titulo="Declaração oficial diferente da versão local">
        <p>{fechDados?.divergenciaVersoes?.mensagem || 'Confira a versão conhecida na Receita. Os valores locais anteriores permanecem no histórico.'}</p>
        <Button variant="secondary" disabled={extratoLoading || fechLoading} onClick={() => setConfirmarDocumentos(contexto)}>Conferir e sincronizar documentos</Button>
      </Aviso>}
      {calculoDesatualizado && <p role="status" style={{ color: 'var(--state-warn)' }}>{motivoCalculoDesatualizado}</p>}
      {fechErro && !fechLoading && <Aviso tom="erro" titulo="Apuração indisponível">
        <p role="alert">{fechErro} Os valores não representam receita zero.</p>
        <Button variant="secondary" onClick={carregarApuracao}>Tentar de novo</Button>
      </Aviso>}
      {['transmitindo', 'erro_transmissao'].includes(estado) && <Aviso tom="atencao" titulo="Resultado fiscal a conferir">
        <p>Uma tentativa sem resultado confirmado não pode ser repetida automaticamente.</p>
        <Button variant="secondary" onClick={conferirEnvio} disabled={conferindoEnvio}>Conferir envio na Receita</Button>
      </Aviso>}
      {fechDados?.cadastroCompleto === false && <Aviso compacto tom="atencao" titulo="Cadastro fiscal incompleto">
        Ajuste o CNAE em Configurações da empresa → Perfil fiscal antes de fechar.
        <a className="btn btn-secondary btn-sm" href={companyTabPath(companyId, 'perfilFiscal')} onClick={event => {
          if (oNavegadorAssumeOClique(event) || !onAbrirPerfilFiscal) return;
          event.preventDefault(); onAbrirPerfilFiscal();
        }}>Abrir Perfil fiscal</a>
      </Aviso>}
      <div className="ap-ind-bottom">
        <section className="ap-ind-card ap-ind-quadro" aria-label="Documentos fiscais">
          <h3>Documentos fiscais</h3>
          <ComposicaoRbt12 key={`rbt12:${companyId}:${competencia}`} api={api} companyId={companyId}
            competencia={competencia} baseConsumida={fechDados?.rbt12Consumido} onChanged={carregarApuracao} />
          {!filial && !localBloqueado && fechDados && <FluxoPgdasPanel individual key={`fluxo:${companyId}:${competencia}`} api={api} dados={fechDados}
            companyId={companyId} competencia={competencia} razao={razao} onChanged={carregarApuracao}
            ocupado={fechLoading || extratoLoading} onAbrirExtrato={abrirExtratoPdf}
            acaoRetificar={(fechDados?.fluxoPgdas?.transmissao?.retificacaoExterna?.estado === 'PENDENTE' || ['aberta', 'calculada', 'fechada'].includes(estado)) && fechDados?.fluxoPgdas?.documentos?.guia?.envio?.estado === 'RETIFICACAO_PENDENTE' ? <Button variant="secondary" disabled={reabrindo || fechLoading || !api?.cancelarRetificacao} onClick={() => setConfirmarRetificacao('cancelar')}>Cancelar retificação</Button> : (estado === 'transmitida' || (fechDados?.fluxoPgdas?.transmissao?.confirmada && fechDados?.fluxoPgdas?.numeroDeclaracao && !['transmitindo', 'erro_transmissao'].includes(estado))) && <Button variant="secondary" onClick={() => { setMotivoRetificacao(''); setConfirmarRetificacao(true); }} disabled={divergencia || reabrindo || fechLoading || aguardandoReleitura}>Retificar</Button>} />}
          {!filial && !localBloqueado && fechDados && typeof api?.recuperarDocumentosPgdas === 'function' && !divergencia && (['PENDENTE', 'ERRO'].includes(fechDados.fluxoPgdas?.documentos?.guia?.estado)
            || ['PENDENTE', 'ERRO'].includes(fechDados.fluxoPgdas?.documentos?.extrato?.estado)
            || fechDados.fluxoPgdas?.documentos?.extrato?.disponibilidade?.declaracao?.ok === false
            || fechDados.fluxoPgdas?.documentos?.extrato?.disponibilidade?.recibo?.ok === false) &&
            <Button variant="secondary" onClick={() => setConfirmarDocumentos(contexto)} disabled={extratoLoading || fechLoading}>Recuperar documentos</Button>}

        </section>
        <AnexosIndividual key={`anexos:${companyId}:${competencia}`} {...(divergencia ? {} : baseTabelaAnexo(fechDados, snap))}
          referencia={divergencia ? null : fechDados?.referenciaFatorR} competencia={competencia} />
      </div>
      {historicoAberto && <HistoricoPgdas key={`${companyId}:${competencia}`} api={api} companyId={companyId} competencia={competencia} onClose={() => setHistoricoAberto(false)} onAtualizado={async value => { setExtrato(value); await carregarApuracao(); }} bloqueado={extratoLoading || ['transmitindo', 'erro_transmissao'].includes(estado)} />}
      {relatorioAberto && <Modal titulo={`Relatório de faturamento · ${competencia}`} tamanho="lg" aoFechar={() => setRelatorioAberto(false)}>
        <RelatorioFaturamentoPanel apuracaoAtual={snap} extratoSalvo={extrato} relatorio={relatorio}
          loading={relatorioLoading} gerando={relatorioGerando} erro={relatorioErro} onGerar={gerarRelatorio}
          onAbrirClassificacao={() => { setRelatorioAberto(false); setSugestaoAberta(true); }} imprimivel={!fechando} />
      </Modal>}

      {/* ⚠ A seção CADASTRO saiu daqui e virou a aba **Perfil fiscal**, do grupo Empresa
          (`renderPerfilFiscalTab.jsx`). Junto com ela foi consertado o default que imprimia
          "Simples Nacional" para empresa SEM REGIME cadastrado — ausência de dado virando
          afirmação, em verde, que nesta casa quer dizer concluído. */}

      {/* ⚠ A seção SUGESTÃO saiu daqui e virou MODAL (`components/SugestaoModal.jsx`), aberto
          pelo botão de pendências da barra acima — que já era a porta natural dela. Modal, e não
          painel embutido, porque esta página é impressa (`data-print-area`) e só pode haver UM por
          página: a classificação não fala do relatório de faturamento. */}
      {sugestaoAberta && (
        <SugestaoModal
          competencia={competencia}
          pendencias={pendencias}
          classificacao={classificacao}
          sugerir={sugerir}
          sugLoading={sugLoading}
          classificar={classificar}
          classificando={classificando}
          sugErro={sugErro}
          sugData={sugData}
          SugestaoAnexoTabela={SugestaoAnexoTabela}
          onClassificarPendencia={(p) => { setResolvendo(p); setSugestaoAberta(false); }}
          onClose={() => setSugestaoAberta(false)}
        />
      )}

      {bloqueioEnvio && <EnvioPendenteRetificacao key={`${companyId}:${competencia}`} api={api} companyId={companyId} competencia={competencia} bloqueio={bloqueioEnvio}
        aoVoltar={() => { setBloqueioEnvio(null); setConfirmarRetificacao(false); }}
        aoCancelar={async () => { setBloqueioEnvio(null); await carregarApuracao(); }} />}
      {confirmarRetificacao && !bloqueioEnvio && <Modal titulo={confirmarRetificacao === "cancelar" ? "Cancelar retificação" : "Reabrir apuração para retificar"} tamanho="sm" ocupado={reabrindo} aoFechar={() => setConfirmarRetificacao(false)} rodape={<><Button variant="secondary" disabled={reabrindo} onClick={() => setConfirmarRetificacao(false)}>Cancelar</Button><Button disabled={reabrindo || (confirmarRetificacao !== 'cancelar' && !motivoRetificacao.trim())} onClick={confirmarRetificacao === 'cancelar' ? cancelarRetificacao : abrirRetificar}>{reabrindo ? (confirmarRetificacao === 'cancelar' ? 'Salvando…' : 'Reabrindo…') : confirmarRetificacao === 'cancelar' ? 'Confirmar validade anterior e cancelar' : 'Reabrir apuração'}</Button></>}>
        <p><strong>{razao || 'Empresa'}</strong> · {competencia}</p>
        <p>{confirmarRetificacao === "cancelar" ? "Confirmo que a declaração anterior continua válida. O cancelamento restabelece a disponibilidade do DAS correspondente, sem enviar a guia." : "A declaração anterior permanece no histórico. Revise os valores antes de transmitir a retificadora."}</p>
        {confirmarRetificacao !== "cancelar" && <label style={{ display: 'grid', gap: 6 }}>Motivo<textarea value={motivoRetificacao} onChange={e => setMotivoRetificacao(e.target.value)} disabled={reabrindo} rows={3} maxLength={2000} /></label>}
      </Modal>}
      {resultadoDocumentos?.contexto === contexto && <p role="status">
        DAS: {rotuloDocumentoPgdas(resultadoDocumentos.guia)} · Extrato: {rotuloDocumentoPgdas(resultadoDocumentos.extrato)}.
        {resultadoDocumentos.guia?.reason || resultadoDocumentos.extrato?.reason || ''}
        {resultadoDocumentos.consultaOficial === 'DECLARACAO_NAO_ENCONTRADA' && ' A consulta oficial não encontrou a declaração desta competência. Confira a situação fiscal; esta ação não transmite.'}
        {(resultadoDocumentos.pendencias || []).map((p, i) => <span key={`${p.documento}-${i}`} style={{ display: 'block' }}>{p.documento === 'guia' ? 'DAS' : 'Extrato'}: {p.mensagem || 'Consulta inconclusiva; confira os documentos antes de repetir.'}</span>)}
      </p>}
      {confirmarDocumentos === contexto && <Modal titulo="Recuperar DAS e extrato" tamanho="sm" ocupado={extratoLoading} aoFechar={() => setConfirmarDocumentos(null)} rodape={<><Button variant="secondary" disabled={extratoLoading} onClick={() => setConfirmarDocumentos(null)}>Cancelar</Button><Button disabled={extratoLoading} onClick={recuperarDocumentos}>{extratoLoading ? 'Consultando…' : 'Confirmar consulta'}</Button></>}>
        <p>{razao || 'Empresa'} · {competencia}</p>
        <p>{divergencia ? 'A versão da declaração será conferida no SERPRO mesmo com documentos completos. Cópias válidas da mesma versão serão reutilizadas, preservando o histórico local.' : 'Os documentos faltantes serão consultados no SERPRO.'} A consulta tem o custo aplicável. Esta ação não retransmite a declaração, não envia documentos ao cliente e não confirma pagamento.</p>
      </Modal>}
      {/* Modal de fechamento reusado (calcular/fechar/transmitir/retificar). */}
      {fechando && api && (
        <FechamentoModal
          api={api}
          feedback={feedback}
          portalClientId={companyId}
          razao={razao}
          competencia={competencia}
          retificar={fechando.retificar === true}
          individual etapaInicial={fechando.etapa || "calcular"}
          onClassificar={() => { setFechando(null); setSugestaoAberta(true); }}
          onAbrirRelatorio={() => { setFechando(null); setRelatorioAberto(true); }}
          onClose={() => setFechando(null)}
           onChanged={async (mudanca) => { if (contextoAtual.current !== contexto) return; await carregarApuracao(); if (contextoAtual.current !== contexto) return; if (mudanca?.relatorioGerado) await carregarRelatorio(); else await gerarRelatorio(); }}
        />
      )}

      {resolvendo && (
        <ResolverPendenciaModal
          pendencia={resolvendo}
          myRole={myRole}
          saving={panel.saving}
          onClose={() => setResolvendo(null)}
          onResolver={async (payload) => {
            await panel.resolverPendencia(resolvendo.id, payload);
            if (contextoAtual.current !== contexto) return;
            setResolvendo(null);
            await Promise.all([carregarApuracao(), gerarRelatorio()]);
          }}
        />
      )}
    </div>
  );
}

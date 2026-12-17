import { validarRevisaoLocal, formularioLocalSn } from '../lib/revisaoLocalSnFormulario';
import { PendenciasPeriodoBanner } from "../../notas/components/PendenciasPeriodoBanner";
// Q15.7 — Modal de fechamento da apuração.
// Faturamento (read-only, das notas), folha 12m (grade), atividades (editável),
// aviso de disparidade, alíquota/DAS calculado. Botões: Calcular | Salvar | Transmitir.
import { createPortal } from "react-dom";
import { Fragment, useEffect, useRef, useState } from "react";
import { Aviso } from "../../../components/ui/Aviso";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { Feedback } from "../../../components/ui/Feedback";
import { CadastroFiscalForm } from "../../apuracao-v2/components/CadastroFiscalForm";
import { RelatorioFaturamentoPanel } from "../../apuracao-v2/components/RelatorioFaturamentoPanel";
import { PANEL, fmtMoney } from '../../notas/components/notasStyles.shared.js';
import { EmpresaZeradaPanel } from "./EmpresaZeradaPanel";
import { transmissaoPendente } from "./FluxoPgdasPanel";
import { Fs12DeclaratoriaPanel } from './Fs12DeclaratoriaPanel';
import { RevisaoIndividual, TratamentosDaAtividade, moedaApuracao, percentualApuracao } from '../../apuracao-v2/components/ApuracaoIndividualViews';
import { PreenchimentoRbt12 } from '../../apuracao-v2/components/PreenchimentoRbt12';
import { GrupoEstabelecimentosPanel, estabelecimentoZerado } from './GrupoEstabelecimentosPanel';
import { TratamentosTributariosEditor } from './TratamentosTributariosEditor';
import { possuiTratamentos, validarTratamentosFormulario, atividadeParaFormulario } from '../lib/tratamentosTributariosFormulario';
import { conferirGrupo, conferirDistribuicao, sugerirPorEstabelecimento } from './grupoEstabelecimentos';
import "./fechamento-modal.css";

function pasAnteriores(competencia, n = 12) {
  const [y, m] = String(competencia).split("-").map(Number);
  const out = [];
  for (let i = n; i >= 1; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function FechamentoContainer({ embedded, titulo, children, ...props }) {
  return embedded ? <section className="fechamento-modal" aria-label={titulo}>{children}</section> : <Modal titulo={titulo} {...props}>{children}</Modal>;
}
function ComposicaoFolha({ individual, aberta, aoFechar, ocupado, children }) {
  const [destino] = useState(() => document.createElement('div'));
  const estacionado = useRef(null);
  const visivel = useRef(null);
  useEffect(() => {
    if (!individual) return;
    (aberta ? visivel.current : estacionado.current)?.appendChild(destino);
    if (aberta) destino.querySelector('button:not(:disabled), input:not(:disabled)')?.focus();
  }, [individual, aberta, destino]);
  return individual ? <>
    <div hidden ref={estacionado} />
    {aberta && createPortal(<div className="fs12-dialogo">
      <Modal titulo="FS12" tamanho="sm" ocupado={ocupado} aoFechar={aoFechar}>
        <div ref={visivel} />
      </Modal>
    </div>, document.body)}
    {createPortal(children, destino)}
  </> : <>{children}</>;
}
// Translate the causal E2 response without turning a declaration number alone
// into confirmation. Legacy flat responses retain their explicit confirmation.
export function transmissaoConfirmadaDoResultado(result, {portalClientId,competencia,calculoId}) {
  const t = result?.transmissao || result?.fluxoPgdas?.transmissao;
  if (t?.confirmada !== true || result?.confirmada === false || t.declaracaoAnterior === true || transmissaoPendente(result)) return null;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia)) return null;
  const e2 = ['2026-11','2026-12'].includes(competencia);
  if (competencia > '2026-12') return null;
  const numero = e2 ? t.evidencia?.numeroDeclaracao : t.numeroDeclaracao;
  if (typeof numero !== 'string' || !numero.trim()) return null;
  if (e2 && (result.confirmada !== true || t.estado !== 'TRANSMITIDA'
    || t.evidencia.origem !== 'ALTAN' || t.evidencia.competencia !== competencia
    || result.calculoId !== calculoId || result.snapshot?.idempotencyKey !== calculoId
    || result.snapshot.portalClientId !== portalClientId || result.snapshot.competencia !== competencia
    || result.snapshot.estado !== 'transmitida' || result.snapshot.numeroDeclaracao !== numero)) return null;
  return {...t,numeroDeclaracao:numero,origem:t.evidencia?.origem || t.origem};
}
export function FechamentoModal({ api, feedback, portalClientId, competencia, razao, retificar = false, onClose, onChanged, embedded = false, onBusyChange, disabled = false, calculationOnly = false, individual = false, etapaInicial = 'calcular', onClassificar, onAbrirRelatorio }) {
  const [receitas, setReceitas] = useState({ interno: '', externo: '' });
  const [grupo, setGrupo] = useState(null);
  const [composicao, setComposicao] = useState(null);
  const [totaisEstabelecimentos, setTotaisEstabelecimentos] = useState([]);
  const [grupoErro, setGrupoErro] = useState('');
  const [grupoBusy, setGrupoBusy] = useState(false);
  const [grupoPendente, setGrupoPendente] = useState(false);
  const grupoPedido = useRef(0);
  const rascunhosGrupo = useRef(new Map());
  const contextoCarregado = useRef(null);
  const usarLocal = individual && typeof api.getRevisaoLocalSn === 'function';
  const [localSn, setLocalSn] = useState(null);
  const [localMensagem, setLocalMensagem] = useState('');
  const confirmacaoLocal = useRef(null);
  const revalidarLocal = useRef(false);
  const usarGrupo = !usarLocal && individual && typeof api.getGrupoEstabelecimentosFechamento === 'function';
  async function lerGrupo() {
    if (!usarGrupo) return null;
    const pedido = ++grupoPedido.current;
    setGrupoBusy(true);
    try {
      const out = await api.getGrupoEstabelecimentosFechamento(portalClientId, competencia);
      if (contextoAtual.current !== contexto || pedido !== grupoPedido.current) return null;
      if (out?.ok !== true || !Array.isArray(out.grupo?.opcoes)) throw Error('Não foi possível conferir os estabelecimentos autorizados.');
      setGrupo(out.grupo); setGrupoErro('');
      return out.grupo;
    } catch (e) {
      if (contextoAtual.current === contexto && pedido === grupoPedido.current) setGrupoErro(e.message || 'Falha ao conferir estabelecimentos. Revalide antes de continuar.');
      throw e;
    } finally { if (contextoAtual.current === contexto && pedido === grupoPedido.current) setGrupoBusy(false); }
  }
  async function confirmarGrupo(selecao) {
    if (operacao.current || disabled || grupoBusy) return;
    operacao.current = true; setGrupoBusy(true); invalidarCalculo();
    try {
      const out = await api.confirmarGrupoEstabelecimentosFechamento(portalClientId, competencia, { ...selecao, revisaoEsperada: grupo.revisao, manifestoEsperado: grupo.manifesto });
      if (contextoAtual.current !== contexto) return;
      if (out?.ok !== true || !out.grupo?.estabelecimentos?.length) throw Error('Confirmação dos estabelecimentos não comprovada. Revalide.');
      if (out.grupo.matrizPortalClientId !== selecao.matrizPortalClientId || out.grupo.estabelecimentos.length !== selecao.estabelecimentos.length
        || out.grupo.estabelecimentos.some(e => !selecao.estabelecimentos.includes(e.portalClientId))) throw Error('A composição retornada difere da seleção confirmada. Revalide os estabelecimentos.');
      const atual = await lerGrupo();
      if (contextoAtual.current !== contexto || !atual) return;
      const erro = conferirGrupo(atual, out.grupo, portalClientId, competencia);
      setComposicao(out.grupo); setGrupoErro(erro);
      setTotaisEstabelecimentos(prev => out.grupo.estabelecimentos.map(e => prev.find(t => t.cnpj === e.cnpj) || { cnpj: e.cnpj, valorInterno: '', valorExterno: '' }));
    } catch (e) { if (contextoAtual.current === contexto) setGrupoErro(e.message || 'Não foi possível confirmar. Revalide os estabelecimentos.'); }
    finally { operacao.current = false; if (contextoAtual.current === contexto) setGrupoBusy(false); }
  }
  const [receitasConsultadas, setReceitasConsultadas] = useState(null);
  const [consultandoReceitas, setConsultandoReceitas] = useState(false);
  const consultaReceitas = useRef(0);
  const centavos = value => {
    if (value == null || !/^\d+(\.\d{1,2})?$/.test(String(value).trim())) return null;
    const n = Math.round(Number(value) * 100);
    return Number.isSafeInteger(n) ? n : null;
  };
  const somaMercado = (lista, campo) => {
    const valores = lista.map(a => centavos(a[campo]));
    const total = valores.reduce((s, v) => s + (v ?? 0), 0);
    return lista.length && valores.every(v => v !== null) && Number.isSafeInteger(total) ? total : null;
  };
  async function consultarFaturamento() {
    const seq = ++consultaReceitas.current;
    const rev = revisao.current;
    setConsultandoReceitas(true); setReceitasConsultadas(null);
    try {
      const out = await api.getFechamento(portalClientId, competencia);
      if (contextoAtual.current !== contexto || seq !== consultaReceitas.current || rev !== revisao.current) return;
      if (!out || out.ok === false) throw Error('Não foi possível consultar o faturamento salvo.');
      const fat = (out.dados || out).faturamento;
      if (centavos(fat?.interno) === null || centavos(fat?.externo) === null) throw Error('Faturamento por mercado indisponível; os valores editados foram preservados.');
      setReceitasConsultadas({ interno: String(fat.interno), externo: String(fat.externo) });
    } catch (e) { if (contextoAtual.current === contexto && seq === consultaReceitas.current) avisarErro(e); }
    finally { if (contextoAtual.current === contexto && seq === consultaReceitas.current) setConsultandoReceitas(false); }
  }
  const [etapa, setEtapa] = useState(etapaInicial);
  const [baseAberta, setBaseAberta] = useState(null);
  const [confirmarCalculo, setConfirmarCalculo] = useState(false);
  const [fs12Resumo, setFs12Resumo] = useState(null);
  const [rbt12Resumo, setRbt12Resumo] = useState(null);
  const preenchimentoRbt12 = useRef(null);
  const contexto = portalClientId + ':' + competencia;
  const contextoAtual = useRef(contexto); contextoAtual.current = contexto;
  const revisao = useRef(0);
  const referenciaRevisao = useRef(null);
  const operacao = useRef(false);
  const pedidoAtual = useRef(0);
  const pedidoSimulacao = useRef(null);
  const [dados, setDados] = useState(null);
  const [contextoTransmissaoPendente, setContextoTransmissaoPendente] = useState(null);
  const [erroLocal, setErroLocal] = useState(null);
  const [erroCarga, setErroCarga] = useState(false);
  function avisarErro(err, fallback) {
    const code = err?.code || err?.payload?.error;
    let mensagem = code === "SERPRO_CHAMADA_REPETIDA"
      ? "Esta tentativa repetiria uma consulta recente ao SERPRO. Confira o resultado em Tarefas antes de tentar novamente."
      : code === "RECEITAS_ANTERIORES_NAO_CONVERGIU"
        ? (err?.message && err.message !== code ? err.message : "Não foi possível conciliar as receitas anteriores exigidas pelo PGDAS-D. Confira o histórico de receitas antes de recalcular. Esta simulação não concluiu.")
        : err?.message || fallback;
    if (code === "SERPRO_CHAMADA_REPETIDA") {
      const espera = Number(err?.payload?.retryAfterSeconds);
      if (Number.isFinite(espera) && espera > 0) mensagem += ` Aguarde pelo menos ${Math.ceil(espera)} segundos antes de uma nova tentativa. Nenhuma repetição será automática.`;
    }
    if (code === "RECEITAS_ANTERIORES_NAO_CONVERGIU") {
      const periodos = err?.payload?.detalhe?.periodosRemovidos;
      for (const [chave, rotulo] of [["receitas", "receitas"], ["folhas", "folha"]]) {
        const meses = Array.isArray(periodos?.[chave]) ? periodos[chave].filter(p => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p))).map(p => String(p).slice(5) + "/" + String(p).slice(0, 4)) : [];
        if (meses.length) mensagem += " Períodos de " + rotulo + " removidos conforme retorno da Receita: " + meses.join(", ") + ".";
      }
    }
    setErroLocal(mensagem);
    feedback?.notifyError?.(mensagem);
  }
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [fs12Busy, setFs12Busy] = useState(false), [aptidao, setAptidao] = useState(null), [aptidaoErro, setAptidaoErro] = useState('');
  const aptidaoGeneration = useRef(0);
  useEffect(() => { onBusyChange?.(acting || fs12Busy || grupoBusy); return () => onBusyChange?.(false); }, [acting, fs12Busy, grupoBusy, onBusyChange]);
  async function lerAptidao() {
    const generation = ++aptidaoGeneration.current;
    setAptidao(null); setAptidaoErro('');
    if (competencia < '2026-11') return;
    try {
      if (!api.getAptidaoFiscalFechamento) throw Error('Aptidão fiscal indisponível.');
      const response = await api.getAptidaoFiscalFechamento(portalClientId, competencia);
      if (contextoAtual.current !== contexto || generation !== aptidaoGeneration.current) return;
      if (response?.ok !== true || response.aptidao?.portalClientId !== portalClientId || response.aptidao?.competencia !== competencia) throw Error('Aptidão fiscal incompatível.');
      setAptidao(response.aptidao);
    } catch (error) { if (contextoAtual.current === contexto && generation === aptidaoGeneration.current) setAptidaoErro(error.message || 'Aptidão fiscal indisponível.'); }
  }
  useEffect(() => { void lerAptidao(); return () => { aptidaoGeneration.current++; }; }, [api, portalClientId, competencia]);
  function folhaConfirmada() { invalidarCalculo(); void lerAptidao(); }
  const [atividades, setAtividades] = useState([]);
  const [distribuicao, setDistribuicao] = useState(null);
  const [atividadeAberta, setAtividadeAberta] = useState(null);
  const adicionarAtividadeRef = useRef(null);
  const [atividadeOpcoes, setAtividadeOpcoes] = useState([]); // Q19: catálogo PGDAS-D p/ dropdown
  const [folha, setFolha] = useState({}); // { pa: valor }
  const [resultado, setResultado] = useState(null);
  const [formularioRecuperado, setFormularioRecuperado] = useState(null);
  const [showTransmit, setShowTransmit] = useState(false);
  const [confirmComp, setConfirmComp] = useState("");
  const intencaoIndividual = resultado?.calculoId
    && resultado.calculoId === dados?.calculoRecuperavel?.calculoId
    && resultado.intencao === dados.calculoRecuperavel.intencao
    && ['ORIGINAL', 'RETIFICACAO'].includes(resultado.intencao) ? resultado.intencao : null;
  const intencaoRetificar = individual ? intencaoIndividual === 'RETIFICACAO' : resultado?.intencao === 'RETIFICACAO' || retificar;
  useEffect(() => { setConfirmComp(''); setShowTransmit(false); }, [retificar, resultado?.calculoId, resultado?.intencao]);
  const [semMovimento, setSemMovimento] = useState(false); // declaração zerada (empresa sem receita)
  // Relatório de faturamento — gerado logo depois do Calcular (ver `gerarRelatorio`).
  const [relatorio, setRelatorio] = useState(null);
  const [relatorioGerando, setRelatorioGerando] = useState(false);
  const [relatorioErro, setRelatorioErro] = useState(null);
  // Q44: Cadastro Fiscal acessível no próprio fluxo de apuração (a aba "Apuração V2" saiu do menu).
  const [showCadastro, setShowCadastro] = useState(false);
  const [cadastroData, setCadastroData] = useState(null); // { cadastro, cnaePrincipalRef }
  const [savingCadastro, setSavingCadastro] = useState(false);

  async function abrirCadastro() {
    setErroLocal(null);
    try {
      if (!api.getCadastroFiscal) throw new Error("Consulta de cadastro indisponível.");
      const out = await api.getCadastroFiscal(portalClientId);
      if (out?.ok !== true) throw new Error(out?.message || "Falha ao consultar cadastro.");
      if (contextoAtual.current !== contexto) return;
      // pré-preenche o CNAE que a empresa já tem (Company) quando não há CadastroFiscal ainda
      const cadastro = out?.cadastro || (dados?.cnaePrincipal ? { cnaePrincipal: dados.cnaePrincipal, regime: "SIMPLES_NACIONAL" } : null);
      setCadastroData({ cadastro, cnaePrincipalRef: out?.cnaePrincipalRef || null });
    } catch {
      if (contextoAtual.current !== contexto) return;
      avisarErro(null, "Não foi possível carregar o cadastro fiscal. Tente abrir o cadastro novamente; nenhum dado foi alterado.");
      return;
    }
    setShowCadastro(true);
  }

  async function salvarCadastro(payload) {
    setSavingCadastro(true);
    try {
      if (typeof api.saveCadastroFiscal !== 'function') throw Error('Gravação cadastral indisponível.');
      const out = await api.saveCadastroFiscal(portalClientId, payload);
      if (contextoAtual.current !== contexto) return;
      if (out && out.ok === false) throw new Error(out?.message || out?.error || "Falha ao salvar cadastro");
      feedback?.notifySuccess?.("Cadastro fiscal salvo.");
      setShowCadastro(false);
      await load(); // recarrega dados (atividades/anexo do CNAE, cadastroCompleto)
    } catch (err) {
      feedback?.notifyError?.(err?.message || "Erro ao salvar cadastro fiscal");
    } finally { setSavingCadastro(false); }
  }

  async function load(restaurarRascunho = false, consolidado = etapa !== 'calcular') {
    const pedido = ++pedidoAtual.current;
    contextoCarregado.current = null;
    setGrupo(null); setGrupoErro(''); setGrupoPendente(false); setComposicao(null); setTotaisEstabelecimentos([]);
    const vigente = () => contextoAtual.current === contexto && pedidoAtual.current === pedido;
    setErroLocal(null); setErroCarga(false);
    setLoading(true); setActing(false); setRelatorioGerando(false); setDados(null); invalidarCalculo(); setShowCadastro(false); setCadastroData(null); setSemMovimento(false);
    try {
      // Q19: carrega o catálogo oficial de atividades (de-para idAtividade) em paralelo.
      const [out, atvOut, grupoAtual, respostaLocal] = await Promise.all([
        api.getFechamento(portalClientId, competencia),
        api.listAtividadesPgdasd?.(portalClientId, `${competencia}-01`).catch(() => null),
        usarGrupo ? lerGrupo().catch(() => null) : null,
        usarLocal ? api.getRevisaoLocalSn(portalClientId, competencia) : null,
      ]);
      if (!vigente()) return;
      if (!out || out.ok === false) throw new Error(out?.message || 'Leitura da apuração indisponível.');
      const local = usarLocal ? validarRevisaoLocal(respostaLocal, portalClientId, competencia) : null;
      setLocalSn(local); revalidarLocal.current = false;
      const d = out?.dados || out;
      // Somente o envelope validado pelo servidor pode recuperar um cálculo. Snapshot cru não habilita ações.
      const candidato = d?.calculoRecuperavel;
      const recuperado = candidato?.calculoId && Array.isArray(candidato.formulario?.atividades)
        && Array.isArray(candidato.formulario?.folhaMensal12) && candidato.formulario?.regimeApuracao
        ? candidato : null;
      const formulario = local && !consolidado ? local.formulario : recuperado?.formulario;
      setComposicao(formulario?.grupoEstabelecimentos || grupoAtual?.composicao || null);
      setTotaisEstabelecimentos(formulario?.totaisEstabelecimentos || (grupoAtual?.composicao?.estabelecimentos || []).map(e => ({ cnpj: e.cnpj, valorInterno: '', valorExterno: '' })));
      setReceitas(formulario ? {
        interno: formulario.semMovimento ? '0' : somaMercado(formulario.atividades, 'valorInterno') == null ? '' : String(somaMercado(formulario.atividades, 'valorInterno') / 100),
        externo: formulario.semMovimento ? '0' : somaMercado(formulario.atividades, 'valorExterno') == null ? '' : String(somaMercado(formulario.atividades, 'valorExterno') / 100),
      } : { interno: d.faturamento?.interno == null ? '' : String(d.faturamento.interno), externo: d.faturamento?.externo == null ? '' : String(d.faturamento.externo) });
      setReceitasConsultadas(null);
      setDados(formulario ? { ...d, regimeApuracao: formulario.regimeApuracao } : d);
      // Dica: empresa marcada como zerada + sem faturamento → já sugere o modo sem movimento.
      // `semFaturamento` é a afirmação POR MÊS feita na aba Lançamentos; `empresaZerada` é da
      // empresa inteira. Qualquer uma das duas pré-marca a caixa — mas só PRÉ-MARCA: quem aperta
      // o botão continua sendo o contador, porque isto vira ato fiscal.
      if (!local && d?.semMovimentoDisponivel && (d?.empresaZerada || d?.semFaturamento)) setSemMovimento(true);
      setAtividadeOpcoes(Array.isArray(atvOut?.atividades) ? atvOut.atividades : []);
      setAtividades(formulario ? formulario.atividades : Array.isArray(d?.atividades) ? d.atividades.filter((a) => a && a.idAtividade != null && (!local || !a.cnpjEstabelecimento || String(a.cnpjEstabelecimento).replace(/\D/g, '') === local.cnpj)) : []);
      // folha: pré-preenche da memória se houver
      const folhaInit = {};
      const serie = formulario?.folhaMensal12 || d?.folhaMensal12;
      if (Array.isArray(serie)) for (const f of serie) folhaInit[f.pa] = f.valor;
      setFolha(folhaInit);
      if (local) setSemMovimento(local.formulario?.semMovimento === true);
      if (recuperado && (!local || consolidado)) {
        setFormularioRecuperado(formulario);
        setResultado({ ...recuperado, recuperado: true });
      } else if (typeof d?.calculoRecuperacaoMotivo === "string" && d.calculoRecuperacaoMotivo) {
        setErroLocal(d.calculoRecuperacaoMotivo);
      }
      const rascunho = restaurarRascunho && rascunhosGrupo.current.get(contexto);
      if (rascunho) {
        setReceitas(rascunho.receitas); setAtividades(rascunho.atividades); setFolha(rascunho.folha);
        setComposicao(rascunho.composicao); setTotaisEstabelecimentos(rascunho.totaisEstabelecimentos);
        setSemMovimento(rascunho.semMovimento); setResultado(null); setFormularioRecuperado(null);
      }
      referenciaRevisao.current = rascunho ? null : revisao.current;
      contextoCarregado.current = contexto;
    } catch (err) {
      if (vigente()) { setErroCarga(true); avisarErro(err, "Falha ao carregar fechamento"); }
    } finally { if (vigente()) setLoading(false); }
  }
  // Recarregar apenas ao trocar o contexto; feedback novo não descarta edição.
  const carregarContexto = useRef(load); carregarContexto.current = load;
  if (individual && contextoCarregado.current === contexto && !loading && !resultado && etapa === 'calcular') rascunhosGrupo.current.set(contexto, { receitas, atividades, folha, composicao, totaisEstabelecimentos, semMovimento });
  useEffect(() => {
    const pedidos = pedidoAtual, revisoes = revisao;
    carregarContexto.current(true);
    return () => { pedidos.current += 1; revisoes.current += 1; consultaReceitas.current += 1; grupoPedido.current += 1; };
  }, [portalClientId, competencia]);
  useEffect(() => { setEtapa(etapaInicial); setBaseAberta(null); setConfirmarCalculo(false); setFs12Resumo(null); setRbt12Resumo(null); }, [portalClientId, competencia, etapaInicial]);

  const temFatorR = atividades.some((a) => a.sujeitoFatorR);
  // Corte de apresentação; janela e exigência são consultadas na política B1.
  // O novo rascunho não é entrada fiscal, nem altera o envelope recuperado.
  const novaApresentacaoFs12 = competencia >= '2026-11';
  const folhaSerie = formularioRecuperado?.folhaMensal12 ?? (novaApresentacaoFs12 ? []
    : pasAnteriores(competencia).map((pa) => ({ pa, valor: Number(folha[pa] || 0) })));

  // ⚠ ZERADA É QUEM **SOMA** ZERO — não quem tem a lista vazia.
  //
  // A caixa "Declarar SEM MOVIMENTO" morava dentro do ramo `atividades.length === 0`, e por isso
  // era INALCANÇÁVEL justamente na empresa sem faturamento: o backend preenche a lista sem
  // depender de receita nenhuma — pela memória da última competência, ou pelo CNAE
  // (`montarAtividadesDoCnae` emite a linha "mesmo com faturamento 0, só pra TRAZER o ANEXO").
  // Medido em produção: 166 das 190 competências sem faturamento chegam aqui com UMA atividade de
  // R$ 0,00 — tabela na tela, caixa nenhuma, e o botão Calcular ativo mandando ao SERPRO (pago) um
  // payload que o próprio `buildDeclaracaoPayload` esvazia antes de enviar.
  const somaAtividades = atividades.reduce(
    (s, a) => s + Number(a?.valorInterno || 0) + Number(a?.valorExterno || 0), 0,
  );
  const declaracaoZerada = somaAtividades === 0;
  const grupoSemMovimentoConfirmado = Boolean(composicao?.estabelecimentos?.length
    && composicao.estabelecimentos.every(e => {
      const total = totaisEstabelecimentos.find(t => t.cnpj === e.cnpj);
      return estabelecimentoZerado(total) && total.semMovimento === true;
    }));
  const erroGrupo = usarGrupo ? grupoBusy ? 'Conferindo estabelecimentos.' : grupoPendente ? 'Confirme ou restaure a composição dos estabelecimentos antes de continuar.' : grupoErro || (!grupo ? 'Revalide os estabelecimentos antes de continuar.' : conferirGrupo(grupo, composicao, portalClientId, competencia)) : '';
  const erroTratamentos = individual ? atividades.map((a, i) => {
    const opcoes = atividadeOpcoes.find(o => String(o.idAtividade) === String(a.idAtividade))?.tratamentos;
    const erro = validarTratamentosFormulario(a, opcoes, competencia);
    return erro ? `Parcela ${i + 1}: ${erro}` : '';
  }).find(Boolean) || '' : '';
  const payloadGrupo = composicao ? { grupoEstabelecimentos: composicao, totaisEstabelecimentos: totaisEstabelecimentos.map(t => ({ ...t, valorInterno: Number(t.valorInterno), valorExterno: Number(t.valorExterno) })), totaisConsolidados: { valorInterno: Number(receitas.interno), valorExterno: Number(receitas.externo) } } : {};
  const erroDistribuicaoGrupo = conferirDistribuicao(composicao, totaisEstabelecimentos, receitas, atividades)
    || (composicao && totaisEstabelecimentos.some(t => estabelecimentoZerado(t) && t.semMovimento !== true)
      ? 'Confirme Sem movimento em cada estabelecimento com os dois mercados zerados.' : '');
  const referenciaFatorVigente = contextoCarregado.current === contexto && !loading && !erroCarga
    && dados?.portalClientId === portalClientId && dados?.competencia === competencia
    && referenciaRevisao.current === revisao.current && !rbt12Resumo?.editada
    && (!fs12Resumo || fs12Resumo.confirmada === true) && !dados?.divergenciaVersoes?.divergente
    ? dados?.referenciaFatorR : null;
  const estabelecimentoIncompativel = individual && !composicao && atividades.some(a => a.cnpjEstabelecimento
    && String(a.cnpjEstabelecimento).replace(/\D/g, '') !== String(dados?.cnpj || '').replace(/\D/g, ''));
  const zeroLocalConfirmado = Boolean(localSn && semMovimento && atividades.length === 0
    && centavos(receitas.interno) === 0 && centavos(receitas.externo) === 0);
  const erroReceitas = individual && (['interno', 'externo'].some(m => centavos(receitas[m]) === null)
    ? 'Informe os dois mercados em reais, com até dois centavos decimais; vazio não equivale a zero.'
    : !zeroLocalConfirmado && ['interno', 'externo'].some(m => somaMercado(atividades, m === 'interno' ? 'valorInterno' : 'valorExterno') !== centavos(receitas[m]))
      ? 'Distribua exatamente o faturamento de cada mercado entre as atividades, sem duplicar receitas.' : '');
  // O backend recusa antes de gastar a chamada; aqui é só antecipação, com o motivo à vista.
  const bloqueioCentral = individual && dados?.divergenciaVersoes?.divergente ? dados.divergenciaVersoes.mensagem : disabled ? 'Seu acesso permite somente consulta.' : estabelecimentoIncompativel
    ? 'O cálculo atual aceita somente o CNPJ da empresa. Confira a classificação por estabelecimento antes de calcular; os dados foram preservados.'
    : erroGrupo || erroDistribuicaoGrupo || erroReceitas || erroTratamentos || (individual && novaApresentacaoFs12 && !fs12Resumo?.confirmada
    ? 'Consulte e confirme a FS12 vigente antes de calcular. O rascunho não alimenta o cálculo.'
    : novaApresentacaoFs12 && aptidao?.capacidades?.calcular !== true
    ? aptidaoErro || aptidao?.impedimentos?.map(p => typeof p === 'string' ? p : p.mensagem).join(' ') || 'Conferindo aptidão fiscal e folha confirmada.'
    : !declaracaoZerada || semMovimento || grupoSemMovimentoConfirmado
    ? ""
    : (dados?.semMovimentoDisponivel
      ? "As atividades somam R$ 0,00. Marque \"Declarar SEM MOVIMENTO\" se o mês não teve receita."
      : `A empresa tem faturamento de ${fmtMoney(dados?.faturamento?.total)} na competência — preencha os valores das atividades antes de calcular.`));

  function confirmacaoVigente() {
    const atual = confirmacaoLocal.current;
    return atual?.contexto === contexto && contextoAtual.current === contexto
      && atual.versao === revisao.current && atual.local === localSn;
  }
  const localConfirmada = confirmacaoVigente();
  const motivoCalcularBloqueado = localSn && !localConfirmada ? (disabled ? 'Seu acesso permite somente consulta.' : erroReceitas || erroTratamentos || (declaracaoZerada && !semMovimento ? 'Confirme Sem movimento explicitamente.' : '')) : bloqueioCentral;
  const motivoTransmitirBloqueado = (contextoTransmissaoPendente === contexto || transmissaoPendente(dados) ? 'Transmissão aguardando confirmação.' : '') || erroGrupo || erroDistribuicaoGrupo || (individual && !formularioRecuperado ? 'Revisão salva indisponível. Recarregue antes de transmitir.' : individual && dados?.divergenciaVersoes?.divergente ? dados.divergenciaVersoes.mensagem : individual && !intencaoIndividual ? 'Confira a intenção e a revisão salva antes de transmitir.' : novaApresentacaoFs12 && aptidao?.capacidades?.transmitir !== true ? aptidaoErro || aptidao?.impedimentos?.map(p => typeof p === 'string' ? p : p.mensagem).join(' ') || 'Transmissão não autorizada para este cálculo. Recarregue a aptidão.' : '');

  // Conferência da folha: o backend deriva dos lançamentos contábeis (FolhaDerivadaService).
  // Serve para COMPARAR com o que é digitado — o Fator R decide Anexo III ou V e, até aqui, esse
  // número não tinha nenhuma segunda fonte.
  const derivada = dados?.folhaDerivada || null;
  const derivadaDisponivel = Boolean(derivada?.disponivel);
  // Casa pelo MESMO formato que o modal usa em `pasAnteriores` ("YYYY-MM"). A série do backend
  // também traz `pa` numérico (AAAAMM, formato do PGDAS-D); usar aquele aqui não casa com nada e a
  // comparação por mês fica silenciosamente vazia.
  const derivadaPorPa = new Map((derivada?.porMes || []).map((m) => [String(m.competencia), Number(m.valor)]));
  const totalDerivado = Number(derivada?.total || 0);
  const totalDigitado = folhaSerie.reduce((s, f) => s + Number(f.valor || 0), 0);
  const folhaConfere = derivadaDisponivel && Math.abs(totalDigitado - totalDerivado) <= 0.01;
  // ⚠ ZERO CONTRA ZERO NÃO É CONFERÊNCIA. `|0 − 0| ≤ 0.01` é verdadeiro, e a caixa ficava VERDE
  // dizendo "✓ Confere com os lançamentos de folha (R$ 0,00)" — enquanto a caixa logo abaixo,
  // âmbar, afirmava "mas há folha lançada no período". Duas caixas se contradizendo no mesmo
  // scroll, numa tela que transmite ato fiscal.
  //
  // Não houve conferência nenhuma: não há folha digitada NEM lançamento derivado para comparar.
  // Um ✓ verde ali CONCLUI O QUE NÃO FOI FEITO — a mesma forma de erro que este projeto já julgou
  // e escreveu por extenso em `apuracao-v2/pages/renderApuracaoV2Tab.jsx` ("'✓ Nenhuma pendência
  // aberta' EM VERDE CONCLUÍA O QUE NÃO FOI FEITO").
  //
  // ⚠ `folhaConfere` continua sendo quem pinta a borda dos campos mês a mês na grade — só o
  // caminho 0×0 mudou de comportamento, e é por isso que a guarda é uma segunda constante em vez
  // de uma alteração no predicado.
  const haOQueConferir = totalDerivado > 0 || totalDigitado > 0;
  // Quais contas o backend somou. Aparece no title da caixa: quando o plano de contas da empresa
  // não casa com as dicas do template, o derivado vem zerado — e "não tem folha" e "não achei a
  // conta" são coisas diferentes que a tela precisa conseguir distinguir.
  const contasDaConferencia = Array.isArray(derivada?.contasConsideradas) ? derivada.contasConsideradas : [];

  // ⚠ CAMPO LIMPO CONTINUA LIMPO. `Number("") || 0` é `0`, e enquanto era isso que ficava no estado,
  // apagar o campo escrevia um ZERO — indistinguível de "o contador conferiu e é zero mesmo". O
  // backend deixa `null` de propósito quando não sabe o valor (memória com 2+ atividades: não existe
  // regra de rateio), e essa distinção morreria na primeira tecla. `null` some no envio: tanto
  // `somaAtividades` quanto `buildDeclaracaoPayload` leem `Number(v || 0)`.
  function invalidarConfirmacao() {
    confirmacaoLocal.current = null;
    setConfirmarCalculo(false);
    setLocalMensagem('');
  }
  function invalidarCalculo() {
    revisao.current += 1;
    if (localSn) invalidarConfirmacao();
    setDistribuicao(null);
    setFormularioRecuperado(null);
    setResultado(null); setRelatorio(null); setRelatorioErro(null); setShowTransmit(false); setConfirmComp('');
  }
  function setAtvValor(idx, campo, valor) {
    invalidarCalculo();
    const limpo = individual ? (String(valor).trim() === '' ? null : centavos(valor) === null ? valor : Number(valor)) : String(valor).trim() === "" ? null : (Number(valor) || 0);
    setAtividades((prev) => prev.map((a, i) => i === idx ? { ...a, [campo]: limpo } : a));
  }

  // Q19: trocar a atividade de uma linha → o anexo/mercado/Fator-R vêm junto (do catálogo).
  function setAtvAtividade(idx, idAtividade) {
    if (individual && possuiTratamentos(atividades[idx])) {
      avisarErro(null, 'Esta classificação tem tratamentos salvos. A troca exige revisão desses tratamentos no domínio; nenhum dado foi descartado.');
      return;
    }
    invalidarCalculo();
    const opt = atividadeOpcoes.find((o) => String(o.idAtividade) === String(idAtividade));
    if (!opt) return;
    setAtividades((prev) => prev.map((a, i) => i === idx ? {
      ...a,
      idAtividade: opt.idAtividade,
      descricao: opt.descricao,
      anexoImplicito: opt.anexoImplicito,
      mercado: opt.mercado,
      sujeitoFatorR: opt.sujeitoFatorR,
      tipoReceita: opt.tipoReceita,
    } : a));
  }

  function addAtividade() {
    invalidarCalculo();
    const opt = atividadeOpcoes[0];
    if (!opt) { feedback?.notifyError?.("Catálogo de atividades indisponível."); return; }
    setAtividades((prev) => [...prev, {
      idAtividade: opt.idAtividade, descricao: opt.descricao, anexoImplicito: opt.anexoImplicito,
      mercado: opt.mercado, sujeitoFatorR: opt.sujeitoFatorR, tipoReceita: opt.tipoReceita,
      valorInterno: 0, valorExterno: 0,
    }]);
  }

  function removeAtividade(idx) {
    invalidarCalculo();
    setAtividades((prev) => prev.filter((_, i) => i !== idx));
    setAtividadeAberta(null);
    if (individual) {
      const acoes = adicionarAtividadeRef.current;
      const adicionar = acoes?.querySelector("button");
      (adicionar && !adicionar.matches(':disabled') ? adicionar : acoes)?.focus();
    }
  }

  function sugerirDistribuicao() {
    if (composicao) {
      try {
        const linhas = sugerirPorEstabelecimento(atividades, totaisEstabelecimentos, atividadeOpcoes);
        setDistribuicao({ linhas, origem: JSON.stringify({ atividades, receitas }), revisao: revisao.current });
      } catch (e) { avisarErro(e); }
      return;
    }
    const totais = { INTERNO: centavos(receitas.interno), EXTERNO: centavos(receitas.externo) };
    const cnpj = v => String(v || '').replace(/\D/g, '');
    const linhas = atividades.map(a => ({ ...a, mercado: atividadeOpcoes.find(o => String(o.idAtividade) === String(a.idAtividade))?.mercado || a.mercado }));
    if (!linhas.length || Object.values(totais).some(v => v === null) || linhas.some(a =>
      !['INTERNO', 'EXTERNO'].includes(a.mercado) || (a.cnpjEstabelecimento && cnpj(a.cnpjEstabelecimento) !== cnpj(dados.cnpj)))) {
      avisarErro(null, 'Confira os mercados no catálogo e o estabelecimento. O cálculo atual aceita somente o CNPJ da empresa; distribuição entre filiais não está disponível.');
      return;
    }
    for (const mercado of ['INTERNO', 'EXTERNO']) {
      const grupo = linhas.filter(a => a.mercado === mercado);
      if (!grupo.length && totais[mercado] > 0) { avisarErro(null, `Adicione uma atividade do mercado ${mercado.toLowerCase()} antes de distribuir.`); return; }
      grupo.forEach((a, i) => {
        const valor = Math.floor(totais[mercado] / grupo.length) + (i < totais[mercado] % grupo.length ? 1 : 0);
        a.valorInterno = mercado === 'INTERNO' ? valor / 100 : 0;
        a.valorExterno = mercado === 'EXTERNO' ? valor / 100 : 0;
      });
    }
    setDistribuicao({ linhas, origem: JSON.stringify({ atividades, receitas }), revisao: revisao.current });
  }

  function adicionarSugestao(atividade) {
    if (!atividade.executavel || atividades.some(a => a.idAtividade === atividade.idAtividade)) return;
    invalidarCalculo();
    setAtividades(prev => [...prev, {
      ...atividadeParaFormulario(atividade),
      idAtividade: atividade.idAtividade, descricao: atividade.descricao,
      mercado: atividade.mercado, anexoImplicito: atividade.anexoImplicito,
      sujeitoFatorR: atividade.sujeitoFatorR, valorInterno: null, valorExterno: null,
    }]);
    setDados(prev => ({ ...prev, prefillValor: { ...prev.prefillValor, indefinido: true,
      origem: 'sugestao_documental', motivo: 'Confira a receita, o mercado e as retenções desta competência para a atividade adicionada.' } }));
  }

  // Rótulo da opção no dropdown: descrição + anexo (+ ★FR).
  function optLabel(o) {
    return `${o.descricao || `#${o.idAtividade}`} — Anexo ${o.anexoImplicito}${o.sujeitoFatorR ? " ★FR" : ""}`;
  }

  // Texto completo da atividade da LINHA, para o `title` do select. Cai na descrição gravada quando
  // a atividade não está no catálogo — o mesmo fallback que o ramo sem dropdown já usa.
  function tituloAtividade(a) {
    const doCatalogo = atividadeOpcoes.find((o) => String(o.idAtividade) === String(a.idAtividade));
    return doCatalogo ? optLabel(doCatalogo) : (a.descricao || `#${a.idAtividade}`);
  }

  // ⚠ O RELATÓRIO DE FATURAMENTO É **GERADO** AQUI, E NÃO APENAS LIDO — a decisão e o porquê.
  //
  // O pedido do dono foi *"deve ser exibido esse relatorio ao calcularmos e ele deve ser salvo"*.
  // Só exibir o salvo cumpriria a letra e falharia o sentido: na primeira apuração de uma
  // competência não existe foto nenhuma (a tela mostraria o vazio bem no momento em que o
  // relatório deveria aparecer), e nas seguintes apareceria a foto de ANTES do que se acabou de
  // conferir — um relatório com data de geração velha ao lado de um DAS recém-calculado é pior
  // que relatório nenhum.
  //
  // Gerar é seguro e barato: o `POST /relatorio-faturamento/:competencia` não chama ADN, SEFAZ nem
  // SERPRO (é leitura do nosso banco), e o pré-apurado roda o motor local com `persistir: false` —
  // ele NÃO grava `ApuracaoSnapshot` e não muda o estado da apuração da empresa.
  //
  // ⚠ E ELE NÃO ESTÁ NO CAMINHO DO CALCULAR. A chamada sai DEPOIS de `setResultado` e do
  // `notifySuccess`, em `try/catch` próprio e com `acting` já liberado: o Calcular não fica mais
  // lento nem falha por causa do relatório. Se a geração falhar, o cálculo continua valendo e o
  // painel abaixo diz que o relatório não saiu, com "Gerar relatório" para tentar de novo.
  async function gerarRelatorio() {
    const versao = revisao.current;
    const vigente = () => contextoAtual.current === contexto && revisao.current === versao;
    if (!api?.gerarRelatorioFaturamento) return;
    setRelatorioGerando(true);
    try {
      const out = await api.gerarRelatorioFaturamento(portalClientId, competencia);
      if (!vigente()) return;
      if (out?.ok === false) throw new Error(out?.message || out?.error || "Falha ao gerar o relatório");
      setRelatorio(out?.relatorio || null);
      setRelatorioErro(null);
    } catch (err) {
      if (!vigente()) return;
      setRelatorio(null);
      setRelatorioErro(err?.message || "O relatório de faturamento não foi gerado.");
    } finally { if (contextoAtual.current === contexto) setRelatorioGerando(false); }
  }

  function revisarRespostaLocal(out, minima) {
    const local = validarRevisaoLocal(out, portalClientId, competencia);
    if (!local || local.cnpj !== localSn.cnpj || local.papel !== localSn.papel || local.grupo !== true
      || !Number.isSafeInteger(local.revisao) || local.revisao < minima || !Array.isArray(local.pendencias)
      || (local.revisao > 0 && !/^[a-f0-9]{64}$/.test(local.tokenRevisao))
      || (local.revisao === localSn.revisao && local.tokenRevisao !== localSn.tokenRevisao)) {
      throw Error('Revisão local não confirmada.');
    }
    return local;
  }

  async function atualizarRevisaoLocal(vigente) {
    const out = await api.getRevisaoLocalSn(portalClientId, competencia);
    if (!vigente()) return;
    const local = revisarRespostaLocal(out, localSn.revisao);
    // Atualiza a referência de concorrência sem hidratar o formulário sobre o rascunho.
    setLocalSn(local);
    revalidarLocal.current = false;
    return local;
  }

  async function confirmarLocal() {
    if (operacao.current || disabled || loading || fs12Busy || !localSn || motivoCalcularBloqueado) return;
    operacao.current = true; setActing(true);
    invalidarConfirmacao();
    setErroLocal(null);
    const versao = revisao.current;
    const vigente = () => contextoAtual.current === contexto && revisao.current === versao;
    try {
      const referencia = revalidarLocal.current ? await atualizarRevisaoLocal(vigente) : localSn;
      if (!vigente()) return;
      const formulario = formularioLocalSn(referencia, atividades, receitas, dados?.regimeApuracao, semMovimento);
      const out = await api.confirmarRevisaoLocalSn(portalClientId, competencia, { formulario, revisaoEsperada: referencia.revisao });
      if (!vigente()) return;
      const local = revisarRespostaLocal(out, Math.max(1, referencia.revisao));
      setLocalSn(local);
      const pendencias = local.pendencias || [];
      setLocalMensagem(pendencias.length ? 'Revisão local confirmada. Pendências: ' + pendencias.map(p => [p.identificacao, p.mensagem || ({ REVISAO_LOCAL_PENDENTE: 'Apuração do estabelecimento pendente de confirmação.', VIGENCIA_A_CONFERIR: 'Confira a vigência do vínculo no cadastro do estabelecimento.' }[p.motivo]) || 'Confira a apuração e o cadastro do estabelecimento.'].filter(Boolean).join(': ')).join('; ') : 'Revisão local confirmada.');
      onChanged?.();
      if (local.papel === 'MATRIZ' && !pendencias.length) { confirmacaoLocal.current = { contexto, versao, local, formulario }; setConfirmarCalculo(!bloqueioCentral); }
    } catch (err) {
      if (!vigente()) return;
      avisarErro(err, 'Falha ao confirmar revisão local');
      if (!revalidarLocal.current && (err.status === 409 || err.code === 'SN_LOCAL_409')) {
        revalidarLocal.current = true;
        try { await atualizarRevisaoLocal(vigente); }
        catch (falha) { if (vigente()) avisarErro(falha, 'Revisão local indisponível.'); }
      }
    }
    finally { operacao.current = false; if (contextoAtual.current === contexto) setActing(false); }
  }

  async function handleCalcular() {
    if (motivoCalcularBloqueado || (localSn && (!confirmarCalculo || !confirmacaoVigente()))) return;
    const entradaLocal = localSn ? {
      ...confirmacaoLocal.current.formulario,
      revisaoLocalEsperada: localSn.revisao,
      tokenRevisaoLocalEsperado: localSn.tokenRevisao,
    } : undefined;
    if (operacao.current || fs12Busy || disabled) return;
    operacao.current = true;
    const anterior = { resultado, relatorio, relatorioErro, formularioRecuperado };
    setErroLocal(null);
    invalidarCalculo();
    const versao = revisao.current;
    const vigente = () => contextoAtual.current === contexto && revisao.current === versao;
    setActing(true);
    let calculou = false;
    try {
      if (usarGrupo) {
        const atual = await lerGrupo();
        if (!vigente()) return;
        const erro = conferirGrupo(atual, composicao, portalClientId, competencia);
        if (!atual || erro) throw Error(erro || 'Revalide os estabelecimentos.');
      }
      const rbt12ManifestoEsperado = individual ? await preenchimentoRbt12.current?.salvar() : undefined;
      if (!vigente()) return;
      const assinatura = JSON.stringify({contexto,atividades,folhaSerie,semMovimento,regime:dados?.regimeApuracao,fs12:aptidao?.fs12,rbt12ManifestoEsperado,entradaLocal,...payloadGrupo});
      if (novaApresentacaoFs12 && pedidoSimulacao.current?.assinatura !== assinatura) pedidoSimulacao.current = { assinatura, chave: crypto.randomUUID() };
      const out = await api.calcularFechamento(portalClientId, competencia, {
        ...payloadGrupo,
        ...(novaApresentacaoFs12 ? { chaveIdempotencia: pedidoSimulacao.current.chave } : {}),
        atividades: individual ? atividades.map(atividadeParaFormulario) : atividades,
        folhaMensal12: folhaSerie,
        regimeApuracao: dados?.regimeApuracao,
        ...(rbt12ManifestoEsperado ? { rbt12ManifestoEsperado } : {}),
        ...(novaApresentacaoFs12 ? { fs12RevisaoEsperada: aptidao?.fs12?.revisao, fs12ContextoRevisao: aptidao?.fs12?.contextoRevisao } : {}),
        // Pela SOMA, não pelo comprimento — é o que o payload do PGDAS-D de fato leva.
        semMovimento: (composicao ? grupoSemMovimentoConfirmado : semMovimento) && declaracaoZerada,
        ...entradaLocal,
      });
      if (contextoAtual.current !== contexto) return;
      if (!out?.ok) throw Object.assign(new Error(out?.message || out?.error || "Falha"), { code: out?.error, payload: out });
      if (!vigente()) return;
      setResultado({ ...out.result, calculoId: out.result?.calculoId || out.result?.snapshot?.idempotencyKey });
      feedback?.notifySuccess?.(`DAS calculado: ${fmtMoney(out.result?.dasValor || 0)}`);
      calculou = true; await lerAptidao();
      rascunhosGrupo.current.delete(contexto);
    } catch (err) {
      if (vigente()) {
        if ((err?.code || err?.payload?.error) === "SERPRO_CHAMADA_REPETIDA" && anterior.resultado?.calculoId) {
          setFormularioRecuperado(anterior.formularioRecuperado);
          setResultado(anterior.resultado); setRelatorio(anterior.relatorio); setRelatorioErro(anterior.relatorioErro);
        }
        if (localSn && (err.status === 409 || ['SN_REVISAO_CONFLITO', 'SN_CONSOLIDACAO_DESATUALIZADA', 'SN_REVISAO_LOCAL_PENDENTE'].includes(err.code))) revalidarLocal.current = true;
        avisarErro(err, "Erro no cálculo (SERPRO)");
      }
    } finally { operacao.current = false; if (contextoAtual.current === contexto) setActing(false); }

    // ⚠ FORA do try/finally do cálculo: o resultado já está na tela e os botões já foram
    // liberados antes desta chamada começar. Ver o comentário de `gerarRelatorio`.
    if (calculou && vigente()) {
      await gerarRelatorio();
      if (vigente()) {
        onChanged?.({ relatorioGerado: true });
        if (individual) { await load(false, Boolean(localSn)); if (contextoAtual.current === contexto) setEtapa('revisar'); }
      }
    }
  }

  async function handleSalvar() {
    if (erroGrupo || erroDistribuicaoGrupo) return;
    if (individual && dados?.divergenciaVersoes?.divergente) return;
    if (individual && (etapa !== 'revisar' || ['transmitida', 'transmitindo', 'erro_transmissao'].includes(dados?.estado))) return;
    if (operacao.current || disabled || fs12Busy || !resultado?.calculoId) return;
    operacao.current = true;
    setErroLocal(null);
    setActing(true);
    try {
      if (usarGrupo) {
        const atual = await lerGrupo();
        if (contextoAtual.current !== contexto) return;
        const erro = conferirGrupo(atual, composicao, portalClientId, competencia);
        if (!atual || erro) throw Error(erro || 'Revalide os estabelecimentos.');
      }
      const out = await api.salvarFechamento(portalClientId, competencia, {
        ...payloadGrupo,
        calculoId: resultado.calculoId,
        ...(localSn ? formularioRecuperado : { atividades, folhaMensal12: folhaSerie, regimeApuracao: dados?.regimeApuracao }),
        ...(novaApresentacaoFs12 ? { fs12RevisaoEsperada: aptidao?.fs12?.revisao, fs12ContextoRevisao: aptidao?.fs12?.contextoRevisao } : {}),
      });
      if (contextoAtual.current !== contexto) return;
      if (!out?.ok) throw new Error(out?.message || out?.error || "Falha");
      feedback?.notifySuccess?.("Apuração fechada (pronta pra apurar em lote).");
      onChanged?.();
      if (individual) {
        await load(false, Boolean(localSn));
        if (contextoAtual.current === contexto) setEtapa('transmitir');
      } else onClose?.();
    } catch (err) {
      if (contextoAtual.current === contexto) avisarErro(err, "Erro ao salvar");
    } finally { operacao.current = false; if (contextoAtual.current === contexto) setActing(false); }
  }

  async function handleTransmitir() {
    if (individual && (etapa !== 'transmitir' || dados?.estado !== 'fechada')) return;
    if (calculationOnly || motivoTransmitirBloqueado) return;
    if (operacao.current || disabled || fs12Busy || !resultado?.calculoId) return;
    if (confirmComp !== competencia) { feedback?.notifyError?.("Digite a competência exata."); return; }
    operacao.current = true;
    setActing(true);
    try {
      if (usarGrupo) {
        const atual = await lerGrupo();
        if (contextoAtual.current !== contexto) return;
        const erro = conferirGrupo(atual, composicao, portalClientId, competencia);
        if (!atual || erro) throw Error(erro || 'Revalide os estabelecimentos.');
      }
      if (individual) {
        // Releitura local antes do comando: uma revisão trocada não pode receber
        // a confirmação digitada para o cálculo que estava na tela.
        const atual = await api.getFechamento(portalClientId, competencia);
        if (contextoAtual.current !== contexto) return;
        const d = atual?.dados || atual;
        if (transmissaoPendente(d)) {
          setConfirmComp('');
          setDados(d);
          throw Object.assign(new Error('Transmissão aguardando confirmação.'), { code: 'TRANSMISSAO_RESULTADO_INCERTO' });
        }
        if (!atual || atual.ok === false || d.estado !== 'fechada'
          || d.divergenciaVersoes?.divergente === true
          || d.calculoRecuperavel?.calculoId !== resultado.calculoId
          || d.calculoRecuperavel?.intencao !== intencaoIndividual
          || (d.fluxoPgdas?.transmissao?.confirmada === true && d.fluxoPgdas.transmissao.declaracaoAnterior !== true)) {
          setConfirmComp('');
          throw new Error('A revisão ou intenção da apuração mudou. Reabra a etapa e confira o cálculo vigente.');
        }
      }
      const out = intencaoRetificar
        ? await api.retificarFechamento(portalClientId, competencia, confirmComp, resultado.calculoId)
        : await api.transmitirFechamento(portalClientId, competencia, confirmComp, resultado.calculoId);
      if (contextoAtual.current !== contexto) return;
      if (transmissaoPendente(out)) throw Object.assign(new Error('Transmissão aguardando confirmação.'), { code: 'TRANSMISSAO_RESULTADO_INCERTO' });
      if (!out?.ok) throw Object.assign(new Error(out?.message || out?.error || 'Falha'), { code: out?.error });
      const r = out.result || {};
      const transmissao = transmissaoConfirmadaDoResultado(r, {portalClientId,competencia,calculoId:resultado.calculoId});
      if (!transmissao) {
        setResultado(null);
        setShowTransmit(false);
        if (!r.jaDeclarado && r.estado !== 'REJEITADA' && !(r.desfecho?.estado === 'ERRO_VALIDACAO' && r.desfecho.recusaComprovada === true)) {
          throw Object.assign(new Error('Transmissão aguardando confirmação.'), { code: 'TRANSMISSAO_RESULTADO_INCERTO' });
        }
        throw new Error(r.jaDeclarado
          ? 'PA já declarado — não retransmitido. Consulte a situação fiscal e os documentos na apuração da empresa para conferir a comprovação.'
          : 'Transmissão rejeitada pela Receita. Confira a rejeição fiscal antes de prosseguir.');
      }
      const base = intencaoRetificar
        ? `Retificadora confirmada pela Receita. Declaração ${transmissao.numeroDeclaracao}`
        : (transmissao.origem === 'EXTERNA'
          ? `Apuração realizada fora da Altan — confirmada na Receita. Declaração ${transmissao.numeroDeclaracao}. Não retransmitida.`
          : `Transmissão confirmada pela Receita. Declaração ${transmissao.numeroDeclaracao}`);
      // C12: a transmissão já traz extrato + guia DAS junto — avisa o que veio (ou o que faltou),
      // pra ninguém sair rodando "buscar extrato/guia" achando que ficou pendente.
      const pos = r.posTransmissao || null;
      const partes = [];
      if (pos?.extrato?.ok) partes.push("extrato disponível");
      else partes.push("extrato pendente — use Recuperar DAS e extrato na apuração");
      if (pos?.guia?.guideId) {
        const v = pos.guia.valor != null
          ? ` (R$ ${Number(pos.guia.valor).toLocaleString("pt-BR", { minimumFractionDigits: 2 })})`
          : "";
        partes.push(`guia DAS disponível${v}`);
      } else if (pos?.guia?.estado === 'NAO_DEVIDO') partes.push('sem valor a recolher comprovado');
      else partes.push("DAS pendente — recuperar documentos não retransmite a declaração");
      feedback?.notifySuccess?.(partes.length ? `${base} · ${partes.join(" · ")}` : base);
      setShowTransmit(false);
      onChanged?.();
      onClose?.();
    } catch (err) {
      if (contextoAtual.current === contexto) {
        setConfirmComp(''); setShowTransmit(false); setResultado(null);
        if (transmissaoPendente(err)) {
          setContextoTransmissaoPendente(contexto);
          await load();
          if (contextoAtual.current !== contexto) return;
          setResultado(null); setConfirmComp(''); setShowTransmit(false);
          avisarErro(null, individual ? 'Transmissão aguardando confirmação.' : 'Resultado fiscal não confirmado. Transmissão aguardando confirmação.');
        } else avisarErro(err, 'Erro na transmissão');
        onChanged?.();
      }
    } finally { operacao.current = false; if (contextoAtual.current === contexto) setActing(false); }
  }

  const inputS = { background: PANEL.field, border: `1px solid ${PANEL.border}`, borderRadius: 4, color: PANEL.text, padding: "4px 8px", fontSize: "0.875rem", minWidth: 0, boxSizing: "border-box", minHeight: 40 };

  // Esc fecha — o mesmo que o ✕ e o clique no fundo já faziam, agora pelo teclado.
  // ⚠ Com a confirmação de transmissão aberta, Esc RECUA um passo em vez de fechar tudo: é o
  // instante em que a tecla errada custa mais caro, e recuar é o que o Esc significa ali.
  useEffect(() => {
    function onKey(e) {
      if (e.key !== "Escape" || operacao.current || fs12Busy || (individual && baseAberta === 'fs12')) return;
      if (showTransmit) { setShowTransmit(false); setConfirmComp(""); return; }
      onClose?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showTransmit, onClose, fs12Busy, individual, baseAberta]);

  if (individual && etapa !== 'calcular') {
    const transmitir = etapa === 'transmitir';
    const bloqueada = !!erroGrupo || !!erroDistribuicaoGrupo || !formularioRecuperado || dados?.divergenciaVersoes?.divergente === true || disabled || acting || loading || fs12Busy || !resultado?.calculoId
      || transmissaoPendente(dados) || ['transmitida', 'transmitindo', 'erro_transmissao'].includes(dados?.estado);
    return <FechamentoContainer embedded={embedded} titulo={`${transmitir ? 'Transmitir' : 'Revisar / Fechar'} · ${razao || 'Empresa'} · ${competencia}`}
      tamanho="lg" className="ap-ind-modal" ocupado={acting || fs12Busy} fecharAoEscape={false} aoFechar={onClose}
      rodape={<>
        {(transmitir || embedded) && <Button variant="secondary" disabled={acting || fs12Busy} onClick={onClose}>Voltar</Button>}
        {!transmitir && <Button variant="secondary" disabled={acting || fs12Busy || loading || disabled} onClick={() => { setEtapa('calcular'); if (localSn) load(false, false); }}>Editar dados</Button>}
        {transmitir
          ? <Button disabled={bloqueada || dados?.estado !== 'fechada' || !!motivoTransmitirBloqueado || confirmComp !== competencia} onClick={handleTransmitir}>{acting ? 'Transmitindo…' : intencaoRetificar ? 'Transmitir retificadora' : 'Transmitir apuração'}</Button>
          : <Button disabled={bloqueada || !!erroGrupo || !!erroDistribuicaoGrupo || dados?.estado === 'fechada'} onClick={handleSalvar}>{acting ? 'Confirmando…' : 'Confirmar apuração'}</Button>}
      </>}>
      {loading && <p role="status">Carregando cálculo salvo…</p>}
      {erroLocal && <p role="alert">{erroLocal}</p>}
      {erroGrupo && <p role="alert">{erroGrupo}</p>}
      {!loading && !resultado?.calculoId && <p role="status">Não há cálculo vigente recuperável para esta etapa. Reabra a apuração para conferir o estado antes de continuar.</p>}
      {resultado?.calculoId && <>
        <p>{transmissaoPendente(dados) ? 'Transmissão aguardando confirmação.' : dados?.estado === 'fechada' ? 'Apuração confirmada' : 'Cálculo salvo — confirmação pendente'}</p>
        {!erroGrupo && formularioRecuperado && <RevisaoIndividual resultado={resultado} formulario={formularioRecuperado} dados={dados} transmitir={transmitir} />}
        {transmitir && <section className="fechamento-secao">
          <p>{intencaoRetificar ? 'A retificadora substitui a declaração anterior.' : 'Esta ação transmite a declaração à Receita Federal.'} Não confirma pagamento nem envio ao cliente.</p>
          <label>Competência para confirmar<input aria-label="Competência para confirmar" value={confirmComp} disabled={acting} onChange={e => setConfirmComp(e.target.value)} placeholder={competencia} style={inputS} /></label>
          {motivoTransmitirBloqueado && <p role="alert">{motivoTransmitirBloqueado}</p>}
        </section>}
      </>}
    </FechamentoContainer>;
  }

  return (
    <FechamentoContainer embedded={embedded} titulo={`${individual ? 'Calcular' : 'Fechamento'} — ${razao} · ${competencia}`} aoFechar={() => { if (!operacao.current) onClose?.(); }} ocupado={acting || fs12Busy} suspenso={individual && baseAberta === 'fs12'} fecharAoEscape={false} tamanho="lg" className={`fechamento-modal${individual ? ' ap-ind-modal' : ''}`}>
      <div className="fechamento-conteudo">
        <PendenciasPeriodoBanner api={api} companyId={portalClientId} competencia={competencia} ocupado={acting} />
        {erroLocal && <Aviso tom="erro" titulo="Não foi possível concluir"><div role="alert">{erroLocal}</div>{erroCarga && <Button onClick={load} disabled={loading}>Recarregar dados</Button>}</Aviso>}

        {loading && <div style={{ color: PANEL.muted, padding: 20 }}>Carregando…</div>}

        {dados && !loading && (
          <fieldset disabled={disabled || acting || fs12Busy || grupoBusy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: "contents" }}>
            {/* Q44: Cadastro fiscal acessível aqui (a aba "Apuração V2" saiu do menu). */}
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {!dados.cadastroCompleto && (
                <span style={{ padding: "6px 10px", background: "var(--state-warn-surface)", border: "1px solid var(--state-warn)", borderRadius: "var(--radius-sm)", color: "var(--state-warn)", fontSize: "0.875rem" }}>
                  ⚠ Cadastro fiscal incompleto (sem CNAE) — o anexo pode não vir automático.
                </span>
              )}
              <Button variant="secondary" onClick={() => (showCadastro ? setShowCadastro(false) : abrirCadastro())}>
                {showCadastro ? "Fechar cadastro" : "Cadastro fiscal"}
              </Button>
            </div>

            {showCadastro && (
              <div style={{ padding: 12, background: PANEL.field, border: `1px solid ${PANEL.border}`, borderRadius: 8 }}>
                <CadastroFiscalForm
                  cadastro={cadastroData?.cadastro}
                  cnaePrincipalRef={cadastroData?.cnaePrincipalRef}
                  saving={savingCadastro}
                  onSave={salvarCadastro}
                />
              </div>
            )}

            {individual && <section className="ap-ind-receitas" aria-label="Faturamento da competência">
              <div className="ap-ind-section-head"><h3>Faturamento da competência</h3><Button variant="secondary" disabled={consultandoReceitas} onClick={consultarFaturamento}>{consultandoReceitas ? 'Consultando…' : 'Consultar faturamento'}</Button></div>
              <div className="ap-ind-base-grid">{['interno', 'externo'].map(m => <label key={m}>Receita do mercado {m}<input type="number" min="0" step="0.01" aria-label={`Faturamento ${m}`} value={receitas[m]} onChange={e => { invalidarCalculo(); setReceitasConsultadas(null); setReceitas(p => ({ ...p, [m]: e.target.value })); }} /></label>)}</div>
              {receitasConsultadas && <div role="group" aria-label="Substituir faturamento"><p>Substituir os totais pelos valores salvos? Interno {moedaApuracao(receitasConsultadas.interno)} · Externo {moedaApuracao(receitasConsultadas.externo)}. Confira a distribuição entre as atividades.</p><Button variant="secondary" onClick={() => setReceitasConsultadas(null)}>Manter valores</Button><Button onClick={() => { invalidarCalculo(); setReceitas(receitasConsultadas); setReceitasConsultadas(null); }}>Substituir faturamento</Button></div>}
            </section>}
            {!individual && <dl className="fechamento-resumo" aria-label="Base da apuração">
              <div><dt>Faturamento interno</dt><dd>{fmtMoney(dados.faturamento?.interno)}</dd></div>
              <div><dt>Faturamento externo</dt><dd>{fmtMoney(dados.faturamento?.externo)}</dd></div>
              <div><dt>Receita em 12 meses</dt><dd>{fmtMoney(dados.rbt12)}</dd>{dados.rbt12Origem && <small>{dados.rbt12Origem}</small>}</div>
              <div><dt>Regime de apuração</dt><dd>{dados.regimeApuracao === "COMPETENCIA" ? "Competência" : dados.regimeApuracao === "CAIXA" ? "Caixa" : dados.regimeApuracao || "Não informado"}</dd></div>
            </dl>}

            {individual && <div className="ap-ind-base-grid">
              <div className="ap-ind-base-card"><span>RBT12</span><strong>{moedaApuracao(rbt12Resumo?.editada ? null : dados.rbt12)}</strong>
                <Button variant="secondary" aria-expanded={baseAberta === 'rbt12'} onClick={() => setBaseAberta(baseAberta === 'rbt12' ? null : 'rbt12')}>{baseAberta === 'rbt12' ? 'Fechar preenchimento RBT12' : 'Abrir preenchimento RBT12'}</Button>
              </div>
              <div className="ap-ind-base-card"><span>FS12</span><strong>{moedaApuracao(fs12Resumo ? fs12Resumo.total : dados.referenciaFatorR?.folha12m)}</strong>
                {fs12Resumo && <small>{fs12Resumo.estado}</small>}
                <Button variant="secondary" aria-expanded={baseAberta === 'fs12'} onClick={() => setBaseAberta(baseAberta === 'fs12' ? null : 'fs12')}>{baseAberta === 'fs12' ? 'Fechar preenchimento FS12' : 'Abrir preenchimento FS12'}</Button>
              </div>
            </div>}
            {individual && <p aria-label="Fator R das bases">Fator R · {percentualApuracao(referenciaFatorVigente?.fatorR)}{referenciaFatorVigente && ' · Referência das bases salvas'}</p>}
            {individual && <div hidden={baseAberta !== 'rbt12'} className="ap-ind-base-content"><PreenchimentoRbt12 key={contexto} ref={preenchimentoRbt12} api={api} companyId={portalClientId} competencia={competencia}
              disabled={disabled || acting || fs12Busy} salvarDisabled={disabled || fs12Busy} onEdit={invalidarCalculo} onResumo={setRbt12Resumo} onInvalid={() => setBaseAberta('rbt12')} /></div>}

            {/* Disparidades */}
            {Array.isArray(dados.disparidades) && dados.disparidades.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {dados.disparidades.map((d, i) => (
                  <Aviso key={i} compacto tom="atencao" titulo="Disparidade">{d.descricao}</Aviso>
                ))}
              </div>
            )}

            {usarGrupo && <GrupoEstabelecimentosPanel key={contexto} grupo={grupo} composicao={composicao} totais={totaisEstabelecimentos} erro={erroGrupo || erroDistribuicaoGrupo} busy={grupoBusy} onPendenciaChange={setGrupoPendente}
              onConfirmar={confirmarGrupo} onRevalidar={() => { void lerGrupo().catch(() => {}); }}
              onTotais={(cnpj, campo, valor) => { invalidarCalculo(); setTotaisEstabelecimentos(prev => prev.map(t => t.cnpj === cnpj ? { ...t, [campo]: valor, semMovimento: campo === 'semMovimento' ? valor === true : false } : t)); }} />}
            {/* Atividades — Q19: a Atividade é um dropdown; o Anexo segue a seleção.
                Empresa pode ter várias atividades (incl. Anexo V) — "+ atividade" / "×". */}
            <section className="fechamento-secao" aria-label="Atividades e receitas">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                <div style={{ fontSize: "0.9rem", fontWeight: 600 }}>Atividades e receitas</div>
                <div className="ap-ind-atividades-acoes" ref={adicionarAtividadeRef} tabIndex={-1} role="group" aria-label="Ações das atividades"><Button variant="secondary" onClick={addAtividade} disabled={atividadeOpcoes.length === 0}>+ Atividade</Button>
                {individual && <Button variant="secondary" onClick={sugerirDistribuicao}>Sugerir distribuição</Button>}
                </div>
              </div>
              {individual && distribuicao && <section role="group" aria-label="Sugestão de distribuição">
                <p>Divisão igual por mercado, separadamente em cada estabelecimento. Confira antes de aplicar; esta sugestão não determina a classificação fiscal.</p>
                <ul>{distribuicao.linhas.map((a, i) => <li key={i}>{a.cnpjEstabelecimento || dados.cnpj} · {a.descricao || `Atividade ${a.idAtividade}`} · {a.mercado}: {moedaApuracao(a.valorInterno + a.valorExterno)}</li>)}</ul>
                <Button variant="secondary" onClick={() => setDistribuicao(null)}>Cancelar distribuição</Button>
                <Button disabled={distribuicao.origem !== JSON.stringify({ atividades, receitas }) || distribuicao.revisao !== revisao.current} onClick={() => {
                  if (distribuicao.origem !== JSON.stringify({ atividades, receitas }) || distribuicao.revisao !== revisao.current) return;
                  const linhas = distribuicao.linhas;
                  invalidarCalculo(); setAtividades(linhas); setDistribuicao(null);
                }}>Aplicar distribuição</Button>
              </section>}
              {dados.sugestaoAtividades && (
                <details style={{ marginBottom: 10, fontSize: "0.875rem", overflowWrap: "anywhere" }}>
                  <summary>Atividades da declaração anterior{dados.sugestaoAtividades.fonte ? ` · ${dados.sugestaoAtividades.fonte.competencia}` : ''}</summary>
                  <p>{dados.sugestaoAtividades.mensagem}</p>
                  {dados.sugestaoAtividades.fonte && <p>Declaração {dados.sugestaoAtividades.fonte.numeroDeclaracao} · sugestão para conferência</p>}
                  {(dados.sugestaoAtividades.atividades || []).map((a, i) => (
                    <div key={i} style={{ marginBottom: 8 }}>
                      <span>{a.descricao}</span>{' '}
                      {a.executavel ? <Button variant="secondary" onClick={() => adicionarSugestao(a)}
                        disabled={atividades.some(atual => atual.idAtividade === a.idAtividade)}>
                        {atividades.some(atual => atual.idAtividade === a.idAtividade) ? 'Já incluída' : 'Adicionar sugestão'}
                      </Button> : <span>— confira a segregação e o contexto antes de selecionar.</span>}
                    </div>
                  ))}
                </details>
              )}
              {atividades.length === 0 ? (
                <div style={{ color: PANEL.muted, fontSize: "0.875rem", padding: 10, background: PANEL.field, borderRadius: 6 }}>
                  Nenhuma atividade. Use “+ atividade” pra adicionar, ou classifique as notas (Apuração V2).
                </div>
              ) : (
                <div className={individual ? 'ap-ind-scroll' : undefined} style={{ overflowX: "auto", maxWidth: "100%" }} tabIndex={individual ? 0 : undefined} role={individual ? 'region' : undefined} aria-label={individual ? 'Classificações da apuração' : undefined}><table className="fechamento-atividades">
                  <thead><tr style={{ color: PANEL.muted, textAlign: "left" }}>
                    <th style={{ padding: 4 }}>Atividade</th>
                    {individual && <th style={{ padding: 4 }}>Mercado / estabelecimento</th>}
                    <th style={{ padding: 4, width: 90 }}>Anexo</th>
                    <th style={{ padding: 4, textAlign: "right", width: 120 }}>Interno</th>
                    <th style={{ padding: 4, textAlign: "right", width: 120 }}>Externo</th>
                    <th style={{ padding: 4, width: 52 }}><span className="sr-only">Ações</span></th>
                  </tr></thead>
                  <tbody>
                    {atividades.map((a, idx) => {
 const editor = (                          <>{atividadeOpcoes.length > 0 ? (
                            <select value={a.idAtividade} onChange={(e) => setAtvAtividade(idx, e.target.value)}
                              aria-label={`Atividade ${idx + 1}`} title={tituloAtividade(a)}
                              style={{ ...inputS, width: "100%", colorScheme: "normal" }}>
                              {/* garante a opção atual mesmo se fora do catálogo */}
                              {!atividadeOpcoes.some((o) => String(o.idAtividade) === String(a.idAtividade)) && (
                                <option value={a.idAtividade}>{a.descricao || `#${a.idAtividade}`}</option>
                              )}
                              {atividadeOpcoes.map((o) => (
                                <option key={o.idAtividade} value={o.idAtividade}>{optLabel(o)}</option>
                              ))}
                            </select>
                          ) : (
                            <span>{a.descricao || `#${a.idAtividade}`} <span style={{ color: PANEL.muted }}>({a.idAtividade})</span></span>
                          )}
                          {individual && <TratamentosTributariosEditor atividade={a} parcela={idx + 1} competencia={competencia}
                            opcoes={atividadeOpcoes.find(o => String(o.idAtividade) === String(a.idAtividade))?.tratamentos}
                            disabled={!!erroGrupo} onChange={nova => { invalidarCalculo(); setAtividades(prev => prev.map((linha, i) => i === idx ? nova : linha)); }} />}
                          </>);
 return (<Fragment key={idx}>
                      <tr style={{ borderTop: `1px solid ${PANEL.border}` }}>
                        <td data-label="Atividade" style={{ padding: 4 }}>
                          {/* ⚠ `title` no PRÓPRIO select, não só nas opções. A descrição da
                              atividade é longa e o `<select>` nativo corta no fim da caixa sem
                              reticências e SEM hover recuperável — a opção fechada não é um
                              elemento que responda a `title` de `<option>`. Sem isto, duas
                              atividades que só divergem no fim ("...prestados em domicílio" ×
                              "...prestados em estabelecimento") ficam idênticas na tela, e é o
                              anexo que muda. */}
{individual ? <span role="button" tabIndex={0} className="ap-ind-atividade-expandir" aria-label={`Editar classificação da atividade ${idx + 1}`} aria-expanded={atividadeAberta === idx} aria-controls={`atividade-editor-${idx}`}
  onClick={event => { event.stopPropagation(); setAtividadeAberta(atividadeAberta === idx ? null : idx); }}
  onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) setAtividadeAberta(atividadeAberta === idx ? null : idx);
    }
  }} onKeyUp={event => event.stopPropagation()}><span aria-hidden="true">{atividadeAberta === idx ? '▾' : '▸'}</span> {a.descricao || `Atividade ${a.idAtividade}`}</span> : editor}
                        </td>
                        {individual && <td data-label="Mercado / estabelecimento" style={{ padding: 4 }}>
                          {atividadeOpcoes.find(o => String(o.idAtividade) === String(a.idAtividade))?.mercado || a.mercado || 'Mercado a conferir'}
                          {composicao ? <select aria-label={`Estabelecimento da atividade ${idx + 1}`} value={a.cnpjEstabelecimento || ''} onChange={e => { invalidarCalculo(); setAtividades(prev => prev.map((linha, i) => i === idx ? { ...linha, cnpjEstabelecimento: e.target.value } : linha)); }} style={inputS}>
                            <option value="">Selecione o estabelecimento</option>{composicao.estabelecimentos.filter(e => !usarGrupo || grupo?.opcoes?.some(o => o.portalClientId === e.portalClientId && o.companyId === e.companyId && o.cnpj === e.cnpj)).map(e => <option key={e.cnpj} value={e.cnpj}>{e.cnpj}</option>)}
                          </select> : <small style={{ display: 'block' }}>{a.cnpjEstabelecimento || dados.cnpj || 'CNPJ da empresa'}</small>}
                          {a.uf && <small>{a.uf} · {a.codigoMunicipio || ''}</small>}
                        </td>}
                        <td data-label="Anexo" style={{ padding: 4 }}>{a.anexoImplicito}{a.sujeitoFatorR ? " ★FR" : ""}</td>
                        <td data-label="Receita interna" style={{ padding: 4, textAlign: "right" }}>
                          {/* ⚠ `?? ""`, NUNCA `|| 0`. Com `|| 0` o campo renderiza **0** para
                              null/undefined, e o "vazio" que o backend manda quando não sabe o
                              valor nunca chegaria à tela — a mudança inteira ficaria invisível, com
                              um zero fabricado no lugar do campo em branco. */}
                          <input type="number" step="0.01" aria-label={`Receita interna da atividade ${idx + 1}`} placeholder="—" value={a.valorInterno ?? ""} onChange={(e) => setAtvValor(idx, "valorInterno", e.target.value)} style={{ ...inputS, width: 110, textAlign: "right" }} />
                        </td>
                        <td data-label="Receita externa" style={{ padding: 4, textAlign: "right" }}>
                          <input type="number" step="0.01" aria-label={`Receita externa da atividade ${idx + 1}`} placeholder="—" value={a.valorExterno ?? ""} onChange={(e) => setAtvValor(idx, "valorExterno", e.target.value)} style={{ ...inputS, width: 110, textAlign: "right" }} />
                        </td>
                        <td style={{ padding: 4, textAlign: "center" }}>
                          <Button variant="secondary" onClick={event => { event.stopPropagation(); removeAtividade(idx); }} aria-label={`Remover atividade ${idx + 1}`} title="Remover atividade">×</Button>
                        </td>
                      </tr>
{individual && atividadeAberta === idx && <tr className="ap-ind-atividade-detalhe" id={`atividade-editor-${idx}`}><td colSpan={6}><div className="ap-ind-atividade-editor">{editor}<TratamentosDaAtividade atividade={a} /></div></td></tr>}
</Fragment>); })}
                  </tbody>
                </table></div>
              )}

              {/* ⚠ POR QUE O VALOR ESTÁ EM BRANCO — a explicação anda junto do campo vazio.
                  O backend deixa o valor `null` quando a configuração lembrada tem 2+ atividades:
                  não existe regra de rateio entre elas, e dividir por conta própria seria o portal
                  chutando o que vai numa declaração. Campo vazio SEM motivo, porém, parece campo
                  quebrado — e o contador reporia "o que estava lá antes", que é justamente o valor
                  de outra competência que esta mudança tirou do caminho. */}
              {dados?.prefillValor?.indefinido && (
                <div style={{ marginTop: 8, padding: 10, background: "var(--state-warn-surface)", border: "1px solid var(--state-warn)", borderRadius: 6, color: "var(--state-warn)", fontSize: "0.875rem" }}>
                  ⚠ Os valores vieram em branco de propósito. {dados.prefillValor.motivo}
                  {dados.prefillValor.total > 0 && (
                    <div style={{ color: PANEL.muted, marginTop: 4 }}>
                      Faturamento desta competência: <strong>{fmtMoney(dados.prefillValor.total)}</strong>.
                    </div>
                  )}
                </div>
              )}
              {/* O caminho normal: uma atividade lembrada, e o faturamento DESTA competência entrando
                  no mercado que a memória guarda. Dizer o mercado em voz alta importa porque ele é a
                  única informação de exportação que esta base tem — `flagExportacao` nunca é escrita
                  para NFS-e, então a nota da empresa exportadora chega aqui como se fosse interna. */}
              {dados?.prefillValor?.origem === "faturamento_da_competencia" && !dados.prefillValor.indefinido && atividades.length > 0 && (
                <div style={{ marginTop: 8, fontSize: "0.875rem", color: PANEL.muted }}>
                  Valor pré-preenchido com o faturamento <strong>desta competência</strong> ({fmtMoney(dados.prefillValor.total)})
                  {dados.prefillValor.mercadoAplicado === "EXTERNO"
                    ? <> no mercado <strong>EXTERNO</strong>, como a configuração desta empresa indica.</>
                    : <> no mercado interno.</>}
                  {" "}A memória guarda a atividade e o anexo — nunca o valor de outro mês.
                </div>
              )}

              {/* Sem movimento — FORA do ramo "lista vazia", porque quem decide é a SOMA.
                  A empresa sem faturamento chega aqui com a atividade do CNAE (ou da memória da
                  competência anterior) valendo R$ 0,00: a lista NÃO está vazia, e enquanto esta
                  caixa vivia dentro daquele ramo ela nunca aparecia — o modo "sem movimento",
                  que é o caminho da declaração zerada, era inalcançável na tela. */}
              {!composicao && (localSn || dados?.semMovimentoDisponivel) && declaracaoZerada && (
                <label style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: 10, marginTop: 8, background: "var(--bg-subtle)", border: "1px solid var(--accent-cyan)", borderRadius: "var(--radius-sm)", fontSize: "0.875rem", cursor: "pointer" }}>
                  <input type="checkbox" checked={semMovimento} onChange={(e) => { invalidarCalculo(); setSemMovimento(e.target.checked); }} style={{ marginTop: 2 }} />
                  <span>
                    {localSn ? <><strong>Declarar SEM MOVIMENTO do estabelecimento</strong> — declaração manual de que este estabelecimento não teve receita nesta competência.</> : <><strong>Declarar SEM MOVIMENTO (zerado)</strong> — a empresa não teve receita nesta competência.
                    Vai transmitir o PGDAS-D com receita <strong>R$ 0,00</strong> à Receita.
                    {atividades.length > 0 ? " As atividades listadas somam R$ 0,00 e não vão no envio." : ""}
                    {dados?.empresaZerada ? " (Empresa marcada como zerada.)" : ""}</>}
                  </span>
                </label>
              )}

              {/* EMPRESA ZERADA — o pedido do dono, e a fronteira que ele NÃO atravessa.
                  Aparece quando a competência não tem receita (ou já foi marcada), porque é aí que
                  a pergunta "isto está resolvido?" tem três respostas possíveis. A caixa acima
                  ("Declarar SEM MOVIMENTO") continua sendo o caminho de TRANSMITIR daqui; esta é o
                  registro do que aconteceu FORA. As duas coexistem de propósito — colapsá-las faria
                  "fechei aqui" e "entreguei lá" virarem a mesma frase na tela. */}
              {!localSn && (dados?.semMovimentoDisponivel || dados?.semFaturamento) && (
                <div style={{ marginTop: 8 }}>
                  <EmpresaZeradaPanel
                    api={api}
                    feedback={feedback}
                    dados={dados}
                    portalClientId={portalClientId}
                    competencia={competencia}
                    razao={razao}
                    onChanged={async () => { await load(); onChanged?.(); }}
                  />
                </div>
              )}
            </section>

            {/* Folha 12m (Fator-R) — só se houver atividade sujeita */}
            <ComposicaoFolha individual={individual} aberta={baseAberta === 'fs12'} aoFechar={() => setBaseAberta(null)} ocupado={fs12Busy}>
            {novaApresentacaoFs12 && <Fs12DeclaratoriaPanel individual={individual} onResumo={individual ? setFs12Resumo : undefined} onConfirmed={folhaConfirmada} onBusyChange={setFs12Busy} calculoDisponivel={aptidao?.capacidades?.calcular === true} disabled={disabled || acting || fs12Busy} key={contexto} razao={razao} api={api} portalClientId={portalClientId}
              competencia={competencia} temFatorR={temFatorR ? true : undefined}
              referencia={formularioRecuperado?.folhaMensal12 ?? dados?.folhaMensal12}
              recuperado={Boolean(formularioRecuperado)} />}
            {temFatorR && !novaApresentacaoFs12 && (
              <section className="fechamento-secao" aria-label="Folha de salários e Fator R">
                <div style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: 6 }}>
                  Folha de salários · Fator-R (12 meses)
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(120px,1fr))", gap: 6 }}>
                  {pasAnteriores(competencia).map((pa) => {
                    // Valor derivado dos lançamentos daquele mês, para comparar célula a célula.
                    const derivadoMes = derivadaPorPa.get(String(pa));
                    const digitadoMes = Number(folha[pa] || 0);
                    const divergeMes = derivadaDisponivel && derivadoMes != null
                      && Math.abs(derivadoMes - digitadoMes) > 0.01;
                    return (
                      <label key={pa} style={{ fontSize: "0.875rem", color: PANEL.muted, display: "flex", flexDirection: "column", gap: 2 }}>
                        {pa}
                        <input
                          type="number" step="0.01" value={folha[pa] || ""}
                          onChange={(e) => { invalidarCalculo(); setFolha((p) => ({ ...p, [pa]: e.target.value })); }}
                          placeholder="0,00"
                          style={divergeMes ? { ...inputS, borderColor: "var(--state-warn)" } : inputS}
                        />
                        {divergeMes && (
                          <span style={{ color: "var(--state-warn)", fontSize: "0.875rem" }} title="Débito na conta de despesa de folha/pró-labore desta competência (o pagamento não entra)">
                            lançado: {fmtMoney(derivadoMes)}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>

                {/* CONFERÊNCIA — mostra os DOIS números, nunca escolhe. Os lançamentos podem estar
                    incompletos numa empresa recém-migrada; substituir o valor do contador por um
                    derivado incompleto trocaria um erro raro por um sistemático.
                    O número já esteve errado (contava o lançamento de PAGAMENTO junto com a provisão
                    e usava uma janela um mês à frente da grade) e só voltou para cá depois de
                    conferido contra a base real com `scripts/diag-folha-derivada.mjs`. */}
                {derivadaDisponivel && haOQueConferir && (
                  <Aviso
                    compacto
                    tom={folhaConfere ? "ok" : "atencao"}
                    titulo="Conferência da folha"
                    style={{ marginTop: 8 }}
                    title={contasDaConferencia.length
                      ? `Somando o débito nas contas ${contasDaConferencia.join(", ")}. O lançamento de pagamento fica de fora.`
                      : undefined}
                  >
                    {folhaConfere ? (
                      <>✓ Confere com os lançamentos de folha ({fmtMoney(totalDerivado)}).</>
                    ) : (
                      <>
                        Digitado <strong>{fmtMoney(totalDigitado)}</strong> · lançamentos somam{" "}
                        <strong>{fmtMoney(totalDerivado)}</strong> · diferença{" "}
                        <strong>{fmtMoney(Math.abs(totalDigitado - totalDerivado))}</strong>.
                        <div style={{ color: PANEL.muted, marginTop: 4 }}>
                          Conferência, não correção — os lançamentos podem estar incompletos.
                          {derivada?.mesesComLancamento != null
                            && ` Há folha lançada em ${derivada.mesesComLancamento} dos 12 meses.`}
                        </div>
                      </>
                    )}
                  </Aviso>
                )}
                {/* Fator-R com folha zerada: a RFB recebe 12 zeros como se fossem folha de verdade,
                    Fator-R dá 0 e a empresa cai no Anexo V sem erro nenhum. Avisa, não bloqueia.
                    ⚠ A oração final ("mas há folha lançada no período") era INCONDICIONAL e virava
                    afirmação falsa sempre que o derivado também estava zerado — que é justamente o
                    caso mais comum de folha digitada 0. O risco de Anexo V continua sendo real com
                    ou sem lançamento, então o aviso fica; o que sai é a parte que a tela não sabe.
                    O gatilho segue exigindo `derivadaDisponivel`: ampliá-lo para a empresa sem
                    derivada é MUDANÇA DE REGRA FISCAL, e essa decisão é do dono. */}
                {totalDigitado === 0 && derivadaDisponivel && (
                  <Aviso compacto tom="atencao" titulo="Risco de Anexo V" style={{ marginTop: 6 }}>
                    ⚠ A folha está zerada e a atividade é sujeita ao Fator-R. Calculando assim, o
                    Fator-R dá zero e a RFB aplica o <strong>Anexo V</strong>
                    {totalDerivado > 0
                      ? <> — mas há <strong>{fmtMoney(totalDerivado)}</strong> de folha lançada no período.</>
                      : <>. Os lançamentos contábeis de folha também estão zerados nesta janela, então
                        não há segunda fonte para conferir.</>}
                  </Aviso>
                )}
              </section>
            )}

            </ComposicaoFolha>
            {/* Resultado.
                ⚠ `dasValor` é `null` quando a RFB responde 200 SEM `valoresDevidos` — e isso
                acontece: o retorno traz só `mensagens` explicando o que ela recusou. Antes a caixa
                pintava de verde, mostrava "—" e jogava as mensagens fora, então "calculou e não
                apareceu nada" era literalmente o que a tela fazia. Sem DAS a caixa fica âmbar e as
                mensagens da RFB aparecem — elas são a única explicação que existe. */}
            {!resultado && dados.calculoSalvo && (
              <Aviso tom="neutro" titulo="Simulação salva — somente consulta">
                <p>Este resultado foi salvo anteriormente. Ele não habilita fechar ou transmitir a apuração atual.</p>
                {dados.calculoSalvo.dasValor != null && <div>DAS da simulação salva: <strong>{fmtMoney(dados.calculoSalvo.dasValor)}</strong></div>}
                {dados.calculoSalvo.rbt12 != null && <div>RBT12 usado: {fmtMoney(dados.calculoSalvo.rbt12)}</div>}
                <details>
                  <summary>Dados usados na simulação salva</summary>
                  <p>Regime: {dados.calculoSalvo.formulario?.regimeApuracao || "Não informado"}</p>
                  <ul>{(dados.calculoSalvo.formulario?.atividades || []).map((a, i) => (
                    <li key={i}>{a.descricao || "Atividade " + a.idAtividade}: mercado interno {fmtMoney(a.valorInterno)}, mercado externo {fmtMoney(a.valorExterno)}</li>
                  ))}</ul>
                  {(dados.calculoSalvo.formulario?.folhaMensal12 || []).length > 0 && <ul>{dados.calculoSalvo.formulario.folhaMensal12.map((f, i) => <li key={i}>Folha {f.pa}: {fmtMoney(f.valor)}</li>)}</ul>}
                </details>
              </Aviso>
            )}
            {resultado && (
              <Aviso
                tom={resultado.dasValor != null ? "ok" : "atencao"}
                titulo={resultado.dasValor != null ? "DAS calculado (oficial SERPRO)" : "A RFB não devolveu valor devido"}
              >
                {resultado.recuperado && <p role="status">Cálculo salvo recuperado. Os campos correspondem à simulação validada; nenhuma nova consulta foi feita.</p>}
                {resultado.dasValor != null && (
                  <div style={{ fontSize: "1.3rem", fontWeight: 600, color: "var(--state-ok)" }}>{fmtMoney(resultado.dasValor)}</div>
                )}
                {resultado.rbt12 != null && <div style={{ fontSize: "0.875rem", color: PANEL.muted }}>RBT12 usado: {fmtMoney(resultado.rbt12)}</div>}
                {Array.isArray(resultado.mensagens) && resultado.mensagens.length > 0 && (
                  <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: "0.875rem", color: PANEL.muted }}>
                    {resultado.mensagens.map((m, i) => (
                      <li key={i}>{typeof m === "string" ? m : (m?.texto || m?.mensagem || JSON.stringify(m))}</li>
                    ))}
                  </ul>
                )}
              </Aviso>
            )}

            {/* ⚠ O RELATÓRIO APARECE AO CALCULAR — é o pedido do dono, e é aqui que ele cai.
                Só é montado depois de haver cálculo (ou tentativa de geração): antes disso não há
                o que mostrar, e um painel vazio no topo do modal roubaria a atenção do que a tela
                existe para fazer. O `compacto` tira o quadro-resumo, que é o rodapé do impresso e
                cabe melhor na aba; aqui o que importa é o detalhe por tipo de operação. */}
            {!individual && (resultado || relatorio || relatorioGerando || relatorioErro) && (
              <RelatorioFaturamentoPanel
                apuracaoAtual={{ dasSimuladoSerpro: resultado?.dasValor }}
                extratoSalvo={dados?.entregaPgdas?.extratoSalvo}
                relatorio={relatorio}
                gerando={relatorioGerando}
                erro={relatorioErro}
                onGerar={gerarRelatorio}
                compacto
              />
            )}

            {/* Q44: feedback das ações (Calcular/Salvar/Transmitir) — antes os notify* eram invisíveis */}
            {(feedback?.message || feedback?.error) && (
              <Feedback message={feedback?.message} error={erroLocal ? null : feedback?.error} />
            )}

            {/* Botões */}
            {/* ⚠ O accent (ação primária) ANDA COM O PASSO, e isso é decisão, não descuido.
                Sem `resultado` os dois últimos botões nascem desabilitados: pintar de accent um
                controle que não pode ser clicado faz do elemento mais alto da tela o único
                inutilizável — a hierarquia passaria a apontar pra parede. Então antes de calcular o
                accent é o 🧮 Calcular (o único ato possível); depois de calcular ele passa pro
                📤 Apurar/Transmitir, que é o ato que a tela existe pra fazer. Em qualquer instante
                há UM accent, e ele é sempre o próximo passo legítimo.
                As cores antigas eram token de ESTADO em botão de AÇÃO (ciano = categoria,
                âmbar = pendência) — ver `apps/web/CLAUDE.md`. */}
            {!localSn && motivoTransmitirBloqueado && <Aviso compacto tom="atencao" titulo="Antes de transmitir">{motivoTransmitirBloqueado}</Aviso>}
            {localMensagem && <Aviso compacto tom="neutro" titulo="Estabelecimento">{localMensagem}</Aviso>}
            {motivoCalcularBloqueado && <Aviso compacto tom="atencao" titulo="Antes de calcular">{motivoCalcularBloqueado}</Aviso>}
            <div className="fechamento-acoes">
              {individual && onAbrirRelatorio && <Button variant="secondary" onClick={onAbrirRelatorio}>Relatório de faturamento</Button>}
              {/* ⚠ Saída no RODAPÉ, não só no ✕ do topo. O modal rola por dentro
                  (`maxHeight: 94vh` + `overflowY: auto`) e o cabeçalho rola junto: quem desceu até
                  os botões não tem o ✕ na tela, e a única saída visível vira o clique no fundo —
                  que ninguém descobre sozinho e que, aqui, descarta o formulário inteiro.
                  ⚠ `secondary`, nunca `"cancel"`/`"ghost"`: variante inválida cai em `primary` EM
                  SILÊNCIO (`components/ui/Button.jsx`), e a tela passaria a ter dois accents —
                  matando a regra do bloco acima. Só existem `primary | secondary | danger`.
                  O `marginRight: auto` separa a saída do grupo de ação: sair não é um passo do
                  fluxo, é o oposto dele. */}
              <Button disabled={disabled || acting || fs12Busy} onClick={onClose} variant="secondary" style={{ marginRight: "auto" }}
                title="Fecha sem salvar. Nada é transmitido.">Fechar</Button>
              {/* ⚠ Desabilitado NOMEIA o motivo. Antes a condição era `atividades.length === 0 &&
                  !semMovimento`: com a lista preenchida de R$ 0,00 o botão ficava ATIVO e o clique
                  virava chamada PAGA ao SERPRO para levar 400 da RFB ("O valor da atividade deve
                  ser maior que zero") — e, quando ficava desabilitado, ficava sem nenhum título
                  dizendo por quê. */}
              <Button onClick={localSn ? confirmarLocal : individual ? () => setConfirmarCalculo(true) : handleCalcular} disabled={disabled || acting || fs12Busy || Boolean(motivoCalcularBloqueado)}
                title={motivoCalcularBloqueado}
                variant={resultado ? "secondary" : "primary"}>{acting ? "…" : (declaracaoZerada && semMovimento ? "🧮 Calcular sem movimento" : "🧮 Calcular (simulação)")}</Button>
              {!individual && <Button onClick={handleSalvar} disabled={disabled || acting || fs12Busy || !resultado?.calculoId}
                variant="secondary" title={!resultado ? "Calcule antes de salvar" : ""}>💾 Salvar (fechar)</Button>}
              {!individual && !calculationOnly && <Button onClick={() => setShowTransmit(true)} disabled={disabled || acting || fs12Busy || !resultado?.calculoId || Boolean(motivoTransmitirBloqueado)}
                variant={resultado ? "primary" : "secondary"} title={!resultado ? "Calcule antes de transmitir" : ""}>
                {retificar ? "🔄 Retransmitir (retificadora)" : "📤 Apurar/Transmitir"}
              </Button>}
            </div>
            {individual && confirmarCalculo && (!localSn || localConfirmada) && <section className="fechamento-secao" aria-label="Confirmar cálculo">
              <p>Calcular {razao || 'esta empresa'} · {competencia} consulta o SERPRO, com o custo aplicável. Não confirma a apuração nem transmite.</p>
              <Button variant="secondary" disabled={acting} onClick={() => setConfirmarCalculo(false)}>Cancelar cálculo</Button>
              <Button disabled={acting || fs12Busy || !!motivoCalcularBloqueado} onClick={() => { setConfirmarCalculo(false); handleCalcular(); }}>Confirmar cálculo</Button>
            </section>}

            {/* Confirmação de transmissão individual.
                ⚠ A cor era `var(--danger)`, que NÃO é `--state-danger` (`#FF5757`) — dois vermelhos
                quase iguais convivendo no mesmo app é como se perde a régua de "isto bloqueia". */}
            {!calculationOnly && showTransmit && (
              <div className="fechamento-confirmacao" style={{ padding: 16, background: "var(--state-danger-surface)", border: "1px solid var(--state-danger)", borderRadius: "var(--radius-sm)", display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ color: "var(--state-danger)", fontSize: "0.85rem", fontWeight: 600 }}>
                  {retificar
                    ? `⚠ RETIFICADORA OFICIAL — substitui a declaração já enviada. Digite a competência (${competencia}) pra confirmar:`
                    : `⚠ Transmissão OFICIAL — digite a competência (${competencia}) pra confirmar:`}
                </div>
                {/* Pela SOMA: a atividade listada valendo R$ 0,00 é descartada no payload, então o
                    que sai é a declaração ZERADA — e quem vai confirmar precisa ler isso. */}
                {declaracaoZerada && (
                  <div style={{ color: "var(--accent-cyan)", fontSize: "0.875rem" }}>
                    Declaração <strong>SEM MOVIMENTO</strong>: será transmitido o PGDAS-D com receita R$ 0,00.
                  </div>
                )}
                <label style={{ display: "grid", gap: 6 }}>Competência para confirmar
                  <input aria-label="Competência para confirmar" value={confirmComp} onChange={(e) => setConfirmComp(e.target.value)} placeholder={competencia} style={{ ...inputS, fontFamily: "monospace", width: "100%" }} />
                </label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
                  {/* Este é o clique irreversível do lado da Receita — `danger` é o único lugar
                      desta tela onde o vermelho é a AÇÃO, e ele já vive dentro da caixa de
                      confirmação com a competência digitada. */}
                  <Button variant="secondary" disabled={disabled || acting || fs12Busy} onClick={() => { setShowTransmit(false); setConfirmComp(""); }}>Voltar à conferência</Button>
                  <Button onClick={handleTransmitir} disabled={disabled || acting || fs12Busy || confirmComp !== competencia} variant="danger">{acting ? "Transmitindo…" : "Confirmar"}</Button>
                </div>
              </div>
            )}
          </fieldset>
        )}
      </div>
    </FechamentoContainer>
  );
}

// ⚠ O helper `btn(bg, color)` foi REMOVIDO. Ele existia só pra pintar botão com hex literal, e os
// hexes que recebia eram tokens de ESTADO (#8BE9FD categoria, #FFB347 pendência) usados como cor
// de AÇÃO. Botão do app é `components/ui/Button.jsx`; não recrie um irmão aqui.

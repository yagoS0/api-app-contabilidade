import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { AlertaErro, Chip } from "../../components/ui";
import { baixarBlob } from "../../lib/baixarBlob";
import { brl, fmtDataHora, fmtDoc, texto } from "../../lib/format";
import { carregarMunicipiosIbge } from "../../lib/municipios/municipioIbge";
import { SeletorMunicipio } from "../emitir/SeletorMunicipio";
// ⚠ ESPELHO, não segunda implementação: a autoridade sobre o código de serviço é
// `apps/api/src/application/nfse/codigoServicoDaNota.js`, e este módulo já é amarrado a ela por
// teste. Ler o mesmo cadastro de outro jeito aqui faria as duas telas discordarem sobre a MESMA
// empresa.
import {
  SITUACAO,
  carregarServicosNacionais,
  codigosOferecidos,
  descricaoDoCodigo,
  rotuloDoCodigo,
} from "../emitir/lib/codigoServicoDaNota";
import { CAMPOS_DA_REVISAO, CAMPOS_DE_ENDERECO, NOME_DO_ARQUIVO_MODELO, valoresDoAjuste } from "./lib/colunasDoLote";
import {
  ESTADO,
  apresentacaoDoEstado,
  quantasNaoProntas,
  rotuloDaOrigemDoNome,
  vereditosDoLote,
} from "./lib/estadoDaLinhaDoLote";
import { consultarDocumentos } from "./lib/consultasDoLote";
import { lerRecusaDaPlanilha } from "./lib/recusaDaPlanilha";
import {
  aindaCorrendo,
  DESFECHO,
  STATUS_LOTE,
  planoDeRetentativa,
  loteDaRetentativaRecusada,
  loteDaRespostaReconhecida,
  suspenderRetentativaSemDetalhes,
  atualizarLoteConsultado,
  observacaoDaLinha,
  avisoDaLinhaIndeterminada,
  confirmacaoDaEmissao,
  conviteParaRetentar,
  conviteParaRetomar,
  resumoDaEmissao,
  somarValorDasProntas,
  textoDoDesfecho,
  textoDoReconhecimento,
} from "./lib/emissaoDoLote";

// O 202 de retomar/retentar traz o retrato ANTERIOR. O GET também
// pode conservar o status antigo até o fechamento. Acompanhar só as linhas
// do plano, sem enviar seleção ao servidor nem alterar o status fiscal.
function acompanharTentativa(lote, alvos) {
  const numeros = new Set(alvos.map(l => l.numeroLinha));
  const pendentes = lote.linhas.filter(l => numeros.has(l.numeroLinha));
  return pendentes.length ? { ...lote, acompanhamento: { pendentes } } : lote;
}

function relatorioDoMesmoLote(atual, id) {
  return atual?.id === id && Array.isArray(atual.linhas) && atual.linhas.length > 0
    && atual.linhas.every(l => Number.isInteger(l?.numeroLinha) && typeof l.desfecho === "string");
}

function envioEmCurso(lote) {
  return lote?.linhas?.some(l => l.desfecho === DESFECHO.ENVIANDO);
}

function atualizarAcompanhamento(anterior, consulta) {
  const lote = anterior?.ativo && consulta.ativo === false ? consulta : atualizarLoteConsultado(anterior, consulta);
  if (typeof lote.ativo === "boolean") return lote;
  const acompanhamento = anterior?.acompanhamento;
  if (lote.status === STATUS_LOTE.ERRO && anterior.status !== STATUS_LOTE.ERRO && !envioEmCurso(lote)) return lote;
  const porNumero = new Map(lote.linhas.map(l => [l.numeroLinha, l]));
  // Se o processo caiu, conservar a recuperação manual após 30 leituras
  // consecutivas iguais. O temporizador nunca dispara uma emissão.
  const mudou = anterior.status !== lote.status || anterior.linhas.some(l => {
    const atual = porNumero.get(l.numeroLinha);
    return atual?.desfecho !== l.desfecho || atual?.tentadaEm !== l.tentadaEm;
  });
  const semProgresso = mudou ? 0 : Math.min(30, (anterior.semProgresso ?? 0) + 1);
  if (!acompanhamento || semProgresso >= 30) return { ...lote, semProgresso };
  const { pendentes } = acompanhamento;
  if (pendentes.some(l => porNumero.get(l.numeroLinha)?.desfecho === DESFECHO.INDETERMINADA)) return lote;
  const restantes = pendentes.filter(l => {
    const atual = porNumero.get(l.numeroLinha);
    return !atual || atual.desfecho === DESFECHO.ENVIANDO
      || (atual.desfecho === l.desfecho && atual.tentadaEm === l.tentadaEm);
  });
  if (!restantes.length) return lote;
  return { ...lote, semProgresso, acompanhamento: { pendentes: restantes } };
}

/**
 * O LOTE POR PLANILHA — conferir e, no fim, EMITIR.
 *
 * ⚠⚠ **ESTA TELA PASSOU A EMITIR EM 20/08/2026.** O cabeçalho anterior dizia "ela prepara; ela não
 * emite", e a frase ficou falsa — está corrigida aqui, porque a frase que descreve um comportamento
 * é parte do comportamento.
 *
 * > Dono (19/08/2026): *"a planilha deve ser baixada por nós o modelo, o cliente preenche; se o
 * > CNPJ preenchido for de um tomador que já teve antes, só preencher; se não teve consultamos na
 * > API; e se a API não retornar nós avisamos isso em uma tela para ajuste daquela nota; ajustando,
 * > ele passa por todas as notas para conferir e pode emitir em lote."*
 *
 * ⚠⚠ **O BOTÃO DE EMITIR É O ATO MAIS PERIGOSO DESTE PORTAL.** Cada linha pronta vira uma nota
 * fiscal irreversível no sistema nacional, em série. O que protege quem clica:
 *
 *   • a CONFIRMAÇÃO é esta tela — ela já mostra linha a linha. O bloco final confirma o que ela
 *     mostra (quantas, o total, e que é definitivo). ⚠ **Um bloco, não 50**: confirmação repetida
 *     ensina a clicar sem ler, e confirmação que ninguém lê é pior que nenhuma;
 *   • ⚠ o servidor **reclassifica a planilha inteira** — o que esta tela manda é o ARQUIVO, nunca a
 *     lista de linhas. A tela não escolhe o que se emite;
 *   • ⚠⚠ se o lote parar por **desfecho desconhecido**, a tela GRITA a linha e **não oferece
 *     retentativa dela** — nem com aviso, nem escondida. Retomar segue DEPOIS dela.
 *
 * ⚠ **A CLASSIFICAÇÃO É DO BACKEND** (`application/nfse/lote/classificarLinhaLote.js`). A tela
 * mostra. As duas únicas decisões que moram deste lado estão em `lib/`, e as duas foram DELEGADAS
 * por escrito pelo servidor:
 *   1. **a conferência do código do município** contra a lista oficial do IBGE, que só existe aqui
 *      (`lib/estadoDaLinhaDoLote.js`);
 *   2. **a consulta do CNPJ na Receita**, que sai do navegador (`lib/consultasDoLote.js`).
 *
 * ⚠ **CPF NÃO SE CONSULTA** — decisão do dono, e a guarda é a mesma da emissão avulsa.
 */
export function LotePlanilhaPage({ empresa, aoVoltar, aoMudarTrabalho }) {
  const companyId = empresa.companyId;

  const [arquivo, setArquivo] = useState(null);
  const [leitura, setLeitura] = useState(null);
  const [recusa, setRecusa] = useState(null);
  const [erro, setErro] = useState(null);
  const [fase, setFase] = useState("ocioso"); // ocioso | lendo | consultando
  const [progresso, setProgresso] = useState(null);
  const [somenteAsMinhas, setSomenteAsMinhas] = useState(false);
  const [emAjuste, setEmAjuste] = useState(null);

  // ⚠ O mapa de consultas é POR DOCUMENTO e o de ajustes é POR LINHA DO EXCEL. Os dois vivem aqui,
  // na sessão da tela: nada disso é gravado em lugar nenhum.
  const [consultas, setConsultas] = useState({});
  const [ajustes, setAjustes] = useState({});

  // ⚠⚠ O ESTADO DA EMISSÃO. `confirmando` é o passo que separa o clique do ato fiscal.
  const [confirmando, setConfirmando] = useState(false);
  const [lote, setLote] = useState(null);
  const [emitindo, setEmitindo] = useState(false);
  const [erroEmissao, setErroEmissao] = useState(null);
  const [emissaoNegada, setEmissaoNegada] = useState(null);
  const [desatualizado, setDesatualizado] = useState(false);
  const [reconhecido, setReconhecido] = useState(false);

  // Identidade da navegação e ordem das operações, inclusive antes do próximo render.
  const contextoRef = useRef({ companyId, versao: 0, ocupado: false });
  if (contextoRef.current.companyId !== companyId) {
    contextoRef.current = { companyId, versao: 0, ocupado: false };
  }
  useLayoutEffect(() => () => { contextoRef.current.versao += 1; }, []);

  function iniciarOperacao({ somenteLeitura = false } = {}) {
    const contexto = contextoRef.current;
    if (contexto.ocupado || (!somenteLeitura && (emissaoNegada || desatualizado))) return null;
    contexto.ocupado = true;
    const versao = ++contexto.versao;
    return {
      atual: () => contextoRef.current === contexto && contexto.versao === versao,
      finalizar: () => { contexto.ocupado = false; },
    };
  }

  const [municipios, setMunicipios] = useState(null);
  const [municipiosFalharam, setMunicipiosFalharam] = useState(false);
  const pararRef = useRef(false);

  // A lista oficial do IBGE (~197 KB, `import()` dinâmico). É ela que permite conferir o código do
  // município — a metade da prova que o servidor não tem como fazer.
  useEffect(() => {
    let descartado = false;
    carregarMunicipiosIbge()
      .then((lista) => {
        if (!descartado) setMunicipios(lista);
      })
      .catch(() => {
        if (!descartado) setMunicipiosFalharam(true);
      });
    return () => {
      descartado = true;
    };
  }, []);

  // ⚠⚠ TROCAR DE EMPRESA DESCARTA TUDO. A planilha, os ajustes e as consultas foram feitos para
  // OUTRA empresa; conferi-los aqui prepararia notas no CNPJ errado — o pior desfecho possível num
  // portal multi-empresa. É a mesma disciplina do modelo de emissão na casca.
  // ⚠⚠ O QUE A TROCA DE EMPRESA VAI DESCARTAR — dito ANTES do clique (31/08/2026).
  //
  // Achado em teste de usabilidade: quem conferia uma planilha e ajustava linhas perdia tudo ao
  // trocar de empresa, em SILÊNCIO. O descarte continua igual e continua certo — o que mudou é a
  // pessoa poder decidir. ⚠ Quem sabe se há trabalho aqui é ESTA tela; a casca só leva a frase até
  // o seletor. ⚠ E o RELATÓRIO DE UM LOTE JÁ EMITIDO **não** entra: aquelas notas existem e estão
  // gravadas no servidor; dizer que a troca as descarta seria assustar com uma perda que não há.
  const trabalhoDaTela = useMemo(() => {
    if (!leitura) return null;
    const linhas = Number(leitura?.resumo?.total) || (leitura?.linhas?.length ?? 0);
    const quantosAjustes = Object.keys(ajustes || {}).length;
    const planilha = linhas === 1 ? "1 linha conferida" : `${linhas} linhas conferidas`;
    // ⚠ Os ajustes são o que MAIS custa: eles só existem nesta tela (a planilha no disco continua
    // com o valor antigo), então perdê-los é perder digitação que não está em lugar nenhum.
    const cauda = quantosAjustes
      ? `, com ${quantosAjustes === 1 ? "1 ajuste" : `${quantosAjustes} ajustes`} que só existem aqui`
      : "";
    return `Você tem uma planilha nesta tela (${planilha}${cauda}). Trocar de empresa descarta tudo — a planilha conferida é desta empresa, e emitir com ela em outra sairia no CNPJ errado.`;
  }, [leitura, ajustes]);

  useEffect(() => {
    aoMudarTrabalho?.(trabalhoDaTela);
  }, [trabalhoDaTela, aoMudarTrabalho]);

  // ⚠ E some ao sair da tela: um aviso sobre um estado que já não existe é pior que nenhum.
  useEffect(() => () => aoMudarTrabalho?.(null), [aoMudarTrabalho]);

  function limparDados() {
    pararRef.current = true;
    setFase("ocioso");
    setDesatualizado(false);
    setArquivo(null);
    setLeitura(null);
    setRecusa(null);
    setErro(null);
    setConsultas({});
    setAjustes({});
    setEmAjuste(null);
    setProgresso(null);
    // ⚠ O LOTE TAMBÉM. Um relatório de emissão da empresa anterior, visível sob o nome da nova,
    // faria alguém acreditar que emitiu notas para o CNPJ errado — ou que não emitiu as que emitiu.
    setLote(null);
    setConfirmando(false);
    setErroEmissao(null);
    setReconhecido(false);
    setEmitindo(false);
  }

  useEffect(() => {
    limparDados();
    setEmissaoNegada(null);
  }, [companyId]);

  function interromperAcesso() {
    contextoRef.current.versao += 1;
    contextoRef.current.ocupado = false;
    limparDados();
    setEmissaoNegada("acesso");
    setErro({ acessoLoteInterrompido: true });
  }

  // ⚠⚠ O POLLING. O lote corre no servidor (uma nota pode levar até 15 s), e o desfecho de cada
  // linha já está gravado quando acontece — então fechar a aba não perde nada. Enquanto ela está
  // aberta, a tela pergunta a cada 2 s.
  useEffect(() => {
    if (emitindo || !lote?.id || lote.ativo === false || (!lote.ativo && !aindaCorrendo(lote) && !lote.acompanhamento && !envioEmCurso(lote))) return undefined;
    let vivo = true;
    let consultando = false;
    const contexto = contextoRef.current;
    const versao = contexto.versao;
    const id = setInterval(async () => {
      if (consultando || contexto.ocupado) return;
      consultando = true;
      try {
        const r = await api.consultarLoteEmissao(companyId, lote.id);
        if (!vivo || contextoRef.current !== contexto || contexto.versao !== versao) return;
        if (!relatorioDoMesmoLote(r?.lote, lote.id)) {
          setDesatualizado(true);
          return;
        }
        setDesatualizado(false);
        setLote(anterior => atualizarAcompanhamento(anterior, r.lote));
      } catch (err) {
        if (!vivo || contextoRef.current !== contexto || contexto.versao !== versao) return;
        if ([401, 403].includes(err?.status)) {
          vivo = false;
          interromperAcesso();
        } else {
          setDesatualizado(true);
        }
      } finally { consultando = false; }
    }, 2000);
    return () => {
      vivo = false;
      clearInterval(id);
    };
  }, [companyId, lote, emitindo]);

  const veredito = vereditosDoLote(leitura, { municipios });
  const resumo = veredito.resumo;
  const naoProntas = quantasNaoProntas(resumo);

  async function baixarModelo() {
    setErro(null);
    try {
      const blob = await api.baixarModeloDoLote(companyId);
      // ⚠ Autenticado ⇒ Blob, NUNCA `<a href>`: um link comum não leva o Bearer e receberia 401.
      baixarBlob(blob, NOME_DO_ARQUIVO_MODELO);
    } catch (err) {
      setErro(err);
    }
  }

  const enviar = useCallback(
    async (arquivoAlvo, { consultas: mapaConsultas, ajustes: mapaAjustes }) => {
      if (!arquivoAlvo) return null;
      const contexto = contextoRef.current;
      const versao = contexto.versao;
      const atual = () => contextoRef.current === contexto && contexto.versao === versao;
      setFase("lendo");
      setErro(null);
      setRecusa(null);
      try {
        const resposta = await api.lerPlanilhaDoLote(companyId, arquivoAlvo, {
          consultas: mapaConsultas,
          ajustes: mapaAjustes,
        });
        if (!atual()) return null;
        setLeitura(resposta);
        return resposta;
      } catch (err) {
        if (!atual()) return null;
        if ([401, 403].includes(err?.status)) {
          interromperAcesso();
          return null;
        }
        const lida = lerRecusaDaPlanilha(err);
        setRecusa(lida);
        // ⚠ RECUSA DE AJUSTE NÃO APAGA A PLANILHA JÁ LIDA. O que o servidor recusou foi a correção,
        // não o arquivo — descartar a leitura faria a pessoa perder a conferência inteira por causa
        // de um campo.
        if (!lida.deAjuste) setLeitura(null);
        return null;
      } finally {
        if (atual()) setFase("ocioso");
      }
    },
    [companyId]
  );

  function escolherArquivo(evento) {
    contextoRef.current.versao += 1;
    contextoRef.current.ocupado = false;
    setEmitindo(false);
    setConfirmando(false);
    const escolhido = evento.target.files?.[0] || null;
    setDesatualizado(false);
    setArquivo(escolhido);
    setLeitura(null);
    setRecusa(null);
    setEmAjuste(null);
    /**
     * ⚠⚠ PLANILHA NOVA ZERA O RELATÓRIO DO LOTE ANTERIOR (31/08/2026).
     *
     * Achado em teste de usabilidade: depois de emitir, subir outra planilha mostrava a
     * conferência das linhas NOVAS e, logo abaixo, o relatório do lote ANTIGO — com os números das
     * notas e os botões de DANFSe. Pior: `{lote ? <RelatorioDoLote/> : <BlocoDeEmissao/>}` fazia o
     * botão "Emitir N notas" DESAPARECER, e a tela ficava sem saída até sair e voltar.
     *
     * ⚠ O motivo já estava escrito no efeito de troca de empresa, logo acima: relatório de um lote
     * visível sob outro contexto faz acreditar que se emitiu o que não se emitiu. Valia para a
     * empresa e não valia para o arquivo — e é o arquivo que muda com mais frequência.
     */
    setLote(null);
    setReconhecido(false);
    setErroEmissao(null);
    // ⚠ OS AJUSTES SÃO DESCARTADOS, as consultas NÃO. O ajuste é chaveado pelo NÚMERO DA LINHA, e
    // um arquivo novo pode ter outra ordem — aplicá-lo levaria a correção para a nota errada. A
    // consulta é chaveada pelo DOCUMENTO, que não muda de significado entre arquivos.
    setAjustes({});
    if (escolhido) enviar(escolhido, { consultas, ajustes: {} });
  }

  /**
   * O SEGUNDO PASSE: consulta os CNPJs em série e reclassifica com o que foi resolvido.
   *
   * ⚠⚠ **PARCIAL É NORMAL.** Uma consulta que falha vira pendência DAQUELA linha e o lote segue;
   * "Parar" devolve o que já veio. Exigir o conjunto completo travaria a tela esperando tudo.
   */
  async function consultarPendentes() {
    const contexto = contextoRef.current;
    const versao = contexto.versao;
    const atual = () => contextoRef.current === contexto && contexto.versao === versao;
    const alvos = leitura?.aConsultar || [];
    if (!alvos.length) return;
    pararRef.current = false;
    setFase("consultando");
    setProgresso({ feitas: 0, total: alvos.length });

    const { resultados } = await consultarDocumentos(alvos, {
      consultar: async (cnpj) => {
        try { return await api.consultarCnpj(cnpj, { companyId }); }
        catch (err) {
          if (atual() && [401, 403].includes(err?.status)) interromperAcesso();
          throw err;
        }
      },
      municipios,
      jaConhecidos: consultas,
      aoProgredir: ({ feitas, total }) => { if (atual()) setProgresso({ feitas, total }); },
      deveParar: () => pararRef.current || !atual(),
    });

    if (!atual()) return;
    setConsultas(resultados);
    setProgresso(null);
    await enviar(arquivo, { consultas: resultados, ajustes });
  }

  /** Guarda o que a pessoa digitou nesta linha e manda reclassificar. */
  // ═══════════════════════════════════════════════════════════════════════════════════════════
  // ⚠⚠ A EMISSÃO — daqui sai nota fiscal de verdade, em série
  // ═══════════════════════════════════════════════════════════════════════════════════════════

  async function emitirDeVerdade() {
    const operacao = iniciarOperacao();
    if (!operacao) return;
    setConfirmando(false);
    setErroEmissao(null);
    setEmitindo(true);
    try {
      // ⚠ VAI O ARQUIVO, não a lista de linhas. Quem decide o que é `pronta` é o servidor, que
      // reclassifica tudo de novo — a tela não escolhe o que se emite.
      const r = await api.emitirLoteDeNotas(companyId, arquivo, { consultas, ajustes });
      if (!operacao.atual()) return;
      setReconhecido(Boolean(r?.reconhecido));
      setLote(loteDaRespostaReconhecida(r));
    } catch (err) {
      if (!operacao.atual()) return;
      if ([401, 403].includes(err?.status)) {
        await revalidarLeitura(err, operacao);
        return;
      }
      setErroEmissao(err);
    } finally {
      if (operacao.atual()) { operacao.finalizar(); setEmitindo(false); }
    }
  }

  /**
   * ⚠⚠ RETOMAR — e o servidor começa DEPOIS da linha indeterminada, nunca nela.
   *
   * Esta tela não decide isso e não pode contorná-lo: ela só pede a retomada. A ressalva aparece
   * ANTES do clique (ver `conviteParaRetomar`), porque "retomar" se lê como "resolver tudo".
   */
  function atualizarConflito(err) {
    if (err?.status !== 409 || err.corpo?.lote?.id !== lote.id) return false;
    setLote(loteDaRespostaReconhecida({ ...err.corpo, reconhecido: true }));
    return true;
  }

  async function revalidarLeitura(err, operacao, origem = "emissao") {
    if (err.status === 401) {
      interromperAcesso();
      return;
    }
    setEmissaoNegada(origem);
    try {
      // Antes de criar o lote, a única prova de leitura é uma nova
      // conferência autorizada da mesma planilha. Nunca repetir /emissao.
      if (!lote) {
        const atual = await api.lerPlanilhaDoLote(companyId, arquivo, { consultas, ajustes });
        if (!operacao.atual()) return;
        if (!Array.isArray(atual?.linhas) || !atual.linhas.length) {
          interromperAcesso();
          return;
        }
        setLeitura(atual);
        return;
      }
      const resposta = await api.consultarLoteEmissao(companyId, lote.id);
      if (!operacao.atual()) return;
      const atual = resposta?.lote;
      if (!relatorioDoMesmoLote(atual, lote.id)) {
        interromperAcesso();
        return;
      }
      setDesatualizado(false);
      setLote(atual);
    } catch {
      if (operacao.atual()) interromperAcesso();
    }
  }

  async function baixarDanfse(linha) {
    const contexto = contextoRef.current;
    if (contexto.ocupado || contexto.companyId !== companyId) return;
    const versao = contexto.versao;
    const atual = () => contextoRef.current === contexto && contexto.versao === versao;
    try {
      const blob = await api.fetchDanfseBlob(companyId, linha.serviceInvoiceId);
      if (!atual()) return;
      const base = String(linha.rpsNumero || linha.serviceInvoiceId).replace(/[^\w.-]/g, "");
      baixarBlob(blob, `danfse-${base || "nota"}.pdf`);
    } catch (err) {
      if (!atual()) return;
      if (err?.status === 401) return interromperAcesso();
      if (err?.status !== 403) throw err;
      // Invalida também outros PDFs em trânsito. Só o GET do relatório pode
      // restabelecer a leitura, sem reabilitar comandos fiscais.
      const operacao = iniciarOperacao({ somenteLeitura: true });
      if (!operacao) return;
      // A invalidação também torna obsoletos o progresso e o finally da consulta pendente.
      pararRef.current = true;
      setProgresso(null);
      setFase("ocioso");
      setEmitindo(true);
      try {
        await revalidarLeitura(err, operacao, "danfse");
      } finally {
        if (operacao.atual()) { operacao.finalizar(); setEmitindo(false); }
      }
    }
  }

  async function retomar() {
    const operacao = iniciarOperacao();
    if (!operacao) return;
    setErroEmissao(null);
    setEmitindo(true);
    try {
      const r = await api.retomarLoteEmissao(companyId, lote.id, ...(lote.versao ? [lote.versao] : []));
      if (operacao.atual() && r?.lote?.id === lote.id) {
        setReconhecido(false);
        setLote(acompanharTentativa(r.lote, r.lote.linhas.filter(l =>
          l.desfecho === DESFECHO.NAO_TENTADA && l.numeroLinha > (r.lote.linhaIndeterminada ?? -Infinity))));
      }
    } catch (err) {
      if (!operacao.atual()) return;
      if ([401, 403].includes(err?.status)) {
        await revalidarLeitura(err, operacao);
        return;
      }
      atualizarConflito(err);
      setErroEmissao(err);
    } finally {
      if (operacao.atual()) { operacao.finalizar(); setEmitindo(false); }
    }
  }

  /**
   * RETENTAR inclui também notas com cancelamento confirmado pelo servidor.
   *
   * Esta tela não escolhe nada: ela pede a retentativa e o servidor decide, no `where` da reserva
   * atômica. A ressalva (quantas ficam de fora, e por quê) aparece ANTES do clique — "tentar de
   * novo" se lê como "refazer o lote", e refazer o lote reemitiria nota que já existe.
   */
  async function retentar() {
    const operacao = iniciarOperacao();
    if (!operacao) return;
    setErroEmissao(null);
    setEmitindo(true);
    try {
      const r = await api.retentarLoteEmissao(companyId, lote.id, ...(lote.versao ? [lote.versao] : []));
      if (!operacao.atual() || r?.lote?.id !== lote.id) return;
      const alvos = r.retentativa?.retentaveis ?? planoDeRetentativa(r.lote).retentaveis;
      setLote(acompanharTentativa(r.lote, alvos));
      // ⚠ A partir daqui o relatório é o da tentativa NOVA — a frase de "já foi enviada antes"
      // deixaria de descrever o que está na tela.
      setReconhecido(false);
    } catch (err) {
      if (!operacao.atual()) return;
      if ([401, 403].includes(err?.status)) {
        await revalidarLeitura(err, operacao);
        return;
      }
      atualizarConflito(err);
      const atualizado = loteDaRetentativaRecusada(err, lote.id);
      if (atualizado) setLote(atualizado);
      else if (err?.status === 422 && err?.code === "nada_a_retentar") {
        setLote(suspenderRetentativaSemDetalhes(lote));
      }
      setErroEmissao(err);
    } finally {
      if (operacao.atual()) { operacao.finalizar(); setEmitindo(false); }
    }
  }

  async function salvarAjuste(numero, celulas) {
    const acumulado = { ...ajustes, [numero]: { ...(ajustes[numero] || {}), ...celulas } };
    setAjustes(acumulado);
    setEmAjuste(null);
    await enviar(arquivo, { consultas, ajustes: acumulado });
  }

  const linhasNaTela = somenteAsMinhas
    ? veredito.linhas.filter((l) => l.estado !== ESTADO.PRONTA)
    : veredito.linhas;

  return (
    <>
      <div className="page-header">
        <h1>Emissão em Lote</h1>
        <div className="page-actions">
          <button type="button" className="btn" onClick={aoVoltar}>
            Voltar
          </button>
        </div>
      </div>

      <div className="card">
        <h2>1. Baixe o modelo e preencha</h2>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={baixarModelo}>
            Baixar modelo (.xlsx)
          </button>
          <span className="muted" style={{ fontSize: ".82rem" }}>
            Uma linha por nota. A linha de exemplo do modelo não vira nota.
          </span>
        </div>
        {/* ⚠ DIZ O QUE FAZER, e é o que muda a decisão de quem preenche: são quatro colunas, e o
            resto do tomador só é pedido na conferência quando fizer falta. Sem esta frase, quem já
            usava o modelo de doze colunas procuraria por elas. */}
        {/* ⚠ A CADEIA DE ORIGENS ("nós buscamos nas notas já emitidas e, para CNPJ, na Receita")
            SAIU DAQUI. Ela era dita QUATRO vezes nesta mesma tela — aqui, no formulário de ajuste
            e em duas ajudas de campo. Ficou onde ela é AÇÃO: colada aos campos que estão sendo
            pedidos, no formulário de revisão. Aqui, antes de a pessoa ter uma planilha, ela é
            só enredo. O que muda a decisão de quem preenche — quantas colunas são — fica. */}
        <p className="meta">
          São quatro colunas: CNPJ/CPF do tomador, descrição, valor e competência. O que faltar do
          tomador é pedido na conferência, linha a linha.
        </p>
      </div>

      <div className="card">
        <h2>2. Envie a planilha preenchida</h2>
        <label htmlFor="arquivo-lote">
          Planilha (.xlsx)
          <input
            key={erro?.acessoLoteInterrompido ? "interrompido" : companyId}
            id="arquivo-lote"
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={escolherArquivo}
            disabled={fase !== "ocioso" || (emissaoNegada && emitindo)}
          />
        </label>
        {fase === "lendo" ? (
          <p className="muted" role="status">
            Conferindo a planilha…
          </p>
        ) : null}
        {municipiosFalharam ? (
          <p className="muted" style={{ fontSize: ".82rem", color: "var(--warning)" }}>
            ⚠ A lista de municípios não carregou — o código do município do tomador não pôde ser
            conferido nesta tela. Recarregue a página antes de emitir.
          </p>
        ) : null}
      </div>

      <AlertaErro erro={erro} padrao={erro?.acessoLoteInterrompido
        ? "Acesso ao lote interrompido. Confirme o resultado com o contador antes de tentar novamente."
        : "Não foi possível falar com o servidor."} />

      {recusa ? (
        <div className="alerta alerta-erro" role="alert">
          <p>
            <strong>{recusa.titulo}</strong>
          </p>
          <p>{recusa.texto}</p>
        </div>
      ) : null}

      {emissaoNegada && emitindo && <p role="status">Verificando acesso ao relatório…</p>}
      {leitura && !(emissaoNegada && emitindo) ? (
        <>
          <div className="card">
            <h2>3. Confira, linha a linha</h2>
            <CodigoDeServicoDoLote empresa={empresa} />
            <ResumoDoLote resumo={resumo} naoProntas={naoProntas} />

            <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginTop: "12px" }}>
              {leitura.aConsultar?.length ? (
                fase === "consultando" ? (
                  <>
                    <span role="status">
                      Consultando a Receita: {progresso?.feitas ?? 0} de {progresso?.total ?? 0}
                    </span>
                    <button type="button" className="btn" onClick={() => { pararRef.current = true; }}>
                      Parar e conferir o que já veio
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={consultarPendentes}>
                    Consultar {leitura.aConsultar.length} CNPJ
                    {leitura.aConsultar.length > 1 ? "s" : ""} na Receita
                  </button>
                )
              ) : null}

              <label htmlFor="filtro-lote" style={{ marginBottom: 0, marginLeft: "auto" }}>
                Mostrar
                <select
                  id="filtro-lote"
                  value={somenteAsMinhas ? "pendentes" : "todas"}
                  onChange={(e) => setSomenteAsMinhas(e.target.value === "pendentes")}
                >
                  <option value="todas">Todas as {resumo.total} linhas</option>
                  <option value="pendentes">Só as que precisam de mim ({naoProntas})</option>
                </select>
              </label>
            </div>

            {leitura.linhasAjustadas?.length ? (
              // ⚠ AUSÊNCIA QUE MUDA DECISÃO: o ajuste vive nesta tela. A planilha no disco continua
              // com o valor antigo, e subir o mesmo arquivo amanhã perde as correções.
              <p className="muted" style={{ fontSize: ".82rem", marginTop: "8px" }}>
                {leitura.linhasAjustadas.length} linha
                {leitura.linhasAjustadas.length > 1 ? "s ajustadas" : " ajustada"} aqui. O ajuste vale
                nesta tela — a sua planilha continua com o valor antigo.
              </p>
            ) : null}

            {leitura.memoriaIndisponivel ? (
              <p className="muted" style={{ fontSize: ".82rem", color: "var(--warning)" }}>
                ⚠ Não conseguimos ver para quais tomadores esta empresa já emitiu, então nenhum
                endereço foi preenchido por aí.
              </p>
            ) : null}

            {leitura.colunasIgnoradas?.length ? (
              <p className="muted" style={{ fontSize: ".82rem" }}>
                Colunas não usadas: {leitura.colunasIgnoradas.join(", ")}.
              </p>
            ) : null}
          </div>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Linha</th>
                  <th>Tomador</th>
                  <th className="num">Valor</th>
                  <th>Competência</th>
                  <th>Estado</th>
                  <th>O que falta</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {linhasNaTela.map((linha) => (
                  <LinhaDoLote
                    key={linha.numero}
                    linha={linha}
                    emAjuste={emAjuste === linha.numero}
                    aoAbrirAjuste={() => setEmAjuste(linha.numero)}
                    aoFecharAjuste={() => setEmAjuste(null)}
                    aoSalvar={(celulas) => salvarAjuste(linha.numero, celulas)}
                    ocupado={fase !== "ocioso"}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {/* ⚠⚠ O ATO. Só aparece quando há linha pronta — botão que não pode fazer nada não
              precisa existir —, e nunca enquanto a consulta em série ainda está correndo. */}
          {erroEmissao ? <AlertaErro erro={erroEmissao} /> : null}

          {emissaoNegada && <p role="alert">{emissaoNegada === "danfse"
            ? "Download do DANFSe não autorizado. Apenas a consulta está disponível."
            : "Emissão não autorizada. A consulta permanece disponível."}</p>}
          {lote ? (
            <RelatorioDoLote
              aoBaixarDanfse={baixarDanfse}
              lote={lote}
              reconhecido={reconhecido}
              emissaoNegada={emissaoNegada}
              desatualizado={desatualizado}
              ocupado={emitindo || fase !== "ocioso" || Boolean(lote.acompanhamento)}
              aoRetomar={retomar}
              aoRetentar={retentar}
            />
          ) : emissaoNegada ? null : resumo.prontas > 0 && fase === "ocioso" ? (
            <BlocoDeEmissao
              prontas={resumo.prontas}
              naoProntas={naoProntas}
              valorTotal={somarValorDasProntas(veredito.linhas)}
              confirmando={confirmando}
              ocupado={emitindo || fase !== "ocioso"}
              aoPedirConfirmacao={() => setConfirmando(true)}
              aoCancelar={() => setConfirmando(false)}
              aoConfirmar={emitirDeVerdade}
            />
          ) : (
            <p className="muted" style={{ fontSize: ".85rem" }}>
              {/* ⚠ A ausência continua sendo DITA — mas agora ela é sobre não haver linha pronta,
                  não sobre o botão não existir. */}
              Nenhuma linha está pronta para emitir. Corrija o que está marcado acima.
            </p>
          )}
        </>
      ) : null}
    </>
  );
}

/**
 * ⚠⚠ QUAL SERVIÇO ESTAS NOTAS DECLARAM — e por que a planilha não pergunta isso.
 *
 * > Dono (20/08/2026): *"retire o campo de atividade — o cliente não sabe escolher isso; por padrão
 * > coloque o código que o contador cadastrou."*
 *
 * Nunca houve coluna de atividade na planilha, e continua não havendo. O que faltava era **dizer**
 * qual código vai — o lote não manda o campo, e o servidor usa o cadastro
 * (`escolherCodigoServicoNacional`), que é o caminho testado de sempre.
 *
 * ⚠ **A REGRA NÃO É REESCRITA AQUI:** `codigosOferecidos` é o MESMO espelho da emissão avulsa
 * (`emitir/lib/codigoServicoDaNota.js`), amarrado por teste à autoridade do backend. Uma segunda
 * leitura do mesmo cadastro divergiria na primeira correção.
 *
 * ⚠⚠ **E ESTA TELA NÃO ELEGE NADA.** Com vários códigos cadastrados (medido: 0 de 33 empresas hoje)
 * ela **não escolhe o primeiro** — seria o sistema decidindo qual serviço a empresa declara ao
 * fisco. Ela diz que quem decide é o cadastro e manda falar com o contador. É a mesma proibição que
 * o backend já aplica ao emitir e ao salvar a empresa.
 */
function CodigoDeServicoDoLote({ empresa }) {
  const legacy = empresa?.legacyCompany || null;
  const cadastro = useMemo(
    () => codigosOferecidos({ lista: legacy?.codigosServicoNacional, singular: legacy?.codigoServicoNacional }),
    [legacy]
  );
  const [servicosOficiais, setServicosOficiais] = useState(null);

  // ⚠ A lista dos 335 entra por `import()` DINÂMICO e só quando há o que descrever — ela fica fora
  // do bundle inicial. Falha de carga não vira lista vazia permanente: o código continua à vista.
  useEffect(() => {
    if (!cadastro.oferecidos.length) return undefined;
    let vivo = true;
    carregarServicosNacionais()
      .then((lista) => { if (vivo) setServicosOficiais(lista); })
      .catch(() => { if (vivo) setServicosOficiais(null); });
    return () => { vivo = false; };
  }, [cadastro.oferecidos.length]);

  if (cadastro.situacao === SITUACAO.SEM_CODIGO) {
    // ⚠ DIZ O QUE FAZER: sem código cadastrado a emissão é recusada pelo servidor, e não há nada
    // que o cliente possa preencher aqui — o cadastro é do contador.
    return (
      <p style={{ fontSize: ".85rem", color: "var(--danger)" }} data-lote-servico="sem_codigo">
        A sua empresa não tem código de serviço cadastrado, e sem ele a emissão é recusada. Fale com
        o seu contador antes de emitir este lote.
      </p>
    );
  }

  if (cadastro.situacao === SITUACAO.UNICO) {
    const codigo = cadastro.oferecidos[0];
    return (
      <p className="muted" style={{ fontSize: ".85rem" }} data-lote-servico="unico">
        Todas as notas deste lote saem com o serviço{" "}
        <strong>{rotuloDoCodigo(codigo, descricaoDoCodigo(servicosOficiais, codigo))}</strong>, que é
        o cadastrado pelo seu contador.
      </p>
    );
  }

  // ⚠ VÁRIOS: a tela NÃO elege. Ela nomeia os cadastrados e diz quem decide.
  return (
    <p className="muted" style={{ fontSize: ".85rem" }} data-lote-servico="varios">
      A sua empresa tem mais de um código de serviço cadastrado ({cadastro.oferecidos.join(", ")}).
      Todas as notas deste lote saem com o que está marcado no cadastro — para emitir sob outro
      serviço, fale com o seu contador ou emita a nota avulsa, onde a escolha é por nota.
    </p>
  );
}

/**
 * ⚠⚠ QUANTAS ESTÃO PRONTAS E QUANTAS NÃO — sempre à vista. É o número que decide se dá para seguir.
 */
function ResumoDoLote({ resumo, naoProntas }) {
  return (
    <div className="grid-3" data-resumo-lote>
      <div className="card" style={{ padding: "12px" }}>
        <div className="rotulo">Prontas</div>
        <div className="numero destaque" data-lote="prontas">
          {resumo.prontas}
        </div>
        <div className="apoio">de {resumo.total} linhas</div>
      </div>
      <div className="card" style={{ padding: "12px" }}>
        <div className="rotulo">Ainda não</div>
        <div className="numero" data-lote="nao-prontas">
          {naoProntas}
        </div>
        <div className="apoio">
          {resumo.conferir} a conferir · {resumo.consultar} a consultar · {resumo.pendentes} pendentes
          {resumo.desconhecidas ? ` · ${resumo.desconhecidas} em estado desconhecido` : ""}
        </div>
      </div>
    </div>
  );
}

/** Uma linha da planilha, com o que falta nela e o formulário de ajuste. */
function LinhaDoLote({ linha, emAjuste, aoAbrirAjuste, aoFecharAjuste, aoSalvar, ocupado }) {
  const apresentacao = apresentacaoDoEstado(linha.estado);
  const valores = linha.valores || {};
  const avisos = [...(linha.pendencias || []), ...(linha.conferencias || [])];

  return (
    <>
      <tr data-estado-lote={linha.estado} data-linha={linha.numero}>
        <td className="num">{linha.numero}</td>
        <td>
          {/* ⚠⚠ O NOME NÃO VEM MAIS DA PLANILHA. Ele é resolvido pelo servidor (cadastro de
              tomador → Receita → o que foi escrito aqui), então quem manda é `dados.tomador.nome`;
              a célula só existe quando alguém a preencheu na revisão. Ler só a célula deixaria a
              coluna "Tomador" VAZIA em toda linha resolvida — a maioria delas. */}
          <span className="truncar">{texto(linha.dados?.tomador?.nome ?? valores.nome)}</span>
          <span className="muted" style={{ fontSize: ".78rem" }}>
            {fmtDoc(linha.documento || valores.documento)}
          </span>
          {/* ⚠ A PROCEDÊNCIA FICA À VISTA: nome preenchido sem dizer de onde veio é indistinguível
              de nome conferido por uma pessoa. */}
          {rotuloDaOrigemDoNome(linha) ? (
            <span className="muted" style={{ fontSize: ".72rem", display: "block" }} data-origem-nome={linha.origemNome}>
              {rotuloDaOrigemDoNome(linha)}
            </span>
          ) : null}
        </td>
        <td className="num">{brl(linha.dados?.servico?.valorServicos) === "—" ? texto(valores.valor) : brl(linha.dados.servico.valorServicos)}</td>
        <td>{texto(valores.competencia)}</td>
        <td>
          <Chip status={apresentacao.chip}>{apresentacao.rotulo}</Chip>
          {linha.ajustada ? (
            <span className="muted" style={{ fontSize: ".72rem", display: "block" }}>
              ajustada aqui
            </span>
          ) : null}
        </td>
        <td>
          {!linha.conhecido ? (
            <span style={{ fontSize: ".8rem", color: "var(--danger)" }}>
              Esta tela não conhece o estado “{String(linha.estado)}” — a linha não pode ser
              emitida. Avise o seu contador.
            </span>
          ) : null}
          {avisos.map((aviso) => (
            <span
              key={aviso.codigo}
              data-codigo={aviso.codigo}
              className="muted"
              style={{ fontSize: ".78rem", display: "block", maxWidth: 420 }}
            >
              {aviso.texto}
            </span>
          ))}
          {linha.municipio ? (
            <span className="muted" style={{ fontSize: ".78rem", display: "block" }}>
              Município: {linha.municipio}
            </span>
          ) : null}
        </td>
        <td>
          <button
            type="button"
            className="btn-link"
            onClick={emAjuste ? aoFecharAjuste : aoAbrirAjuste}
            disabled={ocupado}
          >
            {emAjuste ? "Fechar" : "Ajustar"}
          </button>
        </td>
      </tr>
      {emAjuste ? (
        <tr>
          <td colSpan={7}>
            {/* ⚠⚠ `valoresDoAjuste`, NÃO `linha.valores` — o endereço nunca esteve na planilha, e
                semear o formulário só com as células do arquivo abria o bloco inteiro em branco
                numa linha cujo endereço o servidor JÁ resolveu. Ver o cabeçalho da função. */}
            <FormularioDeAjuste
              valores={valoresDoAjuste(linha)}
              numero={linha.numero}
              aoSalvar={aoSalvar}
              aoCancelar={aoFecharAjuste}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}


/**
 * ⚠⚠ O BOTÃO QUE EMITE, E A CONFIRMAÇÃO DE UM BLOCO SÓ.
 *
 * A confirmação é a TELA — ela já mostrou linha a linha. Este bloco confirma o que ela mostra:
 * quantas, o total e que é definitivo. ⚠ Repetir a pergunta por nota ensinaria a clicar sem ler.
 *
 * ⚠ O botão de confirmar NASCE fora da tela e só aparece depois do primeiro clique: um ato
 * irreversível não pode estar a um clique acidental de distância.
 */
function BlocoDeEmissao({
  prontas,
  naoProntas,
  valorTotal,
  confirmando,
  ocupado,
  aoPedirConfirmacao,
  aoCancelar,
  aoConfirmar,
}) {
  const texto = confirmacaoDaEmissao({ prontas, valorTotal });
  const confirmacaoRef = useRef(null);
  const conviteRef = useRef(null);
  const estavaConfirmando = useRef(false);
  useEffect(() => {
    if (confirmando) confirmacaoRef.current?.focus();
    else if (estavaConfirmando.current) conviteRef.current?.focus();
    estavaConfirmando.current = confirmando;
  }, [confirmando]);

  if (!confirmando) {
    return (
      <div style={{ marginTop: "12px" }} data-emissao="convite">
        <button ref={conviteRef} type="button" className="btn btn-primary" onClick={aoPedirConfirmacao} disabled={ocupado}>
          Emitir {prontas} {prontas === 1 ? "nota" : "notas"}
        </button>
        {naoProntas > 0 ? (
          <p className="muted" style={{ fontSize: ".82rem", marginTop: "6px" }}>
            {/* ⚠ Quem tem 3 de 50 prontas precisa saber que as outras 47 NÃO vão sair — senão o
                clique parece emitir a planilha inteira. */}
            As outras {naoProntas} linhas não serão emitidas.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={confirmacaoRef} tabIndex={-1} role="region" aria-label="Confirmar emissão do lote" className="card" style={{ marginTop: "12px", padding: "14px" }} data-emissao="confirmacao">
      <h3 style={{ marginTop: 0 }}>{texto.titulo}</h3>
      <p style={{ margin: "4px 0" }}>
        Valor total: <strong>{brl(valorTotal)}</strong>
        {naoProntas > 0 ? <> · {naoProntas} linhas ficam de fora</> : null}
      </p>
      <p className="muted" style={{ fontSize: ".85rem" }}>{texto.aviso}</p>
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={aoConfirmar} disabled={ocupado}>
          {ocupado ? "Emitindo…" : "Confirmar e emitir"}
        </button>
        <button type="button" className="btn" onClick={aoCancelar} disabled={ocupado}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

/**
 * O RELATÓRIO — o que aconteceu com cada linha.
 *
 * ⚠⚠ A LINHA INDETERMINADA VEM PRIMEIRO E EM DESTAQUE. Ela é o pior estado deste sistema: pode
 * existir uma nota fiscal no mundo e ninguém sabe qual. Enterrá-la no meio de uma tabela de 50
 * linhas seria esconder exatamente o que precisa de ação humana.
 */
/**
 * ⚠⚠ BAIXAR A DANFSe DA NOTA QUE ACABOU DE SAIR (31/08/2026).
 *
 * > Dono: *"ao emitir a nota não consigo baixar a danfe, o que também deveríamos conseguir de
 * > imediato."*
 *
 * ⚠⚠ **O `id` AQUI É UM `ServiceInvoice.id`, NÃO UM `PortalInvoice.id`** — e é por isso que o botão
 * funciona. A emissão grava `ServiceInvoice`; `PortalInvoice` é a projeção do ADN e só existe
 * depois da captura. A rota do DANFSe já lê dos DOIS lados desde 24/08/2026 (o dono pediu
 * exatamente isto: *"ao emitir a nota pelo portal do cliente preciso que a DANFE esteja
 * imediatamente disponível"*), e este botão é o que faltava para alguém poder usar aquilo daqui.
 *
 * ⚠ **NÃO uso o download em LOTE** (`invoices/danfse/bulk`): ele filtra `PortalInvoice`, e a nota
 * recém-emitida ainda não está lá — o zip voltaria sem ela, em silêncio. Uma por uma, pelo id que
 * o relatório já traz.
 *
 * ⚠ Sem `serviceInvoiceId` a linha NÃO virou nota (recusada, não tentada), e aí não há o que
 * baixar. O traço diz isso; um botão desabilitado sugeriria que existe um PDF esperando.
 */
function BotaoDanfseDaLinha({ linha, aoBaixarDanfse }) {
  const [estado, setEstado] = useState({ fase: "ocioso", erro: null });
  /**
   * ⚠⚠ O DESFECHO DECIDE, NÃO A PRESENÇA DO id (31/08/2026).
   *
   * Achado em teste de usabilidade: numa linha **recusada pela Receita** o botão aparecia e
   * entregava um PDF — DANFSe de nota que não existe. A linha recusada pode ter
   * `serviceInvoiceId` (a recusa acontece DEPOIS da reserva do número), e a guarda só olhava o id.
   *
   * ⚠ A pergunta certa é a do desfecho: só `emitida` tem documento. É a mesma disciplina do
   * `estadoDaLinhaDoLote.js` — a tela só REBAIXA, nunca promove.
   */
  if (linha?.desfecho !== "emitida" || !linha?.serviceInvoiceId) {
    return <span className="muted">—</span>;
  }

  async function baixar() {
    setEstado({ fase: "gerando", erro: null });
    try {
      await aoBaixarDanfse(linha);
      setEstado({ fase: "ocioso", erro: null });
    } catch (err) {
      // ⚠⚠ A RECUSA CHEGA NOMEADA. `danfse_sem_qrcode` (503) é um DANFSe que não vale como
      // documento auxiliar, e o portal já trata isso como recusa, nunca como PDF gerado.
      setEstado({ fase: "recusado", erro: err });
    }
  }

  return (
    <>
      <button type="button" className="btn-link" onClick={baixar} disabled={estado.fase === "gerando"}>
        {estado.fase === "gerando" ? "Gerando…" : "Baixar"}
      </button>
      {estado.erro ? (
        <span className="muted" style={{ fontSize: ".72rem", display: "block", color: "var(--danger)" }}>
          {String(estado.erro?.code || estado.erro?.message || "não deu para gerar agora")}
        </span>
      ) : null}
    </>
  );
}

function RelatorioDoLote({ aoBaixarDanfse, lote, reconhecido, ocupado: solicitando, emissaoNegada, desatualizado, aoRetomar, aoRetentar }) {
  const resumo = resumoDaEmissao(lote);
  const ocupado = solicitando || lote.ativo === true || (lote.ativo == null && lote.semProgresso !== 30 && (resumo.enviando > 0
    || (aindaCorrendo(lote) && (!reconhecido || resumo.naoTentadas > 0))));
  const aviso = avisoDaLinhaIndeterminada(lote);
  const interrompido = lote.ativo === false && resumo.enviando > 0;
  const convite = interrompido
    ? { ressalva: "O envio foi interrompido. A retomada marcará o resultado como desconhecido para conferência, sem enviar notas." }
    : conviteParaRetomar(lote);
  const retentativa = interrompido ? null : conviteParaRetentar(lote);

  return (
    <div style={{ marginTop: "12px" }} data-emissao="relatorio" data-status-lote={lote.status}>
      {desatualizado && <p role="alert">Relatório desatualizado. A consulta falhou e será repetida automaticamente, sem reenviar notas.</p>}
      <div role="status" aria-atomic="true">
        {!desatualizado && (lote.ativo ? (
          <p>Lote em processamento. O relatório será atualizado automaticamente.</p>
        ) : !solicitando && !lote.acompanhamento && !resumo.enviando && (
          <span className="sr-only">
            Relatório atualizado com {resumo.emitidas} {resumo.emitidas === 1 ? "emitida" : "emitidas"}, {resumo.recusadas} {resumo.recusadas === 1 ? "recusada" : "recusadas"},
            {" "}{resumo.naoTentadas} {resumo.naoTentadas === 1 ? "não tentada" : "não tentadas"} e {resumo.indeterminadas} com desfecho desconhecido.
          </span>
        ))}
      </div>
      {!lote.ativo && lote.status === STATUS_LOTE.ERRO && (
        <p role="alert">{lote.paradoMotivo || "Processamento interrompido. Confira as linhas antes de continuar."}</p>
      )}
      {reconhecido && !lote.ativo ? (
        <p className="muted" style={{ fontSize: ".85rem" }} data-emissao="reconhecido">
          {/* ⚠⚠ ESTA FRASE AFIRMAVA "já havia sido emitida" MESMO COM ZERO NOTAS EMITIDAS — e foi
              ela que, em 21/08/2026, fez o dono achar que um erro consertado tinha voltado. Hoje
              ela é DERIVADA das linhas (`textoDoReconhecimento`): quem diz o que aconteceu é o
              desfecho, nunca um texto fixo. */}
          {textoDoReconhecimento(lote)}
        </p>
      ) : null}

      {lote.retentativaDetalhesIndisponiveis ? (
        <p className="muted" data-emissao="retentativa-sem-detalhes">
          A nova tentativa foi bloqueada, mas os detalhes atualizados não foram recebidos.
          O relatório anterior foi preservado. Peça ao contador para conferir o lote antes de reenviar.
        </p>
      ) : null}

      {aviso ? (
        <div className="card" style={{ padding: "14px", borderColor: "var(--warning-surface-border)" }} data-emissao="indeterminada">
          <h3 style={{ marginTop: 0 }}>A linha {aviso.numeroLinha} precisa da sua conferência</h3>
          <p style={{ margin: "4px 0" }}>
            {aviso.tomadorNome ? <>Tomador: <strong>{aviso.tomadorNome}</strong>. </> : null}
            {aviso.rpsNumero ? (
              <>
                Número reservado: <strong>{aviso.rpsSerie}/{aviso.rpsNumero}</strong>.
              </>
            ) : null}
          </p>
          {/* ⚠⚠ O texto vem do SERVIDOR (`paradoMotivo`/`correcao`) — reescrevê-lo aqui criaria uma
              segunda explicação do mesmo fato, e as duas divergiriam na primeira correção. */}
          {aviso.motivo && lote.status !== STATUS_LOTE.ERRO ? <p style={{ margin: "4px 0" }}>{aviso.motivo}</p> : null}
          {aviso.correcao ? <p className="muted" style={{ fontSize: ".85rem" }}>{aviso.correcao}</p> : null}
        </div>
      ) : null}

      {/* ⚠⚠ QUATRO CONTADORES, NÃO TRÊS. Faltava `indeterminadas`, e ela sumia da aritmética
          exatamente no estado que este arquivo chama de o pior do sistema: um lote de 3 linhas
          mostrava `1 + 0 + 1 = 2` sob um "de 3 linhas". Linha que não aparece em contador nenhum
          é linha que ninguém procura e pode ter número reservado. */}
      <div className="grid-3" style={{ marginTop: "10px" }} data-resumo-emissao>
        <div className="card" style={{ padding: "12px" }}>
          <div className="rotulo">Emitidas</div>
          <div className="numero destaque" data-emissao-conta="emitidas">{resumo.emitidas}</div>
          <div className="apoio">de {resumo.total} linhas
            {resumo.enviando > 0 && <span data-emissao-conta="enviando"> · {resumo.enviando} {interrompido ? "com envio interrompido" : "em envio"}</span>}
          </div>
        </div>
        <div className="card" style={{ padding: "12px" }}>
          <div className="rotulo">Recusadas</div>
          <div className="numero" data-emissao-conta="recusadas">{resumo.recusadas}</div>
          <div className="apoio">não viraram nota</div>
        </div>
        <div className="card" style={{ padding: "12px" }}>
          <div className="rotulo">Não tentadas</div>
          <div className="numero" data-emissao-conta="nao-tentadas">{resumo.naoTentadas}</div>
          <div className="apoio">ninguém encostou nelas</div>
        </div>
        {/* ⚠ ÂMBAR, NUNCA VERMELHO — é a mesma regra que o rótulo "Desfecho desconhecido" já
            segue na tabela: vermelho e "falhou" convidam a tentar de novo, e é assim que se
            duplica nota. E o card só aparece quando há alguma: uma caixa de zero permanente
            treinaria o olho a ignorá-la justo no dia em que ela contar 1. */}
        {resumo.indeterminadas > 0 ? (
          <div className="card" style={{ padding: "12px", borderColor: "var(--warning-surface-border)" }}>
            <div className="rotulo">Desfecho desconhecido</div>
            <div className="numero" style={{ color: "var(--warning)" }} data-emissao-conta="indeterminadas">
              {resumo.indeterminadas}
            </div>
            <div className="apoio">confira o resultado e não reenvie</div>
          </div>
        ) : null}
      </div>

      {/* ⚠⚠ O CONVITE PARA RETENTAR — âmbar, porque é PENDÊNCIA (verde, nesta casa, é concluído e
          nunca ação). Vem antes da tabela: é a decisão que a pessoa tem para tomar.
          ⚠ Ele aparece SEMPRE que houver linha retentável, não só no lote reconhecido: um lote que
          acabou de terminar com recusa tem a mesma saída, e escondê-la ali obrigaria a pessoa a
          subir a planilha de novo só para reencontrar o botão. */}
      {retentativa && !emissaoNegada && !desatualizado ? (
        <div
          className="card"
          style={{ marginTop: "10px", padding: "14px", borderColor: "var(--warning-surface-border)" }}
          data-emissao="retentar"
        >
          <h3 style={{ marginTop: 0 }}>
            {retentativa.quantas === 1
              ? "1 linha pode ser tentada de novo"
              : `${retentativa.quantas} linhas podem ser tentadas de novo`}
          </h3>
          {retentativa.canceladas > 0 && (
            <p style={{ margin: "4px 0" }}>
              {retentativa.canceladas === 1
                ? "1 nota cancelada está incluída. A reemissão usará um novo número."
                : `${retentativa.canceladas} notas canceladas estão incluídas. Cada reemissão usará um novo número.`}
            </p>
          )}
          {/* ⚠⚠ A RESSALVA VEM ANTES DO BOTÃO, e é a frase que impede alguém de achar que retentar
              reemite TUDO. Sem nada bloqueado ela não existe — não há mal-entendido a desfazer, e o
              dono corta a legenda que só descreve uma ausência já visível. */}
          {retentativa.ressalva ? (
            <p style={{ margin: "4px 0" }} data-emissao="retentar-ressalva">
              {retentativa.ressalva}
            </p>
          ) : null}
          <button
            type="button"
            className="btn"
            onClick={aoRetentar}
            disabled={ocupado}
            data-emissao="retentar-botao"
          >
            {ocupado ? "Emitindo…" : retentativa.rotuloDoBotao}
          </button>
        </div>
      ) : null}

      {convite && !emissaoNegada && !desatualizado ? (
        <div style={{ marginTop: "10px" }} data-emissao="retomar">
          {/* ⚠⚠ A RESSALVA VEM ANTES DO BOTÃO. "Retomar" se lê como "resolver tudo", e a pergunta
              que fica é justamente sobre a linha duvidosa. Deixá-la implícita faria a pessoa clicar
              esperando que aquela nota fosse resolvida — e ela não será, nem deve ser. */}
          <p style={{ margin: "4px 0" }}>{convite.ressalva}</p>
          <button type="button" className="btn" onClick={aoRetomar} disabled={ocupado}>
            {ocupado ? "Retomando…" : interrompido ? "Conferir envio interrompido" : `Emitir as ${convite.quantas} linhas seguintes`}
          </button>
        </div>
      ) : null}

      {/* ⚠ O CARIMBO DO LOTE, e ele diz A QUE SE REFERE. Ele não vale por linha — cada linha tem o
          seu, na coluna "Quando" —, e chamá-lo de "quando isto aconteceu" seria carimbar todas com
          a hora de uma só. */}
      <p className="muted" style={{ fontSize: ".82rem", marginTop: "10px", marginBottom: "4px" }} data-emissao="quando-lote">
        Lote enviado em {fmtDataHora(lote.criadoEm)}
        {lote.paradoEm ? <> · parou em {fmtDataHora(lote.paradoEm)}</> : null}
      </p>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Linha</th>
              <th>Tomador</th>
              <th className="num">Valor</th>
              <th>Nº da nota</th>
              <th>Desfecho</th>
              {/* ⚠⚠ SEM ISTO, "Recusada pela Receita" É AMBÍGUO assim que existe uma segunda
                  tentativa — e em 21/08/2026 um resultado das 11:41 foi lido como sendo das 12:41.
                  O carimbo já existia no registro (`tentadaEm`) e só não chegava à tela. */}
              <th>Quando</th>
              <th>Observação</th>
              {/* ⚠⚠ A COLUNA DA DANFSe (31/08/2026) — dono: *"ao emitir a nota não consigo baixar a
                  danfe, o que também deveríamos conseguir de imediato."* Sem ela, quem emite um
                  lote de 40 notas tem de ir à aba Notas e caçar uma a uma. */}
              <th>DANFSe</th>
            </tr>
          </thead>
          <tbody>
            {(lote.linhas || []).map((l) => {
              const d = textoDoDesfecho(l.desfecho, l.notaCancelada, lote.ativo);
              return (
                <tr key={l.numeroLinha} data-desfecho={l.desfecho}>
                  <td>{l.numeroLinha}</td>
                  <td>{l.tomadorNome}</td>
                  <td className="num">{brl(Number(l.valorServicos))}</td>
                  {/* ⚠ O número RESERVADO aparece mesmo quando a linha não virou nota: não existe
                      inutilização na NFS-e, então número queimado é informação fiscal. */}
                  <td>{l.rpsNumero ? `${l.rpsSerie}/${l.rpsNumero}` : "—"}</td>
                  <td><Chip status={d.chip}>{d.rotulo}</Chip></td>
                  {/* ⚠ Traço na linha não tentada — ninguém encostou nela, e pôr a data do LOTE
                      aqui carimbaria de fato o que nunca aconteceu. */}
                  <td>{fmtDataHora(l.tentadaEm)}</td>
                  <td>{observacaoDaLinha(l, lote)}</td>
                  <td><BotaoDanfseDaLinha linha={l} aoBaixarDanfse={aoBaixarDanfse} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * ⚠⚠ O FORMULÁRIO DE REVISÃO DE UMA LINHA — e ele é MAIOR que a planilha, de propósito.
 *
 * > Dono (20/08/2026): *"não precisamos de nada do tomador, apenas o CNPJ ou CPF. Em caso que
 * > precise de mais informações, na hora da revisão nós avisamos e permitimos o preenchimento."*
 *
 * A planilha tem QUATRO colunas. Nome, e-mail e endereço saíram dela e passaram a chegar do
 * cadastro de tomador, da consulta à Receita — ou **daqui**, quando nenhum dos dois responde.
 * ⚠ Por isso os campos saem de `CAMPOS_DA_REVISAO`, nunca de `COLUNAS_DO_LOTE`: montar este
 * formulário com as colunas da planilha deixaria a pessoa sem como corrigir o que a pendência pede.
 *
 * ⚠ **SÓ O QUE MUDOU É ENVIADO.** O ajuste é o que a PESSOA digitou por cima; mandar de volta os
 * campos intocados marcaria como ajustada uma célula que ninguém tocou.
 *
 * ⚠ O bloco de endereço fica junto e nomeado porque a emissão o exige INTEIRO — preencher quatro
 * dos cinco não adianta, e espalhar esses campos entre os outros esconderia isso.
 *
 * ⚠⚠ **O MUNICÍPIO É UM SELETOR, E É O MESMO DA EMISSÃO AVULSA** (`SeletorMunicipio`). Ele busca
 * por NOME e devolve o código do IBGE junto da escolha — *"código do IBGE é abstração"* (dono).
 * **Não escreva um segundo seletor:** duas implementações da mesma escolha divergem na primeira
 * correção, e esta decide **em que município a nota é emitida**. E ele não escolhe por ninguém:
 * nada vem pré-selecionado, resultado único não se autosseleciona, e toda opção mostra município
 * **e UF** — é a UF que separa os cinco "Bom Jesus" do país.
 *
 * ⚠⚠ **O CAMPO DO MUNICÍPIO NASCE VAZIO, E NÃO EXISTE PADRÃO PARA ELE.** Dono, 20/08/2026: *"o
 * município do tomador só deve ser preenchido pelo cliente se a consulta do CNPJ não retornar"*.
 * Pré-preenchê-lo com a cidade da empresa faria toda nota para tomador de fora sair com a cidade
 * errada — **e parecendo conferida**, porque o campo estaria cheio.
 */
function FormularioDeAjuste({ valores, numero, aoSalvar, aoCancelar }) {
  const [rascunho, setRascunho] = useState(() =>
    Object.fromEntries(CAMPOS_DA_REVISAO.map((c) => [c.chave, String(valores?.[c.chave] ?? "")]))
  );

  function enviar(evento) {
    evento.preventDefault();
    const mudou = {};
    for (const campoDaLista of CAMPOS_DA_REVISAO) {
      const antes = String(valores?.[campoDaLista.chave] ?? "");
      const agora = String(rascunho[campoDaLista.chave] ?? "");
      if (antes !== agora) mudou[campoDaLista.chave] = agora;
    }
    if (Object.keys(mudou).length) aoSalvar(mudou);
    else aoCancelar();
  }

  const trocar = (chave, valor) => setRascunho((r) => ({ ...r, [chave]: valor }));

  const campo = (item) => {
    const id = `ajuste-${numero}-${item.chave}`;
    // ⚠ O município NÃO tem campo de texto: a escolha é numa lista oficial, com a UF à vista.
    if (item.chave === "cMun") {
      return (
        <SeletorMunicipio
          key={item.chave}
          id={id}
          rotulo={item.rotulo}
          valor={rascunho.cMun}
          onChange={(codigo) => trocar("cMun", codigo)}
          ajuda={item.ajuda}
        />
      );
    }
    return (
      <label key={item.chave} htmlFor={id}>
        {item.rotulo}
        <input
          id={id}
          type="text"
          value={rascunho[item.chave]}
          onChange={(e) => trocar(item.chave, e.target.value)}
        />
      </label>
    );
  };

  const daNota = CAMPOS_DA_REVISAO.filter((c) => c.naPlanilha);
  const doTomador = CAMPOS_DA_REVISAO.filter((c) => !c.naPlanilha && !CAMPOS_DE_ENDERECO.includes(c.chave));
  const doEndereco = CAMPOS_DA_REVISAO.filter((c) => CAMPOS_DE_ENDERECO.includes(c.chave));

  return (
    <form onSubmit={enviar} data-ajuste-linha={numero}>
      <div className="filters">{daNota.map(campo)}</div>

      <h3>Tomador</h3>
      {/* ⚠ AUSÊNCIA QUE MUDA DECISÃO: quem vê estes campos em branco precisa saber que eles não
          estavam na planilha, e por que estão sendo pedidos agora. Sem esta frase, o cliente
          procuraria na planilha dele uma coluna que não existe. */}
      <p className="muted" style={{ fontSize: ".78rem", marginTop: 0 }}>
        Estes campos não vêm da planilha. Nós os buscamos nas notas que você já emitiu e, para CNPJ,
        na Receita — só pedimos aqui quando nenhum dos dois responde.
      </p>
      <div className="filters">{doTomador.map(campo)}</div>

      <h3>Endereço do tomador</h3>
      <p className="muted" style={{ fontSize: ".78rem", marginTop: 0 }}>
        A nota exige o endereço completo — só o complemento é opcional. Apague o bloco inteiro para
        buscarmos o endereço de novo.
      </p>
      <div className="filters">{doEndereco.map(campo)}</div>

      <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
        <button type="submit" className="btn btn-primary">
          Aplicar e reclassificar
        </button>
        <button type="button" className="btn" onClick={aoCancelar}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

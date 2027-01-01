import { centavosPagamento as cents, dataCivilPagamento, identidadePagamento, jsonPagamento } from "./validacaoPagamento.js";
import { envelopePagamentoParcela, PAGAMENTO_SERVICO } from "./serproParcelamentoMap.js";
import { numeroArrecadacao } from "./conferirComprovante.js";
import { TRIBUTOS_PGDAS } from "../../../modules/fiscal/publicPgdas.js";

const documentos = ["numeroDas", "numeroDocumento", "numeroDoc", "numeroDocumentoArrecadacao"];
export function mesmoDocumentoParcela(obj, esperado, obrigatorio = false) {
  const chaves = documentos.filter(k => Object.hasOwn(obj, k));
  if (!chaves.length) return !obrigatorio;
  const numero = numeroArrecadacao(esperado);
  return numero.length >= 6 && chaves.every(k => numeroArrecadacao(obj[k]) === numero);
}
const empresas = ["cnpj", "cnpjContribuinte", "numeroCnpj", "contribuinteCnpj"];
const periodos = ["paDasGerado", "anoMesParcela"];
const aliasesPeriodo = ["competencia", "periodoApuracao", "pa", "parcelaParaEmitir", "parcela"];
const chavesIdentidade = new Set([...documentos, ...empresas, ...periodos, ...aliasesPeriodo,
  "pedidoDados", "dados", "numeroParcelamento", "numeroParcela", "contribuinte", "tipoParcelamento",
  "idSistema", "idServico", "numero", "tipo"]);
const nomesNormalizados = new Set([...chavesIdentidade].map(k => k.toLowerCase()));
// Uma segunda grafia não pode ocultar uma identidade conflitante.
function grafiaAmbigua(obj) {
  return Object.keys(obj).some(k => !chavesIdentidade.has(k) && nomesNormalizados.has(k.toLowerCase()));
}

const campos = ["principal", "multa", "juros", "total"];
const objeto = v => v != null && typeof v === "object" && !Array.isArray(v);
const inteiro = v => (typeof v === "string" && /^\d+$/.test(v) || Number.isSafeInteger(v))
  && Number.isSafeInteger(Number(v)) && Number(v) > 0;

function conferirContribuinte(contribuinte, cnpj) {
  return identidadePagamento(contribuinte, ["numero", ...empresas], cnpj, true)
    && !grafiaAmbigua(contribuinte)
    && (!("tipo" in contribuinte) || [2, "2"].includes(contribuinte.tipo));
}

function conferirIdentidade(obj, ref, obrigatoria = false) {
  if (!objeto(obj) || grafiaAmbigua(obj) || !identidadePagamento(obj, empresas, ref.cnpj)
    || ("contribuinte" in obj && !conferirContribuinte(obj.contribuinte, ref.cnpj))
    || ("tipoParcelamento" in obj && obj.tipoParcelamento !== ref.tipo)
    || ("idSistema" in obj && obj.idSistema !== ref.tipo)
    || ("idServico" in obj && obj.idServico !== PAGAMENTO_SERVICO[ref.tipo])
    || ("numeroParcelamento" in obj && !inteiro(obj.numeroParcelamento))
    || !identidadePagamento(obj, ["numeroParcelamento"], ref.numeroParcelamento, obrigatoria)
    || !identidadePagamento(obj, periodos, ref.anoMesParcela, obrigatoria)
    || !identidadePagamento(obj, aliasesPeriodo, ref.anoMesParcela))
    return "IDENTIFICACAO_DIVERGENTE";
  // O exemplo oficial de DETPAGTOPARC usa "01" para a primeira prestação.
  if ((obrigatoria || "numeroParcela" in obj)
    && (!inteiro(obj.numeroParcela) || Number(obj.numeroParcela) !== Number(ref.numeroParcela))) return "PARCELA_DIVERGENTE";
  if (!mesmoDocumentoParcela(obj, ref.numeroDocumento, obrigatoria && ref.numeroDocumento != null))
    return "DOCUMENTO_DIVERGENTE";
  return null;
}

// O detalhe identifica a prestação. O pedido DETPAGTOPARC identifica contrato e PA,
// mesmo quando devolvido como JSON dentro do envelope ou do próprio detalhe.
function conferirPedido(fonte, ref) {
  const erro = "IDENTIFICACAO_DIVERGENTE";
  if (!("pedidoDados" in fonte)) return null;
  const pedido = jsonPagamento(fonte.pedidoDados);
  if (!objeto(pedido) || "pedidoDados" in pedido) return erro;
  const dados = "dados" in pedido ? jsonPagamento(pedido.dados) : pedido;
  if (!objeto(dados) || "dados" in dados || "pedidoDados" in dados
    || !identidadePagamento(dados, ["numeroParcelamento"], ref.numeroParcelamento, true)
    || !identidadePagamento(dados, periodos, ref.anoMesParcela, true)) return erro;
  return conferirIdentidade(pedido, ref) || (dados !== pedido ? conferirIdentidade(dados, ref) : null);
}

function confereTotais(obj, valores) {
  return campos.every((campo, i) => [campo, "valor" + campo[0].toUpperCase() + campo.slice(1)]
    .every(k => !(k in obj) || cents(obj[k]) === valores[i]));
}

export function tributoParcela(linha) {
  const chaves = ["tributo", "codigoTributo", "codigo", "nomeTributo"].filter(k => Object.hasOwn(linha, k) && linha[k] != null);
  const nomes = chaves.map(k => {
    const v = linha[k];
    const nome = (typeof v === "string" || Number.isSafeInteger(v)) ? String(v).trim().toUpperCase() : "";
    return Object.hasOwn(TRIBUTOS_PGDAS, nome) ? TRIBUTOS_PGDAS[nome] : nome;
  });
  return nomes.length && nomes.every(n => n === nomes[0]) ? nomes[0] : null;
}

const tributosConhecidos = new Set([...Object.values(TRIBUTOS_PGDAS), "INSS"]);

function composicao(blocos, ref) {
  const esperados = ref.tributos;
  if (!Array.isArray(blocos) || !blocos.length) return null;
  const soma = [0, 0, 0, 0], vistos = new Set(), porTributo = new Map();
  for (const b of blocos) {
    if (conferirIdentidade(b, ref) || conferirPedido(b, ref) || !Array.isArray(b?.discriminacoesDebito) || !b.discriminacoesDebito.length) return null;
    const subtotal = [0, 0, 0, 0];
    for (const l of b.discriminacoesDebito) {
      if (conferirIdentidade(l, ref) || conferirPedido(l, ref)) return null;
      const tributo = tributoParcela(l);
      if (!tributo || (!esperados && !tributosConhecidos.has(tributo))) return null;
      const pa = String(b.paDebito ?? "").trim().replace(/^(\d{4})-(\d{2})$/, "$1$2");
      if ("paDebito" in b && (!["number","string"].includes(typeof b.paDebito) || !/^\d{4}(0[1-9]|1[0-2])$/.test(pa))) return null;
      const chave = [pa, b.processo, tributo, l.enteFederadoDestino];
      if (chave.some(v => v != null && typeof v !== "string" && !Number.isSafeInteger(v))) return null;
      const id = JSON.stringify(chave.map(v => String(v ?? "").trim().toUpperCase()));
      if (vistos.has(id)) return null;
      vistos.add(id);
      const vs = campos.map(k => cents(l[k]));
      if (vs.includes(null) || vs[0] + vs[1] + vs[2] !== vs[3] || !confereTotais(l, vs)) return null;
      porTributo.set(tributo, (porTributo.get(tributo) || 0) + vs[0]);
      vs.forEach((v, i) => { subtotal[i] += v; soma[i] += v; });
    }
    if (!confereTotais(b, subtotal)) return null;
  }
  if (esperados && [...porTributo].some(([nome, valor]) => !esperados.has(nome) || valor > esperados.get(nome))) return null;
  return soma.every(Number.isSafeInteger) ? soma : null;
}

/** Apenas o pedido autenticado identifica a empresa quando o provedor não ecoa o CNPJ. */
export function interpretarPagamentoParcela(raw, esperado = {}) {
  const { envelope, dados: d } = envelopePagamentoParcela(raw, esperado.tipo);
  const divergencia = motivo => ({ status: "DIVERGENTE", motivo });
  const ref = { ...esperado, numeroDocumento: esperado.numeroDocumento ?? d.numeroDas ?? d.numeroDocumento ?? d.numeroDoc ?? d.numeroDocumentoArrecadacao };
  if (!inteiro(ref.numeroParcelamento) || !inteiro(ref.numeroParcela) || !/^\d{4}(0[1-9]|1[0-2])$/.test(ref.anoMesParcela))
    return divergencia("IDENTIFICACAO_DIVERGENTE");
  const motivo = conferirIdentidade(envelope, ref) || conferirIdentidade(d, ref, true)
    || conferirPedido(envelope, ref) || conferirPedido(d, ref);
  if (motivo) return divergencia(motivo);
  const total = cents(d.valorPagoArrecadacao);
  // As informações externas não podem contradizer o detalhe da arrecadação.
  if (["pago", "pagamentoParcial", "saldoRemanescente", "saldoDevedor", "dataPagamento",
       "dataArrecadacao", "valorPago", "valorPagoArrecadacao", "pagamentoDebitos"]
    .some(k => k in envelope && (!Object.hasOwn(d, k) || envelope[k] !== d[k])))
    return divergencia("PAGAMENTO_INCOMPLETO");
  const saldos = ["saldoDevedor", "saldoRemanescente"].filter(k => k in d).map(k => cents(d[k]));
  if (!("dataPagamento" in d) || !("valorPagoArrecadacao" in d) || saldos.includes(null)
    || (total == null && d.valorPagoArrecadacao !== null)
    || ("pagamentoParcial" in d && typeof d.pagamentoParcial !== "boolean")
    || ("pago" in d && d.pago !== (total > 0))
    || ("valorPago" in d && (cents(d.valorPago) !== total || total == null))
    || ("dataArrecadacao" in d && (!dataCivilPagamento(d.dataArrecadacao)
      || +dataCivilPagamento(d.dataArrecadacao) !== +dataCivilPagamento(d.dataPagamento))))
    return divergencia("PAGAMENTO_INCOMPLETO");
  const parcial = d.pagamentoParcial === true || saldos.some(v => v > 0);
  const valores = composicao(d.pagamentoDebitos, ref);
  // A lista de débitos pode existir mesmo sem arrecadação.
  if ((total === null || total === 0) && d.dataPagamento === null) {
    if (parcial || (valores && valores[0] !== cents(ref.principalEsperado ?? ref.valorMinimo)) || !confereTotais(d, [0, 0, 0, 0]) || !confereTotais(envelope, [0, 0, 0, 0]) || (d.pagamentoDebitos != null
      && !(Array.isArray(d.pagamentoDebitos) && !d.pagamentoDebitos.length) && !valores))
      return divergencia("PAGAMENTO_INCOMPLETO");
    return { status: "NAO_LOCALIZADO", raw };
  }
  const pagoEm = dataCivilPagamento(d.dataPagamento);
  if (!pagoEm || !total) return divergencia("PAGAMENTO_INCOMPLETO");
  if (!valores || !confereTotais(d, valores) || !confereTotais(envelope, valores)) return divergencia("COMPOSICAO_DIVERGENTE");
  const [principal, multa, juros, soma] = valores;
  if (soma !== total || principal === 0) return divergencia("TOTAL_DIVERGENTE");
  const previsto = cents(ref.principalEsperado ?? ref.valorMinimo);
  if (!previsto || principal > previsto) return divergencia("PRINCIPAL_DIVERGENTE");
  if (parcial || principal < previsto) {
    const comprovado = parcial && principal < previsto && d.pagamentoParcial !== false
      && saldos.every(v => v === previsto - principal);
    return comprovado ? { ...divergencia("PAGAMENTO_PARCIAL"), parcialComprovado: true, valorPago: total / 100 }
      : divergencia(principal < previsto ? "PRINCIPAL_DIVERGENTE" : "PAGAMENTO_INCOMPLETO");
  }
  return { status: "CONFIRMADO", pagoEm, valorPago: total / 100, numeroDocumento: ref.numeroDocumento ?? null, raw,
    comprovante: { dataArrecadacao: pagoEm.toISOString().slice(0, 10), principal: principal / 100, multa: multa / 100,
      juros: juros / 100, total: total / 100, confiavel: true, meioPagamento: "SERPRO_INTEGRA_PARCELAMENTO" } };
}

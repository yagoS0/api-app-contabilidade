import { centavosPagamento as centavos, dataCivilPagamento, identidadePagamento } from "./validacaoPagamento.js";
import { TRIBUTOS_PGDAS } from '../../../modules/fiscal/publicPgdas.js';
import { getGuideNumeroDocumento } from "../../guides/guideContract.js";
import { identidadeDarf } from "../../guides/validarDocumentoIdentificacao.js";
import { identificarTributoDctfweb } from "./parseDctfwebDeclaracao.js";
import { parseComprovanteArrecadacao } from "./parseComprovanteArrecadacao.js";
import { parseComposicaoComprovante } from "./parseComposicaoComprovante.js";

export function numeroArrecadacao(valor) {
  const numero = typeof valor === "string" ? valor.trim() : Number.isSafeInteger(valor) ? String(valor) : "";
  if (/^\d+$/.test(numero)) return numero;
  return /^\d{2}\.\d{2}\.\d{5}\.\d{7}-\d$/.test(numero) ? numero.replace(/\D/g, "") : "";
}

export function referenciaComprovante(guide, contribuinte, numeroDocumento) {
  const numero = numeroArrecadacao(numeroDocumento);
  if (!guide || numero.length < 6 || !/^\d{14}$/.test(contribuinte)
    || !identidadePagamento(guide, ["cnpj"], contribuinte, true)
    || (guide.portalClient && !identidadePagamento(guide.portalClient, ["cnpj"], contribuinte))
    || guide.parcelamentoId || guide.numeroParcela != null
    || !guide.tipo || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(guide.competencia)
    || numeroArrecadacao(getGuideNumeroDocumento(guide)) !== numero) return false;
  return ["numeroDocumento", "numeroDoc", "numeroDas", "numeroDocumentoArrecadacao"]
    .every(k => !Object.hasOwn(guide.extracted, k) || numeroArrecadacao(guide.extracted[k]) === numero);
}
const campos = ["principal", "multa", "juros", "total"];
const colunas = /^(?:-|\d+,\d{2}|\d{1,3}(?:\.\d{3})+,\d{2}){4}$/;
const assinatura = item => [item?.codigo, ...campos.map(k => centavos(item?.[k]))].join("|");

function correspondeDas({ codigo, denominacao }) {
  const esperado = TRIBUTOS_PGDAS[codigo];
  if (!esperado) return false;
  // Use apenas os rótulos inequívocos do DAS mensal. A quitação continua
  // dependendo do índice PGDAS da declaração e do documento correspondentes.
  const nome = String(denominacao || '').toUpperCase().trim()
    .replace(/^SIMPLES NACIONAL[\s-]+|[\s-]+SIMPLES NACIONAL$/g, '')
    .replace(/^INSS\/CPP$/, 'CPP').replace(/^PIS\/PASEP$/, 'PIS');
  return nome === esperado;
}

function conferirObrigacao(guide, composicao) {
  const { itens, totais } = composicao;
  if (new Set(itens.map(assinatura)).size !== itens.length) return false;
  for (const campo of campos) {
    const valores = itens.map(item => centavos(item[campo]));
    if (valores.includes(null) || centavos(totais[campo]) !== valores.reduce((a,b) => a + b, 0)) return false;
  }
  if (itens.some(i => centavos(i.principal) + centavos(i.multa) + centavos(i.juros) !== centavos(i.total))) return false;
  const dados = guide.extracted || {};
  const darf = dados.darfComposicao;
  const confereItens = esperados => {
    if (!Array.isArray(esperados) || esperados.length !== itens.length) return false;
    // Compare como multiconjunto, incluindo a multiplicidade por código.
    const emitidos = esperados.map(assinatura).sort();
    return itens.map(assinatura).sort().every((s, i) => s === emitidos[i]);
  };
  if (darf != null && !confereItens(darf.itens)) return false;
  if (dados.composicao != null && !confereItens(dados.composicao)) return false;
  for (const soma of [darf?.totais, dados.composicaoTotais]) {
    if (soma != null && campos.some(k => centavos(soma[k]) !== centavos(totais[k]))) return false;
  }
  if (guide.tipo === 'SIMPLES') return itens.every(correspondeDas);
  const tipos = itens.map(i => identificarTributoDctfweb(i.codigo, i.denominacao));
  if (tipos.some(t => !t)) return false;
  if (['DARF', 'OUTRA'].includes(guide.tipo)) return darf != null;
  return tipos.every(tipo => tipo === guide.tipo);
}

function conferirCabecalho(texto, guide, contribuinte, numeroDocumento) {
  if (!referenciaComprovante(guide, contribuinte, numeroDocumento)) return false;
  const numero = numeroArrecadacao(numeroDocumento);

  // O comprovante pertence a uma só emissão. Não aproveitar um primeiro cabeçalho
  // válido quando o restante do texto contiver outra identidade ou seção incompleta.
  const normalizado = texto.replace(/Compet[eê]ncia/gi, "Período de Apuração");
  const identidade = identidadeDarf(normalizado);
  const cnpjRotulado = /CNPJ\s*:?\s*(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{14})\b/i.exec(texto);
  if (cnpjRotulado?.[1].replace(/\D/g, "") !== contribuinte) return false;
  const documentos = [...texto.matchAll(/N[uú]mero\s+do\s+Documento\s*:?\s*(\S*)/gi)];
  return identidade.cnpj === contribuinte && identidade.competencia != null && identidade.competencia === guide.competencia
    && normalizado.match(/Per[ií]odo\s+(?:de\s+)?Apura[cç][aã]o/gi)?.length === 1
    && texto.match(/CNPJ/gi)?.length === 1
    && documentos.length === 1 && /^[0-9./-]+$/.test(documentos[0][1]) && numeroArrecadacao(documentos[0][1]) === numero
    && texto.match(/Comprovante\s+de\s+Arrecada[cç][aã]o/gi)?.length === 1
    && texto.match(/Data\s+de\s+Arrecada[cç][aã]o/gi)?.length === 1
    && texto.match(/Composi[cç][aã]o do Documento de Arrecada[cç][aã]o/gi)?.length === 1
    && texto.match(/^\s*Totais\s*$/gim)?.length === 1;
}

export function conferirComprovante(texto, { guide, contribuinte, numeroDocumento }) {
  if (!conferirCabecalho(texto, guide, contribuinte, numeroDocumento)) return null;
  const [cabecalho, corpo] = texto.split(/Composição do Documento de Arrecadação/i);
  if (!corpo || !/Data\s+de\s+Arrecada[cç][aã]o/i.test(cabecalho)) return null;
  const [linhas, fim] = corpo.split(/^\s*Totais\s*$/im);
  const [valores, ...rodape] = (fim || "").trim().split(/\r?\n/);
  // O parser de composição lê a cauda. Aqui conferimos também a linha inteira,
  // rejeitando lixo, um quinto valor, valores negativos e valores fora do bloco.
  if (!colunas.test(valores)
      || rodape.some(l => /,\d{2}|^\s*\d{4}/.test(l))
      || linhas.split(/\r?\n/).some(l => /,\d{2}/.test(l) && !/^\s*\d{4}/.test(l))) return null;
  const comprovante = parseComprovanteArrecadacao(texto);
  const composicao = parseComposicaoComprovante(texto);
  if (!composicao.confiavel || !conferirObrigacao(guide, composicao)) return null;
  const itens = linhas.split(/\r?\n/).map(l => l.trim()).filter(l => /^\d{4}/.test(l));
  if (composicao.itens.some(({ denominacao }, i) => !denominacao || /(?:,\d{2}|[-\d.,]$)/.test(denominacao)
      || !colunas.test(itens[i].slice(4).trimStart().slice(denominacao.length).trim()))) return null;
  const data = comprovante.dataArrecadacao;
  const datas = cabecalho.split(/Data\s+de\s+Arrecada[cç][aã]o/i)[1].match(/\d{2}\/\d{2}\/\d{4}/g);
  if (!data || datas?.length !== 1 || dataCivilPagamento(datas[0].split("/").reverse().join("-"))?.getTime() !== data.getTime()) return null;
  const { totais } = composicao;
  if (!(centavos(totais.total) > 0) || centavos(typeof guide.valor === "object" && guide.valor?.toFixed ? guide.valor.toFixed() : guide.valor) !== centavos(totais.total)
    || centavos(totais.principal) + centavos(totais.juros) + centavos(totais.multa) !== centavos(totais.total)) return null;
  // A composição também reconhece os traços que representam zero no comprovante.
  if (comprovante.confiavel && campos.some(k => comprovante[k] !== totais[k])) return null;
  return { comprovante: { ...comprovante, ...totais, confiavel: true }, composicao };
}

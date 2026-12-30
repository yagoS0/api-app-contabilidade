import { TRIBUTOS_PGDAS } from '../../../modules/fiscal/publicPgdas.js';
import { getGuideNumeroDocumento } from "../../guides/guideContract.js";
import { identidadeDarf } from "../../guides/validarDocumentoIdentificacao.js";
import { identificarTributoDctfweb } from "./parseDctfwebDeclaracao.js";
import { parseComprovanteArrecadacao } from "./parseComprovanteArrecadacao.js";
import { parseComposicaoComprovante } from "./parseComposicaoComprovante.js";

const digitos = valor => String(valor ?? "").replace(/\D/g, "");
const campos = ["principal", "multa", "juros", "total"];
const centavos = valor => {
  const decimal = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(valor ?? ""));
  if (!decimal) return null;
  const n = Number(decimal[1] + (decimal[2] || "").padEnd(2, "0"));
  return Number.isSafeInteger(n) ? n : null;
};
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
  if (guide.parcelamentoId || guide.numeroParcela != null) return false;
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
  if (!guide || !/^\d{14}$/.test(contribuinte) || digitos(guide.cnpj) !== contribuinte
    || (guide.portalClient?.cnpj && digitos(guide.portalClient.cnpj) !== contribuinte)) return false;
  const numero = digitos(numeroDocumento);
  const original = getGuideNumeroDocumento(guide);
  if (numero.length < 6 || ![original, numeroDocumento].every(n => /^[0-9./-]+$/.test(n) && digitos(n) === numero)) return false;

  // O comprovante pertence a uma só emissão. Não aproveitar um primeiro cabeçalho
  // válido quando o restante do texto contiver outra identidade ou seção incompleta.
  const normalizado = texto.replace(/Compet[eê]ncia/gi, "Período de Apuração");
  const identidade = identidadeDarf(normalizado);
  const cnpjRotulado = /CNPJ\s*:?\s*(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{14})\b/i.exec(texto);
  if (digitos(cnpjRotulado?.[1]) !== contribuinte) return false;
  const documentos = [...texto.matchAll(/N[uú]mero\s+do\s+Documento\s*:?\s*(\S*)/gi)];
  return identidade.cnpj === contribuinte && identidade.competencia != null && identidade.competencia === guide.competencia
    && normalizado.match(/Per[ií]odo\s+(?:de\s+)?Apura[cç][aã]o/gi)?.length === 1
    && texto.match(/CNPJ/gi)?.length === 1
    && documentos.length === 1 && /^[0-9./-]+$/.test(documentos[0][1]) && digitos(documentos[0][1]) === numero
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
  if (!data || datas?.length !== 1 || data > new Date() || data.toISOString().slice(0, 10) !== comprovante.dataArrecadacaoBR.split("/").reverse().join("-")) return null;
  const { totais } = composicao;
  if (!(centavos(totais.total) > 0) || centavos(guide.valor) !== centavos(totais.total)
    || centavos(totais.principal) + centavos(totais.juros) + centavos(totais.multa) !== centavos(totais.total)) return null;
  // A composição também reconhece os traços que representam zero no comprovante.
  if (comprovante.confiavel && campos.some(k => comprovante[k] !== totais[k])) return null;
  return { comprovante: { ...comprovante, ...totais, confiavel: true }, composicao };
}

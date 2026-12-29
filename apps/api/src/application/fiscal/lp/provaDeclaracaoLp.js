import { APURACAO, apuracaoDoRegime } from './lib/regimeDoPresumido.js';
import { createHash } from 'node:crypto';
import { debitosPorTributo } from './lib/apuracaoPresumido.js';
import { parseDctfwebDeclaracao } from '../serpro/parseDctfwebDeclaracao.js';
const digits = v => String(v || '').replace(/\D/g, '');
export const erroDeclaracaoLp = () => Object.assign(new Error('A declaração DCTFWeb completa e sua identidade precisam ser comprovadas.'), {code:'LP_DECLARACAO_NAO_COMPROVADA',status:409});
export function evidenciaDeclaracaoLp(bytes) {
  const pdf = Buffer.from(bytes || []);
  return {pdfBase64:pdf.toString('base64'),sha256:createHash('sha256').update(pdf).digest('hex')};
}
// O parser compartilhado agrega todo o texto e usa o primeiro cabeçalho.
// Antes de chamá-lo, prove que os blocos pertencem a uma única declaração LP.
const campos = new Map([
  ['CNPJ', 'cnpj'],
  ['Período apuração', 'competencia'],
  ['Número do Recibo', 'numeroRecibo'],
  ['Número do Recibo da Declaração Retificada', 'reciboRetificada'],
  ['Transmissão', 'dataTransmissao'],
  ['Ausência de Fatos Geradores', 'ausenciaFatosGeradores'],
].map(([rotulo, chave]) => [rotulo.toLowerCase(), chave]));

const complementos = new Set(['forma de tributação', 'regime pis/cofins']);

function validarCabecalho(h, esperado) {
  const recibo = /^(?=.*\d)[A-Za-z0-9]+(?:[./-][A-Za-z0-9]+)*$/;
  const data = h.dataTransmissao?.match(/^(\d{2})\/(\d{2})\/(\d{4})(?: (?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/);
  const instante = data && new Date(Date.UTC(+data[3], +data[2]-1, +data[1]));
  if (!/^(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(h.cnpj)
      || digits(h.cnpj) !== digits(esperado.cnpj)
      || !/^(0[1-9]|1[0-2])\/\d{4}$/.test(h.competencia)
      || h.competencia.replace(/^(\d{2})\/(\d{4})$/, '$2-$1') !== esperado.competencia
      || !recibo.test(h.numeroRecibo)
      || (h.reciboRetificada != null && (!recibo.test(h.reciboRetificada) || h.reciboRetificada === h.numeroRecibo))
      || !instante || instante.getUTCDate() !== +data[1] || instante.getUTCMonth() !== +data[2]-1
      || (h.ausenciaFatosGeradores != null && !/^(SIM|N[AÃ]O)$/i.test(h.ausenciaFatosGeradores))) {
    throw erroDeclaracaoLp();
  }
  return {...h, cnpj: digits(h.cnpj)};
}

function conferirEstrutura(linhas, esperado) {
  const titulo = /^Relatório da Declaração Completa(?:\s*-\s*DCTFWeb)?$/i;
  const valor = /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/;
  const etapas = ['Código da Receita', 'Descrição', 'Débito Apurado', 'Saldo a Pagar'];
  let atual, identidade, blocos = 0, etapa = 0;
  // Nem todas as páginas repetem o regime. Uma omissão não apaga o valor já comprovado.
  const regimes = new Map();
  function fecharCabecalho() {
    const h = validarCabecalho(atual, esperado);
    if (identidade && [...campos.values()].some(k => identidade[k] !== h[k])) throw erroDeclaracaoLp();
    identidade = h;
    atual = null;
  }
  for (const [i, linha] of linhas.entries()) {
    if (titulo.test(linha)) {
      if (atual || etapa !== 0) throw erroDeclaracaoLp();
      atual = {};
      continue;
    }
    const campo = campos.get(linha.toLowerCase());
    const dado = linhas[i+1];
    const rotulo = linha.toLowerCase();
    if (complementos.has(rotulo)) {
      if (!atual || !dado || campos.has(dado.toLowerCase()) || complementos.has(dado.toLowerCase())
          || etapas.includes(dado) || !/[a-z]/i.test(dado)) throw erroDeclaracaoLp();
      const regime = dado.toUpperCase().replace(/\s+/g, ' ');
      // O classificador cadastral é permissivo com texto misto. A prova documental exige uma única forma.
      if (rotulo === 'forma de tributação' && (apuracaoDoRegime(regime) !== APURACAO.PRESUMIDO
          || !/^(?:LUCRO[ _-])?PRESUMIDO$/.test(regime))) throw erroDeclaracaoLp();
      if (regimes.has(rotulo) && regimes.get(rotulo) !== regime) throw erroDeclaracaoLp();
      regimes.set(rotulo, regime);
      continue;
    }
    if (campo) {
      if (!atual && identidade && campo === 'cnpj' && etapa === 0) atual = {};
      if (!atual || !dado || campo in atual) throw erroDeclaracaoLp();
      atual[campo] = dado;
      continue;
    }
    // Outro layout ou rótulo ambíguo não pode ser ignorado como texto livre.
    if (/^(?:relat[oó]rio da declara|cnpj|per[ií]odo (?:de )?apura|compet[eê]ncia|n[uú]mero do recibo|transmiss[aã]o|aus[eê]ncia de fatos|forma de tributa|regime pis)/i.test(linha)) {
      throw erroDeclaracaoLp();
    }
    if (!/^(?:c[oó]digo da receita|descri[cç][aã]o|d[eé]bito apurado|saldo a pagar)/i.test(linha)) continue;
    if (etapas[etapa] !== linha || !dado) throw erroDeclaracaoLp();
    if (etapa === 0) {
      if (atual) fecharCabecalho();
      if (!identidade || !/^\d{4}(?:[./-]\d+)*$/.test(dado)) throw erroDeclaracaoLp();
      blocos++;
    } else if (etapa >= 2 && !valor.test(dado)) {
      throw erroDeclaracaoLp();
    }
    etapa = (etapa + 1) % etapas.length;
  }
  if (atual) {
    if (identidade) throw erroDeclaracaoLp();
    fecharCabecalho();
  }
  if (!identidade || etapa !== 0 || (blocos === 0) !== (identidade.ausenciaFatosGeradores?.toUpperCase() === 'SIM')) {
    throw erroDeclaracaoLp();
  }
  return {identidade, blocos};
}

export async function conferirDeclaracaoLp(evidencia, {cnpj,competencia}) {
  if (typeof evidencia?.pdfBase64 !== 'string') throw erroDeclaracaoLp();
  const bytes = Buffer.from(evidencia.pdfBase64, 'base64');
  if (bytes.subarray(0,5).toString() !== '%PDF-' || bytes.indexOf('%PDF-',5) !== -1
      || !/%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))
      || bytes.toString('base64') !== evidencia.pdfBase64
      || createHash('sha256').update(bytes).digest('hex') !== evidencia.sha256) throw erroDeclaracaoLp();
  // O pdf.js legado pode acessar o início do pool quando recebe um Buffer com offset.
  // Entregue uma cópia exclusiva dos bytes cujo SHA-256 foi conferido.
  let pdf;
  try { pdf = await (await import('pdf-parse')).default(Uint8Array.from(bytes)); } catch (cause) { throw Object.assign(erroDeclaracaoLp(),{cause}); }
  // pdf-parse antepõe duas quebras a cada página, inclusive se a extração falhar.
  const paginas = pdf.text.split('\n\n').slice(1);
  if (paginas.length !== pdf.numpages || paginas.some(p => !p.trim())) throw erroDeclaracaoLp();
  // Uma página completa repetida sem numeração distinta não prova novo débito.
  // Nunca deduplicar valores ou códigos isolados, nem linhas de continuação.
  const completas = new Set();
  const linhas = paginas.flatMap(pagina => {
    const itens = pagina.normalize('NFC').split('\n').map(s => s.trim()).filter(Boolean);
    const rotulos = new Set(itens.map(linha => campos.get(linha.toLowerCase())));
    if (itens.includes('Código da Receita') && itens.includes('Saldo a Pagar')
        && ['cnpj', 'competencia', 'numeroRecibo', 'dataTransmissao'].every(campo => rotulos.has(campo))) {
      const chave = itens.join('\n');
      if (completas.has(chave)) throw erroDeclaracaoLp();
      completas.add(chave);
    }
    return itens;
  });
  const {identidade, blocos} = conferirEstrutura(linhas, {cnpj,competencia});
  let parsed;
  try {
    parsed = parseDctfwebDeclaracao(linhas.join('\n'));
  } catch (cause) {
    if (cause.code !== 'DCTFWEB_TRIBUTO_NAO_COMPROVADO') throw cause;
    throw Object.assign(erroDeclaracaoLp(), { message: cause.message, cause });
  }
  if (blocos !== parsed.debitos.length || [...campos.values()].some(k => parsed.cabecalho[k] !== (identidade[k] ?? null))) {
    throw erroDeclaracaoLp();
  }
  return parsed;
}
export function composicaoDeclaracaoLp(debitos) {
  return debitos.filter(d=>Number(d.debitoApurado)>0).map(d=>({codigo:digits(d.codigoReceita).slice(0,4),tributo:d.tributo || null,
    total:Math.round(Number(d.debitoApurado)*100)/100,denominacao:d.descricao || d.tributo || null}));
}
// Elegibilidade contábil não reduz a prova nem a composição documental.
export const TRIBUTOS_PROVISAO_LP = Object.freeze(['PIS','COFINS','IRPJ','CSLL']);
export function composicaoProvisaoLp(debitos) {
  const linhas = composicaoDeclaracaoLp(debitos).filter(c => TRIBUTOS_PROVISAO_LP.includes(c.tributo));
  const totais = debitosPorTributo(linhas);
  return Object.entries(totais).map(([tributo, total]) => {
    const codigos = new Set(linhas.filter(c => c.tributo === tributo).map(c => c.codigo));
    return { tributo, total, codigo: codigos.size === 1 ? [...codigos][0] : null };
  });
}

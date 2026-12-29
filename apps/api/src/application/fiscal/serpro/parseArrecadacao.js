// Módulo Fiscal (Frente B) — parser da COMPOSIÇÃO de um DARF/guia de arrecadação:
// extrai principal / multa / juros / total por código de receita.
//
// O dado já existe no PDF (DARF DCTFWeb, DAS Simples) mas hoje é descartado (só o Total é lido).
// Serve para a circular guardar o valor ORIGINAL (principal) separado do ACRÉSCIMO (juros+multa)
// quando a guia é recalculada após o vencimento.
//
// Função PURA (sem I/O). Layout confirmado no spike (DARF DCTFWeb):
//   "Composição do Documento de Arrecadação"
//   "2172COFINS - CONTRIB P/ FIN. SEG. SOCIAL"
//   "530,2624,495,30560,05"           ← principal / multa / juros / total (BR concatenados)
// e a linha "Totais\n645,156,4429,79681,38".

function parseBR(raw) {
  const s = String(raw || "").trim();
  if (!s) return 0;
  const n = Number(s.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// Extrai os valores BR (\d+,\d{2}, com milhar opcional) em ordem de uma string,
// mesmo quando concatenados sem separador ("530,2624,49" → [530.26, 24.49]).
function extrairValoresBR(linha) {
  const m = String(linha || "").match(/\d[\d.]*,\d{2}/g);
  return m ? m.map(parseBR) : [];
}

// 4 valores = principal/multa/juros/total; 3 = principal/(multa+juros?)/total (best-effort);
// 2 = principal/total; 1 = principal=total.
function distribuir(vals) {
  if (vals.length >= 4) return { principal: vals[0], multa: vals[1], juros: vals[2], total: vals[3] };
  if (vals.length === 3) return { principal: vals[0], multa: 0, juros: vals[1], total: vals[2] };
  if (vals.length === 2) return { principal: vals[0], multa: 0, juros: 0, total: vals[1] };
  if (vals.length === 1) return { principal: vals[0], multa: 0, juros: 0, total: vals[0] };
  return null;
}

const camposLp = ['principal', 'multa', 'juros', 'total'];

function recusarComposicaoLp() {
  throw Object.assign(new Error('Não foi possível confirmar os tributos e acréscimos do DARF. Confira o documento.'), {
    code: 'LP_DARF_DOCUMENTO_INVALIDO', status: 409,
  });
}

function valoresLp(linha) {
  // O PDF pode concatenar colunas. Consuma a linha inteira e confira a soma em centavos.
  const tokens = linha?.match(/\d[\d.]*,\d{2}/g);
  if (!tokens || ![2, 4].includes(tokens.length) || tokens.join('') !== linha.replace(/\s/g, '')
      || tokens.some(t => !/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/.test(t))) recusarComposicaoLp();
  const centavos = tokens.map(t => Number(t.replace(/[.,]/g, '')));
  const valores = distribuir(centavos);
  if (!centavos.every(Number.isSafeInteger)
      || valores.principal + valores.multa + valores.juros !== valores.total) recusarComposicaoLp();
  return valores;
}

const emReais = centavos => Object.fromEntries(camposLp.map(k => [k, centavos[k] / 100]));

// A guia do LP alimenta a reconciliação automática. Não aproveitar uma leitura parcial,
// nem procurar os valores de um código na linha de outro ou na linha de totais.
function composicaoGuiaLp(texto) {
  const linhas = texto.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const inicio = linhas.findIndex(l => /^Composição do Documento de Arrecadação$/i.test(l));
  const soma = { principal: 0, multa: 0, juros: 0, total: 0 };
  const itens = [];
  // Uma linha de valor isolada pode ser o total do cabeçalho, mas um código
  // de receita ou outra seção não pode desaparecer na seleção do trecho.
  const vestigio = l => /composi[cç][aã]o|^totais\b|c[oó]digo\s+da\s+receita|^\d{4}(?:[-./]\d{2})?(?:\s*[A-Za-zÀ-ü]|$)|,\d{2}\s*\d+,\d{2}/i.test(l);
  if (linhas.slice(0, inicio < 0 ? linhas.length : inicio).some(vestigio)) recusarComposicaoLp();
  if (inicio < 0) return { itens, totais: soma };
  let totalLido = false;
  for (let i = inicio + 1; i < linhas.length; i++) {
    const linha = linhas[i];
    if (totalLido) {
      if (vestigio(linha) || /,\d{2}/.test(linha)) recusarComposicaoLp();
      continue;
    }
    if (/^Totais(?:\s|$)/i.test(linha)) {
      const totais = valoresLp(linha.slice(6).trim() || linhas[++i]);
      if (camposLp.some(k => totais[k] !== soma[k])) recusarComposicaoLp();
      totalLido = true;
      continue;
    }
    if (!itens.length && /^(?:c[oó]digo|denomina[cç][aã]o|principal|multa|juros|total|\s)+$/i.test(linha)) continue;
    const codigo = /^(\d{4})\s*([A-Za-zÀ-ü].*)$/.exec(linha);
    if (!codigo || /,\d{2}/.test(linha)) recusarComposicaoLp();
    const valores = valoresLp(linhas[++i]);
    for (const k of camposLp) {
      soma[k] += valores[k];
      if (!Number.isSafeInteger(soma[k])) recusarComposicaoLp();
    }
    itens.push({ codigo: codigo[1], denominacao: codigo[2], ...emReais(valores) });
  }
  if (!itens.length) recusarComposicaoLp();
  return { itens, totais: emReais(soma) };
}

/**
 * @param {string} pdfTexto  texto extraído do PDF (pdf-parse)
 * @param {{estritoLp?: boolean}} [opcoes] Conferência integral do DARF na reconciliação LP.
 * @returns {{ itens: Array<{codigo,denominacao,principal,multa,juros,total}>,
 *            totais: {principal,multa,juros,total} }}
 */
export function parseArrecadacaoComposicao(pdfTexto, { estritoLp = false } = {}) {
  const text = String(pdfTexto || "");
  if (estritoLp) return composicaoGuiaLp(text);
  // Foca na seção de composição, se houver (reduz falso positivo com valores do cabeçalho).
  const idx = text.search(/Composição do Documento de Arrecadação/i);
  const secao = idx >= 0 ? text.slice(idx) : text;
  const linhas = secao.split(/\r?\n/);

  const itens = [];
  for (let i = 0; i < linhas.length; i++) {
    const m = linhas[i].match(/^(\d{4})\s*(.*)$/); // código de receita (4 díg) + denominação na mesma linha
    if (!m) continue;
    // procura, nas próximas linhas, a que traz os valores (>= 1 valor BR)
    for (let j = i + 1; j < Math.min(i + 4, linhas.length); j++) {
      const vals = extrairValoresBR(linhas[j]);
      if (vals.length >= 1) {
        const dist = distribuir(vals);
        if (dist) itens.push({ codigo: m[1], denominacao: (m[2] || "").trim() || null, ...dist });
        break;
      }
    }
  }

  // Totais: preferir a linha "Totais ..." se existir; senão somar os itens.
  let totais = null;
  const totLinha = secao.match(/Totais\s*\n?\s*([\d.,\s]+)/i);
  if (totLinha) {
    const vals = extrairValoresBR(totLinha[1]);
    if (vals.length >= 1) totais = distribuir(vals);
  }
  if (!totais) {
    totais = itens.reduce(
      (acc, it) => ({
        principal: Math.round((acc.principal + it.principal) * 100) / 100,
        multa: Math.round((acc.multa + it.multa) * 100) / 100,
        juros: Math.round((acc.juros + it.juros) * 100) / 100,
        total: Math.round((acc.total + it.total) * 100) / 100,
      }),
      { principal: 0, multa: 0, juros: 0, total: 0 }
    );
  }

  return { itens, totais };
}

export { parseBR };

// ⚠ Códigos de receita que PROVAM que o DARF não é previdenciário.
//
// Mesmo mapa já usado em `LucroPresumidoProvisaoService` (e documentado em
// `application/guides/CLAUDE.md`) — não é conhecimento fiscal novo, é o que o projeto já
// trata como autoridade. Fica aqui porque quem pergunta "o que este documento é?" é quem
// acabou de lê-lo.
export const CODIGOS_RECEITA_NAO_PREVIDENCIARIOS = Object.freeze({
  "8109": "PIS",
  "2172": "COFINS",
  "2089": "IRPJ",
  "2372": "CSLL",
});

// Códigos previdenciários presentes nos PDFs já verificados pelo projeto (incluindo
// ALBATROZ). Só classificamos o documento inteiro quando todas as linhas são conhecidas.
const CODIGOS_RECEITA_PREVIDENCIARIOS = new Set(["1082", "1099", "1138", "1646", "2985"]);

export function composicaoSomentePrevidenciaria(itens) {
  return Array.isArray(itens) && itens.length > 0 && itens.every((item) =>
    CODIGOS_RECEITA_PREVIDENCIARIOS.has(String(item?.codigo || "").replace(/\D+/g, "").slice(0, 4))
  );
}

/**
 * O documento prova que NÃO é uma guia previdenciária?
 *
 * Só responde `sim` quando TODAS as linhas da composição são de um dos quatro códigos acima.
 * Nos demais casos devolve `null` — inclusive quando a composição veio vazia (PDF que não
 * parseou) ou traz um código que não conhecemos. **Ausência de prova não é prova**: um código
 * novo no catálogo da Receita não pode fazer o sistema recusar uma guia legítima.
 *
 * Medido em produção (21/08/2026, 70 guias `tipo:"INSS"` reparseadas): os DARFs realmente
 * previdenciários trazem 1082/1099/1138/1646/2985 e nenhum cai nesta regra; os 6 documentos de
 * PIS/COFINS(/IRPJ/CSLL) rotulados como INSS caem todos.
 *
 * @param {Array<{codigo:string}>} itens  `parseArrecadacaoComposicao(...).itens`
 * @returns {string[]|null} nomes dos tributos do documento, ou null se não dá para afirmar
 */
export function tributosSeNaoForPrevidenciario(itens) {
  const lista = (Array.isArray(itens) ? itens : []).filter((i) => i && i.codigo);
  if (lista.length === 0) return null;
  const nomes = [];
  for (const item of lista) {
    const codigo = String(item.codigo).replace(/\D+/g, "").slice(0, 4);
    const nome = CODIGOS_RECEITA_NAO_PREVIDENCIARIOS[codigo];
    if (!nome) return null;
    nomes.push(nome);
  }
  return [...new Set(nomes)];
}

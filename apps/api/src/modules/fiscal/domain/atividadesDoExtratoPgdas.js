/**
 * Normaliza texto para matching robusto (lowercase + sem acentos + espaços únicos).
 * Usado por `classifyAtividade`.
 */
function normalizeForMatch(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // remove diacríticos combinantes
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Classifica a descrição de uma atividade do PGDAS-D em:
 *  - servico (Anexo III/IV/V — não separa por sub-tipo)
 *  - venda (sub: sem_st | com_st — separadas para fins contábeis)
 *  - outro (locação, exportação, etc.)
 */
function classifyAtividade(descricao) {
  const norm = normalizeForMatch(descricao);
  if (/prestacao\s+de\s+servicos?/i.test(norm)) {
    return { categoria: "servico", subcategoria: null };
  }
  const isVenda =
    /revenda\s+de\s+mercadorias?/i.test(norm)
    || /venda\s+de\s+mercadorias\s+industrializadas?/i.test(norm);
  if (isVenda) {
    // Distingue venda COM ST × SEM ST pela descrição:
    //   "...com substituição tributária..."  → com_st
    //   "...sem substituição tributária..."  → sem_st (default conservador)
    //   "...substituído tributário..."        → com_st (variação do PDF da Receita)
    const hasComST = /com\s+substituicao\s+tributaria/i.test(norm)
      || /substituido\s+tributario/i.test(norm);
    const subcategoria = hasComST ? "com_st" : "sem_st";
    return { categoria: "venda", subcategoria };
  }
  return { categoria: "outro", subcategoria: null };
}

/**
 * Itera TODOS os blocos "Valor do Débito por Tributo para a Atividade" do extrato PGDAS-D
 * e soma as receitas por categoria/sub-categoria.
 *
 * Cada bloco segue o formato:
 *   Valor do Débito por Tributo para a Atividade (R$):
 *   <descrição da atividade — pode ter quebras de linha>
 *   Receita Bruta Informada: R$ <valor>
 *   IRPJ CSLL COFINS PIS/Pasep INSS/CPP ICMS IPI ISS Total
 *   <valores>
 *   Parcela 1: R$ <valor>
 *
 * Suporta as 3 variações reais documentadas em PDFs SOLUCLEAN/GARDEN BRASA/PRO-FACILITIES.
 */
export function parseAtividadesPgdas(text) {
  const HEADER_RE = /Valor\s+do\s+D[ée]bito\s+por\s+Tributo\s+para\s+a\s+Atividade\s*\(R\$\)\s*:/gi;
  const matches = [...String(text || "").matchAll(HEADER_RE)];
  const empty = {
    receitaServicos: 0,
    receitaVendas: 0,
    receitaVendasSemST: 0,
    receitaVendasComST: 0,
    receitaOutros: 0,
    atividades: [],
  };
  if (matches.length === 0) return empty;

  const atividades = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : Math.min(text.length, start + 2000);
    const bloco = text.slice(start, end);

    // Descrição = entre o cabeçalho do bloco e "Receita Bruta Informada: R$ <valor>"
    const descMatch = bloco.match(/^([\s\S]*?)Receita\s+Bruta\s+Informada\s*:?\s*R\$\s*([\d.]+,\d{2})/i);
    if (!descMatch) continue;
    const descricao = String(descMatch[1] || "").trim().replace(/\s+/g, " ");
    const receita = Number(descMatch[2].replace(/\./g, "").replace(",", "."));
    if (!Number.isFinite(receita) || !descricao) continue;

    const { categoria, subcategoria } = classifyAtividade(descricao);
    atividades.push({ descricao, receita, categoria, subcategoria });
  }

  let receitaServicos = 0;
  let receitaVendasSemST = 0;
  let receitaVendasComST = 0;
  let receitaOutros = 0;
  for (const a of atividades) {
    if (a.categoria === "servico") {
      receitaServicos += a.receita;
    } else if (a.categoria === "venda") {
      if (a.subcategoria === "com_st") receitaVendasComST += a.receita;
      else receitaVendasSemST += a.receita;
    } else {
      receitaOutros += a.receita;
    }
  }
  const receitaVendas = receitaVendasSemST + receitaVendasComST;
  return { receitaServicos, receitaVendas, receitaVendasSemST, receitaVendasComST, receitaOutros, atividades };
}

// Categoria contábil não identifica segregação fiscal. Não completar descrições
// genéricas com o código mais frequente ou com a atividade de maior receita.
export function atividadesDoExtratoPgdas(text, catalogo = []) {
  return parseAtividadesPgdas(text).atividades.map(({ descricao }) => {
    const candidatos = catalogo.filter(a => normalizeForMatch(a.descricao) === normalizeForMatch(descricao));
    const a = candidatos.length === 1 ? candidatos[0] : null;
    const identificada = a && Number.isInteger(a.idAtividade) && ['INTERNO', 'EXTERNO'].includes(a.mercado);
    return {
      descricao, idAtividade: identificada ? a.idAtividade : null,
      mercado: identificada ? a.mercado : null,
      anexoImplicito: identificada ? a.anexoImplicito : null,
      sujeitoFatorR: identificada ? a.sujeitoFatorR : null,
      executavel: Boolean(identificada) && ![2, 5].includes(a.idAtividade),
      motivo: !identificada ? 'SEGREGACAO_NAO_IDENTIFICADA' : [2, 5].includes(a.idAtividade) ? 'QUALIFICACAO_TRIBUTARIA_NECESSARIA' : null,
      valorInterno: null, valorExterno: null,
    };
  });
}


// Regras locais por vigência; não concedem capacidade de transporte fiscal.
// CGSN 140/2018, art. 26; Perguntão oficial 5.3, 5.4 e 5.11; Manual PGDAS-D p.78.
const indice = pa => typeof pa === 'string' && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(pa)
  ? Number(pa.slice(0, 4)) * 12 + Number(pa.slice(5)) - 1 : null;
const periodo = n => `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`;
const erro = (code, message) => Object.assign(new Error(message), { code, status: 422 });
export function politicaCalculoSimples({ competencia, inicioAtividade = null }) {
  const pa = indice(competencia), abertura = indice(inicioAtividade?.slice(0, 7));
  if (pa === null) throw erro('COMPETENCIA_INVALIDA', 'Competência inválida.');
  if (inicioAtividade != null && (abertura === null || abertura > pa)) throw erro('ABERTURA_INVALIDA', 'Início de atividade incompatível com a competência.');
  const novaJanela = competencia >= '2027-01';
  const idade = abertura === null ? null : pa - abertura;
  const primeiraFaixa = novaJanela && idade !== null && idade < 2;
  const fim = !novaJanela && idade === 0 ? pa : pa - (novaJanela ? 2 : 1);
  const inicio = Math.max(fim - 11, abertura ?? fim - 11);
  const competencias = primeiraFaixa ? [] : Array.from({ length: Math.max(0, fim - inicio + 1) }, (_, i) => periodo(inicio + i));
  return { versao: novaJanela ? 'SIMPLES-2027-P0.v1' : 'SIMPLES-2026-P0.v1', competencia,
    inicioAtividade: inicioAtividade?.slice(0, 7) || null, idadeMeses: idade,
    fase: primeiraFaixa ? 'PRIMEIRA_FAIXA' : idade === 0 ? 'PRIMEIRO_PERIODO' : competencias.length < 12 ? 'INICIO_ATIVIDADE' : 'ESTABELECIDA',
    competencias, mesesDivisor: competencias.length, primeiraFaixa,
    anualizar: competencias.length > 0 && competencias.length < 12,
    fatorRHomologado: !novaJanela, fundamento: 'CGSN 140/2018 art.26; Perguntão 5.3/5.4/5.11' };
}
export function calcularRbt12Proporcional(totalCentavos, politica) {
  if (politica.primeiraFaixa) return 0;
  if (!Number.isSafeInteger(totalCentavos) || totalCentavos < 0 || !politica.mesesDivisor) throw erro('RBT12_NAO_COMPROVADO', 'Receitas da janela não comprovadas.');
  const divisor = BigInt(politica.mesesDivisor), numerador = BigInt(totalCentavos) * BigInt(politica.anualizar ? 12 : politica.mesesDivisor);
  const centavos = Number((numerador * 2n + divisor) / (divisor * 2n));
  if (!Number.isSafeInteger(centavos)) throw erro('BASE_FORA_DO_LIMITE', 'Base proporcional fora do limite monetário.');
  return centavos / 100;
}
export function calcularFatorRContextual({ folha12m, rbt12, competencia = '2026-12', inicioAtividade = null }) {
  const politica = politicaCalculoSimples({ competencia, inicioAtividade });
  if (!politica.fatorRHomologado) throw erro('FATOR_R_2027_PENDENTE', 'Fator R de 2027 depende de homologação normativa específica.');
  const valido = n => n !== null && n !== undefined && n !== '' && Number.isFinite(Number(n)) && Number(n) >= 0;
  if (!valido(folha12m)) throw erro('INVALID_FOLHA', 'Folha da janela desconhecida ou inválida.');
  if (!valido(rbt12)) throw erro('INVALID_RBT12', 'Receita da janela desconhecida ou inválida.');
  const f = Math.round(Number(folha12m) * 100), r = Math.round(Number(rbt12) * 100);
  if (!Number.isSafeInteger(f) || !Number.isSafeInteger(r)) throw erro('BASE_FORA_DO_LIMITE', 'Base fora do limite monetário.');
  if (politica.idadeMeses === 0 && f === 0 && r === 0) throw erro('FATOR_R_PRIMEIRO_PA_SEM_BASE', 'Receita e folha zeradas no primeiro período exigem conferência normativa.');
  // A razão usa as duas somas da MESMA janela. Anualizar ambas não altera a razão.
  const fatorR = r === 0 ? (f > 0 ? 0.28 : 0.01) : f === 0 ? 0.01 : Number(BigInt(f) * 100n / BigInt(r)) / 100;
  return { fatorR, anexoDecidido: fatorR >= 0.28 ? 'III' : 'V', threshold: 0.28,
    folha12m: Number(folha12m), rbt12: Number(rbt12), politicaVersao: politica.versao };
}

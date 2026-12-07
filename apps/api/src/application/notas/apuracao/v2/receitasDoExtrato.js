import { competenciaDoDocumentoPgdas } from '../../../../modules/fiscal/publicPgdas.js';
// Lê somente as tabelas de receitas do extrato já salvo, sem nova consulta à RFB.
export function receitasDoExtrato(rawText, { somenteAtual = false } = {}) {
  const text = String(rawText || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const money = '(\\d[\\d.]*,\\d{2})';
  const numero = value => Number(value.replace(/\./g, '').replace(',', '.'));
  const meses = new Map();
  for (const [inicio, fim, campo] of [
    [/2\.2\.1\)\s*Mercado Interno/i, /2\.2\.2\)/i, 'valorInterno'],
    [/2\.2\.2\)\s*Mercado Externo/i, /2\.3\)/i, 'valorExterno'],
  ]) {
    const bloco = text.split(inicio)[1]?.split(fim)[0] || '';
    for (const match of bloco.matchAll(new RegExp('(0[1-9]|1[0-2])/(\\d{4})\\s*' + money, 'g'))) {
      const pa = `${match[2]}-${match[1]}`;
      const mes = meses.get(pa) || { pa };
      mes[campo] = numero(match[3]);
      meses.set(pa, mes);
    }
  }
  // Só usar meses com ambos os mercados lidos: ausência não prova receita zero.
  const receitas = somenteAtual ? [] : [...meses.values()].filter(m => m.valorInterno != null && m.valorExterno != null);
  const pa = competenciaDoDocumentoPgdas(text);
  const atuais = [...text.matchAll(new RegExp('Receita\\s+Bruta\\s+do\\s+PA\\s*\\(RPA\\)\\s*[-–—]\\s*Competencia\\s*:?\\s*' + money + '\\s*' + money + '\\s*' + money, 'gi'))];
  const atual = atuais[0];
  if (somenteAtual && atuais.some(m => m.slice(1).join('|') !== atual.slice(1).join('|'))) return [];
  // O terceiro valor verifica a segregação, não substitui um mercado ausente.
  if (pa && atual && Math.round(numero(atual[1]) * 100) + Math.round(numero(atual[2]) * 100) === Math.round(numero(atual[3]) * 100)) {
    receitas.push({ pa, valorInterno: numero(atual[1]), valorExterno: numero(atual[2]) });
  }
  return receitas;
}

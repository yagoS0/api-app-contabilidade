// Evidência documental apenas. Ausência, "Nenhuma" e Fator R não aplicável não são zero.
export function folhaDoExtratoPgdas(raw) {
  const text = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const blocos = text.split(/2\.3\)\s*Folha\s+de\s+Salarios\s+Anteriores\s*\(R\$\)/i);
  if (blocos.length !== 2) return { serie: [], erro: 'FOLHA_NAO_IDENTIFICADA' };
  const bloco = blocos[1].split(/2\.3\.1\)|2\.4\)/)[0];
  if (/\bNenhuma\b/i.test(bloco)) return { serie: [], erro: 'FOLHA_NAO_INFORMADA' };
  const serie = [];
  for (const m of bloco.matchAll(/(0[1-9]|1[0-2])\/(\d{4})\s*(\d[\d.]*,\d{2})/g)) {
    const valorCentavos = Number(m[3].replace(/[.,]/g, ''));
    if (!Number.isSafeInteger(valorCentavos)) return { serie: [], erro: 'FOLHA_INVALIDA' };
    serie.push({ mes: `${m[2]}-${m[1]}`, valorCentavos });
  }
  if (new Set(serie.map(m => m.mes)).size !== serie.length) return { serie: [], erro: 'FOLHA_AMBIGUA' };
  return { serie, erro: serie.length ? null : 'FOLHA_NAO_IDENTIFICADA' };
}

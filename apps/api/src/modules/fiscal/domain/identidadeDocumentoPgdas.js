const normalizar = texto => String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const digits = v => String(v ?? '').replace(/\D/g, '');

// Um intervalo só identifica PA quando cobre exatamente o mês civil inteiro.
export function competenciaDoDocumentoPgdas(raw) {
  const text = normalizar(raw);
  const rotulo = /Periodo\s+de\s+Apuracao\s*(?:\(PA\)\s*)?:?\s*/gi;
  const periodos = [];
  for (const m of text.matchAll(rotulo)) {
    const trecho = text.slice(m.index + m[0].length);
    const intervalo = trecho.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+a\s+(\d{2})\/(\d{2})\/(\d{4})(?!\d|\s+a\s+\d)/i);
    if (intervalo) {
      const [, d, mes, ano, fim, mesFim, anoFim] = intervalo;
      if (d !== '01' || mes !== mesFim || ano !== anoFim || !/^(0[1-9]|1[0-2])$/.test(mes)
        || Number(fim) !== new Date(Date.UTC(Number(ano), Number(mes), 0)).getUTCDate()) return null;
      periodos.push(`${ano}-${mes}`);
    } else {
      const mensal = trecho.match(/^(0[1-9]|1[0-2])\/(\d{4})(?![\d/]|\s+a\s+\d)/i);
      if (!mensal) return null;
      periodos.push(`${mensal[2]}-${mensal[1]}`);
    }
  }
  return periodos.length && new Set(periodos).size === 1 ? periodos[0] : null;
}

export function numeroDeclaracaoDocumentoPgdas(raw) {
  const numeros = [...new Set([...normalizar(raw).matchAll(/(?:Numero|N[º°o.]\s*)\s*(?:da\s+)?Declaracao\s*:?\s*([\d.-]+)/gi)].map(m => digits(m[1])))];
  return numeros.length === 1 ? numeros[0] : null;
}

export function identidadeDocumentoPgdasConfere(raw, fonte) {
  const text = normalizar(raw);
  const unicos = re => [...new Set([...text.matchAll(re)].map(m => digits(m[1])))];
  const cnpjs = unicos(/CNPJ(?:\s+(?:da\s+)?Matriz)?\s*:?\s*([\d./-]{14,18})(?!\d)/gi);
  const numeroRecebido = numeroDeclaracaoDocumentoPgdas(raw);
  const numero = digits(fonte?.numeroDeclaracao);
  return /^\d{14}$/.test(digits(fonte?.cnpj)) && numero.length > 0
    && cnpjs.length === 1 && cnpjs[0] === digits(fonte.cnpj)
    && numeroRecebido === numero
    && competenciaDoDocumentoPgdas(text) === fonte.competencia;
}

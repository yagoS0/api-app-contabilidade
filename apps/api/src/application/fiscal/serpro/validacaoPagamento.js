import { lerDataDoPagamentoInformada } from '../../guides/lib/dataDoPagamento.js';
import { hojeSaoPaulo } from '../../guides/calendarioAvisosGuia.js';

function escalar(valor) {
  if (typeof valor === 'string') return valor.trim();
  return Number.isSafeInteger(valor) && valor >= 0 ? String(valor) : '';
}

export function dataCivilPagamento(valor, agora = new Date()) {
  const iso = escalar(valor).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  const hoje = new Date(hojeSaoPaulo(agora) + 'T00:00:00Z');
  return lerDataDoPagamentoInformada(iso, { hoje }).data;
}

// Sem arredondamento ou coerção de valores compostos vindos do provedor.
export function centavosPagamento(valor) {
  if (typeof valor !== 'string' && typeof valor !== 'number') return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(valor).trim());
  if (!m) return null;
  const centavos = Number(m[1] + (m[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(centavos) ? centavos : null;
}

function digitos(valor) {
  const s = escalar(valor);
  if (/^\d+$/.test(s)) return s;
  if (/^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/.test(s) || /^\d{4}-\d{2}$/.test(s))
    return s.replace(/\D/g, '');
  return '';
}

// Cada alias presente precisa ser por si só válido e coincidir com a referência.
export function identidadePagamento(obj, chaves, esperado, obrigatorio = false) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const presentes = chaves.filter(chave => Object.hasOwn(obj, chave));
  if (!presentes.length) return !obrigatorio;
  const referencia = digitos(esperado);
  return Boolean(referencia) && presentes.every(chave => digitos(obj[chave]) === referencia);
}

// JSON.parse mantém só a última chave repetida. Confrontar o número de membros
// declarados e lidos em toda a árvore, inclusive nomes equivalentes por escape.
export function jsonPagamento(raw) {
  if (typeof raw !== 'string') return raw;
  let membros = 0, texto = false;
  for (let i = 0; i < raw.length; i++) {
    if (texto && raw[i] === '\\') i++;
    else if (raw[i] === '"') texto = !texto;
    else if (!texto && raw[i] === ':') membros++;
  }
  try {
    const valor = JSON.parse(raw, (_, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) membros -= Object.keys(v).length;
      return v;
    });
    return membros === 0 ? valor : null;
  } catch {
    return null;
  }
}

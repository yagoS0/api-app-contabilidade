import { erroGrupo } from './grupoEstabelecimentosPgdas.js';
import { validarTratamentosPgdas } from './tratamentosTributariosPgdas.js';

export const POLITICA_ENTRADA_LOCAL_SN = 'SN_ENTRADA_LOCAL_V1';
const negar = () => { throw erroGrupo('SN_FORMULARIO_LOCAL_INVALIDO', 'Confira os valores e a identidade do estabelecimento.'); };
function centavos(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || !Number.isSafeInteger(Math.round(v * 100))
    || Math.abs(v * 100 - Math.round(v * 100)) > 0.000001) negar();
  return Math.round(v * 100);
}
// Lista positiva: nenhum resultado tributário enviado pelo cliente é persistido.
export function normalizarRevisaoLocalSn(f, cnpj, competencia) {
  if (!f || !/^\d{14}$/.test(cnpj) || !Array.isArray(f.atividades)
    || !['CAIXA', 'COMPETENCIA'].includes(f.regimeApuracao) || typeof f.semMovimento !== 'boolean') negar();
  const identidade = obj => {
    if (obj && typeof obj === 'object') for (const [k,v] of Object.entries(obj)) {
      if (/cnpj/i.test(k) && String(v).replace(/\D/g, '') !== cnpj) negar();
      if (v && typeof v === 'object') identidade(v);
    }
  };
  identidade(f);
  const atividades = f.atividades.map(a => {
    if (!a || !Number.isSafeInteger(Number(a.idAtividade)) || Number(a.idAtividade) <= 0) negar();
    const tratamentos = validarTratamentosPgdas({ ...a, idAtividade: Number(a.idAtividade) }, { competencia });
    return { idAtividade: Number(a.idAtividade), cnpjEstabelecimento: cnpj, ...tratamentos,
      ...(a.referenciasTributarias ? { referenciasTributarias: a.referenciasTributarias.map(r => ({ ...r })) } : {}),
      valorInterno: centavos(a.valorInterno === undefined ? 0 : a.valorInterno), valorExterno: centavos(a.valorExterno === undefined ? 0 : a.valorExterno) };
  });
  const valorInterno = centavos(f.valorInterno), valorExterno = centavos(f.valorExterno);
  for (const campo of ['valorInterno','valorExterno']) {
    const soma = atividades.reduce((s,a) => s + a[campo], 0);
    if (!Number.isSafeInteger(soma) || soma !== (campo === 'valorInterno' ? valorInterno : valorExterno)) negar();
  }
  if (f.semMovimento !== (valorInterno === 0 && valorExterno === 0)) negar();
  return { atividades, valorInterno, valorExterno, semMovimento: f.semMovimento, regimeApuracao: f.regimeApuracao };
}

export function formularioLocalEmReais(f) {
  if (!f) return null;
  return { ...f, valorInterno: f.valorInterno / 100, valorExterno: f.valorExterno / 100,
    atividades: f.atividades.map(a => ({ ...a, valorInterno: a.valorInterno / 100, valorExterno: a.valorExterno / 100 })) };
}

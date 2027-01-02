import { atividadeParaFormulario } from './tratamentosTributariosFormulario';

export function validarRevisaoLocal(out, id, competencia) {
  if (out?.ok !== true || !Object.hasOwn(out, 'local')) throw Error(out?.message || 'Revisão local indisponível.');
  const local = out.local;
  if (local === null) return null;
  if (local.bloqueio || local.bloqueioCadastro) throw Error(local.motivo || 'Corrija o vínculo no cadastro.');
  if (local.portalClientId !== id || local.competencia !== competencia || !['MATRIZ', 'FILIAL'].includes(local.papel) || !local.cnpj) throw Error('Identidade da revisão local incompatível.');
  return local;
}

export function formularioLocalSn(local, atividades, receitas, regimeApuracao, semMovimento) {
  const valor = v => v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0;
  if (!valor(receitas.interno) || !valor(receitas.externo)) throw Error('Informe os dois mercados; ausência não é zero.');
  if (Number(receitas.interno) + Number(receitas.externo) === 0 && !semMovimento) throw Error('Confirme Sem movimento explicitamente.');
  return { atividades: atividades.map(a => ({ ...atividadeParaFormulario(a), cnpjEstabelecimento: local.cnpj })), valorInterno: Number(receitas.interno), valorExterno: Number(receitas.externo), regimeApuracao, semMovimento };
}

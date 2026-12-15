import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva, transacaoSn, consultarGrupoEstabelecimentos } from './grupoEstabelecimentosPgdas.js';
import { isDeepStrictEqual } from 'node:util';
import { normalizarRevisaoLocalSn } from '../modules/fiscal/domain/revisaoLocalSn.js';
import { tokenRevisaoLocalSn, consultarRevisaoLocalSn as consultar, confirmarRevisaoLocalSn as confirmar } from '../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js';
import { erroGrupo } from '../modules/fiscal/domain/grupoEstabelecimentosPgdas.js';
import { prepararConsolidacaoLocalSn } from '../modules/fiscal/infrastructure/prisma/consolidacaoLocalSn.js';

function conferirConfirmacaoLocal(e, local, prova) {
  if (!local.formulario || !Number.isSafeInteger(local.revisao) || local.revisao < 1
    || !local.tokenRevisao || prova.revisaoLocalEsperada == null || !prova.tokenRevisaoLocalEsperado) {
    throw erroGrupo('SN_REVISAO_LOCAL_PENDENTE', 'Confirme a revisão da matriz antes de calcular.');
  }
  const conflito = () => erroGrupo('SN_REVISAO_CONFLITO', 'Confira os dados da matriz e confirme a revisão vigente antes de calcular.');
  if (prova.revisaoLocalEsperada !== local.revisao || prova.tokenRevisaoLocalEsperado !== local.tokenRevisao) throw conflito();
  const salvo = normalizarRevisaoLocalSn(local.formulario, local.cnpj, e.competencia);
  let informado;
  try {
    informado = normalizarRevisaoLocalSn({ ...prova, atividades: e.atividades, regimeApuracao: e.regimeApuracao }, local.cnpj, e.competencia);
  } catch (err) {
    if (['SN_FORMULARIO_LOCAL_INVALIDO', 'PGDAS_TRATAMENTO_INVALIDO'].includes(err.code)) throw conflito();
    throw err;
  }
  if (!isDeepStrictEqual(informado, salvo)) throw conflito();
}

export async function prepararCalculoLocalSn(e, db = prisma, opcoes = {}) {
  if (!persistenciaSnAtiva()) return e;
  validar(e);
  const local = await consultar(db, e);
  if (local.papel !== 'MATRIZ') throw erroGrupo('SN_MATRIZ_OBRIGATORIA', 'Calcule a declaração na matriz.');
  if (!local.grupo) {
    if (opcoes.grupoEsperado || opcoes.confirmacaoLocal?.tokenRevisaoLocalEsperado != null
      || opcoes.confirmacaoLocal?.revisaoLocalEsperada != null) throw erroGrupo('SN_CONSOLIDACAO_DESATUALIZADA', 'Confira as revisões locais e a composição vigente.');
    return e;
  }
  // Somente o handler individual fornece a prova. O formulário ainda é o da matriz.
  const { confirmacaoLocal, ...preparo } = opcoes;
  if (confirmacaoLocal) conferirConfirmacaoLocal(e, local, confirmacaoLocal);
  const consolidado = await prepararConsolidacaoLocalSn(db, e, preparo);
  if (!consolidado) throw erroGrupo('SN_REVISAO_LOCAL_PENDENTE', 'Há apurações locais pendentes.');
  if (confirmacaoLocal) {
    // A prévia tem outra leitura. A gravação posterior já compara o grupoEsperado completo.
    const matriz = consolidado.grupoEstabelecimentos?.revisoesLocais?.find(r => r.portalClientId === e.portalClientId);
    if (matriz?.revisao !== local.revisao || tokenRevisaoLocalSn(matriz.id) !== local.tokenRevisao) {
      throw erroGrupo('SN_CONSOLIDACAO_DESATUALIZADA', 'Confira as revisões locais e a composição vigente.');
    }
  }
  return { ...e, ...consolidado };
}

function validar(e) {
  if (!e.autorId) throw erroGrupo('SN_ACESSO_NEGADO', 'Acesso não autorizado.', 403);
  if (!e.portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(e.competencia) || e.competencia.startsWith('0000')) throw erroGrupo('SN_CONTEXTO_INVALIDO', 'Confira a competência.', 400);
}
export async function consultarRevisaoLocalSn(e, db = prisma) {
  validar(e);
  if (!persistenciaSnAtiva()) {
    const grupo = await consultarGrupoEstabelecimentos(e, db);
    return grupo.exigeConfirmacao || grupo.composicao ? { grupo: true, portalClientId: e.portalClientId, competencia: e.competencia,
      bloqueio: 'Confira o vínculo e a vigência no cadastro fiscal antes de registrar a revisão local.' } : null;
  }
  const local = await consultar(db, e);
  return local.grupo === false && local.papel === 'MATRIZ' ? null : local;
}
export async function confirmarRevisaoLocalSn(e, db = prisma) {
  validar(e);
  if (!persistenciaSnAtiva()) throw erroGrupo('SN_REVISAO_LOCAL_INDISPONIVEL', 'Confira o cadastro fiscal.', 409);
  return transacaoSn(db, async tx => {
    const local = await consultar(tx, e);
    if (local.grupo !== true) throw erroGrupo('SN_REVISAO_LOCAL_INDISPONIVEL', 'Revisão local restrita a grupos vinculados.', 409);
    return confirmar(tx, { portalClientId: e.portalClientId, competencia: e.competencia, autorId: e.autorId,
      formulario: e.formulario, revisaoEsperada: e.revisaoEsperada });
  });
}

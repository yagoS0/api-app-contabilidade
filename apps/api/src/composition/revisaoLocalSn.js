import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva, transacaoSn, consultarGrupoEstabelecimentos } from './grupoEstabelecimentosPgdas.js';
import { consultarRevisaoLocalSn as consultar, confirmarRevisaoLocalSn as confirmar } from '../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js';
import { erroGrupo } from '../modules/fiscal/domain/grupoEstabelecimentosPgdas.js';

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

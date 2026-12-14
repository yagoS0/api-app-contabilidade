import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { prepararApuracaoSn, persistirApuracaoSn, conferirReplayApuracaoSn } from '../modules/fiscal/infrastructure/prisma/apuracaoSn.js';
import { recusarSn } from '../modules/fiscal/domain/insumosSn.js';

export function exigirViaCalculoSn(entrada) {
  // O commit FS12 mora em aplicacaoRespostaFs12, fora deste incremento.
  // Bloquear antes da rede; nunca completar a escrita com uma segunda transação.
  if (persistenciaSnAtiva() && entrada.competencia >= '2026-11') recusarSn('SN_COMMIT_FS12_PENDENTE');
}
export async function prepararCalculoSn(entrada, db = prisma) {
  if (!persistenciaSnAtiva()) return null;
  exigirViaCalculoSn(entrada);
  return prepararApuracaoSn(db, entrada);
}
export async function conferirReplaySn(entrada, snapshot) {
  if (!persistenciaSnAtiva()) return;
  const calculo = snapshot.simulacaoSerpro?._portalCalculo;
  return conferirReplayApuracaoSn(prisma, { ...entrada, ...calculo?.formulario,
    semMovimento: snapshot.simulacaoSerpro?._snSemMovimento === true, folhas: calculo?.folhasSalario || [] }, snapshot);
}
export async function gravarCalculoSn(tx, entrada, prova, snapshot, estado = 'RASCUNHO') {
  if (!persistenciaSnAtiva()) return;
  return persistirApuracaoSn(tx, entrada, prova, snapshot, estado);
}
export async function fecharCalculoSn(tx, entrada, snapshot) {
  if (!persistenciaSnAtiva()) return;
  const calculo = snapshot.simulacaoSerpro?._portalCalculo;
  const rbt = snapshot.simulacaoSerpro?._rbt12Base || calculo?.rbt12Base;
  if (!calculo || !rbt) recusarSn('SN_PROVA_CALCULO_AUSENTE');
  const dados = { ...entrada, ...calculo.formulario, rbt, semMovimento: snapshot.simulacaoSerpro?._snSemMovimento === true,
    folhas: calculo.folhasSalario || [], calculoId: calculo.calculoId };
  const prova = await prepararApuracaoSn(tx, dados);
  return persistirApuracaoSn(tx, dados, prova, snapshot, 'FECHADA');
}

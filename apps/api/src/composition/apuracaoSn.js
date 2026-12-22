import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { prepararApuracaoSn, persistirApuracaoSn, conferirReplayApuracaoSn, cifrarPreparacaoSn } from '../modules/fiscal/infrastructure/prisma/apuracaoSn.js';
import { recusarSn } from '../modules/fiscal/domain/insumosSn.js';

export function exigirViaCalculoSn(entrada) {
  // Valida a configuração; as guardas fiscais/FS12 continuam nos seus donos.
  persistenciaSnAtiva();
}
export async function congelarCalculoSn(entrada, prova, snapshotAnterior) {
  if (!persistenciaSnAtiva()) return null;
  if (!prova || !entrada.calculoId) recusarSn('SN_PREPARO_AUSENTE');
  return cifrarPreparacaoSn(entrada, prova, snapshotAnterior);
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
    semMovimento: snapshot.simulacaoSerpro?._snSemMovimento === true, folhas: calculo?.folhasSalario || [], fs12: calculo?.fs12 }, snapshot);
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
    folhas: calculo.folhasSalario || [], fs12: calculo.fs12, calculoId: calculo.calculoId };
  const prova = await prepararApuracaoSn(tx, dados);
  return persistirApuracaoSn(tx, dados, prova, snapshot, 'FECHADA');
}

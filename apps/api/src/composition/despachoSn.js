import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { identidadeComandoFs12Atual } from '../modules/fiscal/publicComandosFs12.js';
import { reservarDespachoSn, mudarDespachoSn, confirmarDespachoSn, rejeitarDespachoSn, hashDespachoSn } from '../modules/fiscal/infrastructure/prisma/despachoSn.js';
import { recusarSn } from '../modules/fiscal/domain/insumosSn.js';

export const modoPersistenciaSn = () => persistenciaSnAtiva() ? 'estruturada' : 'legado';

// Read the persisted, hash-bound preparation, not a mode supplied by a caller.
export async function conferirModoComandoSn() {
  const identidade = identidadeComandoFs12Atual();
  const modo = modoPersistenciaSn();
  if (!identidade) return modo;
  const c = await prisma.fs12Comando.findUnique({ where: { id: identidade.comandoId } });
  const prep = c?.esperado?.preparacao;
  if (!prep || hashDespachoSn(prep) !== c.esperado.preparoHash
    || c.portalClientId !== identidade.portalClientId || c.autorId !== identidade.autorId
    || c.competencia !== identidade.competencia
    || (prep.snModo ?? (prep.snPreparacaoCifrada ? 'estruturada' : null)) !== modo)
    recusarSn('SN_MODO_INCOMPATIVEL');
  return modo;
}

// Both legacy and FS12 dispatches pass here only after their normal fiscal guards.
// A committed reservation is never reused to send, even after an interrupted call.
export async function despacharSn(entrada, parametros, transportar, iniciar = () => {}) {
  const modo = await conferirModoComandoSn();
  if (modo === 'legado') { iniciar(); return transportar(parametros); }
  const comandoId = identidadeComandoFs12Atual()?.comandoId || null;
  const comando = { ...entrada, contribuinteCnpj: parametros.contribuinteCnpj, comandoId, chave: comandoId || `calculo:${entrada.calculoId}:${entrada.retificar ? 'RETIFICAR' : 'TRANSMITIR'}` };
  const reserva = await reservarDespachoSn(prisma, comando, parametros);
  try {
    await mudarDespachoSn(prisma, reserva, 'ENVIADO');
    if (await conferirModoComandoSn() !== modo) recusarSn('SN_MODO_INCOMPATIVEL');
    iniciar();
    const resultado = await transportar(parametros);
    if (!comandoId) await confirmarDespachoSn(prisma, reserva, resultado?.desfecho, hashDespachoSn(resultado));
    // FS12 confirms from authenticated custody before promoting its local snapshot.
    return resultado;
  } catch (error) {
    if (!comandoId && error.desfecho?.estado === 'ERRO_VALIDACAO' && error.desfecho.recusaComprovada === true) {
      await rejeitarDespachoSn(prisma, reserva, error.desfecho, { envioId: reserva.envioId, hash: reserva.hash });
      error.snRejeicao = { envioId: reserva.envioId, hash: reserva.hash };
      throw error;
    }
    try { await mudarDespachoSn(prisma, reserva, 'INCERTO'); }
    catch { /* The committed RESERVADO/ENVIADO also blocks further dispatch. */ }
    throw error;
  }
}

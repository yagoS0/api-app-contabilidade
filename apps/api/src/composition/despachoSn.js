import { prisma } from '../infrastructure/db/prisma.js';
import { persistenciaSnAtiva } from '../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { identidadeComandoFs12Atual } from '../modules/fiscal/publicComandosFs12.js';
import { reservarDespachoSn, mudarDespachoSn, confirmarDespachoSn, hashDespachoSn } from '../modules/fiscal/infrastructure/prisma/despachoSn.js';

// Both legacy and FS12 dispatches pass here only after their normal fiscal guards.
// A committed reservation is never reused to send, even after an interrupted call.
export async function despacharSn(entrada, parametros, transportar, iniciar = () => {}) {
  if (!persistenciaSnAtiva()) { iniciar(); return transportar(parametros); }
  const comandoId = identidadeComandoFs12Atual()?.comandoId || null;
  const comando = { ...entrada, comandoId, chave: comandoId || `calculo:${entrada.calculoId}:${entrada.retificar ? 'RETIFICAR' : 'TRANSMITIR'}` };
  const reserva = await reservarDespachoSn(prisma, comando, parametros);
  try {
    await mudarDespachoSn(prisma, reserva, 'ENVIADO');
    iniciar();
    const resultado = await transportar(parametros);
    if (!comandoId) await confirmarDespachoSn(prisma, comando, resultado?.desfecho, hashDespachoSn(resultado));
    // FS12 confirms from authenticated custody before promoting its local snapshot.
    return resultado;
  } catch (error) {
    try { await mudarDespachoSn(prisma, reserva, 'INCERTO'); }
    catch { /* The committed RESERVADO/ENVIADO also blocks further dispatch. */ }
    throw error;
  }
}

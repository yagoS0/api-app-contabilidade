import { autorizarChamada, autorizarDespacho, concluirChamada } from '../application/fiscal/serpro/SerproCallGuard.js';
import { guardarResposta } from '../application/fiscal/serpro/SerproRespostaCache.js';
import { contextoSerproAtual } from '../application/fiscal/serpro/serproCallContext.js';

// Provider-boundary fixture only: real human reservation/dispatch/cache, synthetic response.
// Existing legacy cache is never promoted into provenance by this helper.
export function criarProvedorDasComOrigem({ db, responder }) {
  let origins = new Map();
  return {
    reset() { origins = new Map(); },
    async post(path, payload, options) {
      if (!contextoSerproAtual().userId) throw Error('Human fiscal fixture requires its existing actor');
      const raw = await responder(path, payload);
      const key = JSON.stringify([path, payload, raw]);
      if (!origins.has(key)) origins.set(key, (async () => {
        const reservation = await autorizarChamada({ payload, rota: path }, db);
        await autorizarDespacho(reservation, db);
        await guardarResposta(payload, path, { status: 200, data: raw }, db, { reservaId: reservation.id });
        return { reservation, active: 0, completed: false };
      })());
      const origin = await origins.get(key); origin.active++;
      try {
        const result = await options.validarDocumento(raw, { reservaId: origin.reservation.id, payload, rota: path });
        if (!origin.completed) {
          await concluirChamada(origin.reservation, { httpStatus: 200 }, db);
          origin.completed = true;
        }
        return result;
      } catch (error) {
        if (!origin.completed && origin.active === 1)
          await concluirChamada(origin.reservation, { erroCodigo: error.code || 'SYNTHETIC_DOCUMENT_FAILURE' }, db);
        throw error;
      } finally { origin.active--; }
    },
  };
}

import { consultarSugestaoAtividadesPgdas } from '../modules/fiscal/publicPgdas.js';
import { lerFontesSugestaoAtividadesPgdas } from '../modules/fiscal/infrastructure/prisma/leituraFontesSugestaoAtividadesPgdas.js';
import { lerDocumentoPgdas } from './documentosPgdas.js';

export function sugestaoAtividadesPgdas(entrada, db) {
  return consultarSugestaoAtividadesPgdas(entrada, {
    lerFontes: e => db.$transaction
      ? db.$transaction(tx => lerFontesSugestaoAtividadesPgdas(tx, e), { isolationLevel: 'RepeatableRead' })
      : lerFontesSugestaoAtividadesPgdas(db, e),
    lerDocumento: lerDocumentoPgdas,
  });
}

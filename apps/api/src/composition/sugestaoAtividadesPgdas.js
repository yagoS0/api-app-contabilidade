import { consultarSugestaoAtividadesPgdas } from '../modules/fiscal/publicPgdas.js';
import { lerFontesSugestaoAtividadesPgdas } from '../modules/fiscal/infrastructure/prisma/leituraFontesSugestaoAtividadesPgdas.js';
import { lerDocumentoPgdas } from './documentosPgdas.js';
import { autorizarHistoricoSn, lerDocumentoCustodiadoSn } from './custodiaSn.js';
import { contextoSerproAtual } from '../application/fiscal/serpro/serproCallContext.js';

export function sugestaoAtividadesPgdas(entrada, db) {
  const autorId = entrada.autorId || contextoSerproAtual().userId;
  const acesso = fonte => ({ portalClientId: entrada.portalClientId, competencia: fonte.competencia,
    numeroDeclaracao: fonte.numeroDeclaracao, autorId });
  let provaInicial;
  return consultarSugestaoAtividadesPgdas(entrada, {
    lerFontes: async e => {
      const leitura = await (db.$transaction
        ? db.$transaction(tx => lerFontesSugestaoAtividadesPgdas(tx, e), { isolationLevel: 'RepeatableRead' })
        : lerFontesSugestaoAtividadesPgdas(db, e));
      if (leitura?.fonte) {
        // Also protects the transmitted-form path, which never opens a PDF.
        const prova = JSON.stringify(await autorizarHistoricoSn(acesso(leitura.fonte), db));
        if (provaInicial !== undefined && prova !== provaInicial) throw new Error('SN_CUSTODIA_INCOMPATIVEL');
        provaInicial = prova;
      }
      return leitura;
    },
    lerDocumento: fonte => lerDocumentoCustodiadoSn(acesso(fonte), fonte, 'declaracao', lerDocumentoPgdas, db),
  });
}

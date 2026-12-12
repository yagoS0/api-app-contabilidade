import { createHash } from 'node:crypto';
import { criarConferenciaRegimeCompetencia } from '../modules/company/public.js';
import { lerConferenciaRegimeCompetencia } from '../modules/company/infrastructure/prisma/conferenciaRegimeCompetencia.js';
import { regimeComprovado } from '../application/operacoes/OperationsEligibility.js';
import { identidadeDocumentoPgdasConfere } from '../modules/fiscal/publicPgdas.js';
import { lerDocumentoPgdas } from './documentosPgdas.js';

export function comporConferenciaRegimeCompetencia(db, { lerDocumento = lerDocumentoPgdas } = {}) {
  return criarConferenciaRegimeCompetencia({
    ler: entrada => db.$transaction(tx => lerConferenciaRegimeCompetencia(tx, entrada), { isolationLevel: 'RepeatableRead', timeout: 20000 }),
    classificar: regimeComprovado,
    revisao: fatos => createHash('sha256').update(JSON.stringify(fatos)).digest('hex'),
    conferirDocumento: async (documento, portal, competencia) => {
      const fonte = { ...documento, cnpj: portal.cnpj, contextoIncompativel: documento.portalClientId !== portal.id };
      const texto = documento.metadata?.parsedPgdas?.rawText;
      const textoValido = typeof texto === 'string' && texto.length <= 2 * 1024 * 1024 && identidadeDocumentoPgdasConfere(texto, fonte);
      // A leitura já limita os PAs e versões. Recuperar cópias internas dos registros
      // atuais também nos PAs anteriores não estende sua cobertura ao PA solicitado.
      // Versões substituídas permanecem consultáveis, sem extração automática.
      const leitura = !textoValido && documento.atual ? await lerDocumento(fonte) : null;
      const verificado = !fonte.contextoIncompativel && (textoValido || leitura && !leitura.erro);
      return { id: documento.id, competencia: documento.competencia, numeroDeclaracao: documento.numeroDeclaracao,
        revisao: createHash('sha256').update(JSON.stringify(fonte)).digest('hex'),
        atual: documento.atual, origem: documento.origem, verificacao: verificado ? 'VERIFICADO' : leitura ? 'INDISPONIVEL' : 'NAO_VERIFICADO',
        meio: textoValido ? 'TEXTO_SALVO' : leitura?.meio || null, motivo: leitura?.erro || null,
        cobertura: verificado ? documento.competencia : null,
        observacao: 'PGDAS comprova somente o período identificado; não estabelece continuidade do regime.' };
    },
  });
}

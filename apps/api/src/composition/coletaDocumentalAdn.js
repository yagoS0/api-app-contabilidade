import { prisma } from '../infrastructure/db/prisma.js';
import { criarPersistenciaColetaAdn, salvarAgendaColetaAdn, lerOrigemCursorAdn, adotarOrigemCursorAdn } from '../infrastructure/notas/coletaDocumentalAdn.js';
import { criarColetaDocumentalAdn } from '../application/notas/adn/ColetaDocumentalAdnService.js';
import { syncAdnNotasForCompany } from '../application/notas/adn/AdnNotasService.js';
import { comAutomacaoEmpresa, conferirContextoCicloFiscal } from '../application/fiscal/automacaoCicloFiscalContext.js';

export const executarColetaDocumentalAdn = criarColetaDocumentalAdn({
  ...criarPersistenciaColetaAdn(prisma),
  coletar: syncAdnNotasForCompany,
  comEmpresa: (id, run, options) => comAutomacaoEmpresa(id, run, prisma, options),
  conferirAutomacao: async portalClientId => {
    const context = await conferirContextoCicloFiscal(prisma, { requireCompany: true, portalClientId });
    if (!context) throw Object.assign(new Error('Contexto automático ausente.'), { code: 'ADN_AGENDA_OBRIGATORIA' });
  },
});
export const salvarConfiguracaoColetaDocumentalAdn = (actor, input) => salvarAgendaColetaAdn(prisma, actor, input);

import { acquireGuideLease } from '../application/guides/GuideLockService.js';
export const consultarOrigemCursorAdn = id => prisma.$transaction(tx => lerOrigemCursorAdn(tx, id), { isolationLevel: 'RepeatableRead' });
export const confirmarOrigemCursorAdn = (id, userId, input) => adotarOrigemCursorAdn(prisma, acquireGuideLease, id, userId, input);

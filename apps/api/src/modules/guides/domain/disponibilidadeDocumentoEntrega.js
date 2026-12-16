import { custodiaDasConfere } from '../../fiscal/publicPgdas.js';
export function documentoValido(g) {
  return !(g?.source==='SERPRO' && g.tipo==='SIMPLES' && !g.parcelamentoId && !g.parcelaId && !custodiaDasConfere(g, g?.extracted?.custodiaDas?.numeroDeclaracao)) && g?.status === 'PROCESSED' && Boolean(g.hash) && g.extracted?.conferenciaDocumentoPendente !== true
    && ((g.pdfBytes?.length && Buffer.from(g.pdfBytes).subarray(0, 5).toString() === '%PDF-') || Boolean(g.storageKey));
}

import { generateEntriesFromCircular, FONTE_VALOR_GUIA } from "../../../../application/accounting/AccountingEntryGeneratorService.js";

export function gerarLancamentosDasCapturado({ portalClientId, competencia, now, versaoFiscal }) {
  return generateEntriesFromCircular({ portalClientId, competencia, now, ...(versaoFiscal ? { versaoFiscal } : {}), fonteValor: FONTE_VALOR_GUIA });
}

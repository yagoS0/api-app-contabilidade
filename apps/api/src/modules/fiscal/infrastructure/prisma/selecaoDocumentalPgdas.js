export function whereDasSalvo(portalClientId, competencia) {
  return {
    portalClientId, competencia, tipo: "SIMPLES", status: "PROCESSED", parcelamentoId: null,
    OR: [{ sourceFileId: null }, { NOT: { sourceFileId: { startsWith: "PARC-" } } }],
    AND: [{ pdfBytes: { not: null } }, { NOT: { pdfBytes: Buffer.alloc(0) } }],
  };
}

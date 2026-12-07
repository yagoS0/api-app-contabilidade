import { folhaDoExtratoPgdas } from '../domain/folhaDoExtratoPgdas.js';
import { conciliarFolhaDocumentalPgdas } from '../domain/conciliarFolhaDocumentalPgdas.js';

// Não confirma FS12 e não escreve. A política da janela continua no fluxo manual existente.
export async function consultarFolhaDocumentalPgdas(entrada, { lerFontes, lerDocumento }) {
  const leitura = await lerFontes(entrada);
  const evidencias = [];
  let arquivos = 0;
  for (const fonte of leitura?.fontes || []) {
    if (fonte.situacao !== 'VIGENTE') continue;
    const documento = await lerDocumento(fonte, { reservarArquivo: () => arquivos < 12 && ++arquivos });
    if (documento.erro) {
      evidencias.push({ competencia: fonte.competencia, numeroDeclaracao: fonte.numeroDeclaracao, serie: [], erro: documento.erro });
      continue;
    }
    evidencias.push({ competencia: fonte.competencia, numeroDeclaracao: fonte.numeroDeclaracao,
      meio: documento.meio, ...folhaDoExtratoPgdas(documento.rawText) });
  }
  return { portalClientId: entrada.portalClientId, competencia: entrada.competencia,
    origem: 'DOCUMENTO_PGDAS', confirmada: false, evidencias,
    meses: conciliarFolhaDocumentalPgdas(evidencias, entrada.meses || []) };
}

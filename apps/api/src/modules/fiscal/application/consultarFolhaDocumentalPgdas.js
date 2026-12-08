import { folhaDoExtratoPgdas } from '../domain/folhaDoExtratoPgdas.js';
import { conciliarFolhaDocumentalPgdas } from '../domain/conciliarFolhaDocumentalPgdas.js';
import { composicaoTributariaPgdas } from '../domain/composicaoTributariaPgdas.js';
import { comporMesesFolhaFiscal } from '../domain/composicaoMensalFolhaFiscal.js';

// Não confirma FS12 e não escreve. A política da janela continua no fluxo manual existente.
export async function consultarFolhaDocumentalPgdas(entrada, { lerFontes, lerDocumento, lerRecolhimentos, lerFatosContabeis }) {
  const leitura = await lerFontes(entrada);
  const evidencias = [];
  const tributosDeclarados = [];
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
    const tributos = composicaoTributariaPgdas(documento.tributos, fonte);
    if (tributos) tributosDeclarados.push(tributos);
  }
  const meses = conciliarFolhaDocumentalPgdas(evidencias, entrada.meses || []);
  let recolhimentos = { componentes: [], cobertura: [], pendencias: [] };
  try { if (lerRecolhimentos) recolhimentos = await lerRecolhimentos(entrada); }
  catch { recolhimentos = { componentes: [], cobertura: [], limitado: true,
    pendencias: [{ motivo: 'LEITURA_RECOLHIMENTOS_INDISPONIVEL' }] }; }
  let contabilidade = { candidatos: [], componentes: [], cobertura: [], pendencias: [], limitado: false };
  try { if (lerFatosContabeis) contabilidade = await lerFatosContabeis(entrada); }
  catch { contabilidade = { candidatos: [], componentes: [], cobertura: [], limitado: true,
    pendencias: [{ motivo: 'LEITURA_CONTABIL_INDISPONIVEL' }] }; }
  const composicao = comporMesesFolhaFiscal({ empresaId: entrada.portalClientId, meses: entrada.meses || [], documental: meses,
    componentes: recolhimentos.componentes, cobertura: recolhimentos.limitado ? [] : recolhimentos.cobertura });
  return { portalClientId: entrada.portalClientId, competencia: entrada.competencia,
    origem: 'DOCUMENTO_PGDAS', confirmada: false, evidencias,
    meses: meses.map(m => composicao.find(c => c.mes === m.mes)?.situacao === 'CONFLITO'
      ? { ...m, situacao: 'CONFLITO', valorDeclaradoCentavos: m.valorCentavos, valorCentavos: null } : m),
    tributosDeclarados, composicao, contabilidade,
    limitacoes: ['Lançamentos contábeis são candidatos para conferência: não comprovam declaração, composição da remuneração ou cobertura mensal. CPP exige composição documental conferida e vínculo com recolhimento integral.'],
    pendenciasRecolhimentos: recolhimentos.pendencias, recolhimentosLimitados: recolhimentos.limitado === true };
}

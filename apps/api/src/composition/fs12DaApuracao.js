import { consultarFs12DaApuracao, confirmarFs12DaApuracao } from '../modules/fiscal/publicFs12.js';
import { criarPersistenciaFs12 } from '../modules/fiscal/infrastructure/prisma/fs12DaApuracao.js';
import { consultarFolhaDocumentalPgdas } from '../modules/fiscal/publicPgdas.js';
import { lerFontesRbt12 } from '../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { prisma } from '../infrastructure/db/prisma.js';
import { lerDocumentoPgdas } from './documentosPgdas.js';
import { lerRecolhimentosFolhaFiscal } from '../modules/guides/public.js';
import { lerFatosFolhaFiscal } from '../modules/accounting/public.js';
import { parseTributosPgdas } from '../application/fiscal/serpro/parseTributosPgdas.js';
const portas = criarPersistenciaFs12();
const publica = r => {
  if (!r) return null;
  const { comandoHash, chaveIdempotencia, autor, ...dados } = r;
  return { ...dados, autorNome: autor?.name || r.autorId, origem: 'MANUAL_APURACAO', totalCentavos: r.serie.reduce((total, m) => total + m.valorCentavos, 0) };
};
export async function consultarSerieFs12DaApuracao(entrada) {
  const out = await consultarFs12DaApuracao(entrada, portas);
  let documental;
  try {
    documental = out.politica?.janela?.competencias?.length ? await consultarFolhaDocumentalPgdas({ ...entrada, meses: out.politica.janela.competencias }, {
      lerFontes: e => lerFontesRbt12(prisma, e),
      lerDocumento: async (f, opcoes) => { const d = await lerDocumentoPgdas(f, opcoes); return d.erro ? d : { ...d, tributos: parseTributosPgdas(d.rawText) }; },
      lerRecolhimentos: e => lerRecolhimentosFolhaFiscal(prisma, e),
      lerFatosContabeis: e => lerFatosFolhaFiscal(prisma, e),
    }) : { origem: 'DOCUMENTO_PGDAS', confirmada: false, evidencias: [] };
  } catch {
    documental = { origem: 'DOCUMENTO_PGDAS', confirmada: false, evidencias: [], erro: 'LEITURA_DOCUMENTAL_INDISPONIVEL' };
  }
  await portas.transacionar(async p => {
    await p.autorizar(entrada);
    if (p.hash(await p.lerContexto(entrada)) !== out.contextoRevisao) throw Object.assign(new Error('O contexto da folha mudou. Recarregue a apuração.'), { status: 409 });
  }, { escrita: false });
  return { ...out, documental, confirmacao: publica(out.confirmacao), historico: out.historico.map(publica) };
}
export async function confirmarSerieFs12DaApuracao(entrada) {
  const out = await confirmarFs12DaApuracao(entrada, portas);
  return { ...out, confirmacao: publica(out.confirmacao) };
}

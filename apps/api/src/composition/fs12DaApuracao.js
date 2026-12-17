import { consultarFs12DaApuracao, confirmarFs12DaApuracao } from '../modules/fiscal/publicFs12.js';
import { criarPersistenciaFs12 } from '../modules/fiscal/infrastructure/prisma/fs12DaApuracao.js';
import { consultarFolhaDocumentalPgdas } from '../modules/fiscal/publicPgdas.js';
import { lerFontesRbt12 } from '../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { prisma } from '../infrastructure/db/prisma.js';
import { lerFolhaDocumentalCustodiadaPgdas } from './documentosPgdas.js';
import { lerRecolhimentosFolhaFiscal } from '../modules/guides/public.js';
import { lerFatosFolhaFiscal } from '../modules/accounting/public.js';
import { parseTributosPgdas } from '../application/fiscal/serpro/parseTributosPgdas.js';
import { comFontesFs12, prepararFontesFs12, revalidarFontesFs12, comFontesDaRevisaoFs12 } from './fontesConferenciaFs12.js';
const portas = criarPersistenciaFs12(prisma, { conferirFontes: revalidarFontesFs12 });
const publica = r => {
  if (!r) return null;
  const { comandoHash, chaveIdempotencia, autor, ...dados } = r;
  return { ...dados, autorNome: autor?.name || r.autorId, origem: 'MANUAL_APURACAO', totalCentavos: r.serie.reduce((total, m) => total + m.valorCentavos, 0) };
};
export const consultarSerieFs12DaApuracao = entrada => comFontesDaRevisaoFs12(entrada, { consulta: true }, () => consultarSeriePreparada(entrada));
async function consultarSeriePreparada(entrada) {
  const out = await consultarFs12DaApuracao(entrada, portas);
  let documental;
  try {
    documental = out.politica?.janela?.competencias?.length ? await consultarFolhaDocumentalPgdas({ ...entrada, meses: out.politica.janela.competencias }, {
      lerFontes: e => lerFontesRbt12(prisma, e),
      lerDocumento: async (f, opcoes) => {
        const d = await lerFolhaDocumentalCustodiadaPgdas(entrada, f, opcoes);
        return d.erro ? d : { ...d, tributos: parseTributosPgdas(d.rawText) };
      },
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
  const documentosParaConferencia = await prisma.companyDocument.findMany({ where: { portalClientId: entrada.portalClientId },
    select: { id: true, nome: true, tipo: true }, orderBy: { createdAt: 'desc' }, take: 101 });
  const meses = out.politica?.janela?.competencias || [];
  const [guias, entregas] = await Promise.all([
    prisma.guide.findMany({ where: { portalClientId: entrada.portalClientId, competencia: { in: meses } },
      select: { id: true, tipo: true, competencia: true, comprovantePdfFileId: true }, orderBy: { id: 'asc' }, take: 101 }),
    prisma.entregaObrigacaoArquivo.findMany({ where: { portalClientId: entrada.portalClientId, competencia: { in: meses } },
      select: { id: true, tipo: true, competencia: true }, orderBy: { id: 'asc' }, take: 101 }),
  ]);
  const fontesInternas = [...documentosParaConferencia.slice(0, 100), ...guias.slice(0, 100).flatMap(g => [
    { id: `guia:${g.id}`, nome: `${g.tipo} ${g.competencia}` },
    ...(g.comprovantePdfFileId ? [{ id: `comprovante:${g.id}`, nome: `Comprovante ${g.tipo} ${g.competencia}` }] : []),
  ]), ...entregas.slice(0, 100).map(e => ({ id: `entrega:${e.id}`, nome: `${e.tipo} ${e.competencia}` }))];
  return { ...out, documental, documentosParaConferencia: fontesInternas,
    documentosLimitados: documentosParaConferencia.length > 100 || guias.length > 100 || entregas.length > 100,
    confirmacao: publica(out.confirmacao), historico: out.historico.map(publica) };
}
export const confirmarSerieFs12DaApuracao = entrada => comFontesFs12(async () => {
  if (entrada.fontes) {
    const consulta = await consultarFs12DaApuracao(entrada, portas);
    await prepararFontesFs12(prisma, entrada, entrada.fontes, consulta.politica.janela.competencias);
  }
  const out = await confirmarFs12DaApuracao(entrada, portas);
  return { ...out, confirmacao: publica(out.confirmacao) };
});
export const preverSerieFs12PorFontes = entrada => comFontesFs12(async () => {
  const consulta = await consultarFs12DaApuracao(entrada, portas);
  const prova = await prepararFontesFs12(prisma, entrada, entrada.fontes, consulta.politica.janela.competencias);
  return { portalClientId: entrada.portalClientId, competencia: entrada.competencia, ...prova.resultado,
    origem: prova.origem, fontesHash: prova.fontesHash, autorizaEfeitoFiscal: false };
});

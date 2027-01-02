import { validarInssSalvo } from '../../../../application/guides/validarDocumentoIdentificacao.js';
import { createHash } from 'node:crypto';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { guiaCancelada, guiaParaLeituraHistorica } from '../../domain/classificacaoDocumento.js';
import { exigirCustodiaDas } from '../../../fiscal/publicPgdas.js';
import { exigirGuiaArrecadatoria } from '../../../../application/guides/lib/documentoNaoArrecadatorio.js';
import { GuideStorageService } from '../../../../application/guides/GuideStorageService.js';

export const inssSerproMensal = g => g?.source === 'SERPRO' && g.tipo === 'INSS' && !g.parcelamentoId && !g.numeroParcela;

// Valida os bytes no ponto de consumo. A projeção de lista não baixa arquivos externos.
export async function exigirDocumentoInss(guide, client = prisma, { bytes = guide.pdfBytes, lerStorage = false } = {}) {
  if (!inssSerproMensal(guide)) return;
  if (!bytes?.length && lerStorage && guide.storageKey)
    bytes = await GuideStorageService.create().downloadBuffer({key:guide.storageKey});
  if (!guide.portalClientId || !bytes?.length)
    throw Object.assign(new Error('Documento INSS não comprovado.'), {code:'GUIA_DOCUMENTO_INVALIDO',status:409});
  const empresa = await client.portalClient.findUnique({where:{id:guide.portalClientId}, select:{cnpj:true}});
  await validarInssSalvo(guide, bytes, { portalClientId: guide.portalClientId, competencia: guide.competencia, cnpj: empresa?.cnpj });
  return empresa.cnpj;
}

export async function getGuidePdfBuffer(guide, { autorId, historico = false } = {}) {
  if (!guide) return null;

  let hashHistorico = null;
  if (guiaCancelada(guide)) {
    if (!historico || !autorId) exigirGuiaArrecadatoria(guide);
    const atual = await prisma.guide.findUnique({where:{id:guide.id}});
    if (!atual || atual.portalClientId !== guide.portalClientId || !guiaCancelada(atual)
      || String(atual.updatedAt)!==String(guide.updatedAt))
      throw Object.assign(new Error('A guia mudou.'),{code:'GUIA_ALTERADA',status:409});
    guide = guiaParaLeituraHistorica(atual);
    hashHistorico = guide.hash;
  }
  const lp = String(guide.sourceFileId || '').startsWith('serpro:dctfweb:lp:');
  if (lp && !hashHistorico) {
    if (guide.status !== 'PROCESSED' || !guide.id || !guide.hash) throw Object.assign(new Error('DARF ainda indisponível.'),{code:'GUIA_DOCUMENTO_INVALIDO',status:409});
    // Um objeto carregado antes da retificação não prova que este DARF ainda
    // é a versão ativa. Nem o storage externo dispensa a leitura de vigência.
    const atual = await prisma.guide.findUnique({where:{id:guide.id}});
    if (!atual || atual.portalClientId !== guide.portalClientId || atual.sourceFileId !== guide.sourceFileId
        || atual.competencia !== guide.competencia || atual.status !== 'PROCESSED'
        || atual.extracted?.ordemDeclaracaoLpPendente || atual.hash !== guide.hash)
      throw Object.assign(new Error('A guia mudou.'),{code:'GUIA_ALTERADA',status:409});
    guide = atual;
  }
  if(!guide.source || (!guide.tipo && !['UPLOAD','LOCAL'].includes(guide.source)))throw Object.assign(new Error('Identidade do documento não comprovada.'),{code:'GUIA_CONTEXTO_INCOMPLETO'});
  exigirGuiaArrecadatoria(guide);
  try { exigirCustodiaDas(guide); }
  catch (error) {
    if (error.code !== 'SN_DAS_CUSTODIA_PENDENTE' || Object.hasOwn(guide.extracted || {}, 'custodiaDas') || !autorId) throw error;
    await (await import('../../../../composition/custodiaSn.js')).autorizarDownloadDasHistorico(guide, autorId);
  }
  const bytes = guide.pdfBytes?.length
    ? (Buffer.isBuffer(guide.pdfBytes) ? guide.pdfBytes : Buffer.from(guide.pdfBytes))
    : guide.storageKey ? await GuideStorageService.create().downloadBuffer({ key: guide.storageKey }) : null;
  if (bytes) {
    if (lp && !hashHistorico && createHash('sha256').update(bytes).digest('hex') !== guide.hash)
      throw Object.assign(new Error('DARF incompatível.'), {code:'GUIA_DOCUMENTO_INVALIDO',status:409});
    if (hashHistorico && createHash('sha256').update(bytes).digest('hex') !== hashHistorico)
      throw Object.assign(new Error('Documento histórico incompatível.'), {code:'GUIA_HISTORICO_INCOMPLETO',status:409});
    await exigirDocumentoInss(guide, prisma, { bytes });
    return bytes;
  }
  return null;
}

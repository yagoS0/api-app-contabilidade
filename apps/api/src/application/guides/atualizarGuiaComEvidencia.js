import { conferenciaManualDasValida, provaConferenciaManualDas } from '../../modules/fiscal/publicPgdas.js';
// Compare-and-swap: documento e comprovante dividem o JSON, mas não podem apagar
// uma alteração concorrente. Releia e mescle novamente se outro escritor vencer.
import { exigirGuiaArrecadatoria, STATUS_DOCUMENTO } from './lib/documentoNaoArrecadatorio.js';
// Transport/capture payloads cannot confer a guide or erase a persisted cancellation.
// Only the dedicated authenticated commands write these proofs directly.
export function preservarProvasGuia(atual, dados) {
  if (dados.extracted === undefined) return dados;
  const extracted = {...(dados.extracted || {})};
  if (atual?.extracted?.uploadAutorId) extracted.uploadAutorId = atual.extracted.uploadAutorId;
  delete extracted.cancelamentoEnvioDas; delete extracted.conferenciaManualDas; delete extracted.cancelamentoGuia; delete extracted.novaReferenciaGuia;
  if(atual?.extracted?.novaReferenciaGuia) extracted.novaReferenciaGuia=atual.extracted.novaReferenciaGuia;
  if (atual?.extracted?.cancelamentoEnvioDas) extracted.cancelamentoEnvioDas = atual.extracted.cancelamentoEnvioDas;
  const conferencia = atual?.extracted?.conferenciaManualDas || (atual && conferenciaManualDasValida(atual) ? provaConferenciaManualDas(atual) : null);
  if (conferencia) extracted.conferenciaManualDas = conferencia;
  return {...dados,extracted,...(extracted.cancelamentoEnvioDas && dados.emailStatus !== undefined ? {emailStatus:atual.emailStatus==='SENT'?'SENT':'CANCELLED',emailNextRetryAt:null} : {})};
}
export const MENSAGEM_GUIA_ALTERADA = 'Esta guia foi alterada durante a operação. Atualize a página e tente novamente.';
export const erroGuiaAlterada = () => Object.assign(new Error(MENSAGEM_GUIA_ALTERADA), { code: 'GUIA_ALTERADA', status: 409 });
export const tipoGuiaDesconhecido = guide => !guide.tipo || (guide.status !== 'PROCESSED' && guide.tipo === 'OUTRA' && !guide.extracted?.tipo && !guide.extracted?.fields?.tipo
  && (guide.extracted?.identificacaoTipoPendente === true || (Array.isArray(guide.errors) && guide.errors.some(e=> /parser|parse/i.test(String(e.reason || e.code || ''))))));
export function exigirSnapshotGuia(atual, esperado) {
  const campos = ['id', 'portalClientId', 'tipo', 'competencia', 'status', 'parcelamentoId', 'numeroParcela'];
  for (const key of ['hash', 'sourceFileId', 'driveFinalFileId', 'cnpj', 'paymentStatus',
    'paymentStatusSource', 'comprovantePdfFileId', 'baixada', 'lancamentoId']) {
    if (Object.hasOwn(esperado, key)) campos.push(key);
  }
  const numero = guia => guia?.extracted?.numeroDocumento ?? guia?.extracted?.numeroDoc ?? guia?.extracted?.numeroDas ?? null;
  const instante = valor => valor == null ? null : new Date(valor).getTime();
  if (!atual || (Object.hasOwn(esperado, 'extracted') && numero(atual) !== numero(esperado))
      || ['clienteConfirmouEm', 'paymentConfirmedAt'].some(k => Object.hasOwn(esperado,k) && instante(atual[k]) !== instante(esperado[k]))
      || campos.some(k => (atual[k] ?? null) !== (esperado[k] ?? null))
      || Number(new Date(atual.updatedAt)) !== Number(new Date(esperado.updatedAt))) throw erroGuiaAlterada();
}
export async function atualizarGuiaComEvidencia(db, guideId, construirDados, { include, includeAtual, esperado, autorizar } = {}) {
  for (let tentativa = 0; tentativa < 4; tentativa += 1) {
    const atual = await db.guide.findUnique({ where: { id: String(guideId) }, ...(includeAtual ? { include: includeAtual } : {}) });
    if (!atual && esperado) throw erroGuiaAlterada();
    if (!atual) throw Object.assign(new Error("Guia não encontrada."), { code: "guide_not_found" });
    if (esperado) exigirSnapshotGuia(atual, esperado);
    if (autorizar) await autorizar(atual);
    exigirGuiaArrecadatoria(atual);
    const alterada = await db.guide.updateMany({
      where: { id: String(guideId), updatedAt: atual.updatedAt, status: { not: STATUS_DOCUMENTO } },
      data: preservarProvasGuia(atual, construirDados(atual)),
    });
    if (alterada.count === 1) return db.guide.findUnique({ where: { id: String(guideId) }, ...(include ? { include } : {}) });
    if (esperado) throw erroGuiaAlterada();
  }
  throw Object.assign(new Error("A guia mudou durante a atualização. Confira e tente novamente."), { code: "GUIA_ALTERADA", status: 409 });
}

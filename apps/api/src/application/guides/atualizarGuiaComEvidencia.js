import { conferenciaManualDasValida, provaConferenciaManualDas } from '../../modules/fiscal/publicPgdas.js';
// Compare-and-swap: documento e comprovante dividem o JSON, mas não podem apagar
// uma alteração concorrente. Releia e mescle novamente se outro escritor vencer.
import { exigirGuiaArrecadatoria, STATUS_DOCUMENTO } from './lib/documentoNaoArrecadatorio.js';
// Transport/capture payloads cannot confer a guide or erase a persisted cancellation.
// Only the dedicated authenticated commands write these proofs directly.
export function preservarProvasGuia(atual, dados) {
  if (dados.extracted === undefined) return dados;
  const extracted = {...(dados.extracted || {})};
  delete extracted.cancelamentoEnvioDas; delete extracted.conferenciaManualDas; delete extracted.cancelamentoGuia; delete extracted.novaReferenciaGuia;
  if(atual?.extracted?.novaReferenciaGuia) extracted.novaReferenciaGuia=atual.extracted.novaReferenciaGuia;
  if (atual?.extracted?.cancelamentoEnvioDas) extracted.cancelamentoEnvioDas = atual.extracted.cancelamentoEnvioDas;
  const conferencia = atual?.extracted?.conferenciaManualDas || (atual && conferenciaManualDasValida(atual) ? provaConferenciaManualDas(atual) : null);
  if (conferencia) extracted.conferenciaManualDas = conferencia;
  return {...dados,extracted,...(extracted.cancelamentoEnvioDas && dados.emailStatus !== undefined ? {emailStatus:atual.emailStatus==='SENT'?'SENT':'CANCELLED',emailNextRetryAt:null} : {})};
}
export async function atualizarGuiaComEvidencia(db, guideId, construirDados, { include, includeAtual } = {}) {
  for (let tentativa = 0; tentativa < 4; tentativa += 1) {
    const atual = await db.guide.findUnique({ where: { id: String(guideId) }, ...(includeAtual ? { include: includeAtual } : {}) });
    if (!atual) throw Object.assign(new Error("Guia não encontrada."), { code: "guide_not_found" });
    exigirGuiaArrecadatoria(atual);
    const alterada = await db.guide.updateMany({
      where: { id: String(guideId), updatedAt: atual.updatedAt, status: { not: STATUS_DOCUMENTO } },
      data: preservarProvasGuia(atual, construirDados(atual)),
    });
    if (alterada.count === 1) return db.guide.findUnique({ where: { id: String(guideId) }, ...(include ? { include } : {}) });
  }
  throw Object.assign(new Error("A guia mudou durante a atualização. Confira e tente novamente."), { code: "GUIA_ALTERADA", status: 409 });
}

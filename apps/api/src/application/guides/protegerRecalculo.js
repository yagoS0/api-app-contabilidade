import { consultarPagamentoVinculado } from './lib/confirmacaoManual.js';
import { exigirSnapshotGuia, erroGuiaAlterada } from './atualizarGuiaComEvidencia.js';
import { autorizarPagamentoEmpresa } from './autorizarPagamentoEmpresa.js';
import { travarAcessoPagamentoCliente } from './ConfirmacaoPagamentoClienteService.js';
import { canGuideRecalculate } from './lib/recalculoDaGuia.js';

// A provisão do DAS pode ter nascido do extrato, sem sourceGuideId.
// Trave inclusive provisões ainda abertas para serializar com a primeira baixa parcial.
export async function protegerRecalculo(db, guia, { apresentada, canal, userId, contatoId, telefone, conferirCanal }) {
  if (!apresentada || !guia) throw erroGuiaAlterada();
  exigirSnapshotGuia(guia, apresentada);
  const inss = canal === 'inss' && guia.tipo === 'INSS' && guia.source === 'SERPRO'
    && !guia.parcelamentoId && guia.numeroParcela == null;
  if (guia.status !== 'PROCESSED' || (inss
    ? guia.baixada || guia.paymentConfirmedAt || guia.clienteConfirmouEm || guia.lancamentoId || ['PAID','PARTIAL'].includes(guia.paymentStatus)
    : !canGuideRecalculate(guia))) throw erroGuiaAlterada();
  const empresa = guia.portalClientId;
  const negar = () => { throw Object.assign(new Error('Acesso à guia não confirmado.'), {code:'forbidden',status:403}); };
  if (canal === 'escritorio' || inss) {
    await autorizarPagamentoEmpresa(empresa, userId, db, inss ? 'ACCOUNTANT' : null, guia);
  } else {
    if (!guia.liberadaCliente || (!userId && !contatoId)) negar();
    await travarAcessoPagamentoCliente(db, empresa, userId);
    if (contatoId) {
      const [contato] = await db.$queryRaw`SELECT "userId" FROM contatos_whatsapp
        WHERE id = ${contatoId} AND "portalClientId" = ${empresa} AND "telefoneE164" = ${telefone}
        AND ativo AND "optInEm" IS NOT NULL FOR SHARE`;
      if (!contato || (contato.userId || null) !== (userId || null)) negar();
    }
    await conferirCanal?.(db);
  }
  const [empresaAtual] = await db.$queryRaw`SELECT cnpj FROM "PortalClient" WHERE id = ${empresa} AND status = 'ATIVA' FOR SHARE`;
  const digitos = valor => String(valor || '').replace(/\D/g, '');
  if (!empresaAtual?.cnpj || digitos(empresaAtual.cnpj) !== digitos(guia.cnpj)) throw erroGuiaAlterada();
  if (await consultarPagamentoVinculado(db, guia))
    throw Object.assign(new Error('Há pagamento nesta guia. Confira a baixa antes de recalcular.'), {code:'GUIA_COM_PAGAMENTO',status:409});
}

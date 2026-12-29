import { exigirDocumentoInss, inssSerproMensal } from '../modules/guides/public.js';
import { avaliarAcessoEmpresaEscritorio } from '../modules/identity/public.js';
import { exigirGuiaAtiva } from '../modules/guides/domain/classificacaoDocumento.js';
import { destinatariosDeEnvio } from '../application/whatsapp/ContatoWhatsappService.js';
import { pedidoManualEnvioAtual } from '../application/tasks/ManualTaskService.js';
import { createHash } from 'node:crypto';
import { coordenarEscopoLocal } from '../modules/fiscal/infrastructure/prisma/coordenacaoFs12.js';
import { dasMensal, revisaoConferenciaDas, conferenciaManualDasValida, provaConferenciaManualDas } from '../modules/fiscal/publicPgdas.js';
import { exigirCustodiaDasVigente } from './custodiaSn.js';

const erro = (code, message, details) => Object.assign(new Error(message), { code, status: 409, details });
export const revisaoCancelamentoEnvioDas = guia => createHash('sha256').update(JSON.stringify([guia.id, revisaoConferenciaDas(guia)])).digest('hex');
export const envioDasCancelado = guia => dasMensal(guia) && Boolean(guia.extracted?.cancelamentoEnvioDas?.revisaoDocumento);
function exigirOrdemLp(guia) {
  if (guia.extracted?.ordemDeclaracaoLpPendente)
    throw erro('LP_ORDEM_DECLARACAO_INDEFINIDA','Não foi possível identificar a declaração vigente.');
  if (guia.sourceFileId?.startsWith('serpro:dctfweb:lp:') && guia.status !== 'PROCESSED')
    throw erro('GUIA_ALTERADA','O documento mudou antes do envio.');
}
export async function exigirEnvioDasNaoCancelado(guia, db) {
  exigirGuiaAtiva(guia);
  exigirOrdemLp(guia);
  if (!envioDasCancelado(guia) && !guia.extracted?.novaReferenciaGuia) return;
  const pedido = pedidoManualEnvioAtual();
  const cancelamento = guia.extracted.cancelamentoEnvioDas || {id:guia.extracted.novaReferenciaGuia.criadaEm,canceladoEm:guia.extracted.novaReferenciaGuia.criadaEm};
  if (pedido && pedido.cancelamentos.has(guia.id) && pedido.cancelamentos.get(guia.id)===(cancelamento.id || cancelamento.canceladoEm) && new Date(pedido.aceitoEm).getTime() > new Date(cancelamento.canceladoEm).getTime()) {
    const user = await db.user.findUnique({where:{id:pedido.autorId}});
    const acesso = await db.companyFirmAccess.findUnique({where:{companyId_userId:{companyId:guia.portalClientId,userId:pedido.autorId}}});
    if (user?.status==='active' && user.accountType==='FIRM' && avaliarAcessoEmpresaEscritorio({user,link:acesso,minRole:'ACCOUNTANT'}).access) return;
  }
  throw erro('SN_DAS_ENVIO_CANCELADO', 'O envio desta guia foi cancelado. Confira o documento antes de uma nova solicitação.');
}
// Reuses the fiscal company/period mutex. Acquire before guide or channel locks;
// never hold it over external I/O. Serializable callers retain write conflicts.
export async function coordenarEnvioDas(tx, guias) {
  const scopes = [...new Map(guias.filter(dasMensal).map(g => [JSON.stringify([g.portalClientId,g.competencia]), g])).entries()].sort(([a],[b]) => a.localeCompare(b));
  for (const [, guia] of scopes) await coordenarEscopoLocal(tx, guia);
}
// Mesmo papel de escrita do reenvio manual após cancelamento. Releitura do
// usuário e do vínculo no servidor, inclusive se o pedido já entrou na fila.
export async function exigirUsuarioEnvioManual(db, userId) {
  const negar = () => Object.assign(new Error('Acesso à empresa não confirmado.'), { code:'forbidden', status:403 });
  if (!userId) throw negar();
  const user = await db.user.findUnique({where:{id:userId}, select:{id:true,role:true,status:true,accountType:true}});
  if (user?.id !== userId || user.status !== 'active' || user.accountType !== 'FIRM'
      || !['admin','contador'].includes(user.role)) throw negar();
  return user;
}
export async function exigirAcessoEnvioManual(db, userId, companyId) {
  const user = await exigirUsuarioEnvioManual(db,userId);
  const negar = () => Object.assign(new Error('Acesso à empresa não confirmado.'), { code:'forbidden', status:403 });
  if (!companyId) throw negar();
  const link = user.role === 'admin' ? null : await db.companyFirmAccess.findUnique({
    where:{companyId_userId:{companyId,userId}}, select:{role:true,status:true},
  });
  if (!avaliarAcessoEmpresaEscritorio({user,link,minRole:'ACCOUNTANT'}).access) throw negar();
}

export async function conferirEnvioDasAntesEfeito(guia, db, pedidoDireto = null) {
  const atual = await db.guide.findUnique({where:{id:guia.id}});
  if (!atual || atual.portalClientId !== guia.portalClientId || atual.hash !== guia.hash) throw erro('GUIA_ALTERADA', 'O documento mudou antes do envio.');
  exigirGuiaAtiva(atual);
  exigirOrdemLp(atual);
  const pedido = pedidoDireto || pedidoManualEnvioAtual();
  if (pedido) {
    if ((pedidoDireto && (atual.emailStatus !== 'SENDING' || atual.emailAttempts !== guia.emailAttempts
        || await db.envioGuia.findFirst({where:{guideId:guia.id,status:{in:['enviando','indeterminado']}}})))
        || atual.status !== 'PROCESSED' || atual.competencia !== guia.competencia || atual.tipo !== guia.tipo
        || atual.paymentStatus === 'PAID' || atual.clienteConfirmouEm || atual.baixada
        || atual.extracted?.conferenciaDocumentoPendente || !atual.hash)
      throw erro('GUIA_ALTERADA', 'A guia não está mais disponível para envio.');
  }
  if (inssSerproMensal(atual) || inssSerproMensal(guia)) {
    if (!inssSerproMensal(atual) || atual.competencia !== guia.competencia || !atual.hash)
      throw erro('GUIA_ALTERADA', 'O documento mudou antes do envio.');
    await exigirDocumentoInss(atual, db, {lerStorage:true});
  }
  await exigirEnvioDasNaoCancelado(atual,db);
  await exigirCustodiaDasVigente(guia, db);
  if (pedido) await exigirAcessoEnvioManual(db, pedido.autorId, atual.portalClientId);
}
const cicloKey = ({portalClientId,competencia}) => `envio_guias_ciclo:${portalClientId}:${competencia}`;
function canalDoPreviewConcluido(row, item, canal, envios) {
  if (['ACEITO','CONCLUIDO'].includes(row.dispatches?.[item.guideId]?.[canal]?.status)) return true;
  const targets = canal==='WHATSAPP' ? (item.destinatarios?.telefones || []).map(c=>c.telefoneE164) : item.destinatarios?.emails || [];
  if (!row.reservadaEm || !targets.length) return false;
  return targets.every(destino=>envios.some(e=>canal==='WHATSAPP' && row.claim
    && row.whatsappReservations?.[item.guideId]?.[destino]?.claim===row.claim
    && row.whatsappReservations[item.guideId][destino].envioId===e.id
    && row.whatsappReservations[item.guideId][destino].arquivoHash===item.arquivoHash
    && e.guideId===item.guideId && e.canal===canal && e.destino===destino
    && e.historicoTentativas?.some(t=>t.id===row.whatsappReservations[item.guideId][destino].tentativaId
      && ['enviado','entregue','lido'].includes(t.status) && t.arquivoSha256===item.arquivoHash
      && new Date(t.criadoEm).getTime() >= new Date(row.reservadaEm).getTime())));
}
export async function pendenciasEnvioDas(tx, entrada) {
  const guias = await tx.guide.findMany({where:{portalClientId:entrada.portalClientId,competencia:entrada.competencia,...(entrada.cancelarGuia===true?{id:entrada.guideId}:{tipo:'SIMPLES',parcelamentoId:null,parcela:null})},orderBy:{id:'asc'}});
  const ids = guias.map(g=>g.id);
  const envios = ids.length ? await tx.envioGuia.findMany({where:{guideId:{in:ids},canal:{not:'EXTERNO'}},include:{historicoTentativas:true}}) : [];
  const ciclo = (await tx.appSetting.findUnique({where:{key:cicloKey(entrada)}}))?.value;
  const agenda = (await tx.appSetting.findUnique({where:{key:`guide_email_schedule:${entrada.portalClientId}`}}))?.value;
  const config = (await tx.appSetting.findUnique({where:{key:`envio_guias_config:${entrada.portalClientId}`}}))?.value;
  const previews = await tx.appSetting.findMany({where:{key:{startsWith:'operations_guide_preview:'},value:{path:['companyId'],equals:entrada.portalClientId}}});
  const destinos = config?.enabled===true ? await destinatariosDeEnvio(entrada.portalClientId,tx) : null;
  const canaisAutomaticos = destinos ? [...(destinos.emails.length?['EMAIL']:[]),...(destinos.telefones.length?['WHATSAPP']:[])] : [];
  const pendencias = [];
  for (const guia of guias) {
    const ledger = envios.filter(e=>e.guideId===guia.id && ['pendente','enviando','indeterminado'].includes(e.status));
    const tentativas = (ciclo?.attempts || []).filter(a=>a.guideId===guia.id && ['STARTED','UNCERTAIN'].includes(a.status));
    const operacoes = previews.filter(r=>r.value?.state==='RESERVED' && r.value.competencia===entrada.competencia && !r.value.cancelados?.[guia.id] && r.value.items?.some(i=>i.guideId===guia.id && i.canais?.some(c=>!canalDoPreviewConcluido(r.value,i,c,envios))));
    const incerto = ledger.some(e=>['enviando','indeterminado'].includes(e.status)) || guia.emailStatus==='SENDING'
      || guia.emailLastError?.startsWith('ENVIO_RESULTADO_INCERTO:') || tentativas.some(a=>a.status==='UNCERTAIN')
      || operacoes.some(r=>r.value.dispatches?.[guia.id]?.EMAIL?.status==='INICIADO');
    // The existing cycle never automatically repeats a channel with attempt/ledger history.
    const cicloAgendado = canaisAutomaticos.some(c => !(ciclo?.attempts || []).some(a=>a.guideId===guia.id && a.channel===c)
      && !envios.some(e=>e.guideId===guia.id && (e.canal===c || e.canal==='EXTERNO'))
      && !(c==='EMAIL' && ['SENT','ERROR','SENDING'].includes(guia.emailStatus)));
    const emailAgendado = !['SENT','SENDING','CANCELLED'].includes(guia.emailStatus) && (Boolean(guia.emailNextRetryAt) || Boolean(agenda?.updatedBy));
    const agendado = !envioDasCancelado(guia) && guia.status==='PROCESSED' && (emailAgendado || cicloAgendado);
    if (incerto || ledger.length || tentativas.length || operacoes.length || agendado) pendencias.push({guideId:guia.id,revisaoDocumento:revisaoCancelamentoEnvioDas(guia),cancelavel:!incerto,estado:incerto?'EM_ANDAMENTO':'PENDENTE'});
  }
  return {guias,pendencias,ciclo,previews};
}
export function recusarPendenciasEnvioDas(pendencias) {
  if (!pendencias.length) return;
  const cancelavel = pendencias.every(p=>p.cancelavel);
  throw erro(cancelavel?'SN_DAS_ENVIO_PENDENTE':'SN_DAS_ENVIO_EM_ANDAMENTO', cancelavel
    ? 'Esta guia possui um envio pendente. Cancele o envio ou aguarde sua conclusão para retificar.'
    : 'Envio em andamento. Aguarde a conclusão para retificar.', {envios:pendencias,cancelavel});
}
export async function exigirSemEnvioDasPendente(tx, entrada) {
  recusarPendenciasEnvioDas((await pendenciasEnvioDas(tx,entrada)).pendencias);
}
export async function cancelarEnvioDasNaTransacao(entrada, tx) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(entrada.requestId || '')) throw Object.assign(new Error('Identifique a solicitação de cancelamento.'),{code:'CANCELAMENTO_REQUEST_ID_REQUIRED',status:400});
    await coordenarEscopoLocal(tx,entrada);
    const user = await tx.user.findUnique({where:{id:entrada.userId}});
    const acesso = await tx.companyFirmAccess.findUnique({where:{companyId_userId:{companyId:entrada.portalClientId,userId:entrada.userId}}});
    if (user?.status!=='active' || user.accountType!=='FIRM' || !avaliarAcessoEmpresaEscritorio({user,link:acesso,minRole:'ACCOUNTANT'}).access)
      throw Object.assign(new Error('Acesso à empresa não confirmado.'),{code:'forbidden',status:403});
    const anterior = await tx.appSetting.findUnique({where:{key:`guia_cancelamento_envio:${entrada.requestId}`}});
    if (anterior) {
      const v=anterior.value;
      if (v.autorId!==entrada.userId || v.portalClientId!==entrada.portalClientId || v.competencia!==entrada.competencia || v.guideId!==entrada.guideId || v.revisaoDocumento!==entrada.revisaoDocumento) throw erro('GUIA_ALTERADA','A solicitação pertence a outro documento.');
      return {ok:true,cancelamentoConfirmado:true,guideId:entrada.guideId};
    }
    const estado = await pendenciasEnvioDas(tx,entrada);
    const guia = estado.guias.find(g=>g.id===entrada.guideId);
    if (!guia || entrada.revisaoDocumento!==revisaoCancelamentoEnvioDas(guia)) throw erro('GUIA_ALTERADA','A guia mudou. Atualize antes de cancelar.');
    const pendente = estado.pendencias.find(p=>p.guideId===guia.id);
    if (pendente && !pendente.cancelavel) recusarPendenciasEnvioDas([pendente]);
    const conferencia = conferenciaManualDasValida(guia) ? provaConferenciaManualDas(guia) : guia.extracted?.conferenciaManualDas;
    const prova = {id:entrada.requestId,revisaoDocumento:entrada.revisaoDocumento,autorId:entrada.userId,canceladoEm:new Date().toISOString()};
    const updated = await tx.guide.updateMany({where:{id:guia.id,portalClientId:entrada.portalClientId,updatedAt:guia.updatedAt},data:{emailStatus:guia.emailStatus==='SENT'?'SENT':'CANCELLED',emailNextRetryAt:null,extracted:{...(guia.extracted||{}),...(conferencia?{conferenciaManualDas:conferencia}:{}),cancelamentoEnvioDas:prova}}});
    if(updated.count!==1) throw erro('GUIA_ALTERADA','A guia mudou. Atualize antes de cancelar.');
    await tx.envioGuia.updateMany({where:{guideId:guia.id,status:'pendente'},data:{status:'cancelado',proximaTentativaEm:null}});
    if (estado.ciclo) await tx.appSetting.update({where:{key:cicloKey(entrada)},data:{value:{...estado.ciclo,revision:estado.ciclo.revision+1,attempts:estado.ciclo.attempts.map(a=>a.guideId===guia.id && a.status==='STARTED'?{...a,status:'CANCELLED',finishedAt:prova.canceladoEm,canceladoPor:entrada.userId}:a)}}});
    for (const row of estado.previews.filter(r=>r.value?.state==='RESERVED' && r.value.competencia===entrada.competencia && r.value.items?.some(i=>i.guideId===guia.id)))
      await tx.appSetting.update({where:{key:row.key},data:{value:{...row.value,cancelados:{...row.value.cancelados,[guia.id]:prova}}}});
    await tx.appSetting.create({data:{key:`guia_cancelamento_envio:${entrada.requestId}`,value:{evento:'ENVIO_DAS_CANCELADO',portalClientId:entrada.portalClientId,competencia:entrada.competencia,guideId:guia.id,...prova}}});
    return {ok:true,cancelamentoConfirmado:true,guideId:guia.id};
}
export async function cancelarEnvioDas(entrada, db) {
  return db.$transaction(tx => cancelarEnvioDasNaTransacao(entrada, tx));
}

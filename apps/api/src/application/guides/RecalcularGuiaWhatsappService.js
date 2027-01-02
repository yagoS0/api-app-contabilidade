import { versaoConfirmacaoCliente, versaoPagamentoGuia } from './ConfirmacaoPagamentoClienteService.js';
import { randomUUID } from 'node:crypto';
import { chaveOrigemRecalculo } from '../solicitacoes/SolicitacoesOrigemWhatsappService.js';
import { canGuideRecalculate, especieDoRecalculo, ESPECIE_RECALCULO, traduzirRecusaParaCliente } from './lib/recalculoDaGuia.js';
import { calendarioAvisosGuia, hojeSaoPaulo } from './calendarioAvisosGuia.js';
import { prepararGuiaPagamentoWhatsapp } from '../whatsapp/PrepararGuiaPagamentoWhatsapp.js';
import { identificarGuiaWhatsapp } from '../whatsapp/IdentificacaoGuiaWhatsapp.js';
import { nomeArquivoDaGuia } from '../whatsapp/WhatsappCloudClient.js';
import { revisaoDocumentoGuia } from '../whatsapp/EnvioDocumentoGuiaWhatsappService.js';

export const PREFIXO_RECALCULO = 'altan.payment.recalculate.';
const recusar = () => Object.assign(new Error('Esta opção não está mais disponível. Solicite a atualização ao escritório.'), { code: 'RECALCULO_RECUSADO' });

export async function recalcularGuiaNoServico(guia, contato, client) {
  const { comContextoSerpro } = await import('../fiscal/serpro/serproCallContext.js');
  const { registrarRecalculoGuia } = await import('./RegistroRecalculoGuia.js');
  const { markGuideOpenBySerpro } = await import('./GuidePaymentStatusService.js');
  const especie = especieDoRecalculo(guia);
  const recalculo = { apresentada: guia, canal: 'whatsapp', contatoId: contato.id, telefone: contato.telefoneE164, userId: contato.userId };
  let id = guia.id;
  await comContextoSerpro({ origem: 'whatsapp:recalcular', userId: contato.userId || null, forcar: false }, async () => {
    if (especie === ESPECIE_RECALCULO.DARF_PRESUMIDO) {
      const { reemitirDarfLp } = await import('../fiscal/lp/LucroPresumidoProvisaoService.js');
      await reemitirDarfLp({ portalClientId: guia.portalClientId, competencia: guia.competencia, guideId: guia.id, recalculo, contatoId: contato.id });
    } else {
      const { capturePgdasGuideForCompany } = await import('../fiscal/serpro/CaptureSerproGuidesService.js');
      const { SERPRO_PGDASD_SERVICE_COBRANCA } = await import('../fiscal/serpro/SerproPgdasdService.js');
      const r = await capturePgdasGuideForCompany({ portalClientId: guia.portalClientId, competencia: guia.competencia, existingGuideId: guia.id, recalculo, serviceId: SERPRO_PGDASD_SERVICE_COBRANCA });
      id = r.guide.guideId;
    }
  });
  await registrarRecalculoGuia(client, { recalculo, guiaAnterior: guia, guiaId: id, especie, userId: contato.userId });
  await markGuideOpenBySerpro({ recalculo, guideId: id });
  return client.guide.findFirst({ where: { id, portalClientId: guia.portalClientId, competencia: guia.competencia } });
}

// O botão já autoriza a operação identificada. Reserva antes do provedor, sem repetir custo após timeout/crash.
export async function recalcularGuiaWhatsapp({ id, conversa, mensagem, client, cloud, enviar, conferirAcesso, encaminhar, agora = new Date() },
  { recalcular = recalcularGuiaNoServico, carregarPdf = null, prepararPagamento = prepararGuiaPagamentoWhatsapp } = {}) {
  if (!String(id || '').startsWith(PREFIXO_RECALCULO)) return null;
  const texto = async (corpo, sufixo) => enviar({ corpo, idTurno: `recalculo:${mensagem.id}:${sufixo}`, chamada: () => cloud.enviarTexto({ telefone: conversa.telefoneE164, texto: corpo }) });
  let reserva = null;
  let iniciouRecalculo = false;
  let guiaDoPedido = null;
  try {
    if (!/^altan\.payment\.recalculate\.[0-9a-f-]{36}$/.test(id) || !conversa.portalClientId || mensagem.direcao !== 'in' || mensagem.conversaId !== conversa.id) throw recusar();
    const token = (await client.appSetting.findUnique({ where: { key: id } }))?.value;
    if (!token || token.companyId !== conversa.portalClientId || token.telefone !== conversa.telefoneE164 || !(Date.parse(token.expiraEm) > agora.getTime())) throw recusar();
    const contatoAtual = async () => {
      await conferirAcesso();
      const contato = await client.contatoWhatsapp.findFirst({ where: { id: token.contatoId, portalClientId: token.companyId, telefoneE164: token.telefone, ativo: true, optInEm: { not: null } } });
      if (!contato) throw recusar();
      return contato;
    };
    const conferirGuia = async (guideId, hash, versao = null) => {
      await contatoAtual();
      const g = await client.guide.findFirst({ where: { id: guideId, portalClientId: token.companyId, competencia: token.competencia, liberadaCliente: true, status: 'PROCESSED' } });
      if (!g || (versao && versaoPagamentoGuia(g) !== versao) || g.baixada || g.clienteConfirmouEm || g.paymentStatus === 'PAID' || (g.hash || null) !== (hash || null)) throw recusar();
      return g;
    };
    const guia = await conferirGuia(token.guideId, token.hash, token.versaoPagamento);
    guiaDoPedido = guia;
    const company = await client.portalClient.findUnique({ where: { id: token.companyId }, select: { municipio: true, razao: true } });
    const feriados = await client.feriado.findMany({});
    const vencimento = calendarioAvisosGuia(guia.vencimento, feriados, company?.municipio)?.vencimento;
    if (!vencimento || vencimento >= hojeSaoPaulo(agora)) throw recusar();
    const manual = !canGuideRecalculate(guia);
    const chaveLegada = chaveOrigemRecalculo(guia);
    const key = manual ? chaveOrigemRecalculo(guia, true) : chaveLegada;
    const value = { status: 'RESERVADO', guideId: guia.id, companyId: token.companyId, competencia: guia.competencia, tipo: guia.tipo, hash: guia.hash || null, vencimento: guia.vencimento, versaoPagamento: versaoPagamentoGuia(guia), mensagemId: mensagem.id, criadoEm: agora.toISOString() };
    if (manual) {
      const anterior = (await client.appSetting.findUnique({ where: { key } }))?.value;
      const legado = (await client.appSetting.findUnique({ where: { key: chaveLegada } }))?.value;
      if (anterior || legado) {
        const prova = anterior?.status === 'ENCAMINHADO_CONTADOR' && anterior.suporteId
          ? await client.encaminhamentoSuporte.findFirst({ where: { id: anterior.suporteId, conversaId: conversa.id } }) : null;
        await texto(prova ? 'O pedido desta versão já está registrado com o contador. Ele retornará por aqui.'
          : 'Há uma tentativa anterior que precisa de conferência pelo escritório. Não foi possível confirmar um novo encaminhamento.', 'repetido');
        return { tratado: true, acao: 'ATUALIZAR_GUIA', repetido: true, pendente: !prova };
      }
      await conferirGuia(token.guideId, token.hash, token.versaoPagamento || versaoPagamentoGuia(guia));
      let persistido = false;
      // A reserva, demanda, aviso e pausa compartilham a transação do Menu.
      // Uma rejeição/rollback não deixa uma reserva órfã bloqueando o próximo pedido.
      await encaminhar(`Atualizar guia ${guia.tipo} · ${guia.competencia} · ${guia.id}: atualização pelo contador`, {
        origem: { tipo: 'RECALCULO_GUIA', guideId: guia.id, chave: key },
        aoPersistir: async (tx, suporte) => {
          if (!suporte?.id || suporte.conversaId !== conversa.id) throw Object.assign(new Error('Encaminhamento não comprovado.'), { code: 'ENCAMINHAMENTO_NAO_COMPROVADO' });
          const anterior = (await tx.appSetting.findUnique({ where: { key } }))?.value;
          if (anterior) {
            if (anterior.status !== 'ENCAMINHADO_CONTADOR' || anterior.suporteId !== suporte.id
              || anterior.companyId !== value.companyId || anterior.guideId !== value.guideId || anterior.versaoPagamento !== value.versaoPagamento) {
              throw Object.assign(new Error('Reserva anterior exige conferência.'), { code: 'ENCAMINHAMENTO_NAO_COMPROVADO' });
            }
          } else await tx.appSetting.create({ data: { key, value: { ...value, status: 'ENCAMINHADO_CONTADOR', suporteId: suporte.id } } });
          persistido = true;
        },
      });
      if (!persistido) throw Object.assign(new Error('Encaminhamento não comprovado.'), { code: 'ENCAMINHAMENTO_NAO_COMPROVADO' });
      await texto('Solicitei ao contador a atualização desta guia. Ele vai conferir e retornar por aqui.', 'contador');
      return { tratado: true, acao: 'ATUALIZAR_GUIA', encaminhado: true };
    }
    try { await client.appSetting.create({ data: { key, value } }); reserva = { key, value }; }
    catch (e) {
      if (e.code !== 'P2002') throw e;
      await texto('Esta atualização já foi solicitada. Confira as mensagens desta conversa; se a guia ainda não chegou, o escritório verificará o pedido.', 'repetido');
      return { tratado: true, acao: 'RECALCULAR_GUIA', repetido: true };
    }
    await conferirGuia(token.guideId, token.hash, token.versaoPagamento || versaoPagamentoGuia(guia));
    await texto('Aguarde enquanto atualizamos sua guia.', 'aguarde');
    await conferirGuia(token.guideId, token.hash, token.versaoPagamento || versaoPagamentoGuia(guia));
    const contato = await contatoAtual();
    iniciouRecalculo = true;
    const atualizada = await recalcular(guia, contato, client);
    if (!atualizada?.id) throw recusar();
    const nova = await conferirGuia(atualizada.id, atualizada.hash, versaoPagamentoGuia(atualizada));
    const pdf = carregarPdf ? await carregarPdf(nova) : await (await import('./GuideService.js')).getGuidePdfBuffer(nova);
    if (!pdf?.length) throw Object.assign(new Error('PDF atualizado indisponível.'), { code: 'GUIA_SEM_PDF' });
    const identificacao = identificarGuiaWhatsapp({ empresa: company?.razao, tipoGuia: nova.tipo });
    const nomeArquivo = nomeArquivoDaGuia({ empresa: company.razao, tipoGuia: nova.tipo, competencia: nova.competencia });
    await conferirGuia(nova.id, nova.hash, versaoPagamentoGuia(nova));
    const pagamento = await prepararPagamento({ guide: nova, identificacao, conteudoPdf: pdf, conversa, referencia: key, conferir: () => conferirGuia(nova.id, nova.hash, versaoPagamentoGuia(nova)) }, { client });
    await enviar({ tipo: 'interactive', corpo: `Guia atualizada — ${identificacao}, ${nova.competencia}`, idTurno: `${key}:pdf`,
      documentoGuia: { guideId: nova.id, conteudo: pdf, nomeArquivo, revisao: revisaoDocumentoGuia(nova) },
      chamada: async () => {
        await conferirGuia(nova.id, nova.hash, versaoPagamentoGuia(nova));
        return cloud.enviarGuiaComPagamento({ telefone: conversa.telefoneE164, conteudoPdf: pdf, nomeArquivo, ...pagamento });
      } });
    const botaoConfirmacao = 'altan.payment.confirm.' + randomUUID();
    await client.appSetting.create({ data: { key: botaoConfirmacao, value: { companyId: token.companyId, guideId: nova.id,
      versaoPagamento: versaoConfirmacaoCliente(nova), competencia: nova.competencia || null, hash: nova.hash || null, contatoId: token.contatoId, telefone: token.telefone,
      expiraEm: new Date(agora.getTime() + 7 * 86400000).toISOString() } } });
    const codigo = { status: 'ENVIADO', formato: pagamento.somenteDocumento ? 'PDF_SEM_CODIGO' : 'PDF_E_CODIGO_NA_MESMA_MENSAGEM' };
    const textoConfirmacao = `${identificacao} — ${nova.competencia}\nQuando pagar esta guia, toque em Confirmar pagamento para informar a data.`;
    await enviar({ tipo: 'interactive', corpo: textoConfirmacao, idTurno: `${key}:confirmar`,
      chamada: async () => { await conferirGuia(nova.id, nova.hash, versaoPagamentoGuia(nova)); return cloud.enviarBotoes({ telefone: conversa.telefoneE164,
        texto: textoConfirmacao, botoes: [{ id: botaoConfirmacao, titulo: 'Confirmar pagamento' }] }); } });
    await client.appSetting.update({ where: { key }, data: { value: { ...value, status: codigo.status === 'ENVIADO' ? 'ENVIADO' : 'PARCIAL', guiaAtualizadaId: nova.id, codigo } } });
    return { tratado: true, acao: 'RECALCULAR_GUIA', codigo };
  } catch (e) {
    if (reserva) await client.appSetting.update({ where: { key: reserva.key }, data: { value: { ...reserva.value, status: iniciouRecalculo ? 'CONFERENCIA_NECESSARIA' : 'FALHOU', motivo: e.code || e.codigo || 'RECALCULO_FALHOU' } } });
    if (iniciouRecalculo) await encaminhar(`Atualizar guia ${guiaDoPedido.tipo} · ${guiaDoPedido.competencia} · ${guiaDoPedido.id}: falha automática; conferir antes de repetir.`, { origem: { tipo: 'RECALCULO_GUIA', guideId: guiaDoPedido.id, chave: reserva.key } });
    const resposta = e.code === 'RECALCULO_RECUSADO' ? e.message : iniciouRecalculo
      ? 'Não consegui concluir a entrega da guia atualizada. Avisei o contador para conferir o pedido e retornar por aqui.'
      : traduzirRecusaParaCliente(e).mensagem;
    await texto(resposta, 'falha');
    return { tratado: true, acao: 'RECALCULAR_GUIA', pendente: true };
  }
}

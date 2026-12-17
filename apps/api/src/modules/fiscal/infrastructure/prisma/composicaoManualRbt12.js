import { chaveManualRbt12, erroManualRbt12 } from '../../domain/composicaoManualRbt12.js';
import { lerFontesRbt12 } from './leituraFontesRbt12.js';
import { transacaoCoordenadaFs12 } from './coordenacaoFs12.js';
import { administradorGlobal, avaliarAcessoEmpresaEscritorio } from '../../../identity/public.js';

export function transacionarComposicaoManualRbt12(db, comReserva) {
  return (entrada, executar) => comReserva(entrada, lease => transacaoCoordenadaFs12(db, entrada, async tx => executar({
    autorizar: async e => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${e.autorId} FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "CompanyFirmAccess" WHERE "userId" = ${e.autorId} AND "companyId" = ${e.portalClientId} FOR SHARE`;
      const user = await tx.user.findUnique({ where: { id: e.autorId } });
      const link = await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: e.portalClientId, userId: e.autorId } } });
      if (user?.status !== 'active' || (!administradorGlobal(user) && String(user.accountType || '').toUpperCase() !== 'FIRM'))
        throw erroManualRbt12('RBT12_ACESSO_NEGADO', 'Acesso não autorizado.', 403);
      const acesso = avaliarAcessoEmpresaEscritorio({ user, link, minRole: 'ACCOUNTANT' });
      if (acesso.error) throw erroManualRbt12(acesso.error, 'Acesso não autorizado.', acesso.status);
      await tx.$queryRaw`SELECT id FROM "PortalClient" WHERE id = ${e.portalClientId} FOR SHARE`;
      const portal = await tx.portalClient.findUnique({ where: { id: e.portalClientId } });
      if (!portal?.companyId) throw erroManualRbt12('RBT12_CONTEXTO_PENDENTE', 'Confira o vínculo da empresa.');
      await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${portal.companyId} FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM regime_historico WHERE "companyId" = ${portal.companyId} FOR SHARE`;
    },
    lerFontes: e => lerFontesRbt12(tx, e),
    lerPedido: async e => (await tx.appSetting.findUnique({ where: { key: `${chaveManualRbt12(e)}:pedido:${e.chaveIdempotencia}` } }))?.value,
    conferirSemExecucao: async e => {
      lease.assertActive();
      const snapshot = await tx.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: e.portalClientId, competencia: e.competencia } } });
      const incertas = await tx.serproChamada.count({ where: { portalClientId: e.portalClientId, competencia: e.competencia, status: { in: ['reservada', 'incerta'] } } });
      if (['transmitida', 'transmitindo', 'erro_transmissao'].includes(snapshot?.estado) || incertas)
        throw erroManualRbt12('RBT12_EXECUCAO_PENDENTE', 'Confira a transmissão ou reabra a apuração pelo fluxo próprio antes de alterar a base.', 409);
    },
    inserir: async (e, value) => {
      lease.assertActive();
      const key = chaveManualRbt12(e);
      // Revisão imutável é também a auditoria: autoria, instante, antes e depois.
      await tx.appSetting.create({ data: { key: `${key}:revisao:${value.revisao}`, value } });
      await tx.appSetting.create({ data: { key: `${key}:pedido:${e.chaveIdempotencia}`, value } });
      await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    },
  })));
}

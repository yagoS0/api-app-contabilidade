import { chaveDecisaoRbt12, prefixoDecisoesRbt12, erroDecisaoRbt12 } from '../../domain/decisaoComposicaoRbt12.js';
import { transacaoCoordenadaFs12 } from './coordenacaoFs12.js';
import { administradorGlobal, avaliarAcessoEmpresaEscritorio } from '../../../identity/public.js';

const ler = async (db, key) => (await db.appSetting.findUnique({ where: { key } }))?.value || null;
export async function lerDecisoesRbt12(db, entrada) {
  const rows = await db.appSetting.findMany({ where: { key: { startsWith: prefixoDecisoesRbt12(entrada) } }, orderBy: { key: 'asc' } });
  const atuais = [], historico = [];
  for (const { key, value } of rows) {
    if (!key.startsWith(prefixoDecisoesRbt12(entrada))) continue;
    if (!value || value.portalClientId !== entrada.portalClientId || value.competencia !== entrada.competencia) {
      throw erroDecisaoRbt12('RBT12_REGISTRO_INVALIDO', 'Histórico de decisões indisponível.');
    }
    if (key === chaveDecisaoRbt12(value)) atuais.push(value);
    else if (key === `${chaveDecisaoRbt12(value)}:revisao:${value.revisao}`) historico.push(value);
  }
  return { atuais, historico };
}

export function transacionarDecisaoRbt12(db, comReserva, consultar) {
  return (entrada, executar) => comReserva(entrada, lease => transacaoCoordenadaFs12(db, entrada, async tx => {
    const portas = {
      autorizar: async e => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${e.autorId} FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM "CompanyFirmAccess" WHERE "userId" = ${e.autorId} AND "companyId" = ${e.portalClientId} FOR SHARE`;
        const user = await tx.user.findUnique({ where: { id: e.autorId } });
        const link = await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: e.portalClientId, userId: e.autorId } } });
        if (user?.status !== 'active' || (!administradorGlobal(user) && String(user.accountType || '').toUpperCase() !== 'FIRM')) throw erroDecisaoRbt12('RBT12_ACESSO_NEGADO', 'Acesso não autorizado.', 403);
        const acesso = avaliarAcessoEmpresaEscritorio({ user, link, minRole: 'ACCOUNTANT' });
        if (acesso.error) throw erroDecisaoRbt12(acesso.error, 'Acesso não autorizado.', acesso.status);
        if (!await tx.portalClient.findUnique({ where: { id: e.portalClientId } })) throw erroDecisaoRbt12('RBT12_EMPRESA_AUSENTE', 'Empresa não encontrada.', 404);
      },
      consultar: e => consultar(e, tx),
      lerAtual: e => ler(tx, chaveDecisaoRbt12(e)),
      lerPedido: e => ler(tx, `${chaveDecisaoRbt12(e)}:pedido:${e.chaveIdempotencia}`),
      conferirSemExecucao: async e => {
        lease.assertActive();
        const snapshot = await tx.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: e.portalClientId, competencia: e.competencia } } });
        const incertas = await tx.serproChamada.count({ where: { portalClientId: e.portalClientId, competencia: e.competencia, status: { in: ['reservada', 'incerta'] } } });
        if (['transmitindo', 'erro_transmissao'].includes(snapshot?.estado) || incertas) throw erroDecisaoRbt12('RBT12_EXECUCAO_PENDENTE', 'Concilie a execução em andamento ou incerta antes de alterar a base.');
      },
      inserir: async (e, value) => {
        lease.assertActive();
        const key = chaveDecisaoRbt12(e);
        await tx.appSetting.create({ data: { key: `${key}:revisao:${value.revisao}`, value } });
        await tx.appSetting.create({ data: { key: `${key}:pedido:${e.chaveIdempotencia}`, value } });
        await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      },
    };
    return executar(portas);
  }));
}

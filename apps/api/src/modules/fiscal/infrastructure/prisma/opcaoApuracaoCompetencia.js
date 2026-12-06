import { chaveOpcao, erroOpcao, resolverOpcao } from '../../domain/opcaoApuracaoCompetencia.js';
import { evidenciaOpcaoApuracao } from '../documentos/evidenciaOpcaoApuracao.js';
import { transacaoCoordenadaFs12 } from './coordenacaoFs12.js';
import { administradorGlobal, avaliarAcessoEmpresaEscritorio } from '../../../identity/public.js';
const ler = async (db, key) => (await db.appSetting.findUnique({ where: { key } }))?.value || null;
export async function lerOpcaoPersistida(db, entrada) {
  return resolverOpcao(entrada, await ler(db, chaveOpcao(entrada)));
}
export async function lerConsultaOpcao(db, entrada) {
  const [atual, rows, cadastro, circular, portal] = await Promise.all([
    ler(db, chaveOpcao(entrada)), db.appSetting.findMany({ where: { key: { startsWith: `${chaveOpcao(entrada)}:revisao:` } }, orderBy: { createdAt: 'desc' } }),
    db.cadastroFiscal.findUnique({ where: { portalClientId: entrada.portalClientId }, select: { regimeApuracao: true } }),
    db.companyMonthlyCircular.findUnique({ where: { portalClientId_competencia: entrada } }),
    db.portalClient.findUnique({ where: { id: entrada.portalClientId }, select: { id: true } }),
  ]);
  if (!portal) throw erroOpcao('OPCAO_EMPRESA_AUSENTE', 'Empresa não encontrada.', 404);
  return { atual, legado: cadastro?.regimeApuracao, historico: rows.map(r => resolverOpcao(entrada, r.value)), sugestao: evidenciaOpcaoApuracao(circular, entrada) };
}
export function transacionarOpcao(db, comReserva) {
  return (entrada, executar) => comReserva(entrada, lease => transacaoCoordenadaFs12(db, entrada, async tx => {
    const portas = {
      autorizar: async e => {
        // Mesma política e travas de identidade empresarial utilizadas pela declaração FS12.
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${e.autorId} FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM "CompanyFirmAccess" WHERE "userId" = ${e.autorId} AND "companyId" = ${e.portalClientId} FOR SHARE`;
        const user = await tx.user.findUnique({ where: { id: e.autorId } });
        const link = await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: e.portalClientId, userId: e.autorId } } });
        if (user?.status !== 'active' || (!administradorGlobal(user) && String(user.accountType || '').toUpperCase() !== 'FIRM')) throw erroOpcao('OPCAO_ACESSO_NEGADO', 'Acesso não autorizado.', 403);
        const acesso = avaliarAcessoEmpresaEscritorio({ user, link, minRole: 'ACCOUNTANT' });
        if (acesso.error) throw erroOpcao(acesso.error, 'Acesso não autorizado.', acesso.status);
        if (!await tx.portalClient.findUnique({ where: { id: e.portalClientId } })) throw erroOpcao('OPCAO_EMPRESA_AUSENTE', 'Empresa não encontrada.', 404);
      },
      lerAtual: e => ler(tx, chaveOpcao(e)),
      lerPedido: e => ler(tx, `${chaveOpcao(e)}:pedido:${e.chaveIdempotencia}`),
      conferirSemExecucao: async e => {
        lease.assertActive();
        const snapshot = await tx.apuracaoSnapshot.findUnique({ where: { portalClientId_competencia: { portalClientId: e.portalClientId, competencia: e.competencia } } });
        const incertas = await tx.serproChamada.count({ where: { portalClientId: e.portalClientId, competencia: e.competencia, status: { in: ['reservada','incerta'] } } });
        if (['transmitindo','erro_transmissao'].includes(snapshot?.estado) || incertas) throw erroOpcao('OPCAO_EXECUCAO_PENDENTE', 'Concilie a execução em andamento ou incerta antes de alterar a opção.');
      },
      inserir: async (e, value) => {
        lease.assertActive();
        const key = chaveOpcao(e);
        await tx.appSetting.create({ data: { key: `${key}:revisao:${value.revisao}`, value } });
        await tx.appSetting.create({ data: { key: `${key}:pedido:${e.chaveIdempotencia}`, value } });
        await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      },
    };
    return executar(portas);
  }));
}

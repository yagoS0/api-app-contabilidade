import {coordenarEscopoFs12,serializacaoFs12} from './coordenacaoFs12.js';
import { createHash } from 'node:crypto';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { administradorGlobal, avaliarAcessoEmpresaEscritorio } from '../../../identity/public.js';
import { interpretarContextoMensalFs12 } from '../../domain/contextoMensalFs12.js';
import { erroFs12 } from '../../domain/serieManualFs12.js';
import { revalidarFontesFs12 } from './fontesFs12.js';
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' && !(value instanceof Date)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const escopo = ({ portalClientId, companyId, competencia }) => ({ portalClientId, companyId, competencia });

export function criarPersistenciaFs12(db = prisma, {coordenacaoExterna=false, conferirFontes=revalidarFontesFs12} = {}) {
  return { transacionar: async (executar, { escrita }) => {
    // Retry local de serialização: sem transporte, somente transação de confirmação.
    // Replay relê autorização e idempotência; revisão antiga continua conflito.
    for (let tentativa = 0; ; tentativa++) {
      try {
        return await db.$transaction(async tx => {
          let escopoCoordenado=null;
          return executar({
          hash, agora: () => new Date().toISOString(),
          autorizar: async ({ autorId, portalClientId, competencia }) => {
            if(escrita && !coordenacaoExterna){
              const scope=JSON.stringify([portalClientId,competencia]);
              if(escopoCoordenado && escopoCoordenado!==scope)throw erroFs12('FS12_ESCOPO_TRANSACAO_INVALIDO','Confirme uma empresa e competência por operação.',409);
              if(!escopoCoordenado){await coordenarEscopoFs12(tx,{autorId,portalClientId,competencia});escopoCoordenado=scope;}
            }
            if (escrita) {
              await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${autorId} FOR SHARE`;
              await tx.$queryRaw`SELECT id FROM "CompanyFirmAccess" WHERE "userId" = ${autorId} AND "companyId" = ${portalClientId} FOR SHARE`;
            }
            const user = await tx.user.findUnique({ where: { id: autorId }, select: { role: true, status: true, accountType: true } });
            if (!user || user.status !== 'active' || (!administradorGlobal(user) && String(user.accountType || '').trim().toUpperCase() !== 'FIRM'))
              throw erroFs12('FS12_ACESSO_NEGADO', 'Acesso não autorizado.', 403);
            const link = administradorGlobal(user) ? null : await tx.companyFirmAccess.findUnique({ where: { companyId_userId: { companyId: portalClientId, userId: autorId } } });
            const acesso = avaliarAcessoEmpresaEscritorio({ user, link, minRole: 'ACCOUNTANT' });
            if (acesso.error) throw erroFs12(acesso.error, 'Acesso não autorizado.', acesso.status);
          },
          lerContexto: async ({ portalClientId, competencia }) => {
            if (escrita) await tx.$queryRaw`SELECT id FROM "PortalClient" WHERE id = ${portalClientId} FOR SHARE`;
            const portal = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { companyId: true } });
            if (!portal?.companyId) return null;
            if (escrita) {
              await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${portal.companyId} FOR SHARE`;
              await tx.$queryRaw`SELECT id FROM regime_historico WHERE "companyId" = ${portal.companyId} FOR SHARE`;
            }
            const company = await tx.company.findUnique({ where: { id: portal.companyId }, select: {
              id: true, dataAbertura: true, regimeHistorico: { orderBy: { id: 'asc' }, select: {
                id: true, companyId: true, regime: true, vigenciaInicio: true, vigenciaFim: true, updatedAt: true,
              } },
            } });
            if (!company) return null;
            return { ...interpretarContextoMensalFs12(company, competencia),
              cadastro: JSON.parse(JSON.stringify(company)) };
          },
          lerHistorico: async entrada => {
            const rows = await tx.apuracaoFs12Revisao.findMany({ where: escopo(entrada), orderBy: { revisao: 'desc' }, include: { autor: { select: { name: true } } } });
            if (!rows.length) return rows;
            const provas = await tx.appSetting.findMany({ where: { key: { in: rows.map(r => `fs12_fontes_revisao:${r.id}`) } }, select: { key: true, value: true } });
            return rows.map(r => {
              const prova = provas.find(p => p.key === `fs12_fontes_revisao:${r.id}`)?.value;
              if (!prova) return r;
              if (prova.revisaoFs12Id !== r.id || prova.portalClientId !== r.portalClientId || prova.competencia !== r.competencia)
                throw erroFs12('FS12_CALCULO_CONFLITO', 'O vínculo histórico das fontes é incompatível.', 409);
              return { ...r, conferenciaFontes: { origem: prova.origem, selecao: prova.selecao, documentos: prova.documentos, fontesHash: prova.fontesHash } };
            });
          },
          lerUltima: entrada => tx.apuracaoFs12Revisao.findFirst({ where: escopo(entrada), orderBy: { revisao: 'desc' }, include: { autor: { select: { name: true } } } }),
          lerComando: entrada => tx.apuracaoFs12Revisao.findFirst({ where: { ...escopo(entrada), chaveIdempotencia: entrada.chaveIdempotencia }, include: { autor: { select: { name: true } } } }),
          inserir: data => tx.apuracaoFs12Revisao.create({ data, include: { autor: { select: { name: true } } } }),
          conferirFontes: async (entrada, meses) => {
            if (!conferirFontes) throw erroFs12('FS12_FONTES_INDISPONIVEIS', 'Recarregue as fontes antes de confirmar.', 409);
            return conferirFontes(tx, entrada, entrada.fontes, meses);
          },
          registrarFontes: async (revisao, prova) => tx.appSetting.create({ data: {
            key: `fs12_fontes_revisao:${revisao.id}`, value: JSON.parse(JSON.stringify({ ...prova, revisaoFs12Id: revisao.id,
              revisaoFs12: revisao.revisao, autorId: revisao.autorId, confirmadoEm: revisao.confirmadoEm,
              serieHash: revisao.serieHash, contextoRevisao: revisao.contextoRevisao })),
          } }),
          validarFontes: async revisao => {
            const registro = await tx.appSetting.findUnique({ where: { key: `fs12_fontes_revisao:${revisao.id}` } });
            if (!registro) return;
            const p = registro.value;
            if (!conferirFontes || p.versao !== 1 || p.origem !== 'CONFERENCIA_HUMANA_DOCUMENTAL'
              || p.revisaoFs12 !== revisao.revisao || p.autorId !== revisao.autorId
              || p.revisaoFs12Id !== revisao.id || p.portalClientId !== revisao.portalClientId
              || p.competencia !== revisao.competencia || p.serieHash !== revisao.serieHash || p.contextoRevisao !== revisao.contextoRevisao)
              throw erroFs12('FS12_CALCULO_CONFLITO', 'Confira novamente as fontes vinculadas à folha.', 409);
            const atual = await conferirFontes(tx, revisao, p.selecao, p.meses);
            if (!atual.resultado.completa || atual.fontesHash !== p.fontesHash || hash(atual.resultado.serie) !== revisao.serieHash)
              throw erroFs12('FS12_CALCULO_CONFLITO', 'As fontes da folha mudaram. Confira uma nova revisão.', 409);
          },
        }); }, { isolationLevel: escrita ? 'Serializable' : 'RepeatableRead' });
      } catch (error) {
        if (serializacaoFs12(error) || error?.code==='P2002') {
          if (tentativa < 2) continue;
          throw erroFs12('FS12_REVISAO_CONFLITO', 'Confirmação concorrente. Recarregue antes de confirmar.', 409);
        }
        throw error;
      }
    }
  } };
}

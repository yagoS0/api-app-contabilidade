import { registrarConfirmacaoManual, consultarPagamentoVinculado } from './lib/confirmacaoManual.js';
import { confirmarPagamentoCliente } from './ConfirmacaoPagamentoClienteService.js';
import { atualizarGuiaComEvidencia, exigirSnapshotGuia, erroGuiaAlterada } from "./atualizarGuiaComEvidencia.js";
import { prisma } from "../../infrastructure/db/prisma.js";
import { SELECT_PARCELAMENTO_DA_GUIA, getGuideNumeroDocumento } from "./guideContract.js";
import { dataDoComprovante, comprovanteParaRegistro } from "./lib/comprovantePagamento.js";

// ⚠⚠ AS REGRAS PURAS SAÍRAM DAQUI EM 27/08/2026 e moram em `lib/recalculoDaGuia.js`.
//
// Elas sempre foram puras — `isGuideOverdue` decide se o SERPRO recebe `GERARDASCOBRANCA17` (DAS de
// cobrança, COM juros e multa) ou `GERARDAS12` —, mas viviam neste arquivo, que carrega o Prisma no
// topo. Resultado: nenhuma delas tinha um único teste, numa decisão que muda o valor a pagar.
//
// ⚠ A REEXPORTAÇÃO NÃO É COSMÉTICA: os cinco importadores (`GuideService`, `routes/firm/index.js`,
// `accountingEntries`, `SerproPaymentConfirmationService`, `SerproPgdasDeclaracaoService`) seguem
// importando daqui, sem uma linha de mudança. Trocar os imports em cinco arquivos junto com a
// extração misturaria refatoração e mudança de comportamento na mesma leitura.
export {
  getGuideDueDate,
  vencimentoDaGuia,
  isGuidePaid,
  isGuideOverdue,
  canGuideConfirmPayment,
  canGuideRecalculate,
  especieDoRecalculo,
  ESPECIE_RECALCULO,
  avisoDeRecalculo,
  leituraDosAcrescimos,
  ACRESCIMOS,
  PREFIXO_DARF_LP,
  traduzirRecusaParaCliente,
} from "./lib/recalculoDaGuia.js";

// O índice pertence à versão consultada. A trava da circular e o CAS da guia
// impedem que uma retificadora receba a intenção de pagamento anterior.
async function atualizarPagamentoDaDeclaracao(guideId, construirDados, esperado, { guiaEsperada, assertActive, guardarComprovante, publicarIndice, abrir } = {}) {
  if (guiaEsperada) {
    try {
      return await prisma.$transaction(async tx => {
        // Bloqueios somente na persistência. A consulta fiscal já terminou.
        await assertActive?.(tx);
        const [empresa] = await tx.$queryRaw`SELECT cnpj FROM "PortalClient" WHERE id = ${guiaEsperada.portalClientId} AND status = 'ATIVA' FOR SHARE`;
        if (!empresa || empresa.cnpj !== guiaEsperada.portalClient?.cnpj) throw erroGuiaAlterada();
        if (esperado) await conferirDeclaracao(tx, esperado);
        await tx.$queryRaw`SELECT id FROM "Guide" WHERE id = ${guideId} FOR UPDATE`;
        const atual = await tx.guide.findUnique({ where: { id: guideId } });
        exigirSnapshotGuia(atual, guiaEsperada);
        if (getGuideNumeroDocumento(atual) !== getGuideNumeroDocumento(guiaEsperada)
            || atual.source !== guiaEsperada.source || atual.storageKey !== guiaEsperada.storageKey
            || atual.sourceFileId !== guiaEsperada.sourceFileId || atual.driveFinalFileId !== guiaEsperada.driveFinalFileId
            || atual.extracted?.ordemDeclaracaoLpPendente) throw erroGuiaAlterada();
        if (esperado) conferirGuiaDas(atual, esperado);
        if (publicarIndice) {
          // Uma negativa do índice não estorna uma baixa, inclusive parcial, nem
          // substitui a evidência que já vincula esta guia à provisão mensal.
          if (atual.paymentStatus === 'PARTIAL' || (abrir && (
            atual.baixada || atual.lancamentoId || atual.paymentStatus === 'PAID'
            || atual.clienteConfirmouEm || atual.paymentConfirmedAt || atual.comprovantePdfFileId
            || await consultarPagamentoVinculado(tx, atual)
          ))) recusarDeclaracao();
        }
        const include = { parcelamento: { select: SELECT_PARCELAMENTO_DA_GUIA } };
        const confirmada = await atualizarGuiaComEvidencia(tx, guideId, construirDados, {
          esperado: guiaEsperada, include,
        });
        await publicarIndice?.(tx, confirmada);
        // Apenas a confirmação vencedora chega ao storage. O vínculo com o PDF
        // será publicado no mesmo commit do pagamento, sob a trava da guia.
        const comprovantePdfFileId = await guardarComprovante?.();
        if (!comprovantePdfFileId) return confirmada;
        return atualizarGuiaComEvidencia(tx, guideId, () => ({ comprovantePdfFileId }), {
          esperado: confirmada, include,
        });
      }, { isolationLevel: 'Serializable' });
    } catch (err) {
      if ((publicarIndice && err.code === 'P2025') || err.code === 'P2034' || err.meta?.code === '40001') throw erroGuiaAlterada();
      throw err;
    }
  }
  if (!esperado) return atualizarGuiaComEvidencia(prisma,guideId,construirDados,{include:{parcelamento:{select:SELECT_PARCELAMENTO_DA_GUIA}}});
  return prisma.$transaction(async tx => {
    await conferirDeclaracao(tx, esperado);
    return atualizarGuiaComEvidencia(tx, guideId, atual => {
      conferirGuiaDas(atual, esperado);
      return construirDados(atual);
    }, { include: { parcelamento: { select: SELECT_PARCELAMENTO_DA_GUIA } } });
  }, { isolationLevel: 'Serializable' });
}

function recusarDeclaracao() {
  throw Object.assign(new Error('Declaração ou guia alterada antes do pagamento.'), { code: 'SN_DAS_CUSTODIA_PENDENTE', status: 409 });
}

async function conferirDeclaracao(tx, esperado) {
  await tx.$queryRaw`SELECT id FROM company_monthly_circulars WHERE "portalClientId"=${esperado.portalClientId} AND competencia=${esperado.competencia} FOR UPDATE`;
  const circular = await tx.companyMonthlyCircular.findUnique({where:{portalClientId_competencia:{portalClientId:esperado.portalClientId,competencia:esperado.competencia}}});
  if (!circular?.pgdasDeclaracaoFileId || circular.pgdasDeclaracaoFileId !== esperado.pgdasDeclaracaoFileId
      || String(circular.pgdasNumeroDeclaracao) !== esperado.numeroDeclaracao) recusarDeclaracao();
}

function conferirGuiaDas(atual, esperado) {
  if (atual.portalClientId !== esperado.portalClientId || atual.competencia !== esperado.competencia
      || atual.hash !== esperado.hash || !esperado.updatedAt || +new Date(atual.updatedAt) !== +new Date(esperado.updatedAt)
      || (esperado.source && atual.source !== esperado.source)
      || (esperado.numeroDocumento && getGuideNumeroDocumento(atual) !== esperado.numeroDocumento)
      || (!(['LOCAL','UPLOAD'].includes(esperado.source) && atual.source === esperado.source)
        && String(atual.extracted?.custodiaDas?.numeroDeclaracao || '') !== esperado.numeroDeclaracao)) recusarDeclaracao();
}

async function updateGuidePaymentStatus(guideId, data) {
  return atualizarGuiaComEvidencia(prisma, guideId, () => data, {
    // A guia atualizada volta para a tela e substitui a linha da listagem. Sem o parcelamento junto,
    // confirmar o pagamento de uma PARCELA rebaixava o rótulo dela para o do DAS do mês — a linha
    // mudava de nome no clique, sem que nada tivesse mudado no banco.
    include: { parcelamento: { select: SELECT_PARCELAMENTO_DA_GUIA } },
  });
}

/**
 * ⚠⚠ `pagoEm` É O DIA EM QUE O DINHEIRO SAIU, E ELE PASSOU A SER PARÂMETRO EM 30/08/2026.
 *
 * > Dono: *"ao clicar em confirmar pagamento, o pagamento foi posto no dia 30 de agosto mesmo não
 * > sendo verdade."*
 *
 * Isto gravava `new Date()` — o instante do CLIQUE. E `paymentConfirmedAt` não é isso: é dele que
 * `FluxoDeCaixaService.linhasDasGuias` tira o **mês** e o **dia** da linha do fluxo.
 *
 * ⚠⚠ **E OS DOIS CHAMADORES JÁ TINHAM A DATA CERTA NA MÃO.** Em `routes/firm/index.js` havia uma
 * variável `dataPagamentoReal` — *"a da arrecadação quando confiável"* — **calculada e nunca
 * usada**; em `routes/firm/accountingEntries.js` é a `dataPagamento` que o contador digitou para
 * gerar a baixa. Medido antes do conserto: das 20 guias pagas com comprovante do SERPRO guardado,
 * **20 divergiam** da data real de arrecadação (`scripts/diag-data-do-pagamento.mjs`).
 *
 * ⚠⚠ **`pagoEm` NULO GRAVA `null`, e isso é deliberado.** Sem comprovante e sem data digitada,
 * ninguém sabe quando o dinheiro saiu — e a guia entra em `semMes` no fluxo, que é "pago, dia
 * desconhecido". Carimbar o relógio para "não deixar o campo vazio" foi exatamente o que produziu
 * as 20 datas erradas.
 *
 * @param {{guideId: string, userId: string, pagoEm?: Date|null}} p
 */
export async function markGuidePaidManual({ db = prisma, esperado, guideId, userId, pagoEm = null, comprovante = null, preservarBaixa = false, provisaoId }) {
  if (db === prisma || !userId) throw erroGuiaAlterada();
  const data = {
    paymentStatus: "PAID",
    paymentStatusSource: "MANUAL",
    paymentConfirmedAt: pagoEm instanceof Date ? pagoEm : null,
    paymentConfirmedByUserId: String(userId),
    serproLastCheckResult: "MANUAL_CONFIRMED",
  };
  await db.$queryRaw`SELECT id FROM "Guide" WHERE id = ${guideId} FOR UPDATE`;
  let anterior;
  const guia = await atualizarGuiaComEvidencia(db, guideId, atual => {
    if (atual.status !== 'PROCESSED' || atual.extracted?.ordemDeclaracaoLpPendente
        || (atual.paymentStatus === 'PAID' && atual.paymentStatusSource !== 'CLIENTE')
        || (preservarBaixa && (atual.baixada || atual.lancamentoId))) throw erroGuiaAlterada();
    anterior = atual;
    return {
      ...data,
      ...(comprovante ? { extracted: { ...(atual.extracted || {}), comprovante: comprovanteParaRegistro(comprovante) } } : {}),
    };
  }, { esperado, include: { parcelamento: { select: SELECT_PARCELAMENTO_DA_GUIA } } });
  await registrarConfirmacaoManual(db, anterior, guia, {
    userId, origem: preservarBaixa ? 'GUIA' : 'BAIXA', provisaoId,
  });
  return guia;
}

// R25: o relato e a baixa real ficam vinculados; PAID sozinho não converte legados.
export async function markGuidePaidByCliente({ guideId, companyId, userId, pagoEm, expectedVersion, eventId, reconfirmaConfirmacaoId }) {
  return confirmarPagamentoCliente({ guideId, companyId, pagoEm, expectedVersion, reconfirmaConfirmacaoId,
    eventId, canal: 'PORTAL', autor: { userId } }, prisma);
}

export async function markGuidePaidBySerpro({ guideId, esperado, guiaEsperada, assertActive, publicarIndice }) {
  const now = new Date();
  return atualizarPagamentoDaDeclaracao(guideId, atual => {
    // O índice positivo da declaração é prova independente. Uma baixa ou
    // confirmação manual anterior conserva a data e a autoria originais.
    if (atual.paymentStatus === 'PAID' && atual.paymentStatusSource === 'MANUAL') {
      return { paymentStatusSource: 'SERPRO', serproLastCheckedAt: now };
    }
    if (atual.baixada || atual.paymentStatus === 'PAID' || atual.clienteConfirmouEm) return { serproLastCheckedAt: now };
    return {
      paymentStatus: 'PAID',
      paymentStatusSource: 'SERPRO',
      serproLastCheckedAt: now,
      serproLastCheckResult: 'NOT_FOUND',
      paymentConfirmedAt: null,
      paymentConfirmedByUserId: null,
    };
  }, esperado, { guiaEsperada, assertActive, publicarIndice });
}

// Q40: pagamento confirmado pelo comprovante oficial (PAGTOWEB/COMPARRECADACAO).
// Diferente de markGuidePaidBySerpro (que usa a heurística "sem débito = pago"): aqui o
// SERPRO devolveu o comprovante de arrecadação, então gravamos paymentConfirmedAt + o PDF.
export async function markGuidePaidByComprovante({ guideId, comprovantePdfFileId = null, comprovante = null, esperado, guiaEsperada, assertActive, guardarComprovante }) {
  const now = new Date();
  return atualizarPagamentoDaDeclaracao(guideId, anterior => ({
    paymentStatus: "PAID",
    paymentStatusSource: "SERPRO",
    // Baixa registrada conserva data/autoria; evidência divergente continua separada.
    ...(anterior.baixada ? {} : { paymentConfirmedAt: dataDoComprovante(comprovante), paymentConfirmedByUserId: null }),
    serproLastCheckedAt: now,
    serproLastSeenAt: now,
    serproLastCheckResult: "COMPROVANTE_FOUND",
    ...(comprovantePdfFileId ? { comprovantePdfFileId } : {}),
    ...(comprovante ? { extracted: { ...(anterior.extracted || {}), comprovante: comprovanteParaRegistro(comprovante) } } : {}),
  }), esperado, { guiaEsperada, assertActive, guardarComprovante });
}

export async function markGuideOverdueBySerpro({ guideId }) {
  const now = new Date();
  return updateGuidePaymentStatus(guideId, {
    paymentStatus: "OVERDUE",
    paymentStatusSource: "SERPRO",
    serproLastCheckedAt: now,
    serproLastSeenAt: now,
    serproLastCheckResult: "FOUND",
  });
}

/**
 * Guia continua EM ABERTO depois de uma consulta ao SERPRO.
 *
 * ⚠⚠ `checkResult` EXISTE PORQUE DUAS COISAS MUITO DIFERENTES CHAMAM ESTA FUNÇÃO, e até 20/08/2026
 * as duas gravavam a MESMA palavra — `"FOUND"`:
 *
 *   · o índice do PGDAS-D respondeu sobre a declaração e disse que o DAS **não consta pago**.
 *     Aí a Receita respondeu de fato, e `"FOUND"` descreve o que aconteceu;
 *   · o PAGTOWEB **não localizou** o comprovante. Aí não houve resposta nenhuma sobre o pagamento —
 *     e gravar `"FOUND"` registra, no banco e na tela, que o SERPRO ENCONTROU algo. Ele não
 *     encontrou. O contador lê esse valor cru na confirmação do próximo clique
 *     (`parcelaBusca.js`: "⚠ Esta guia já foi consultada em … (FOUND)").
 *
 * ⚠ AUSÊNCIA NÃO É PROVA DE NÃO-PAGAMENTO. Comprovante não localizado pode ser atraso de
 * processamento na Receita, número de documento errado, ou documento de outro tipo. Por isso a
 * distinção fica no REGISTRO — o `paymentStatus` continua `OPEN`, que é o estado em que a guia já
 * estava, e nada aqui marca inadimplência.
 */
export async function markGuideOpenBySerpro({ guideId, checkResult = "FOUND", esperado, guiaEsperada, assertActive, recalculo, publicarIndice }) {
  if (recalculo) {
    const { protegerRecalculo } = await import('./protegerRecalculo.js');
    const agora = new Date();
    return prisma.$transaction(tx => atualizarGuiaComEvidencia(tx, guideId, () => ({
      paymentStatus: 'OPEN', paymentStatusSource: 'SERPRO', serproLastCheckedAt: agora,
      serproLastSeenAt: agora, serproLastCheckResult: checkResult,
    }), {
      esperado: recalculo.emitida,
      autorizar: guia => protegerRecalculo(tx, guia, { ...recalculo, apresentada: recalculo.emitida }),
    }), { isolationLevel: 'Serializable' });
  }
  const now = new Date();
  return atualizarPagamentoDaDeclaracao(guideId, atual => atual.baixada || atual.paymentStatus === "PAID" || atual.clienteConfirmouEm ? { serproLastCheckedAt: now } : {
    paymentStatus: "OPEN",
    paymentStatusSource: "SERPRO",
    serproLastCheckedAt: now,
    serproLastSeenAt: now,
    serproLastCheckResult: checkResult,
  }, esperado, { guiaEsperada, assertActive, publicarIndice, abrir: true });
}

/** O que se grava quando o PAGTOWEB não localizou o comprovante. Vocabulário do mock desde sempre. */
export const CHECK_RESULT_NAO_LOCALIZADO = "NAO_LOCALIZADO";

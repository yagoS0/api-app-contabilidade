import { protegerRecalculo } from '../../guides/protegerRecalculo.js';
import { separarPagamentoDarfLp, registrarSubstituicaoLp, travarDocumentoLp, exigirOrdemLp, avisoOrdemLp } from './revisaoDeclaracaoLp.js';
import { conferirDeclaracaoLp, composicaoDeclaracaoLp, erroDeclaracaoLp, composicaoProvisaoLp, TRIBUTOS_PROVISAO_LP } from './provaDeclaracaoLp.js';
import { autorizarEscritaLp } from './autorizarEscritaLp.js';
import { bloquearFechamentoContabil, isMonthClosed, avisosCompetenciaEncerrada, AVISO_GUIA_MES_FECHADO } from '../../accounting/fechamentoContabil.js';
import { atualizarGuiaComEvidencia, exigirSnapshotGuia, erroGuiaAlterada } from '../../guides/atualizarGuiaComEvidencia.js';
import { externaDaGuia } from '../../guides/EntregaExternaGuiaService.js';
import { createHash } from 'node:crypto';
function avisosFechamentoLp(guia) {
  const pendente = guia.extracted?.contabilizacaoPendente;
  if (guia.status !== 'PENDING' || pendente?.motivo !== 'MES_FECHADO') return avisosCompetenciaEncerrada(guia);
  return pendente.competencias.map(competencia => ({
    code:'MES_FECHADO',message:AVISO_GUIA_MES_FECHADO.replace('A guia foi salva', 'A declaração foi salva'),companyId:guia.portalClientId,competencia,guideId:guia.id,
    declaracaoSemDarf:true,
  }));
}
function conferirIdentidadeLp(g, portalClientId, competencia, cnpj) {
  if (!g || g.portalClientId!==portalClientId || g.competencia!==competencia || g.tipo!=='OUTRA' || g.source!=='SERPRO'
      || g.cnpj!==onlyDigits(cnpj) || !['PENDING','PROCESSED'].includes(g.status)) throw erroDeclaracaoLp();
}
// Módulo Fiscal M2 — provisão do Lucro Presumido POR TRIBUTO, a partir da declaração DCTFWeb.
//
// Decisão do contador: a provisão usa o VALOR ORIGINAL (principal) extraído da declaração
// (parseDctfwebDeclaracao), lançado SEPARADAMENTE por tributo (PIS, COFINS, CSLL, IRPJ).
// A guia (DARF) que vier depois com juros/multa é OUTRA tratativa (na baixa).
//
// Reuso: cria uma guia consolidada (tipo OUTRA) com composição = principal por código e
// delega ao generateProvisionsFromGuide, que já gera 1 lançamento PROVISAO por tributo
// (eventType via código: 8109→PIS, 2172→COFINS, 2089→IRPJ, 2372→CSLL) com contas via
// histórico (PENDENTE até o contador preencher). Idempotente por sourceFileId + (guia,evento).

import { prisma } from "../../../infrastructure/db/prisma.js";
import { exigirRegimeLp } from './exigirRegimeLp.js';
import { generateProvisionsFromGuide, transferirProvaContabilLp } from "../../accounting/GuideToProvisionService.js";
import { conferirDocumentoDarfLp, conferirEncargosLp, erroDarfLp, gravarCircularLp } from './circularDeclaracaoLp.js';
import { consultarDeclaracaoCompletaLp, emitirDarfDctfweb } from "../serpro/SerproDctfwebService.js";
import { debitosPorTributo } from './lib/apuracaoPresumido.js';
import { reconciliarLp } from "./LucroPresumidoCalculoService.js";
import { composicaoSomentePrevidenciaria } from "../serpro/parseArrecadacao.js";

const onlyDigits = (v) => String(v || "").replace(/\D+/g, "");
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const chaveLp = (cnpj, competencia) => `serpro:dctfweb:lp:${onlyDigits(cnpj)}:${competencia}`;

// Somente o histórico transacional conserva o artefato substituído. A identidade
// da guia não muda, pois as baixas e os pagamentos continuam vinculados a ela.
function identidadeDocumentoLp(guia) {
  const hashes = new Set(guia.extracted?.documentosDeclaracaoLp?.hashes || []);
  if (guia.hash) hashes.add(guia.hash);
  if (guia.pdfBytes?.length) hashes.add(createHash('sha256').update(guia.pdfBytes).digest('hex'));
  const numeros = new Set(guia.extracted?.documentosDeclaracaoLp?.numeros || []);
  const numero = onlyDigits(guia.extracted?.numeroDocumento);
  if (numero) numeros.add(numero);
  return {hashes:[...hashes],numeros:[...numeros]};
}

function invalidarDocumentoLp(extracted, anterior) {
  const info = identidadeDocumentoLp(anterior);
  const numeros = new Set(extracted.numerosSuperadosLp || []);
  for (const numero of info.numeros) numeros.add(numero);
  delete extracted.documentosDeclaracaoLp;
  extracted.numerosSuperadosLp = [...numeros];
  extracted.darfsSuperadosLp = [...new Set([...(extracted.darfsSuperadosLp || []), ...info.hashes])];
}

function retirarDarfLp(anterior, extracted) {
  invalidarDocumentoLp(extracted, anterior);
  for (const campo of ['numeroDocumento','darfComposicao','linhaDigitavel','hash','uploadHash']) delete extracted[campo];
  return {
    status:'PENDING', pdfBytes:null, hash:null, vencimento:null, sourcePath:null,
    driveFinalFileId:null, storageKey:null, storageProvider:null, storageUrl:null,
    linhaDigitavel:null, linhaDigitavelLidaEm:null, linhaDigitavelMotivo:null, linhaDigitavelValorLidoCentavos:null,
    liberadaCliente:false, liberadaEm:null, liberadaPor:null, emailStatus:null, emailSentAt:null,
    emailLastError:null, emailNextRetryAt:null, emailAttempts:0,
  };
}

async function darfEntregueLp(tx, guia) {
  if (guia.emailSentAt || guia.emailStatus === 'SENT' || guia.liberadaEm || guia.extracted?.entregaComprovadaLp) return true;
  const externa = await externaDaGuia(guia, tx);
  if (externa && externa.arquivoHash === guia.hash) return true;
  // A situação atual de um reenvio não apaga uma tentativa anterior aceita.
  // Registros legados sem digest mantêm o resultado terminal do canal.
  const sucesso = ['enviado','entregue','lido'];
  const tentativa = {status:{in:sucesso},arquivoSha256:{not:null}};
  const hash = guia.hash || (guia.pdfBytes?.length ? createHash('sha256').update(guia.pdfBytes).digest('hex') : null);
  return Boolean(await tx.envioGuia.findFirst({
    where:{guideId:guia.id,canal:{not:'EXTERNO'},OR:[
      ...(hash ? [{historicoTentativas:{some:{status:{in:sucesso},arquivoSha256:hash}}}] : []),
      {status:{in:sucesso},historicoTentativas:{none:tentativa}},
    ]},
    select:{id:true},
  }));
}

function avisosDocumentoLp(guia) {
  if (!guia.extracted?.darfEnviadoSubstituidoLp || guia.emailStatus === 'SENT') return [];
  return [{code:'LP_DARF_ENVIADO_SUBSTITUIDO', message:'A declaração foi retificada. Atualize o DARF já enviado.',
    guideId:guia.id, companyId:guia.portalClientId, competencia:guia.competencia}];
}

// Uma consulta em andamento não pode sobrescrever uma exclusão, retificação ou pagamento concorrente.
export async function provisionarLpDaDeclaracao({portalClientId, competencia, cnpj, evidencia, esperada}) {
  const pc=await exigirRegimeLp(prisma,portalClientId);
  if (onlyDigits(pc.cnpj)!==onlyDigits(cnpj)) throw erroDeclaracaoLp();
  const decl=await conferirDeclaracaoLp(evidencia,{cnpj,competencia});
  const composicao=composicaoDeclaracaoLp(decl.debitos);
  return prisma.$transaction(async tx=>{
    await autorizarEscritaLp(tx,portalClientId);
    await bloquearFechamentoContabil(tx,portalClientId);
    const atualPc=await exigirRegimeLp(tx,portalClientId);
    if (onlyDigits(atualPc.cnpj)!==onlyDigits(cnpj)) throw erroDeclaracaoLp();
    const sourceFileId = chaveLp(cnpj, competencia);
    const anterior = await tx.guide.findUnique({where:{sourceFileId}});
    if (esperada) exigirSnapshotGuia(anterior, esperada);
    if (esperada === null && anterior) throw erroGuiaAlterada();
    const skipped = !composicao.length ? 'sem_debitos'
      : composicaoSomentePrevidenciaria(composicao) ? 'somente_previdenciario' : null;
    // Uma primeira consulta sem DARF LP não cria guia. Em uma retificação,
    // o conjunto vazio ainda precisa reconciliar a declaração anterior.
    if (skipped && !anterior) return {ok:true,skipped,provisao:null,warnings:[]};
    const principalTotal=round2(composicao.reduce((s,c)=>s+c.total,0));
    if (anterior) conferirIdentidadeLp(anterior,portalClientId,competencia,cnpj);
    if (anterior && anterior.extracted?.declaracaoLp?.sha256 !== evidencia.sha256)
      await travarDocumentoLp(tx, anterior);
    const substituida = await registrarSubstituicaoLp(tx, anterior, decl, evidencia);
    if (substituida === null || (!substituida && anterior?.extracted?.ordemDeclaracaoLpPendente)) {
      // Preservar a versão comprovada e os fatos de pagamento. A preparação
      // bloqueia também filas antigas e leituras que não selecionam extracted.
      if (!anterior.extracted.ordemDeclaracaoLpPendente) {
        const entregaComprovadaLp = await darfEntregueLp(tx, anterior);
        await atualizarGuiaComEvidencia(tx, anterior.id, () => ({
          status:'PENDING', liberadaCliente:false, emailNextRetryAt:null,
          extracted:{...anterior.extracted, ordemDeclaracaoLpPendente:true, entregaComprovadaLp},
        }), {esperado:anterior});
      }
      return {ok:true, skipped:'ordem_indefinida', guideId:anterior.id, guideStatus:'PENDING',
        provisao:null, warnings:[avisoOrdemLp(anterior)]};
    }
    if (!substituida && anterior?.extracted?.declaracaoLp) evidencia = anterior.extracted.declaracaoLp;
    const extracted={...anterior?.extracted,integrationSource:'SERPRO_DCTFWEB_LP',sistema:'DCTFWEB',servico:'CONSDECCOMPLETA33',
      numeroRecibo:decl.cabecalho.numeroRecibo,principalTotal,composicao,declaracaoLp:evidencia};
    delete extracted.contabilizacaoPendente;
    delete extracted.ordemDeclaracaoLpPendente;
    const retirar = substituida && (anterior.status==='PROCESSED' || anterior.hash || anterior.pdfBytes?.length || anterior.storageKey || anterior.storageUrl || anterior.driveFinalFileId || anterior.extracted.numeroDocumento || anterior.extracted.documentosDeclaracaoLp);
    if (retirar) {
      if (await darfEntregueLp(tx, anterior)) extracted.darfEnviadoSubstituidoLp = true;
      delete extracted.entregaComprovadaLp;
    }
    // Referência de comparação somente. O valor pago vem da baixa ou comprovante.
    if (anterior && (anterior.paymentStatus === 'PAID' || anterior.baixada || anterior.paymentConfirmedAt
        || anterior.clienteConfirmouEm || anterior.comprovantePdfFileId || anterior.extracted?.comprovante)) {
      if (!extracted.referenciaPagamentoLp) {
        const prova = await conferirDeclaracaoLp(anterior.extracted?.declaracaoLp, anterior);
        extracted.referenciaPagamentoLp = composicaoProvisaoLp(prova.debitos);
      }
    } else if (!extracted.pagamentoAnteriorLp) delete extracted.referenciaPagamentoLp;
    const guide=anterior ? await atualizarGuiaComEvidencia(tx,anterior.id,()=>({
      extracted,...(retirar ? retirarDarfLp(anterior,extracted) : {}),
      ...(retirar || anterior.status==='PENDING' ? {valor:principalTotal} : {}),
    }),{esperado:anterior})
      : await tx.guide.create({data:{portalClientId,competencia,cnpj:onlyDigits(cnpj),tipo:'OUTRA',source:'SERPRO',sourceFileId,
        status:'PENDING',emailStatus:null,paymentStatus:'OPEN',valor:principalTotal,valorOriginal:principalTotal,extracted}});
    const provisao = await generateProvisionsFromGuide({
      guideId:guide.id, tx, autorizarEscrita:db=>autorizarEscritaLp(db,portalClientId),
      ...(substituida ? {tributosAnterioresLp:anterior.extracted.composicao?.map(c=>c.tributo)} : {}),
    });
    if (provisao?.ok === false) throw erroDeclaracaoLp();
    const atual=await tx.guide.findUnique({where:{id:guide.id}});
    return {ok:true,...(skipped ? {skipped} : {}),guideId:guide.id,guideStatus:atual.status,versaoDeclaracao:evidencia.sha256,principalTotal,composicao,provisao,warnings:[...avisosFechamentoLp(atual), ...avisosDocumentoLp(atual), ...(provisao.warnings || [])]};
  },{isolationLevel:'ReadCommitted'});
}
/**
 * Captura o Lucro Presumido de uma competência: consulta a Declaração Completa DCTFWeb,
 * parseia os débitos (principal por código) e gera a provisão por tributo + o split na circular.
 * @param {Object} opts { portalClientId, competencia }
 */
/**
 * Aplica na guia o que o DARF (`GERARGUIA31`) devolveu: valor, vencimento, PDF, nº do documento e
 * o acréscimo REAL por tributo (juros/multa — a declaração traz só o principal).
 *
 * ⚠ EXTRAÍDA de `capturarLpDaCompetencia` em 27/08/2026 para o RECÁLCULO reusá-la. Duas cópias
 * divergiriam, e a divergência sairia como guia com PDF novo e valor velho — ou o contrário.
 *
 * ⚠ `valorOriginal` NÃO é tocado, aqui nem lá: ele guarda o principal da PRIMEIRA captura, e é o
 * que permite comparar depois quanto de acréscimo entrou.
 */
async function aplicarDarfNaGuia({ portalClientId, competencia, guideId, darf, esperado, contatoId, recalculo }) {
  const { hash, composicao } = await conferirDocumentoDarfLp(darf);
  return prisma.$transaction(async tx=>{
    await bloquearFechamentoContabil(tx,portalClientId);
    const g=await tx.guide.findUnique({where:{id:guideId}});
    const pc=await exigirRegimeLp(tx,portalClientId);
    conferirIdentidadeLp(g,portalClientId,competencia,pc.cnpj);
    if(esperado) exigirSnapshotGuia(g,esperado);
    if (recalculo) await protegerRecalculo(tx, g, recalculo);
    await autorizarEscritaLp(tx,portalClientId,{guia:g,contatoId});
    exigirOrdemLp(g);
    const numero = onlyDigits(darf.numeroDocumento);
    if (g.extracted?.darfsSuperadosLp?.includes(hash)
        || (g.extracted?.numerosSuperadosLp?.length && (!numero || g.extracted.numerosSuperadosLp.includes(numero)))) throw erroDarfLp();
    if (g.status === 'PROCESSED' && g.hash !== hash) await travarDocumentoLp(tx, g);
    if(darf.cnpj!==onlyDigits(pc.cnpj) || darf.competencia!==competencia) throw erroDarfLp();
    const decl = g.extracted?.declaracaoLp ? await conferirDeclaracaoLp(g.extracted.declaracaoLp, g) : null;
    const encargos = conferirEncargosLp(decl?.debitos ?? [], composicao);
    const pagamento = await separarPagamentoDarfLp(tx, g, hash, numero);
    const dados = { ...g.extracted };
    if (pagamento.paymentStatus === 'OPEN') {
      delete dados.comprovante;
      dados.pagamentoAnteriorLp = true;
    }
    const atual=await atualizarGuiaComEvidencia(tx,guideId,()=>({
      ...pagamento,
      valor:darf.valor??g.valor,...(darf.vencimento?{vencimento:new Date(darf.vencimento)}:{}),
      pdfBytes:darf.pdfBuffer,hash,status:'PROCESSED',emailStatus:g.status==='PENDING'?'PENDING':g.emailStatus,
      extracted:{...dados,documentosDeclaracaoLp:identidadeDocumentoLp(g),numeroDocumento:darf.numeroDocumento,darfComposicao:composicao},
    }),{esperado:g});
    if (decl && !g.extracted.contabilizacaoPendente && !await isMonthClosed(portalClientId, competencia, tx)) {
      await gravarCircularLp(tx, portalClientId, competencia, decl.debitos, encargos);
    }
    return atual;
  },{isolationLevel:'ReadCommitted'});
}
/**
 * ⚠⚠ REEMITIR A DARF DO PRESUMIDO — o "Recalcular" da guia do LP.
 *
 * UMA chamada paga (`GERARGUIA31`), não duas: a declaração (`CONSDECCOMPLETA33`) NÃO é consultada
 * de novo. Recalcular pede a GUIA outra vez; a apuração declarada não mudou.
 *
 * ⚠⚠ AQUI A FALHA NÃO É BEST-EFFORT. Na captura, o DARF é opcional — a provisão já aconteceu e o
 * fluxo segue. Aqui, emitir o DARF É a ação: engolir o erro devolveria "recalculado" sobre uma guia
 * que ninguém tocou, e o contador mandaria ao cliente a guia velha achando que é a nova.
 *
 * ⚠⚠ E NÃO ESTÁ CONFIRMADO que o `GERARGUIA31` devolva a DARF com juros e multa quando ela está
 * vencida — o PGDAS-D tem serviço próprio para isso (`GERARDASCOBRANCA17`); a DCTFWeb, até onde
 * este repositório sabe, tem um só. Por isso a `composicao` volta CRUA para quem chamou, e quem lê
 * o que ela diz é `leituraDosAcrescimos` — que tem três respostas, e nunca chama ilegível de
 * "sem acréscimos".
 */
export async function reemitirDarfLp({ portalClientId, competencia, guideId, contatoId, recalculo }) {
  const pc = await exigirRegimeLp(prisma, portalClientId);
  if (!pc?.cnpj) {
    const e = new Error("portal_company_not_found");
    e.code = "PORTAL_COMPANY_NOT_FOUND";
    throw e;
  }
  const esperado=await prisma.guide.findUnique({where:{id:guideId}});
  conferirIdentidadeLp(esperado,portalClientId,competencia,pc.cnpj);
  await autorizarEscritaLp(prisma,portalClientId,{guia:esperado,contatoId});
  exigirOrdemLp(esperado);
  if (recalculo) await protegerRecalculo(prisma, esperado, recalculo);
  if (esperado.extracted?.declaracaoLp) {
    const decl = await conferirDeclaracaoLp(esperado.extracted.declaracaoLp, esperado);
    const composicao = composicaoDeclaracaoLp(decl.debitos);
    if (!composicao.length || composicaoSomentePrevidenciaria(composicao)) throw erroDeclaracaoLp();
  }
  const darf = await emitirDarfDctfweb({ contribuinteCnpj: pc.cnpj, competencia });
  const emitida = await aplicarDarfNaGuia({ portalClientId, competencia, guideId, darf, esperado, contatoId, recalculo });
  if (recalculo) recalculo.emitida = emitida;
  return {
    guideId,
    valor: darf.valor,
    vencimento: darf.vencimento,
    numeroDocumento: darf.numeroDocumento,
    // ⚠ CRUA, de propósito — a leitura dos acréscimos é regra, e mora em `lib/recalculoDaGuia.js`.
    composicao: darf.composicao,
  };
}

export async function capturarLpDaCompetencia({ portalClientId, competencia }) {
  const pc = await exigirRegimeLp(prisma, portalClientId);
  await autorizarEscritaLp(prisma,portalClientId);
  const esperada = await prisma.guide.findUnique({where:{sourceFileId:chaveLp(pc.cnpj, competencia)}});
  const decl = await consultarDeclaracaoCompletaLp({ contribuinteCnpj: pc.cnpj, competencia });
  const provisao = await provisionarLpDaDeclaracao({
    portalClientId,
    competencia,
    cnpj: pc.cnpj,
    evidencia: decl.evidencia,
    esperada,
  });

  if (provisao.skipped === 'ordem_indefinida') {
    return {ok:true, skipped:provisao.skipped, debitos:[], provisao, reconciliacao:null, warnings:provisao.warnings};
  }

  // Emite o DARF (guia a pagar) — dá o nº do documento (p/ confirmar pagamento via PAGTOWEB)
  // e os juros/multa REAIS (a declaração traz só o principal). Best-effort: se não emitir
  // (ex.: nada a pagar / já pago), a provisão já foi feita e o fluxo segue.
  let darf = null;
  function avisarDocumentoInvalido() {
    if (provisao.guideStatus === 'PENDING') provisao.warnings.push({
      code:'LP_DARF_DOCUMENTO_INVALIDO',
      message:'Declaração válida. O DARF não pôde ser validado e está indisponível.',
      guideId:provisao.guideId, companyId:portalClientId, competencia,
    });
  }
  const esperado=provisao?.guideId ? await prisma.guide.findUnique({where:{id:provisao.guideId}}) : null;
  if (provisao?.guideId && !provisao.skipped) {
    if (!esperado || esperado.extracted?.declaracaoLp?.sha256 !== provisao.versaoDeclaracao) throw erroGuiaAlterada();
    await autorizarEscritaLp(prisma,portalClientId);
    try {
      darf = await emitirDarfDctfweb({ contribuinteCnpj: pc.cnpj, competencia });
    } catch (err) {
      if (['GUIA_DOCUMENTO_INVALIDO','LP_DARF_DOCUMENTO_INVALIDO'].includes(err.code)) {
        if (provisao.guideStatus !== 'PENDING' && err.code === 'LP_DARF_DOCUMENTO_INVALIDO') throw err;
        avisarDocumentoInvalido();
      }
    }
  }
  if (darf && provisao?.guideId) {
    try {
      const atual=await aplicarDarfNaGuia({ portalClientId, competencia, guideId: provisao.guideId, darf, esperado });
      provisao.guideStatus=atual.status;
      provisao.warnings=[...avisosFechamentoLp(atual), ...avisosDocumentoLp(atual), ...(provisao.provisao.warnings || [])];
    } catch (err) {
      if (provisao.guideStatus !== 'PENDING' || !['GUIA_DOCUMENTO_INVALIDO','LP_DARF_DOCUMENTO_INVALIDO'].includes(err.code)) throw err;
      avisarDocumentoInvalido();
    }
  }

  // Reconciliação (alerta, não bloqueia): calculado (notas × presunção) × débito da DCTFWeb.
  const debitosDctfweb = debitosPorTributo(decl.debitos
    .filter(d => TRIBUTOS_PROVISAO_LP.includes(d.tributo))
    .map(d => ({ tributo: d.tributo, total: d.debitoApurado })));
  const reconciliacao = await reconciliarLp({ portalClientId, competencia, debitosDctfweb }).catch(() => null);

  return { ok: true, cabecalho: decl.cabecalho, debitos: decl.debitos, totais: decl.totais, provisao, reconciliacao, warnings:provisao.warnings || [] };
}

// A rota já autorizou e travou a guia, recusou baixa, pagamento, exportação e
// fechamento e gravou a versão CANCELLED. A declaração não foi excluída.
export async function prepararRecuperacaoDarfLp(tx, anterior, derivadas) {
  const { portalClientId, competencia, cnpj, sourceFileId, extracted } = anterior;
  conferirIdentidadeLp(anterior, portalClientId, competencia, cnpj);
  const pc = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { cnpj: true } });
  if (onlyDigits(pc?.cnpj) !== cnpj || sourceFileId !== `serpro:dctfweb:lp:${cnpj}:${competencia}`
      || anterior.status !== 'PROCESSED' || anterior.parcelamentoId) throw erroDeclaracaoLp();
  const decl = await conferirDeclaracaoLp(extracted.declaracaoLp, anterior);
  const composicao = composicaoDeclaracaoLp(decl.debitos);
  const principalTotal = round2(composicao.reduce((s, c) => s + c.total, 0));
  const nova = await tx.guide.create({ data: {
    portalClientId, competencia, cnpj, sourceFileId, source:'SERPRO', tipo:'OUTRA',
    status:'PENDING', emailStatus:null, valor:principalTotal, valorOriginal:anterior.valorOriginal,
    extracted:{
      integrationSource:'SERPRO_DCTFWEB_LP', sistema:'DCTFWEB', servico:'CONSDECCOMPLETA33',
      declaracaoLp:extracted.declaracaoLp, numeroRecibo:decl.cabecalho.numeroRecibo, composicao, principalTotal,
      documentosDeclaracaoLp:identidadeDocumentoLp(anterior), entregaComprovadaLp:await darfEntregueLp(tx, anterior),
      numerosSuperadosLp:extracted.numerosSuperadosLp, darfsSuperadosLp:extracted.darfsSuperadosLp, darfEnviadoSubstituidoLp:extracted.darfEnviadoSubstituidoLp,
      guiaAnteriorLp:anterior.id, contabilizacaoPendente:extracted.contabilizacaoPendente,
    },
  } });
  const movidas = await tx.accountingEntry.updateMany({
    where:{id:{in:derivadas.map(e=>e.id)},sourceGuideId:anterior.id,portalClientId,competencia,tipo:'PROVISAO',
      status:{not:'EXPORTADO'},statusPagamento:{not:'PAGO'},baixas:{none:{}}},
    data:{sourceGuideId:nova.id},
  });
  if (movidas.count !== derivadas.length) throw erroGuiaAlterada();
  await transferirProvaContabilLp(tx, anterior, nova);
  return nova.id;
}

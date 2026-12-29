import { conferirDeclaracaoLp, composicaoDeclaracaoLp, erroDeclaracaoLp, composicaoProvisaoLp, TRIBUTOS_PROVISAO_LP } from './provaDeclaracaoLp.js';
import { autorizarEscritaLp } from './autorizarEscritaLp.js';
import { bloquearFechamentoContabil, isMonthClosed, AVISO_GUIA_MES_FECHADO } from '../../accounting/fechamentoContabil.js';
import { atualizarGuiaComEvidencia, exigirSnapshotGuia } from '../../guides/atualizarGuiaComEvidencia.js';
import { validarDocumentoIdentificacao } from '../../guides/validarDocumentoIdentificacao.js';
const avisosLp = guia => guia?.extracted?.contabilizacaoPendente?.motivo === 'MES_FECHADO'
  ? (guia.extracted.contabilizacaoPendente.competencias || [guia.competencia]).map(competencia=>({code:'MES_FECHADO',message:AVISO_GUIA_MES_FECHADO,companyId:guia.portalClientId,competencia,guideId:guia.id})) : [];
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
import { generateProvisionsFromGuide } from "../../accounting/GuideToProvisionService.js";
import { gravarAcrescimoCircular } from "../circularAcrescimos.js";
import { consultarDeclaracaoCompletaLp, emitirDarfDctfweb } from "../serpro/SerproDctfwebService.js";
import { debitosPorTributo } from './lib/apuracaoPresumido.js';
import { reconciliarLp } from "./LucroPresumidoCalculoService.js";
import { composicaoSomentePrevidenciaria } from "../serpro/parseArrecadacao.js";

// Código de receita → chave do tributo na circular.acrescimos.
const CODIGO_TRIBUTO = { "8109": "PIS", "2172": "COFINS", "2089": "IRPJ", "2372": "CSLL" };

const onlyDigits = (v) => String(v || "").replace(/\D+/g, "");
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// O DARF pode refletir apenas o saldo. Somente a declaração comprova o principal.
// Sem novo DARF, ou para tributo ausente dele, mantemos os encargos já conhecidos.
async function gravarCircularLp(tx, portalClientId, competencia, debitos, itens = []) {
  const linhas = composicaoProvisaoLp(debitos);
  if (!linhas.length) return;
  const circular = await tx.companyMonthlyCircular.upsert({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    create: { portalClientId, competencia }, update: {},
  });
  const valores = {};
  for (const { tributo, total } of linhas) {
    const anterior = circular.acrescimos?.[tributo];
    const documentos = (itens || []).filter(it => CODIGO_TRIBUTO[onlyDigits(it.codigo).slice(0, 4)] === tributo);
    if (!documentos.length && Number(anterior?.principal) === total) continue;
    const encargo = campo => documentos.length
      ? documentos.reduce((s, item) => round2(s + round2(item[campo])), 0)
      : anterior?.[campo] ?? 0;
    valores[tributo] = { principal: total, juros: encargo('juros'), multa: encargo('multa') };
  }
  if (Object.keys(valores).length) await gravarAcrescimoCircular({ client: tx, portalClientId, competencia, valores });
}

/**
 * Cria/atualiza a guia LP (composição = principal por código) e gera a provisão por tributo.
 *
 * @param {Object} opts
 * @param {string} opts.portalClientId
 * @param {string} opts.competencia  YYYY-MM
 * @param {string} opts.cnpj
 * @param {Array}  opts.debitos      saída de parseDctfwebDeclaracao().debitos
 *                                   ({ codigoReceita, tributo, descricao, debitoApurado })
 * @param {string|Date|null} [opts.vencimento]
 * @param {number|null} [opts.darfTotal]  total do DARF (com juros/multa), se já emitido — só p/ guide.valor
 * @param {string|null} [opts.numeroRecibo]
 */
export async function provisionarLpDaDeclaracao({portalClientId, competencia, cnpj, evidencia}) {
  const pc=await exigirRegimeLp(prisma,portalClientId);
  if (onlyDigits(pc.cnpj)!==onlyDigits(cnpj)) throw erroDeclaracaoLp();
  const decl=await conferirDeclaracaoLp(evidencia,{cnpj,competencia});
  const composicao=composicaoDeclaracaoLp(decl.debitos);
  return prisma.$transaction(async tx=>{
    await autorizarEscritaLp(tx,portalClientId);
    await bloquearFechamentoContabil(tx,portalClientId);
    const atualPc=await exigirRegimeLp(tx,portalClientId);
    if (onlyDigits(atualPc.cnpj)!==onlyDigits(cnpj)) throw erroDeclaracaoLp();
    if (!composicao.length) return {ok:true,skipped:'sem_debitos',provisao:null,warnings:[]};
    if (composicaoSomentePrevidenciaria(composicao)) return {ok:true,skipped:'somente_previdenciario',provisao:null,warnings:[]};
    const principalTotal=round2(composicao.reduce((s,c)=>s+c.total,0));
    const sourceFileId=`serpro:dctfweb:lp:${onlyDigits(cnpj)}:${competencia}`;
    const anterior=await tx.guide.findUnique({where:{sourceFileId}});
    if (anterior) conferirIdentidadeLp(anterior,portalClientId,competencia,cnpj);
    // Uma declaração diferente não torna o DARF anterior correspondente por presunção.
    if (anterior?.pdfBytes?.length && anterior.extracted?.declaracaoLp?.sha256!==evidencia.sha256) {
      const comprovada=await conferirDeclaracaoLp(anterior.extracted?.declaracaoLp,{cnpj,competencia});
      if (comprovada.cabecalho.numeroRecibo!==decl.cabecalho.numeroRecibo || JSON.stringify(comprovada.debitos)!==JSON.stringify(decl.debitos)) throw erroDeclaracaoLp();
      evidencia=anterior.extracted.declaracaoLp;
    }
    const extracted={...anterior?.extracted,integrationSource:'SERPRO_DCTFWEB_LP',sistema:'DCTFWEB',servico:'CONSDECCOMPLETA33',
      numeroRecibo:decl.cabecalho.numeroRecibo,principalTotal,composicao,declaracaoLp:evidencia};
    const guide=anterior ? await atualizarGuiaComEvidencia(tx,anterior.id,()=>({extracted}),{esperado:anterior})
      : await tx.guide.create({data:{portalClientId,competencia,cnpj:onlyDigits(cnpj),tipo:'OUTRA',source:'SERPRO',sourceFileId,
        status:'PENDING',emailStatus:null,paymentStatus:'OPEN',valor:principalTotal,valorOriginal:principalTotal,extracted}});
    const provisao=await generateProvisionsFromGuide({guideId:guide.id,tx,autorizarEscrita:db=>autorizarEscritaLp(db,portalClientId)});
    if (provisao?.skipped!=='MES_FECHADO') {
      await gravarCircularLp(tx, portalClientId, competencia, decl.debitos);
    }
    const atual=await tx.guide.findUnique({where:{id:guide.id}});
    return {ok:true,guideId:guide.id,guideStatus:atual.status,principalTotal,composicao,provisao,warnings:avisosLp(atual)};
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
async function aplicarDarfNaGuia({ portalClientId, competencia, guideId, darf, esperado, contatoId }) {
  const hash=await validarDocumentoIdentificacao({},darf.pdfBuffer);
  return prisma.$transaction(async tx=>{
    await bloquearFechamentoContabil(tx,portalClientId);
    const g=await tx.guide.findUnique({where:{id:guideId}});
    const pc=await exigirRegimeLp(tx,portalClientId);
    conferirIdentidadeLp(g,portalClientId,competencia,pc.cnpj);
    if(esperado) exigirSnapshotGuia(g,esperado);
    await autorizarEscritaLp(tx,portalClientId,{guia:g,contatoId});
    if(darf.cnpj!==onlyDigits(pc.cnpj) || darf.competencia!==competencia) throw erroDeclaracaoLp();
    const atual=await atualizarGuiaComEvidencia(tx,guideId,()=>({
      valor:darf.valor??g.valor,...(darf.vencimento?{vencimento:new Date(darf.vencimento)}:{}),
      pdfBytes:darf.pdfBuffer,hash,status:'PROCESSED',emailStatus:g.status==='PENDING'?'PENDING':g.emailStatus,
      extracted:{...g.extracted,numeroDocumento:darf.numeroDocumento,darfComposicao:darf.composicao},
    }),{esperado:g});
    if (g.extracted?.declaracaoLp && !await isMonthClosed(portalClientId, competencia, tx)) {
      const decl = await conferirDeclaracaoLp(g.extracted.declaracaoLp, g);
      await gravarCircularLp(tx, portalClientId, competencia, decl.debitos, darf.composicao?.itens);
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
export async function reemitirDarfLp({ portalClientId, competencia, guideId, contatoId }) {
  const pc = await exigirRegimeLp(prisma, portalClientId);
  if (!pc?.cnpj) {
    const e = new Error("portal_company_not_found");
    e.code = "PORTAL_COMPANY_NOT_FOUND";
    throw e;
  }
  const esperado=await prisma.guide.findUnique({where:{id:guideId}});
  conferirIdentidadeLp(esperado,portalClientId,competencia,pc.cnpj);
  await autorizarEscritaLp(prisma,portalClientId,{guia:esperado,contatoId});
  const darf = await emitirDarfDctfweb({ contribuinteCnpj: pc.cnpj, competencia });
  await aplicarDarfNaGuia({ portalClientId, competencia, guideId, darf, esperado, contatoId });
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
  const decl = await consultarDeclaracaoCompletaLp({ contribuinteCnpj: pc.cnpj, competencia });
  const provisao = await provisionarLpDaDeclaracao({
    portalClientId,
    competencia,
    cnpj: pc.cnpj,
    evidencia: decl.evidencia,
    numeroRecibo: decl.cabecalho?.numeroRecibo,
  });

  // Emite o DARF (guia a pagar) — dá o nº do documento (p/ confirmar pagamento via PAGTOWEB)
  // e os juros/multa REAIS (a declaração traz só o principal). Best-effort: se não emitir
  // (ex.: nada a pagar / já pago), a provisão já foi feita e o fluxo segue.
  let darf = null;
  const esperado=provisao?.guideId ? await prisma.guide.findUnique({where:{id:provisao.guideId}}) : null;
  if (provisao?.guideId) {
    await autorizarEscritaLp(prisma,portalClientId);
    try {
      darf = await emitirDarfDctfweb({ contribuinteCnpj: pc.cnpj, competencia });
    } catch { /* ignore */ }
  }
  if (darf && provisao?.guideId) {
    const atual=await aplicarDarfNaGuia({ portalClientId, competencia, guideId: provisao.guideId, darf, esperado });
    provisao.guideStatus=atual.status;provisao.warnings=avisosLp(atual);
  }

  // Reconciliação (alerta, não bloqueia): calculado (notas × presunção) × débito da DCTFWeb.
  const debitosDctfweb = debitosPorTributo(decl.debitos
    .filter(d => TRIBUTOS_PROVISAO_LP.includes(d.tributo))
    .map(d => ({ tributo: d.tributo, total: d.debitoApurado })));
  const reconciliacao = await reconciliarLp({ portalClientId, competencia, debitosDctfweb }).catch(() => null);

  return { ok: true, cabecalho: decl.cabecalho, debitos: decl.debitos, totais: decl.totais, provisao, reconciliacao, warnings:provisao.warnings || [] };
}

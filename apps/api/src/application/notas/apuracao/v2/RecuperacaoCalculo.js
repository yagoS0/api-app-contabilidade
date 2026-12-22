import { lerFontesRbt12 } from '../../../../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { resolverOpcaoDaCompetencia } from '../../../../composition/opcaoApuracaoCompetencia.js';
import { hashCalculo, validarCalculoConfirmado } from "./CalculoConfirmado.js";
import { parseRetornoSimulacao } from '../../../fiscal/serpro/PgdasSimulacaoService.js';

const documento = value => String(value || "").replace(/\D/g, "");
const copia = value => JSON.parse(JSON.stringify(value));
const indisponivel = motivo => ({ calculoRecuperavel: null, calculoRecuperacaoMotivo: motivo });
const numeroValido = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;

// Não refaz a simulação nem troca o formulário confirmado por sugestões atuais.
export function recuperarCalculo(snapshot, dadosAtuais = {}) {
  if (!snapshot) return indisponivel(null);
  if (snapshot.estado === 'transmitida') return projetarFormularioTransmitido(snapshot, dadosAtuais);
  if (!["calculada", "fechada"].includes(snapshot.estado)) return indisponivel("O estado atual da apuração não permite recuperar um cálculo para fechamento ou transmissão.");
  if (!numeroValido(snapshot.dasSimuladoSerpro)) return indisponivel("O resultado salvo não possui um valor válido de DAS simulado.");
  let vinculo;
  try {
    vinculo = validarCalculoConfirmado(snapshot, {
      portalClientId: dadosAtuais.portalClientId, competencia: dadosAtuais.competencia,
      calculoId: snapshot.idempotencyKey,
    });
  } catch {
    return indisponivel("Não foi possível comprovar a integridade do cálculo salvo. Confira os dados antes de calcular novamente.");
  }
  if (vinculo.origemCalculo === 'AUTOMATICO_SIMPLES' && dadosAtuais.preparacaoAtual?.hash !== vinculo.preparacaoAutomatica?.hash) return indisponivel('A prova do preparo automático não foi confirmada. Confira a tentativa antes de continuar.');
  const salvo = { dasValor: Number(snapshot.dasSimuladoSerpro), rbt12: numeroValido(snapshot.rbt12) ? Number(snapshot.rbt12) : null,
    formulario: copia(vinculo.formulario), estado: snapshot.estado, calculadoEm: snapshot.updatedAt || null };
  const apenasLeitura = motivo => ({ ...indisponivel(motivo), calculoSalvo: salvo });
  if (!vinculo.contextoOrigem) return apenasLeitura("Resultado salvo disponível para consulta. Não pode fechar ou transmitir: a correspondência com os dados atuais não foi comprovada neste cálculo antigo.");
  const atual = dadosAtuais.contextoOrigem;
  if (!atual || atual.versao !== 1 || vinculo.contextoOrigem.versao !== 1 || !/^[a-f0-9]{64}$/.test(atual.hash || "")) {
    return apenasLeitura("Resultado salvo disponível para consulta. Não foi possível conferir os dados fiscais atuais para liberar fechamento ou transmissão.");
  }
  const cnpj = documento(dadosAtuais.cnpj);
  if (!cnpj || cnpj !== documento(vinculo.contribuinteCnpj) || cnpj !== documento(atual.contribuinteCnpj)
    || dadosAtuais.regimeApuracao !== vinculo.formulario.regimeApuracao || atual.regimeApuracao !== vinculo.formulario.regimeApuracao
    || hashCalculo(atual) !== hashCalculo(vinculo.contextoOrigem)) {
    return apenasLeitura("Resultado salvo disponível para consulta. Os dados fiscais mudaram desde a simulação; confira e calcule novamente antes de fechar ou transmitir.");
  }
  const retorno = snapshot.simulacaoSerpro?.raw == null ? null : parseRetornoSimulacao({ dados: snapshot.simulacaoSerpro.raw });
  const tributosValidos = Array.isArray(retorno?.tributos) && retorno.tributos.length > 0 && retorno.tributos.every(t => t.codigo != null && numeroValido(t.valor))
    && Math.round(retorno.dasValor * 100) === Math.round(salvo.dasValor * 100);
  return { calculoRecuperavel: { calculoId: vinculo.calculoId, dasValor: salvo.dasValor, rbt12: salvo.rbt12,
    intencao: vinculo.reaberturaReferencia ? 'RETIFICACAO' : 'ORIGINAL',
    tributos: tributosValidos ? retorno.tributos : null,
    formulario: salvo.formulario, estado: salvo.estado }, calculoRecuperacaoMotivo: null };
}

// Consulta histórica da revisão efetivamente transmitida, nunca um token para agir.
// Mudanças posteriores nas notas não substituem o formulário dessa declaração.
function projetarFormularioTransmitido(snapshot, dadosAtuais) {
  const motivo = 'Formulário transmitido indisponível: identidade ou revisão não comprovada.';
  const recusado = () => ({ ...indisponivel(motivo), formularioTransmitido: null });
  try {
    const vinculo = validarCalculoConfirmado(snapshot, {
      portalClientId: dadosAtuais.portalClientId, competencia: dadosAtuais.competencia,
      calculoId: snapshot.idempotencyKey,
    });
    const transmissao = snapshot.simulacaoSerpro?._portalTransmissao;
    const evidencia = transmissao?.evidencia;
    const cnpj = documento(dadosAtuais.cnpj);
    if (snapshot.portalClientId !== dadosAtuais.portalClientId || snapshot.competencia !== dadosAtuais.competencia
      || cnpj.length !== 14 || documento(vinculo.contribuinteCnpj) !== cnpj
      || transmissao?.resultado !== 'TRANSMITIDA' || evidencia?.origem !== 'ALTAN'
      || documento(evidencia.contribuinteCnpj) !== cnpj || evidencia.competencia !== snapshot.competencia
      || !String(snapshot.numeroDeclaracao || '').trim()
      || evidencia.numeroDeclaracao !== snapshot.numeroDeclaracao) return recusado();
    return { ...indisponivel(null), formularioTransmitido: {
      portalClientId: snapshot.portalClientId, competencia: snapshot.competencia,
      revisao: vinculo.calculoId, numeroDeclaracao: snapshot.numeroDeclaracao,
      formulario: copia(vinculo.formulario), rbt12: numeroValido(snapshot.rbt12) ? Number(snapshot.rbt12) : null,
    } };
  } catch { return recusado(); }
}

// Fingerprint exclusivamente local; não consulta SERPRO, não atualiza caches e não usa memória
// da última competência como prova do formulário. Os lançamentos de folha são evidência de mudança,
// não uma substituição da base digitada pelo contador.
export async function contextoOrigemCalculo(args, db = prisma) { return contextoComDocumentos(args, db); }
async function contextoComDocumentos({ portalClientId, competencia }, db) {
  if (!portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(competencia))) throw new Error("Contexto de cálculo inválido.");
  const [ano, mes] = competencia.split("-").map(Number);
  const gte = new Date(Date.UTC(ano, mes - 13, 1));
  const lt = new Date(Date.UTC(ano, mes, 1));
  const pas = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(ano, mes - 13 + i, 1));
    return d.toISOString().slice(0, 7);
  });
  const ler = async tx => {
    const portal = await tx.portalClient.findUnique({ where: { id: portalClientId }, select: { cnpj: true, companyId: true } });
    if (!portal) throw new Error("Empresa não encontrada para conferir o cálculo.");
    const [cadastro, company, notas, rbt, folha] = await Promise.all([
      tx.cadastroFiscal.findUnique({ where: { portalClientId }, select: { regime: true, regimeApuracao: true, dataOpcaoSN: true, cnaePrincipal: true, cnaesSecundarios: true, sublimiteICMSISS: true, usaFatorR: true, forcarTipoReceitaPorCnae: true, perfilAtividades: true } }),
      portal.companyId ? tx.company.findUnique({ where: { id: portal.companyId }, select: { cnpj: true, regimeTributario: true, optanteSimples: true, simplesDataOpcao: true, cnaePrincipal: true, cnaesSecundarios: true } }) : null,
      tx.portalInvoice.findMany({ where: { clientId: portalClientId, papel: "EMIT", statusEfetivo: "autorizada", competencia: { gte, lt } }, select: { id: true, competencia: true, total: true, itens: { select: { id: true, valor: true, tipoReceita: true, flagST: true, flagMonofasico: true, flagExportacao: true } } } }),
      lerFontesRbt12(tx, { portalClientId, competencia }),
      tx.accountingEntry.findMany({ where: { portalClientId, tipo: "FOLHA", competencia: { in: pas } }, select: { id: true, competencia: true, lines: { select: { tipo: true, valor: true, conta: true } } } }),
    ]);
    const ordenar = lista => [...lista].sort((a, b) => hashCalculo(a).localeCompare(hashCalculo(b)));
    // Cache e instante de leitura não são fatos fiscais; uma nova key invalida conservadoramente.
    // Consulta só relê o manifesto; cálculo/preparo validam e vinculam o conteúdo consumido.
    if (!rbt?.manifesto) throw new Error('Manifesto RBT12 indisponível.');
    const rbtMaterial = { manifesto: rbt.manifesto };
    const fatos = copia({ portalClientId, competencia, portal, cadastro, company, notas, rbt: rbtMaterial, folha });
    const opcao = await resolverOpcaoDaCompetencia({ portalClientId, competencia }, tx);
    // Ausência mantém o fingerprint legado para consulta; nova revisão é fato aditivo.
    if (opcao.comprovada) fatos.opcaoApuracao = { valor: opcao.valor, revisao: opcao.revisao, pedidoHash: opcao.pedidoHash };
    fatos.notas = ordenar(fatos.notas.map(n => ({ ...n, itens: ordenar(n.itens) })));
    fatos.folha = ordenar(fatos.folha.map(e => ({ ...e, lines: ordenar(e.lines) })));
    if (Array.isArray(fatos.rbt?.detalhePorMes)) fatos.rbt.detalhePorMes = ordenar(fatos.rbt.detalhePorMes);
    for (const fonte of [fatos.cadastro, fatos.company]) if (fonte?.cnaesSecundarios) fonte.cnaesSecundarios.sort();
    return { versao: 1, hash: hashCalculo(fatos), fontesDocumentoPa: rbt.fontesDocumentoPa || [], hashSemDocumentoPa: rbt.manifestoSemDocumentoPa ? hashCalculo({ ...fatos, rbt: { manifesto: rbt.manifestoSemDocumentoPa } }) : null, manifestoRbt12: rbt.manifesto, contribuinteCnpj: documento(portal.cnpj), regimeApuracao: opcao.comprovada ? opcao.valor : cadastro?.regimeApuracao || "COMPETENCIA" };
  };
  return db.$transaction ? db.$transaction(ler, { isolationLevel: "RepeatableRead" }) : ler(db);
}

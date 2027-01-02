import { isDeepStrictEqual } from 'node:util';
import { getGuidePdfBuffer } from '../../../modules/guides/public.js';
import { validarDocumentoIdentificacao, identidadeDarf } from '../../guides/validarDocumentoIdentificacao.js';
import { parseArrecadacaoComposicao } from '../serpro/parseArrecadacao.js';
import { identificarTributoDctfweb, tributoPorCodigoDctfweb } from '../serpro/parseDctfwebDeclaracao.js';
import { composicaoDeclaracaoLp, composicaoProvisaoLp, TRIBUTOS_PROVISAO_LP } from './provaDeclaracaoLp.js';
import { gravarAcrescimoCircular } from '../circularAcrescimos.js';

const mensagensLp = {
  LP_LANCAMENTO_MANUAL:'Lançamento manual ou alterado pelo contador preservado. Confira a provisão.',
  LP_VINCULO_NAO_COMPROVADO:'Vínculo com a declaração não comprovado. Confira os lançamentos antes de alterar.',
  LP_DIVERGENCIA_CONTABIL:'O principal declarado difere dos lançamentos contábeis. Confira as provisões.',
  LP_DECLARACAO_NAO_COMPROVADA:'Não foi possível comprovar a declaração. Confira o documento.',
  LP_ORDEM_DECLARACAO_INDEFINIDA:'Não foi possível identificar a declaração vigente.',
  MES_FECHADO:'Competência contábil encerrada. A atualização das provisões permanece pendente.',
  LP_DIFERENCA_PAGAMENTO:'A declaração mudou. O pagamento foi preservado. Confira as diferenças por tributo.',
  LP_DIFERENCA_EXPORTACAO:'A declaração mudou. Os lançamentos exportados foram preservados. Confira as diferenças por tributo.',
};
export function avisosDiferencaLp(guia, codigos) {
  const contexto = {companyId:guia.portalClientId, competencia:guia.competencia, guideId:guia.id};
  return (codigos || []).map(code => ({...contexto,code,message:mensagensLp[code]}));
}
// A declaração prova o principal. O DARF pode conter apenas parte do saldo,
// mas cada linha e seus encargos precisam pertencer ao mesmo código declarado.
export function erroDarfLp() {
  return Object.assign(new Error('DARF incompatível com a declaração vigente. Confira a identidade e a composição dos tributos.'),
    {code:'LP_DARF_DOCUMENTO_INVALIDO',status:409});
}

const onlyDigits = v => String(v ?? '').replace(/\D/g, '');

// A emissão e a reconciliação usam exatamente a mesma prova do documento.
// Em replay, o validador também confere o digest esperado da guia.
export async function conferirDocumentoDarfLp(darf, guia = {}) {
  let textoDarf;
  const hash = await validarDocumentoIdentificacao(guia, darf.pdfBuffer, {conferirTexto:texto => {
    textoDarf = texto;
    const identidade = identidadeDarf(texto);
    const numero = onlyDigits(darf.numeroDocumento);
    const campos = [...texto.matchAll(/n[uú]mero\s+do\s+documento\s*:?\s*(\S*)/gi)];
    if (!identidade.cnpj || identidade.cnpj !== darf.cnpj || identidade.competencia !== darf.competencia
        || numero.length < 6 || !/^[0-9.\-/]+$/.test(String(darf.numeroDocumento).trim()) || !campos.length
        || campos.some(([,v]) => !/^[0-9.\-/]+$/.test(v) || onlyDigits(v) !== numero))
      throw erroDarfLp();
  }});
  const composicao = parseArrecadacaoComposicao(textoDarf, { estritoLp: true });
  // Confirmar contra os bytes que serão guardados. O retorno do serviço
  // não substitui a prova do PDF nem pode mudar a alocação dos encargos.
  if (!isDeepStrictEqual(composicao.itens, darf.composicao?.itens ?? [])
      || (darf.composicao?.totais != null && !isDeepStrictEqual(composicao.totais, darf.composicao.totais))
      || (composicao.itens.length && composicao.totais.total !== darf.valor)) throw erroDarfLp();
  return { hash, composicao };
}

export async function encargosSalvosLp(guia, debitos) {
  if (guia.status === 'PENDING' && !guia.extracted?.darfComposicao) return new Map();
  if (guia.status !== 'PROCESSED' || !guia.hash) throw erroDarfLp();
  const pdfBuffer = guia.pdfBytes?.length ? guia.pdfBytes : await getGuidePdfBuffer(guia);
  const { composicao } = await conferirDocumentoDarfLp({
    pdfBuffer, cnpj:guia.cnpj, competencia:guia.competencia, valor:Number(guia.valor),
    numeroDocumento:guia.extracted.numeroDocumento, composicao:guia.extracted.darfComposicao,
  }, guia);
  return conferirEncargosLp(debitos, composicao);
}

const centavos = valor => {
  if (!Number.isFinite(valor) || valor < 0 || !Number.isSafeInteger(Math.round(valor * 100))
      || Math.round(valor * 100) / 100 !== valor) throw erroDarfLp();
  return Math.round(valor * 100);
};

export function conferirEncargosLp(debitos, composicao) {
  const encargos = new Map();
  if (composicao == null) return encargos;
  const { itens, totais } = composicao;
  if (!Array.isArray(itens) || (itens.length && !totais)) throw erroDarfLp();

  const declarados = new Map();
  for (const {codigo, tributo, total} of composicaoDeclaracaoLp(debitos)) {
    if (!tributo || tributoPorCodigoDctfweb(codigo) !== tributo) throw erroDarfLp();
    declarados.set(codigo, (declarados.get(codigo) ?? 0) + centavos(total));
  }
  const somas = {principal:0, multa:0, juros:0, total:0};
  for (const item of itens) {
    const codigo = item?.codigo;
    const tributo = identificarTributoDctfweb(codigo, item?.denominacao);
    if (!tributo || !declarados.has(codigo) || (item.tributo != null && item.tributo !== tributo)) throw erroDarfLp();
    const principal = centavos(item.principal), multa = centavos(item.multa), juros = centavos(item.juros);
    const total = principal + multa + juros;
    if (principal > declarados.get(codigo) || centavos(item.total) !== total) throw erroDarfLp();
    declarados.set(codigo, declarados.get(codigo) - principal);
    somas.principal += principal;
    somas.multa += multa;
    somas.juros += juros;
    somas.total += total;
    const acumulado = encargos.get(tributo) ?? {juros:0, multa:0};
    acumulado.juros += juros;
    acumulado.multa += multa;
    encargos.set(tributo, acumulado);
  }
  if (totais != null && Object.keys(somas).some(k => centavos(totais[k]) !== somas[k])) throw erroDarfLp();
  return encargos;
}

// O DARF pode refletir apenas o saldo. Somente a declaração comprova o principal.
// Sem novo DARF, ou para tributo ausente dele, mantemos os encargos já conhecidos.
export async function gravarCircularLp(tx, portalClientId, competencia, debitos, encargos, anteriores = []) {
  const linhas = composicaoProvisaoLp(debitos);
  if (!linhas.length && !anteriores.length) return;
  const circular = await tx.companyMonthlyCircular.upsert({
    where: { portalClientId_competencia: { portalClientId, competencia } },
    create: { portalClientId, competencia }, update: {},
  });
  const remover = TRIBUTOS_PROVISAO_LP.filter(t => anteriores.includes(t) && circular.acrescimos?.[t] != null && !linhas.some(l => l.tributo === t));
  const valores = {};
  for (const { tributo, total } of linhas) {
    const anterior = circular.acrescimos?.[tributo];
    const registrado = encargos.get(tributo);
    if (!registrado && Number(anterior?.principal) === total) continue;
    valores[tributo] = {
      principal: total,
      juros: registrado ? registrado.juros / 100 : anterior?.juros ?? 0,
      multa: registrado ? registrado.multa / 100 : anterior?.multa ?? 0,
    };
  }
  if (remover.length || Object.keys(valores).length) {
    const gravada = await gravarAcrescimoCircular({ client: tx, portalClientId, competencia, valores, remover });
    if (!gravada) throw new Error("Não foi possível reconciliar a Circular da declaração LP.");
  }
}

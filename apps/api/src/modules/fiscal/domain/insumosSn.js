import { erroGrupo, montarEstabelecimentosGrupo } from './grupoEstabelecimentosPgdas.js';
import { politicaCalculoSimples, calcularFatorRContextual } from './politicaCalculoSimples.js';

export const recusarSn = (code = 'SN_INSUMOS_INCOMPATIVEIS') => { throw erroGrupo(code, 'Confira a composição, as fontes e a revisão fiscal antes de calcular.'); };
// Catálogo vigente lido pelo adaptador; o formulário não decide o anexo.
export function resolverAnexosSn({ atividades, catalogo, insumos, rbt, competencia }) {
  const numero = a => ({ I: 1, II: 2, III: 3, IV: 4, V: 5 })[a] ?? Number(a);
  return atividades.map(a => {
    const vigente = catalogo.find(c => String(c.idAtividade) === String(a.idAtividade));
    if (!vigente || !['INTERNO', 'EXTERNO'].includes(vigente.mercado)) recusarSn('SN_ATIVIDADE_NAO_COMPROVADA');
    if ((a.mercado != null && a.mercado !== vigente.mercado)
      || (a.sujeitoFatorR != null && a.sujeitoFatorR !== vigente.sujeitoFatorR)
      || (a.anexoImplicito != null && a.anexoImplicito !== vigente.anexoImplicito)) recusarSn('SN_ATIVIDADE_DIVERGENTE');
    const outro = vigente.mercado === 'INTERNO' ? 'valorExterno' : 'valorInterno';
    if (a[outro] !== undefined && centavosSn(a[outro]) !== 0) recusarSn('SN_MERCADO_DIVERGENTE');
    let anexo = vigente.anexoImplicito;
    if (vigente.sujeitoFatorR) {
      const meses = rbt?.politica?.competencias;
      const inicioAtividade = rbt?.evidencia?.contextoTributario?.inicioAtividade;
      const folhas = insumos.filter(i => i.natureza === 'FOLHA');
      if (!inicioAtividade || !meses?.length || folhas.length !== meses.length
        || meses.some(m => folhas.filter(f => f.mes === m).length !== 1)) recusarSn('SN_FATOR_R_BASE_NAO_COMPROVADA');
      const soma = natureza => {
        const total = insumos.filter(i => i.natureza === natureza).reduce((s, i) => s + i.valor, 0);
        if (!Number.isSafeInteger(total)) recusarSn('SN_TOTAL_FORA_DO_LIMITE');
        return total / 100;
      };
      anexo = calcularFatorRContextual({ folha12m: soma('FOLHA'), rbt12: soma('RECEITA'), competencia, inicioAtividade }).anexoDecidido;
    }
    if (![1, 2, 3, 4, 5].includes(numero(anexo))) recusarSn('SN_ANEXO_NAO_COMPROVADO');
    if (a.anexo != null && numero(a.anexo) !== numero(anexo)) recusarSn('SN_ANEXO_DIVERGENTE');
    return { ...a, mercado: vigente.mercado, sujeitoFatorR: vigente.sujeitoFatorR, anexoImplicito: vigente.anexoImplicito, anexo };
  });
}
export function centavosSn(valor) {
  if (!['number', 'string'].includes(typeof valor) || String(valor).trim() === '') recusarSn();
  const n = Number(valor), c = Math.round(n * 100);
  if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(c) || Math.abs(n * 100 - c) > 0.000001) recusarSn();
  return c;
}

// A janela vem do motor vigente; este contrato não cria outra regra fiscal.
export function insumosMensaisSn({ rbt, folhas = [], competencia, portalClientId, provaFs12 }) {
  if (!rbt?.elegivelCalculo || !rbt.manifesto || !Array.isArray(rbt.politica?.competencias)
    || !Array.isArray(rbt.detalhePorMes) || !Array.isArray(folhas)) recusarSn('SN_JANELA_NAO_COMPROVADA');
  const meses = rbt.politica.competencias;
  if (competencia) {
    const inicioAtividade = rbt.evidencia?.contextoTributario?.inicioAtividade;
    if (!inicioAtividade || rbt.evidencia?.competencia !== competencia || rbt.evidencia?.portalClientId !== portalClientId) recusarSn('SN_JANELA_NAO_COMPROVADA');
    const politica = politicaCalculoSimples({ competencia, inicioAtividade });
    if (politica.versao !== rbt.politica.versao || JSON.stringify(politica.competencias) !== JSON.stringify(meses)) recusarSn('SN_JANELA_NAO_COMPROVADA');
    if (provaFs12 && (folhas.length !== meses.length || provaFs12.serie.length !== meses.length
      || meses.some(m => !provaFs12.serie.some(f => f.mes === m)))) recusarSn('SN_FS12_JANELA_INCOMPATIVEL');
  }
  if (new Set(meses).size !== meses.length || rbt.detalhePorMes.length !== meses.length) recusarSn();
  const linhas = [];
  for (const mes of meses) {
    const encontrados = rbt.detalhePorMes.filter(m => m.pa === mes);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || encontrados.length !== 1) recusarSn();
    const evidencia = rbt.evidencia?.meses?.find(m => m.pa === mes);
    const fonte = evidencia && rbt.politica.fase === 'PRIMEIRO_PERIODO'
      ? { ...evidencia, receitaAtual: rbt.evidencia.receitaAtual } : evidencia;
    if (!fonte || (fonte.motivos || []).length || (!fonte.fonteId && !fonte.manual?.autorId && !rbt.evidencia?.receitaAtual)) recusarSn('SN_FONTE_NAO_COMPROVADA');
    for (const [mercado, campo] of [['INTERNO', 'valorInterno'], ['EXTERNO', 'valorExterno']]) {
      linhas.push({ mes, natureza: 'RECEITA', mercado, valor: centavosSn(encontrados[0][campo]), fonte });
    }
  }
  for (const folha of folhas) {
    const mes = String(folha.pa);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || !meses.includes(mes) || linhas.some(l => l.mes === mes && l.natureza === 'FOLHA')) recusarSn();
    const valor = centavosSn(folha.valor);
    if (provaFs12 && provaFs12.serie.find(f => f.mes === mes)?.valorCentavos !== valor) recusarSn('SN_FS12_OBSOLETA');
    const fonte = provaFs12 ? { ...folha, origem: 'MANUAL_APURACAO', portalClientId: provaFs12.portalClientId,
      companyId: provaFs12.companyId, competencia: provaFs12.competencia, revisaoId: provaFs12.revisaoFs12Id,
      revisao: provaFs12.revisaoFs12, contextoHash: provaFs12.contextoHash, politicaVersao: provaFs12.politicaVersao } : folha;
    linhas.push({ mes, natureza: 'FOLHA', mercado: 'NAO_APLICAVEL', valor, fonte });
  }
  return linhas;
}

export function parcelasLocaisSn({ grupoEstabelecimentos, atividades, totaisEstabelecimentos, totaisConsolidados, competencia, semMovimento = false }) {
  montarEstabelecimentosGrupo({ grupoEstabelecimentos, atividades, totaisEstabelecimentos, totaisConsolidados, competencia });
  return grupoEstabelecimentos.estabelecimentos.map(m => {
    const total = totaisEstabelecimentos.find(t => String(t.cnpj).replace(/\D/g, '') === m.cnpj);
    const parcelas = atividades.filter(a => String(a.cnpjEstabelecimento).replace(/\D/g, '') === m.cnpj).flatMap(a => {
      const anexo = ({ I: 1, II: 2, III: 3, IV: 4, V: 5 })[a.anexo] ?? Number(a.anexo);
      if (!Number.isInteger(anexo) || anexo < 1 || anexo > 5) recusarSn('SN_ANEXO_NAO_COMPROVADO');
      return [['INTERNO', 'valorInterno'], ['EXTERNO', 'valorExterno']].filter(([, campo]) => a[campo] !== undefined).map(([mercado, campo]) => ({
        mercado, atividade: String(a.idAtividade), anexo, valor: centavosSn(a[campo]), tratamento: { ...a }, origem: 'MANUAL',
      }));
    });
    const interno = centavosSn(total.valorInterno), externo = centavosSn(total.valorExterno);
    const zero = interno === 0 && externo === 0;
    const confirmado = total.semMovimento === true || (grupoEstabelecimentos.estabelecimentos.length === 1 && semMovimento === true);
    if (zero && !confirmado) recusarBaseSn('SN_ZERO_NAO_CONFIRMADO', { mes: competencia, natureza: 'RECEITA', mercado: 'AMBOS' });
    if (!zero && confirmado) recusarSn('SN_MOVIMENTO_DIVERGENTE');
    return { ...m, interno, externo, parcelas, movimento: zero ? 'SEM_MOVIMENTO' : 'COM_MOVIMENTO', provaZero: zero ? { total, competencia, confirmado: true } : null };
  });
}

export function recusarBaseSn(code, insumo) {
  throw Object.assign(erroGrupo(code, `Confira ${insumo.natureza} de ${insumo.mes} (${insumo.mercado}): cobertura ou fonte mensal não comprovada.`),
    { mes: insumo.mes, natureza: insumo.natureza, mercado: insumo.mercado });
}

// Parcelas são fatos já autorizados pelo adaptador, nunca um rateio do total PJ.
export function consolidarParcelasBaseSn(insumo, vinculos, parcelas) {
  const ids = vinculos.map(v => v.id);
  if (!ids.length || new Set(ids).size !== ids.length || !Array.isArray(parcelas)
    || parcelas.length !== ids.length || new Set(parcelas.map(p => p.vinculo_id)).size !== ids.length
    || parcelas.some(p => !ids.includes(p.vinculo_id))) recusarBaseSn('SN_BASE_COBERTURA_INCOMPLETA', insumo);
  const cobertura = parcelas.map(p => {
    if (p.valor == null || !/^\d+$/.test(String(p.valor)) || !Number.isSafeInteger(Number(p.valor))
      || !/^[a-f0-9]{64}$/.test(p.hash || '')) recusarBaseSn('SN_BASE_PARCELA_NAO_COMPROVADA', insumo);
    return { ...p, valor: Number(p.valor) };
  }).sort((a, b) => a.vinculo_id.localeCompare(b.vinculo_id));
  if (cobertura.reduce((s, p) => s + BigInt(p.valor), 0n) !== BigInt(insumo.valor)) recusarBaseSn('SN_BASE_MERCADO_DIVERGENTE', insumo);
  return cobertura;
}

export function revisaoBaseSn(base, insumo, cobertura, hashFonte) {
  const ordem = itens => [...itens].sort((a, b) => a.vinculo_id.localeCompare(b.vinculo_id));
  const mesmasParcelas = Array.isArray(base?.cobertura) && base.cobertura.length === cobertura.length
    && ordem(base.cobertura).every((p, i) => {
      const atual = ordem(cobertura)[i];
      return p.vinculo_id === atual.vinculo_id && p.valor === atual.valor && p.hash === atual.hash;
    });
  const mesma = base?.estado === 'CONFIRMADA' && base.valor != null && String(base.valor) === String(insumo.valor)
    && base.hash_fonte === hashFonte && mesmasParcelas;
  return { base: mesma ? base : null, anterior: !mesma && base ? { id: base.id, rev: base.rev } : null };
}

export function conferirBaseSn(base, insumo, vinculos) {
  if (!base || base.estado !== 'CONFIRMADA' || BigInt(base.valor ?? -1) !== BigInt(insumo.valor)
    || !Array.isArray(base.cobertura) || base.cobertura.length !== vinculos.length) recusarSn('SN_BASE_PJ_NAO_CONFIRMADA');
  const ids = base.cobertura.map(c => c.vinculo_id);
  if (new Set(ids).size !== ids.length || vinculos.some(v => !ids.includes(v.id))) recusarSn();
  let soma = 0n;
  for (const item of base.cobertura) {
    if (!Number.isSafeInteger(item.valor) || item.valor < 0 || !/^[a-f0-9]{64}$/.test(item.hash || '')) recusarSn();
    soma += BigInt(item.valor);
  }
  if (soma !== BigInt(insumo.valor)) recusarSn();
  return base;
}

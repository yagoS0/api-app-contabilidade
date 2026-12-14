import { erroGrupo, montarEstabelecimentosGrupo } from './grupoEstabelecimentosPgdas.js';
import { politicaCalculoSimples } from './politicaCalculoSimples.js';

export const recusarSn = (code = 'SN_INSUMOS_INCOMPATIVEIS') => { throw erroGrupo(code, 'Confira a composição, as fontes e a revisão fiscal antes de calcular.'); };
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

export function parcelasLocaisSn({ grupoEstabelecimentos, atividades, totaisEstabelecimentos, totaisConsolidados, competencia }) {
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
    return { ...m, interno, externo, parcelas, movimento: interno + externo === 0 ? 'SEM_MOVIMENTO' : 'COM_MOVIMENTO', provaZero: interno + externo === 0 ? { total, competencia } : null };
  });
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

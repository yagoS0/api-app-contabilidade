import { erroGrupo, montarEstabelecimentosGrupo } from './grupoEstabelecimentosPgdas.js';

export const recusarSn = (code = 'SN_INSUMOS_INCOMPATIVEIS') => { throw erroGrupo(code, 'Confira a composição, as fontes e a revisão fiscal antes de calcular.'); };
export function centavosSn(valor) {
  if (!['number', 'string'].includes(typeof valor) || String(valor).trim() === '') recusarSn();
  const n = Number(valor), c = Math.round(n * 100);
  if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(c) || Math.abs(n * 100 - c) > 0.000001) recusarSn();
  return c;
}

// A janela vem do motor vigente; este contrato não cria outra regra fiscal.
export function insumosMensaisSn({ rbt, folhas = [] }) {
  if (!rbt?.elegivelCalculo || !rbt.manifesto || !Array.isArray(rbt.politica?.competencias)
    || !Array.isArray(rbt.detalhePorMes) || !Array.isArray(folhas)) recusarSn('SN_JANELA_NAO_COMPROVADA');
  const meses = rbt.politica.competencias;
  if (new Set(meses).size !== meses.length || rbt.detalhePorMes.length !== meses.length) recusarSn();
  const linhas = [];
  for (const mes of meses) {
    const encontrados = rbt.detalhePorMes.filter(m => m.pa === mes);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || encontrados.length !== 1) recusarSn();
    const fonte = rbt.evidencia?.meses?.find(m => m.pa === mes);
    if (!fonte || (fonte.motivos || []).length || (!fonte.fonteId && !fonte.manual?.autorId && !rbt.evidencia?.receitaAtual)) recusarSn('SN_FONTE_NAO_COMPROVADA');
    for (const [mercado, campo] of [['INTERNO', 'valorInterno'], ['EXTERNO', 'valorExterno']]) {
      linhas.push({ mes, natureza: 'RECEITA', mercado, valor: centavosSn(encontrados[0][campo]), fonte });
    }
  }
  for (const folha of folhas) {
    const mes = String(folha.pa);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || linhas.some(l => l.mes === mes && l.natureza === 'FOLHA')) recusarSn();
    linhas.push({ mes, natureza: 'FOLHA', mercado: 'NAO_APLICAVEL', valor: centavosSn(folha.valor), fonte: folha });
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

import { composicaoProvisaoLp, TRIBUTOS_PROVISAO_LP } from './provaDeclaracaoLp.js';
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
// Código de receita → chave do tributo na circular.acrescimos.
const CODIGO_TRIBUTO = { "8109": "PIS", "2172": "COFINS", "2089": "IRPJ", "2372": "CSLL" };

const onlyDigits = (v) => String(v || "").replace(/\D+/g, "");
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// O DARF pode refletir apenas o saldo. Somente a declaração comprova o principal.
// Sem novo DARF, ou para tributo ausente dele, mantemos os encargos já conhecidos.
export async function gravarCircularLp(tx, portalClientId, competencia, debitos, itens = [], anteriores = []) {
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
    const documentos = (itens || []).filter(it => CODIGO_TRIBUTO[onlyDigits(it.codigo).slice(0, 4)] === tributo);
    if (!documentos.length && Number(anterior?.principal) === total) continue;
    const encargo = campo => documentos.length
      ? documentos.reduce((s, item) => round2(s + round2(item[campo])), 0)
      : anterior?.[campo] ?? 0;
    valores[tributo] = { principal: total, juros: encargo('juros'), multa: encargo('multa') };
  }
  if (remover.length || Object.keys(valores).length) {
    const gravada = await gravarAcrescimoCircular({ client: tx, portalClientId, competencia, valores, remover });
    if (!gravada) throw new Error("Não foi possível reconciliar a Circular da declaração LP.");
  }
}

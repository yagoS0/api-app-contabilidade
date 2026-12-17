// Evidência local por competência. Guia sem PDF não encerra a captura.
export { documentosPgdas } from '../../../modules/fiscal/publicPgdas.js';

export function procuracaoPermitePgdas(procuracao) {
  return procuracao?.status === "ATIVA" && (procuracao.systems || []).some((s) => {
    const nome = String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
    return nome.trim() === "TODOS" || /\b0*146\b/.test(nome) || /PGDAS[ -]?D/.test(nome);
  });
}

// A origem não determina a disponibilidade: uploads processados também encerram a captura.
// NULL em sourceFileId é comum em uploads; incluí-lo explicitamente evita o NOT SQL excluí-lo.
export function whereDasSalvo(portalClientId, competencia) {
  return {
    portalClientId, competencia, tipo: "SIMPLES", status: "PROCESSED", parcelamentoId: null,
    OR: [{ sourceFileId: null }, { NOT: { sourceFileId: { startsWith: "PARC-" } } }],
    AND: [{ pdfBytes: { not: null } }, { NOT: { pdfBytes: Buffer.alloc(0) } }],
  };
}

// A first row is not proof that every other admissible document is unavailable.
export async function selecionarDasDisponivel({db,circular,company,competencia,disponibilidade,sources,apenasGuia=false,candidatos}) {
  const candidates=candidatos ?? await db.guide.findMany({where:{...whereDasSalvo(company.id,competencia),...(sources?{source:{in:sources}}:{})},orderBy:{updatedAt:'desc'}});

  const identidades=candidates.map(({id,hash})=>({id,hash}));
  for(const guide of candidates){
    const checked=await disponibilidade(circular,guide,company,competencia,{exigirGuia:true});
    if(checked.das)return {guide,identidades,disponibilidade:checked};
  }
  return {guide:null,identidades,disponibilidade:apenasGuia?{das:false}:await disponibilidade(circular,null,company,competencia)};
}

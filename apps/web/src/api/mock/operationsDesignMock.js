// Local presentation adapter: it never performs or simulates successful external actions.
// Explicit synthetic monthly evidence for demo-a (Horizonte/LP) and demo-b
// (Bosque/Simples) in src/dev/revisao.jsx. No fiscal/production rule changes:
// these fixtures never read cadastro, guides or today's date as monthly proof.
const regimeFixtures = Object.freeze({
  'demo-a|2026-11': 'PRESUMIDO',
  'demo-a|2026-10': 'PRESUMIDO',
  'demo-a|2026-09': null,
  'demo-a|2026-08': 'ERROR',
  'demo-b|2026-11': 'SIMPLES',
  'demo-b|2026-10': 'SIMPLES',
  'demo-b|2026-09': null,
});

export function operationsDesignMock(guidesByCompany) {
  return {
    async getOperationsRegime(companyId, competencia) {
      if (typeof companyId !== 'string' || !companyId.trim() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia || '')) {
        throw Error('Empresa e competência válidas são obrigatórias na demonstração.');
      }
      const fixtureKey = `${companyId}|${competencia}`;
      const regime = Object.hasOwn(regimeFixtures, fixtureKey) ? regimeFixtures[fixtureKey] : null;
      if (regime === 'ERROR') throw Error('Demonstração: leitura do regime da competência indisponível.');
      return { ok: true, companyId, competencia, regime,
        motivo: regime ? 'Evidência mensal sintética para demonstração.' : 'Regime a conferir na competência. Demonstração sem evidência mensal.',
      };
    },
    async getOperationsTransmissionDocuments(companyId, competencia) { return {ok:true,companyId,competencia,items:[],unavailable:[],confirmation:null}; },
    async getOperationsGuideEvidence(companyId,competencia,offset=0) {
      const all=(guidesByCompany.get(companyId)||[]).filter(g=>g.competencia===competencia);
      return {ok:true,companyId,competencia,items:all.slice(offset,offset+50).map(g=>({companyId,competencia,guideId:g.guideId,revisao:g.versaoPagamento||null,estadoDocumental:g.status,tipo:g.tipo,valor:g.valor,pagamento:{status:g.paymentStatus,origem:g.paymentStatusSource,dataCivil:null,registradoEm:g.paymentConfirmedAt||null,valorPago:null,estadoBaixa:g.confirmacaoCliente?.estadoBaixa||null},envios:g.envio?.canais||[],tentativas:[],historicoLimitado:false})),nextOffset:offset+50<all.length?offset+50:null};
    },
    async previewOperationsGuideSend() { return {ok:false,message:'Ambiente demonstrativo: envio externo não disponível.'}; },
    async downloadOperationsTransmissionDocuments() { throw Error('Nenhum documento vinculado disponível nesta demonstração.'); },
  };
}

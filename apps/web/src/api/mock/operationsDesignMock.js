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
    async previewOperationsCalculation(companyId, competencia) {
      const causas = {
        'demo-preparo-cadastro': { codigo: 'VIGENCIA_NAO_COMPROVADA', natureza: 'CADASTRO', mensagem: 'O histórico tributário não comprova todo o período. Confira datas, lacunas e sobreposições; o regime atual não substitui a vigência.', acao: { destino: 'CADASTRO_EMPRESA', rotulo: 'Conferir abertura e vigências' } },
        'demo-preparo-fontes': { codigo: 'FONTES_NAO_CONFIGURADAS', natureza: 'CONFIGURACAO', mensagem: 'As fontes de receita não estão informadas. Selecione as fontes reais em Automação; salvar fontes não exige habilitar a rotina.', acao: { destino: 'FONTES_RECEITA', rotulo: 'Configurar fontes de receita' } },
        'demo-preparo-folha': { codigo: 'FS12_CONFIRMACAO_AUSENTE', natureza: 'AUSENCIA', mensagem: 'Informe e confirme a folha de cada mês exigido. Valor ausente não equivale a zero ou ausência de folha.', acao: { destino: 'FOLHA', rotulo: 'Preparar folha' } },
      };
      if (!Object.hasOwn(causas, companyId) || competencia !== '2026-11') throw Error('Prévia sintética indisponível para este contexto.');
      const causa = causas[companyId];
      return { companyId, competencia, revision: 'd'.repeat(64), regime: 'SIMPLES', canCalculate: false, blockers: [causa.mensagem],
        preparacao: { versao: 1, itens: [causa], permitePrepararFolha: companyId === 'demo-preparo-folha', autorizaCalculo: false },
        baseAtual: { receita: null, aviso: 'Dados sintéticos; não comprovam receita nem ausência de movimento.' } };
    },
    async getFs12Confirmacoes(portalClientId, competencia) {
      if (portalClientId !== 'demo-preparo-folha' || competencia !== '2026-11') throw Error('Folha sintética indisponível para este contexto.');
      return { ok: true, fs12: { portalClientId, competencia, contextoRevisao: 'd'.repeat(64), historico: [], confirmacao: null, revisaoVigente: 0,
        politica: { empresaId: 'demo-company-folha', competenciaApuracao: competencia, situacao: 'EXIGIDA', janela: { competencias: ['2026-09', '2026-10'] } },
        qualidade: { totalCentavos: null }, autorizaEfeitoFiscal: false, integracao: { permiteNovoCalculo: false } } };
    },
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

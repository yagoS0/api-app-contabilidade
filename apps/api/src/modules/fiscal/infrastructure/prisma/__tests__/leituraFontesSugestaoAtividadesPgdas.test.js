import { lerFontesSugestaoAtividadesPgdas } from '../leituraFontesSugestaoAtividadesPgdas.js';
const entrada = { portalClientId: 'empresa-sintetica', competencia: '2026-11' };
function fixture() {
  const circular = { id: 'c', portalClientId: entrada.portalClientId, competencia: '2026-10', pgdasNumeroDeclaracao: 'd2',
    serproSyncStatus: 'SUCCESS', pgdasDeclaracaoFileId: 'arquivo-vigente', metadata: { pgdasHistoricoId: 'v2',
      declarationIndexResponse: { status: 200, dados: { numeroDeclaracao: 'd2', periodoApuracao: '202610', cnpj: '11222333000181' } } } };
  const historico = ['1', '2'].map(n => ({ key: `pgdas_historico:${entrada.portalClientId}:2026-10:v${n}`,
    value: { id: `v${n}`, companyId: entrada.portalClientId, competencia: '2026-10', numeroDeclaracao: `d${n}` } }));
  const db = {
    portalClient: { findUnique: jest.fn(async () => ({ id: entrada.portalClientId, cnpj: '11222333000181', companyId: 'company-sintetica' })) },
    companyMonthlyCircular: { findFirst: jest.fn(async () => circular) },
    company: { findUnique: jest.fn(async () => ({ id: 'company-sintetica', dataAbertura: new Date('2020-01-01'), regimeHistorico: [
      { id: 'r', companyId: 'company-sintetica', regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), updatedAt: new Date('2026-01-01') },
    ] })) },
    apuracaoSnapshot: { findMany: jest.fn(async () => []) },
    appSetting: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => historico),
      findUnique: jest.fn(async ({ where }) => ({ value: { portalClientId: entrada.portalClientId,
        competencia: where.key.slice(-7), valor: 'COMPETENCIA', revisao: 1, autorId: 'contador', referencia: 'prova sintetica' } })),
    },
    atividadePgdasd: { findMany: jest.fn(async () => []) },
  };
  return { db, circular, historico };
}
test('seleciona retificadora apontada pela fonte atual, com PA estritamente anterior', async () => {
  const { db } = fixture(); const r = await lerFontesSugestaoAtividadesPgdas(db, entrada);
  expect(r).toMatchObject({ motivo: null, contextoCompativel: true, fonte: { id: 'v2', numeroDeclaracao: 'd2' } });
  expect(db.companyMonthlyCircular.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { portalClientId: entrada.portalClientId, competencia: { lt: entrada.competencia }, pgdasNumeroDeclaracao: { not: null } },
  }));
});
test('número/caminho isolados e pin perdido não comprovam vigência', async () => {
  const { db, circular } = fixture(); delete circular.metadata.declarationIndexResponse;
  expect((await lerFontesSugestaoAtividadesPgdas(db, entrada)).motivo).toBe('REVISAO_DOCUMENTAL_INCONCLUSIVA');
  const f = fixture(); f.circular.metadata.pgdasHistoricoId = 'perdido';
  expect((await lerFontesSugestaoAtividadesPgdas(f.db, entrada)).motivo).toBe('REVISAO_DOCUMENTAL_INCONCLUSIVA');
});
test('tentativa incerta não promove declaração anterior nem procura outra mais antiga', async () => {
  const { db } = fixture(); db.apuracaoSnapshot.findMany.mockResolvedValue([{ ...entrada, competencia: '2026-10', estado: 'erro_transmissao' }]);
  expect((await lerFontesSugestaoAtividadesPgdas(db, entrada)).motivo).toBe('REVISAO_DOCUMENTAL_INCONCLUSIVA');
  expect(db.companyMonthlyCircular.findFirst).toHaveBeenCalledTimes(1);
});
test('opção anterior não confirma opção atual ausente', async () => {
  const { db } = fixture(); db.appSetting.findUnique.mockResolvedValue(null);
  expect((await lerFontesSugestaoAtividadesPgdas(db, entrada)).contextoCompativel).toBe(false);
});
test('isolamento recusa empresa divergente antes de ler documentos', async () => {
  const { db, circular } = fixture(); circular.portalClientId = 'outra';
  expect((await lerFontesSugestaoAtividadesPgdas(db, entrada)).motivo).toBe('IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA');
  expect(db.appSetting.findMany).not.toHaveBeenCalled();
});
test('mudança do arquivo altera a revisão de leitura', async () => {
  const { db, circular } = fixture(); const antes = await lerFontesSugestaoAtividadesPgdas(db, entrada);
  circular.pgdasDeclaracaoFileId = 'nova-copia';
  expect((await lerFontesSugestaoAtividadesPgdas(db, entrada)).revisao).not.toBe(antes.revisao);
});
test('índice mais novo que o PDF bloqueia sugestão da versão substituída', async () => {
  const { db } = fixture(); db.appSetting.findFirst.mockResolvedValue({ value: {
    versao: 1, portalClientId: entrada.portalClientId, competencia: '2026-10', cnpj: '11222333000181',
    servico: 'CONSDECLARACAO13', atorId: 'contador', numeroDeclaracao: 'd3', consultadoEm: '2026-11-01T00:00:00Z',
  } });
  expect((await lerFontesSugestaoAtividadesPgdas(db, entrada)).motivo).toBe('REVISAO_DOCUMENTAL_INCONCLUSIVA');
});

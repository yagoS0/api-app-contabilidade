import { lerFontesRbt12 } from '../leituraFontesRbt12.js';
function banco() { return {
  portalClient: { findUnique: jest.fn(async () => ({ id: 'p', companyId: 'c' })) },
  company: { findUnique: jest.fn(async () => ({ id: 'c', dataAbertura: new Date('2026-01-10') })) },
  companyMonthlyCircular: { findMany: jest.fn(async () => [{ id: 'circ', competencia: '2026-10', serproSyncStatus: 'SUCCESS', pgdasNumeroDeclaracao: 'n2', metadata: { pgdasHistoricoId: 'v2' } }]) },
  apuracaoSnapshot: { findMany: jest.fn(async () => []) }, appSetting: { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) }, portalInvoice: { findMany: jest.fn(async () => []) },
}; }
const entrada = { portalClientId: 'p', competencia: '2026-11' };
test('lê somente empresa/período, recupera vínculo atual e ignora corpo histórico de outro tenant', async () => {
  const db = banco();
  db.appSetting.findMany.mockResolvedValue([
    { key: 'pgdas_historico:p:2026-10:v2', value: { id: 'v2', companyId: 'p', competencia: '2026-10', numeroDeclaracao: 'n2', declaracaoFileId: 'current.pdf' } },
    { key: 'pgdas_historico:p:2026-10:v1', value: { id: 'v1', companyId: 'p', competencia: '2026-10', numeroDeclaracao: 'n1', declaracaoFileId: 'old.pdf' } },
    { key: 'pgdas_historico:p:2026-10:foreign', value: { id: 'foreign', companyId: 'other', competencia: '2026-10' } },
  ]);
  const r = await lerFontesRbt12(db, entrada);
  expect(r.fontes).toHaveLength(2); expect(r.fontes[0]).toMatchObject({ storageKey: 'current.pdf', situacao: 'VIGENTE' });
  expect(r.fontes[1].situacao).toBe('SUBSTITUIDA');
  expect(db.company.findUnique).toHaveBeenCalledWith({ where: { id: 'c' }, select: expect.objectContaining({ id: true, dataAbertura: true, regimeHistorico: expect.any(Object) }) });
  expect(db.portalInvoice.findMany.mock.calls[0][0].where).toMatchObject({ clientId: 'p', papel: 'EMIT', statusEfetivo: 'autorizada', competencia: { lt: new Date('2026-11-01') } });
  expect(r.abertura).toBe('2026-01-10');
});
test('retificadora em curso ou número divergente permanece inconclusiva', async () => {
  const db = banco(); db.apuracaoSnapshot.findMany.mockResolvedValue([{ competencia: '2026-10', estado: 'erro_transmissao', numeroDeclaracao: 'n1' }]);
  expect((await lerFontesRbt12(db, entrada)).fontes[0].situacao).toBe('INCONCLUSIVA');
});
test('falha de leitura propaga, empresa ausente não lê fontes e totais históricos não viram segregação', async () => {
  const db = banco(); db.portalClient.findUnique.mockResolvedValue(null);
  expect(await lerFontesRbt12(db, entrada)).toBeNull(); expect(db.portalInvoice.findMany).not.toHaveBeenCalled();
  db.portalClient.findUnique.mockResolvedValue({ id: 'p' }); db.companyMonthlyCircular.findMany.mockRejectedValue(Error('db'));
  await expect(lerFontesRbt12(db, entrada)).rejects.toThrow('db');
});

test('manifesto sem PDF é estável em ordem/timestamp e muda com conteúdo, identidade e vigência', async () => {
  const db = banco();
  const fontes = await db.companyMonthlyCircular.findMany();
  db.companyMonthlyCircular.findMany.mockResolvedValue(fontes);
  fontes[0].pgdasDeclaracaoFileId = 'versao-original.pdf';
  fontes[0].metadata.parsedPgdas = { rawText: 'conteúdo original' };
  const original = (await lerFontesRbt12(db, entrada)).manifesto;
  fontes[0].updatedAt = new Date();
  expect((await lerFontesRbt12(db, entrada)).manifesto).toBe(original);
  fontes[0].metadata.parsedPgdas.rawText = 'conteúdo alterado';
  expect((await lerFontesRbt12(db, entrada)).manifesto).not.toBe(original);
  fontes[0].metadata.parsedPgdas.rawText = 'conteúdo original';
  fontes[0].pgdasDeclaracaoFileId = 'nova-copia.pdf';
  expect((await lerFontesRbt12(db, entrada)).manifesto).not.toBe(original);
});

test('decisão entra no manifesto consumido sem contaminar manifesto das fontes nem outro período', async () => {
  const db = banco(), antes = await lerFontesRbt12(db, entrada);
  const value = { portalClientId: 'p', competencia: '2026-11', mesHistorico: '2026-05', revisao: 1, manifesto: antes.manifestoFontes };
  db.appSetting.findMany.mockImplementation(async ({ where }) => where.key?.startsWith === 'decisao_rbt12:p:2026-11:'
    ? [{ key: 'decisao_rbt12:p:2026-11:2026-05', value }, { key: 'decisao_rbt12:p:2026-11:2026-05:revisao:1', value }] : []);
  const depois = await lerFontesRbt12(db, entrada);
  expect(depois.manifesto).not.toBe(antes.manifesto); expect(depois.manifestoSemDocumentoPa).not.toBe(antes.manifestoSemDocumentoPa);
  expect(depois.manifestoFontes).toBe(antes.manifestoFontes);
  expect(depois.decisoes).toEqual({ atuais: [value], historico: [value] });
  value.revisao = 2; expect((await lerFontesRbt12(db, entrada)).manifesto).not.toBe(depois.manifesto);
});

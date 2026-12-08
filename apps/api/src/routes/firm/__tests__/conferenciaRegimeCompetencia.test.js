jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: { companyFirmAccess: { findUnique: jest.fn() } } }));
jest.mock('../../../application/operacoes/OperationsService.js', () => ({ lerOperacao: jest.fn(), salvarOperacao: jest.fn() }));
jest.mock('../../../application/operacoes/OperationsExecution.js', () => ({ executarOperacao: jest.fn() }));
jest.mock('../../../application/tasks/ManualTaskService.js', () => ({ backgroundRoute: (_kind, run) => run }));
jest.mock('../../../composition/documentosPgdas.js', () => ({ lerDocumentoPgdas: jest.fn(async () => ({ erro: 'PDF_AUSENTE' })) }));
import express from 'express';
import request from 'supertest';
import { prisma } from '../../../infrastructure/db/prisma.js';
import { requireFirmCompanyAccess } from '../../../middlewares/requireFirmCompanyAccess.js';
import { createOperationsRouter } from '../operacoes.js';
import { lerDocumentoPgdas } from '../../../composition/documentosPgdas.js';
import { salvarOperacao } from '../../../application/operacoes/OperationsService.js';
const path = '/firm/companies/a/operacoes/2026-11/regime/conferencia';
const texto = (pa = '10/2026') => `CNPJ: 11.222.333/0001-81\nNumero da Declaracao: 123\nPeriodo de Apuracao: ${pa}`;
function fixture() {
  const db = {
    portalClient: { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy-a', cnpj: '11222333000181' })) },
    company: { findUnique: jest.fn(async () => ({ id: 'legacy-a', regimeTributario: 'SIMPLES', updatedAt: '2026-12-01' })) },
    regimeHistorico: { findMany: jest.fn(async () => []) }, cadastroFiscal: { findUnique: jest.fn(async () => null) },
    companyMonthlyCircular: { findMany: jest.fn(async () => [{ id: 'c', portalClientId: 'a', competencia: '2026-10', pgdasNumeroDeclaracao: '123', metadata: { parsedPgdas: { rawText: texto() } } }]) },
    appSetting: { findMany: jest.fn(async () => []) },
  };
  db.$transaction = jest.fn(fn => fn(db));
  const app = express();
  app.use((req, res, next) => { req.auth = { user: { id: 'operador', role: 'staff' } }; next(); });
  app.use('/firm', createOperationsRouter({ prisma: db, requireFirmCompanyAccess }));
  return { app, db };
}
beforeEach(() => { jest.clearAllMocks(); lerDocumentoPgdas.mockResolvedValue({ erro: 'PDF_AUSENTE' }); prisma.companyFirmAccess.findUnique.mockResolvedValue({ status: 'ACTIVE', role: 'ACCOUNTANT' }); });
test('GET reutiliza classificador e parser; outubro não libera novembro e não há escrita ou transporte', async () => {
  const { app, db } = fixture(); const response = await request(app).get(path + '?companyId=b');
  expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toMatchObject({ companyId: 'a', competencia: '2026-11', regime: null, somenteLeitura: true });
  expect(response.body.documentos[0]).toMatchObject({ cobertura: '2026-10', verificacao: 'VERIFICADO' });
  expect(db.portalClient.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a' } }));
  expect(lerDocumentoPgdas).not.toHaveBeenCalled(); expect(salvarOperacao).not.toHaveBeenCalled();
});
test('conteúdo de outra identidade não verifica documento; caminho sozinho não comprova disponibilidade', async () => {
  const { app, db } = fixture();
  db.companyMonthlyCircular.findMany.mockResolvedValue([{ id: 'c', portalClientId: 'a', competencia: '2026-11', pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'file', metadata: { parsedPgdas: { rawText: texto('11/2026').replace('11.222.333/0001-81', '99.999.999/0001-99') } } }]);
  const r = await request(app).get(path);
  expect(r.body.documentos[0]).toMatchObject({ verificacao: 'INDISPONIVEL', cobertura: null, motivo: 'PDF_AUSENTE' });
  expect(r.body.regime).toBeNull(); expect(lerDocumentoPgdas).toHaveBeenCalledTimes(1);
});
test('recupera PDF interno de outubro sem texto salvo, sem promover novembro ou ler versão substituída', async () => {
  const { app, db } = fixture();
  db.companyMonthlyCircular.findMany.mockResolvedValue([{ id: 'c', portalClientId: 'a', competencia: '2026-10', pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'pdf-outubro', metadata: {} }]);
  const id = 'a'.repeat(64);
  db.appSetting.findMany.mockResolvedValue([{ key: `pgdas_historico:a:2026-10:${id}`, value: { id, companyId: 'a', competencia: '2026-10', numeroDeclaracao: '122', declaracaoFileId: 'pdf-substituido' } }]);
  lerDocumentoPgdas.mockResolvedValue({ rawText: texto(), meio: 'PDF_BANCO' });
  const response = await request(app).get(path);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ companyId: 'a', competencia: '2026-11', regime: null, somenteLeitura: true });
  expect(response.body.documentos).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'c', cobertura: '2026-10', verificacao: 'VERIFICADO', meio: 'PDF_BANCO' }),
    expect.objectContaining({ id, atual: false, cobertura: null, verificacao: 'NAO_VERIFICADO' }),
  ]));
  expect(lerDocumentoPgdas).toHaveBeenCalledTimes(1);
  expect(lerDocumentoPgdas).toHaveBeenCalledWith(expect.objectContaining({ competencia: '2026-10', storageKey: 'pdf-outubro', cnpj: '11222333000181' }));
  expect(salvarOperacao).not.toHaveBeenCalled();
});
test('leitura negada antes das fontes e revogação durante leitura antes da resposta', async () => {
  const { app, db } = fixture();
  prisma.companyFirmAccess.findUnique.mockResolvedValueOnce(null);
  expect((await request(app).get(path)).status).toBe(403); expect(db.$transaction).not.toHaveBeenCalled();
  prisma.companyFirmAccess.findUnique.mockResolvedValueOnce({ status: 'ACTIVE', role: 'ACCOUNTANT' }).mockResolvedValueOnce(null);
  const response = await request(app).get(path);
  expect(response.status).toBe(403); expect(response.body.documentos).toBeUndefined();
});
test('revisão alterada falha sem divulgar fontes; 2027 não integra este incremento', async () => {
  const { app, db } = fixture();
  db.company.findUnique.mockResolvedValueOnce({ id: 'legacy-a', updatedAt: 'antes' }).mockResolvedValueOnce({ id: 'legacy-a', updatedAt: 'depois' });
  expect((await request(app).get(path)).status).toBe(409);
  expect((await request(app).get(path.replace('2026-11', '2027-01'))).status).toBe(422);
});

// Handlers produtivos executados com Express e leitor documental reais.
// Apenas autenticação, banco e storage externos são dublês; não é E2E do servidor completo.
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../application/guides/GuideStorageService.js', () => ({ GuideStorageService: { create: jest.fn() } }));
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { getGuidePdfBuffer } from '../../../modules/guides/infrastructure/documentos/leituraPdfGuia.js';
import { GuideStorageService } from '../../../application/guides/GuideStorageService.js';
import { normalizeCompetencia, normalizeGuideType } from '../../../application/guides/guideContract.js';
import * as custodiaHistorica from '../../../composition/custodiaSn.js';
import { STATUS_DOCUMENTO } from '../../../application/guides/lib/documentoNaoArrecadatorio.js';

const rotas = [
  ['cliente download', '../../client/index.js', 'get', '/companies/:companyId/guides/:guideId/download', '/companies/c/guides/g/download'],
  ['escritório download', '../index.js', 'get', '/companies/:companyId/guides/:guideId/download', '/companies/c/guides/g/download'],
  ['escritório PDF inline', '../index.js', 'get', '/companies/:companyId/guides/:guideId/file', '/companies/c/guides/g/file'],
  ['atribuição manual', '../index.js', 'post', '/guides/:guideId/manual-assign', '/guides/g/manual-assign'],
];
function montar([, arquivo, metodo, rota], guia) {
  const source = fs.readFileSync(path.join(__dirname, arquivo), 'utf8');
  const start = source.lastIndexOf(`router.${metodo}(`, source.indexOf(`"${rota}"`));
  const end = source.indexOf('\n  );', start) + '\n  );'.length;
  if (start < 0 || end <= start) throw new Error('Handler produtivo não localizado');
  const db = {
    guide: { findFirst: jest.fn(async () => guia), findUnique: jest.fn(async () => guia), update: jest.fn(), deleteMany: jest.fn() },
    portalClient: { findUnique: jest.fn(async () => ({ id: 'c', companyId: 'empresa' })) },
    companyFirmAccess: { findUnique: jest.fn(async () => ({ id: 'acesso' })) },
  };
  const atualizar = jest.fn();
  const leitor = jest.fn((...args) => getGuidePdfBuffer(...args));
  const middleware = jest.fn((_req, _res, next) => next());
  const access = () => middleware;
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { req.auth = { user: { id: 'u', role: 'admin', status:'active', accountType:'FIRM' } }; next(); });
  const args = ['router','prisma','getGuidePdfBuffer','requireClientCompanyAccess','requireFirmCompanyAccess','requireAccountType','STATUS_DOCUMENTO','normalizeCompetencia','normalizeGuideType','atualizarGuiaComEvidencia'];
  // This suite isolates the real document reader; identity/ACL are exercised by guidesIdentidade016.
  new Function(...args,'autorizarIdentificacaoGuia','exigirPrimeiraIdentificacao','confirmarIdentificacaoGuia', source.slice(start, end))(a,db,leitor,access,access,access,STATUS_DOCUMENTO,normalizeCompetencia,normalizeGuideType,atualizar,async()=>{},()=>{},atualizar);
  const errors = [];
  a.use((error, _req, res, _next) => { errors.push(error); res.status(500).json({ error: 'erro_do_ensaio' }); });
  return { a, db, atualizar, middleware, errors, leitor };
}
async function chamar(ctx, rota) {
  return request(ctx.a)[rota[2]](rota[4]).send({ companyId: 'c', competencia: '2026-10', tipo: 'SIMPLES' }).timeout({ response: 1000, deadline: 1500 });
}
const base = { id: 'g', portalClientId: 'c', competencia: '2026-10', status: 'PROCESSED', liberadaCliente: true, source: 'SERPRO', tipo: 'SIMPLES', pdfBytes: Buffer.from('%PDF-1.4 documento sem custódia'), hash: 'sem-prova' };
beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());
describe.each(rotas)('%s encerra recusa documental', (...rota) => {
  test.each([
    ['DAS sem custódia', base, 'SN_DAS_CUSTODIA_PENDENTE'],
    ['origem ausente', { ...base, source: undefined }, 'GUIA_CONTEXTO_INCOMPLETO'],
    ['SERPRO sem tipo', { ...base, tipo: undefined }, 'GUIA_CONTEXTO_INCOMPLETO'],
    ['marcador inválido', { ...base, extracted: { custodiaDas: { hash: 'inválido' } } }, 'SN_DAS_CUSTODIA_PENDENTE'],
  ])('%s responde 409 sem bytes ou escrita', async (_nome, guia, code) => {
    const autorizarHistorico = jest.spyOn(custodiaHistorica, 'autorizarDownloadDasHistorico');
    const ctx = montar(rota, guia);
    const response = await chamar(ctx, rota);
    expect(response.status).toBe(409);
    expect(ctx.leitor).toHaveBeenCalledTimes(1);
    expect(ctx.leitor).toHaveBeenCalledWith(guia, rota[2]==='get'?{ autorId: 'u', historico: true }:{ autorId: 'u' });
    if (guia.extracted?.custodiaDas) expect(autorizarHistorico).not.toHaveBeenCalled();
    expect(response.body).toEqual({ error: code });
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.headers['content-disposition']).toBeUndefined();
    expect(ctx.errors).toEqual([]);
    expect(ctx.middleware).toHaveBeenCalledTimes(1);
    expect(ctx.atualizar).not.toHaveBeenCalled();
    expect(ctx.db.guide.update).not.toHaveBeenCalled();
    expect(ctx.db.guide.deleteMany).not.toHaveBeenCalled();
    expect(GuideStorageService.create).not.toHaveBeenCalled();
  });
  test('erro desconhecido de storage chega ao error handler', async () => {
    const error = new Error('storage sintético indisponível');
    const downloadBuffer = jest.fn().mockRejectedValue(error);
    GuideStorageService.create.mockReturnValue({ downloadBuffer });
    const ctx = montar(rota, { ...base, source: 'LOCAL', pdfBytes: null, storageKey: 'sintetico' });
    const response = await chamar(ctx, rota);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'erro_do_ensaio' });
    expect(ctx.errors).toEqual([error]);
    expect(downloadBuffer).toHaveBeenCalledWith({ key: 'sintetico' });
    expect(ctx.atualizar).not.toHaveBeenCalled();
    expect(ctx.db.guide.update).not.toHaveBeenCalled();
    expect(ctx.db.guide.deleteMany).not.toHaveBeenCalled();
  });
});

test.each(['UPLOAD','LOCAL'])('leitor permite %s sem tipo para identificação sem promover estado ou envio', async source => {
  const guia = Object.freeze({ ...base, source, tipo: null, status: 'ERROR', emailStatus: null, liberadaCliente: false, paymentStatus: 'OPEN' });
  const snapshot = { ...guia };
  expect(await getGuidePdfBuffer(guia)).toBe(guia.pdfBytes);
  expect(guia).toEqual(snapshot);
  expect(GuideStorageService.create).not.toHaveBeenCalled();
});

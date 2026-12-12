import express from 'express';
import request from 'supertest';
const mockConsulta = jest.fn(), mockAccess = jest.fn(), mockSalvar = jest.fn(), mockConfirmacao = jest.fn();
jest.mock('../../../composition/composicaoRbt12.js', () => ({ consultarComposicaoRbt12: (...args) => mockConsulta(...args), salvarComposicaoManualRbt12: (...args) => mockSalvar(...args), confirmarDecisaoComposicaoRbt12: (...args) => mockConfirmacao(...args) }));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: { companyFirmAccess: { findUnique: (...args) => mockAccess(...args) } } }));
jest.mock('../../../application/fiscal/serpro/SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn(() => { throw Error('TRANSPORTE_PROIBIDO'); }) }));
import { createApuracaoV2Router } from '../apuracaoV2.js';
import { SerproHttpClient } from '../../../application/fiscal/serpro/SerproHttpClient.js';
const url = '/firm/companies/p/fechamento/2026-11/rbt12/composicao';
function app(user = { id: 'u', role: 'contador' }) {
  const a = express(); a.use(express.json()); a.use((req, res, next) => { if (user) req.auth = { user }; next(); });
  a.use('/firm/companies/:companyId', createApuracaoV2Router()); return a;
}
beforeEach(() => { jest.clearAllMocks(); mockAccess.mockResolvedValue({ role: 'ACCOUNTANT', status: 'ACTIVE', scopes: [] }); });
test('GET isolado usa somente URL autorizada, não aceita chave/tenant do corpo e não transporta', async () => {
  mockConsulta.mockResolvedValue({ meses: [] });
  const r = await request(app()).get(`${url}?portalClientId=other&storageKey=private`).send({ portalClientId: 'other', competencia: '2027-01' });
  expect(r.status).toBe(200); expect(r.headers['cache-control']).toBe('no-store');
  expect(mockConsulta).toHaveBeenCalledWith({ portalClientId: 'p', competencia: '2026-11' }); expect(SerproHttpClient).not.toHaveBeenCalled();
});
test('sessão, vínculo e papel impedem leitura antes do caso de uso', async () => {
  expect((await request(app(null)).get(url)).status).toBe(401);
  mockAccess.mockResolvedValue(null); expect((await request(app()).get(url)).status).toBe(403);
  mockAccess.mockResolvedValue({ role: 'VIEWER', status: 'ACTIVE' }); expect((await request(app()).get(url)).status).toBe(403);
  expect(mockConsulta).not.toHaveBeenCalled();
});
test('competência inválida e falha interna sanitizada', async () => {
  expect((await request(app()).get(url.replace('2026-11', '2026-13'))).status).toBe(400); expect(mockConsulta).not.toHaveBeenCalled();
  mockConsulta.mockRejectedValue(Error('private SQL'));
  const r = await request(app()).get(url); expect(r.status).toBe(503); expect(JSON.stringify(r.body)).not.toContain('private');
  mockSalvar.mockRejectedValue(Error('private SQL'));
  const post = await request(app()).post(url).send({});
  expect(post.status).toBe(503); expect(JSON.stringify(post.body)).not.toContain('private');
});

test('POST exige ACCOUNTANT, atribui autoria da sessão e conserva erros de revisão', async () => {
  mockSalvar.mockResolvedValue({ ok: true, manual: { revisao: 1 } });
  const payload = { serie: [], revisaoEsperada: 0, manifestoEsperado: 'a'.repeat(64), chaveIdempotencia: 'pedido-123' };
  expect((await request(app()).post(url).send({ ...payload, autorId: 'forjado', portalClientId: 'other', competencia: '2025-01' })).status).toBe(200);
  expect(mockSalvar).toHaveBeenCalledWith({ ...payload, autorId: 'u', portalClientId: 'p', competencia: '2026-11' });
  mockSalvar.mockClear();
  expect((await request(app(null)).post(url).send(payload)).status).toBe(401);
  mockAccess.mockResolvedValue({ role: 'VIEWER', status: 'ACTIVE' });
  expect((await request(app()).post(url).send(payload)).status).toBe(403); expect(mockSalvar).not.toHaveBeenCalled();
  mockAccess.mockResolvedValue({ role: 'ACCOUNTANT', status: 'ACTIVE' });
  mockSalvar.mockRejectedValue(Object.assign(Error('Revisão antiga'), { code: 'RBT12_REVISAO_OBSOLETA', status: 409 }));
  expect((await request(app()).post(url).send(payload)).status).toBe(409);
  expect(SerproHttpClient).not.toHaveBeenCalled();
});

test('escrita manual usa URL e autor autenticado, protege papel e sanitiza falha', async () => {
  const destino = url.replace('/composicao', '/decisoes');
  mockConfirmacao.mockResolvedValue({ revisao: 1 });
  const r = await request(app()).post(destino).send({ portalClientId: 'outro', competencia: '2027-01', autorId: 'forjado', fonteId: 'f1' });
  expect(r.status).toBe(200); expect(r.headers['cache-control']).toBe('no-store');
  expect(mockConfirmacao).toHaveBeenCalledWith({ portalClientId: 'p', competencia: '2026-11', autorId: 'u', fonteId: 'f1' });
  expect(SerproHttpClient).not.toHaveBeenCalled();
  mockConfirmacao.mockClear();
  expect((await request(app(null)).post(destino).send({})).status).toBe(401);
  mockAccess.mockResolvedValue({ role: 'VIEWER', status: 'ACTIVE' });
  expect((await request(app()).post(destino).send({})).status).toBe(403); expect(mockConfirmacao).not.toHaveBeenCalled();
  mockAccess.mockResolvedValue({ role: 'ACCOUNTANT', status: 'ACTIVE' });
  mockConfirmacao.mockRejectedValue(Error('private SQL'));
  const erro = await request(app()).post(destino).send({});
  expect(erro.status).toBe(503); expect(JSON.stringify(erro.body)).not.toContain('private SQL');
});

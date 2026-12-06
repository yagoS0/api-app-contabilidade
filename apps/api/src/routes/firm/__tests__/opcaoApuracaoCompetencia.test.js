import express from 'express';
import request from 'supertest';
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../composition/opcaoApuracaoCompetencia.js', () => ({ consultarOpcaoDaCompetencia: jest.fn(), confirmarOpcaoDaCompetencia: jest.fn() }));
jest.mock('../../../middlewares/requireFirmCompanyAccess.js', () => ({ requireFirmCompanyAccess: () => (req, res, next) => {
  if (req.params.companyId !== 'minha') return res.status(403).json({ error: 'forbidden' });
  req.auth = { user: { id: 'contador' } }; next();
} }));
import { consultarOpcaoDaCompetencia, confirmarOpcaoDaCompetencia } from '../../../composition/opcaoApuracaoCompetencia.js';
import { createApuracaoV2Router } from '../apuracaoV2.js';
function app() { const a = express(); a.use(express.json()); a.use('/companies/:companyId', createApuracaoV2Router()); return a; }
beforeEach(() => jest.clearAllMocks());
test('escopo e ator do corpo nunca sobrepõem sessão e rota', async () => {
  confirmarOpcaoDaCompetencia.mockResolvedValue({ valor: 'CAIXA' });
  await request(app()).post('/companies/minha/opcao-apuracao/2026-11').send({ portalClientId: 'outra', competencia: '2026-10', autorId: 'admin', valor: 'CAIXA' }).expect(200);
  expect(confirmarOpcaoDaCompetencia).toHaveBeenCalledWith(expect.objectContaining({ portalClientId: 'minha', competencia: '2026-11', autorId: 'contador' }));
  await request(app()).post('/companies/outra/opcao-apuracao/2026-11').send({}).expect(403);
  expect(confirmarOpcaoDaCompetencia).toHaveBeenCalledTimes(1);
});
test('consulta não grava e impede cache compartilhado', async () => {
  consultarOpcaoDaCompetencia.mockResolvedValue({ valor: null, comprovada: false });
  const response = await request(app()).get('/companies/minha/opcao-apuracao/2026-11').expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(confirmarOpcaoDaCompetencia).not.toHaveBeenCalled();
});

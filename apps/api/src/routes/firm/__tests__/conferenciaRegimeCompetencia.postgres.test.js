import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { comporConferenciaRegimeCompetencia } from '../../../composition/conferenciaRegimeCompetencia.js';
const url = process.env.TEST_CICLO_PG_URL;
(url ? test : test.skip)('conferência PostgreSQL somente lê, preserva IDs e isola empresas', async () => {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_governance_test')) throw Error('Banco sintético loopback obrigatório');
  const pg = new PrismaClient({ datasources: { db: { url } } });
  const clientId = randomUUID(), companyId = randomUUID(), portalId = randomUUID();
  const cnpj = (BigInt('0x' + randomUUID().replace(/-/g, '')) % 100000000000000n).toString().padStart(14, '0');
  try {
    await pg.client.create({ data: { id: clientId, name: 'REGIME SINTETICO', email: clientId + '@example.test', login: clientId, passwordHash: 'fixture-sem-login' } });
    await pg.company.create({ data: { id: companyId, clientId, cnpj, razaoSocial: 'REGIME SINTETICO', atividades: [], regimeTributario: 'SIMPLES', regimeHistorico: { create: { regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), vigenciaFim: new Date('2026-10-31'), impostos: [] } } } });
    await pg.portalClient.create({ data: { id: portalId, companyId, cnpj, razao: 'REGIME SINTETICO' } });
    const read = () => pg.company.findUnique({ where: { id: companyId }, include: { regimeHistorico: true } });
    const before = await read();
    const lerDocumento = jest.fn(() => { throw Error('Nenhum documento esperado'); });
    const consultar = comporConferenciaRegimeCompetencia(pg, { lerDocumento });
    const r = await consultar({ companyId: portalId, competencia: '2026-11' });
    expect(r.regime).toBeNull(); expect(r.vigencias[0].id).toBe(before.regimeHistorico[0].id);
    expect(await read()).toEqual(before); expect(lerDocumento).not.toHaveBeenCalled();
    await expect(consultar({ companyId: randomUUID(), competencia: '2026-11' })).rejects.toMatchObject({ status: 404 });
    expect(await read()).toEqual(before);
  } finally {
    try { await pg.portalClient.deleteMany({ where: { id: portalId, companyId } }); await pg.client.deleteMany({ where: { id: clientId, name: 'REGIME SINTETICO' } }); }
    finally { await pg.$disconnect(); }
  }
}, 30000);

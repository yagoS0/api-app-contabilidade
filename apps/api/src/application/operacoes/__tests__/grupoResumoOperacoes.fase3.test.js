import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { listarEvidenciasOperacoes } from '../OperationsConsultas.js';
import { autorizarLeituraGrupo, prepararLeituraGrupoResumo } from '../../../composition/grupoEstabelecimentosPgdas.js';

const competencia = '2026-10';
const entrada = { portalClientId: 'p1', competencia, autorId: 'operador' };
const portais = [
  { id: 'p1', companyId: 'c1', cnpj: ' 11.222.333/0001-81 ' },
  { id: 'p2', companyId: 'c2', cnpj: '11222333000262' },
  { id: 'p3', companyId: 'c3', cnpj: '99888777000100' },
];
const grupo = {
  competencia, matrizPortalClientId: 'p1', revisao: 1,
  estabelecimentos: portais.slice(0, 2).map(p => ({ portalClientId: p.id, companyId: p.companyId, cnpj: p.cnpj.replace(/\D/g, '') })),
};
const vinculo = { portalClientId: 'p1', competencia, formulario: { grupoEstabelecimentos: grupo } };

function banco({ atual = false, historico = false, acesso = ['p1', 'p2', 'p3'], empresas = portais } = {}) {
  const rows = {
    portalClient: empresas,
    company: empresas.map(p => ({ id: p.companyId, cnpj: p.cnpj })),
    cadastroFiscal: [], regimeHistorico: [], portalInvoice: [], rbtExtratoCache: [],
    accountingEntry: [], pendenciaPosFechamento: [], companyMonthlyCircular: [],
    apuracaoSnapshot: historico ? [{ portalClientId: 'p1', competencia, estado: 'pendente',
      receitaInterna: 900, simulacaoSerpro: { historico: [{ _portalCalculo: vinculo }] } }] : [],
    appSetting: atual ? [{ key: `pgdas_grupo:11222333:${competencia}`, value: grupo }] : [],
    user: [{ id: 'operador', role: 'assistente', status: 'active', accountType: 'FIRM' }],
    companyFirmAccess: acesso.map(companyId => ({ userId: 'operador', companyId, status: 'ACTIVE', role: 'ACCOUNTANT' })),
  };
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return value.every(w => matches(row, w));
    if (key === 'OR') return value.some(w => matches(row, w));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if (value.path) return value.path.reduce((v, k) => v?.[k], row[key]) === value.equals;
      if ('in' in value) return value.in.includes(row[key]);
      if ('startsWith' in value) return String(row[key] || '').startsWith(value.startsWith);
      if ('gte' in value || 'lte' in value || 'lt' in value) return (!value.gte || row[key] >= value.gte) && (!value.lte || row[key] <= value.lte) && (!value.lt || row[key] < value.lt);
      return matches(row, value);
    }
    return row[key] === value;
  });
  const select = (row, fields) => !row ? null : !fields ? row : Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value === true ? row[key] : row[key]?.map(r => select(r, value.select))]));
  const db = Object.fromEntries(Object.entries(rows).map(([name, values]) => [name, {
    findMany: jest.fn(async ({ where, select: fields, take } = {}) => values.filter(r => matches(r, where)).slice(0, take).map(r => select(r, fields))),
    findUnique: jest.fn(async ({ where, select: fields }) => select(values.find(r => matches(r, where)), fields)),
  }]));
  db.$queryRaw = jest.fn(async () => []);
  return { db, rows };
}

test('39 empresas sem grupo conservam 13 leituras agrupadas e normalizam a chave', async () => {
  const empresas = Array.from({ length: 39 }, (_, i) => ({ id: `p${i}`, companyId: null, cnpj: ' 11.222.333/0001-81 ' }));
  const { db } = banco({ empresas });
  const result = await listarEvidenciasOperacoes(db, empresas.map(p => p.id), competencia);
  expect(result.total).toBe(39);
  const models = Object.values(db).filter(model => model.findMany);
  expect(models.reduce((n, model) => n + model.findMany.mock.calls.length, 0)).toBe(13);
  for (const model of models) expect(model.findUnique).not.toHaveBeenCalled();
  expect(db.appSetting.findMany.mock.calls[0][0].where.key.in).toContain(`pgdas_grupo:11222333:${competencia}`);
  expect(db.$queryRaw).not.toHaveBeenCalled();
});

test.each([{ atual: true }, { historico: true }, { atual: true, historico: true }])('nega todo resumo quando membro perdeu acesso: %j', async opcoes => {
  const { db } = banco({ ...opcoes, acesso: ['p1', 'p3'] });
  await expect(listarEvidenciasOperacoes(db, ['p1'], competencia, { autorId: 'operador' })).rejects.toMatchObject({ status: 403 });
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(db.companyFirmAccess.findMany).toHaveBeenCalled();
});

test('histórico de grupo permanece protegido quando composição atual já excluiu a filial', async () => {
  const { db, rows } = banco({ atual: true, historico: true, acesso: ['p1', 'p3'] });
  rows.appSetting[0].value = { ...grupo, estabelecimentos: grupo.estabelecimentos.slice(0, 1) };
  await expect(listarEvidenciasOperacoes(db, ['p1'], competencia, { autorId: 'operador' })).rejects.toMatchObject({ status: 403 });
});

test('grupo autorizado usa vínculo real e não revela outra empresa ou competência', async () => {
  const { db, rows } = banco({ historico: true });
  await expect(listarEvidenciasOperacoes(db, ['p1'], competencia, { autorId: 'operador' })).resolves.toMatchObject({ total: 1, items: [{ companyId: 'p1', calculationSummary: { receitaInterna: 900 } }] });
  rows.companyFirmAccess.splice(1, 1);
  await expect(listarEvidenciasOperacoes(db, ['p3'], competencia, { autorId: 'operador' })).resolves.toMatchObject({ total: 1, items: [{ companyId: 'p3', calculationSummary: null }] });
  await expect(listarEvidenciasOperacoes(db, ['p1'], '2026-09', { autorId: 'operador' })).resolves.toMatchObject({ items: [{ calculationSummary: null }] });
  await expect(listarEvidenciasOperacoes(db, ['p1'], competencia, { autorId: 'operador' })).rejects.toMatchObject({ status: 403 });
});

test.each(['semAutor', 'companyRemapeada', 'vinculoAlheio'])('prova original não dispensa identidade ou autorização: %s', async tipo => {
  const { db, rows } = banco({ historico: true });
  if (tipo === 'companyRemapeada') rows.company[1].cnpj = '99888777000100';
  if (tipo === 'vinculoAlheio') rows.apuracaoSnapshot[0].simulacaoSerpro.historico = [{ _portalCalculo: { ...vinculo, portalClientId: 'p3' } }];
  await expect(listarEvidenciasOperacoes(db, ['p1'], competencia, { autorId: tipo === 'semAutor' ? undefined : 'operador' })).rejects.toThrow();
});

test('capacidade interna não atravessa empresa, ator ou conexão; flag HTTP não a substitui', async () => {
  const { db, rows } = banco({ historico: true, acesso: ['p1'] });
  rows.apuracaoSnapshot[0].simulacaoSerpro._portalCalculo = vinculo;
  await expect(autorizarLeituraGrupo({ ...entrada, grupoAutorizado: true }, db, {})).rejects.toMatchObject({ status: 403 });
  const adapter = {};
  await prepararLeituraGrupoResumo(adapter, entrada, db, { portal: portais[0], snapshots: [], settings: [] });
  await expect(autorizarLeituraGrupo({ ...entrada, portalClientId: 'p3' }, db, adapter)).rejects.toMatchObject({ status: 403 });
});

const raw = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
(raw ? test : test.skip)('PostgreSQL: grupo e histórico bloqueiam resumo após revogação, na conexão transacional', async () => {
  const url = new URL(raw);
  if (process.env.NODE_ENV !== 'test' || url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1'
    || url.port !== '55490' || url.pathname !== '/altan_piloto_governance_test' || url.search || url.hash) throw Error('Perfil isolado obrigatório');
  const db = new PrismaClient({ datasources: { db: { url: raw } } });
  const rollback = new Error('ROLLBACK_FIXTURE_GRUPO');
  try {
    await expect(db.$transaction(async tx => {
      const id = randomUUID();
      const raiz = String(parseInt(id.replace(/-/g, '').slice(0, 8), 16)).padStart(8, '0').slice(-8);
      const client = await tx.client.create({ data: { name: 'SYNTHETIC', login: id, email: `${id}@example.test`, passwordHash: 'not-a-login' } });
      const user = await tx.user.create({ data: { email: `grupo-${id}@example.test`, passwordHash: 'not-a-login', role: 'assistente', status: 'active', accountType: 'FIRM' } });
      const membros = [];
      for (const sufixo of ['000100', '000200']) {
        const company = await tx.company.create({ data: { clientId: client.id, razaoSocial: 'SYNTHETIC', cnpj: raiz + sufixo, atividades: [] } });
        const portal = await tx.portalClient.create({ data: { companyId: company.id, razao: 'SYNTHETIC', cnpj: raiz + sufixo } });
        membros.push({ portalClientId: portal.id, companyId: company.id, cnpj: portal.cnpj });
        await tx.companyFirmAccess.create({ data: { companyId: portal.id, userId: user.id, role: 'ACCOUNTANT', status: 'ACTIVE' } });
      }
      const matriz = membros[0].portalClientId;
      const composicao = { competencia, matrizPortalClientId: matriz, estabelecimentos: membros, revisao: 1 };
      const key = `pgdas_grupo:${raiz}:${competencia}`;
      await tx.appSetting.create({ data: { key, value: composicao } });
      const ler = pa => listarEvidenciasOperacoes(tx, [matriz], pa, { rootDb: db, autorId: user.id });
      expect((await ler(competencia)).total).toBe(1);
      await tx.companyFirmAccess.update({ where: { companyId_userId: { companyId: membros[1].portalClientId, userId: user.id } }, data: { status: 'REMOVED' } });
      await expect(ler(competencia)).rejects.toMatchObject({ status: 403 });
      await tx.appSetting.delete({ where: { key } });
      await tx.apuracaoSnapshot.create({ data: { portalClientId: matriz, competencia, rbt12: 0, receitaPorTipo: {}, idempotencyKey: id,
        simulacaoSerpro: { historico: [{ _portalCalculo: { portalClientId: matriz, competencia, formulario: { grupoEstabelecimentos: composicao } } }] } } });
      await expect(ler(competencia)).rejects.toMatchObject({ status: 403 });
      expect((await ler('2026-09')).total).toBe(1);
      throw rollback;
    }, { isolationLevel: 'Serializable', timeout: 20000 })).rejects.toBe(rollback);
  } finally { await db.$disconnect(); }
}, 30000);

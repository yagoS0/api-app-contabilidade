jest.mock('../../notas/apuracao/v2/RecuperacaoCalculo.js', () => ({
  contextoOrigemCalculo: jest.fn(async () => ({ hash: 'local', contribuinteCnpj: '11222333000343', regimeApuracao: 'COMPETENCIA' })),
  recuperarCalculo: jest.fn(snapshot => ({ calculoSalvo: snapshot ? { receitaInterna: snapshot.receitaInterna } : null })),
}));
import { lerOperacao } from '../OperationsService.js';
import { autorizarLeituraGrupo, prepararLeituraGrupoResumo } from '../../../composition/grupoEstabelecimentosPgdas.js';

const competencia = '2026-10';
const entrada = { portalClientId: 'p3', competencia, autorId: 'operador' };
const portais = ['000181', '000262', '000343'].map((s, i) => ({ id: `p${i + 1}`, companyId: `c${i + 1}`, cnpj: `11222333${s}` }));
const grupo = {
  competencia, matrizPortalClientId: 'p1', revisao: 1,
  estabelecimentos: portais.slice(0, 2).map(p => ({ portalClientId: p.id, companyId: p.companyId, cnpj: p.cnpj })),
};
const key = `pgdas_grupo:11222333:${competencia}`;
function banco(receita, acesso = ['p3']) {
  const snapshots = receita === undefined ? [] : [{ portalClientId: 'p3', competencia, receitaInterna: receita, estado: 'calculada' }];
  const settings = [{ key, value: grupo }];
  const db = {
    $queryRaw: jest.fn(async () => []),
    user: { findUnique: jest.fn(async () => ({ status: 'active', role: 'contador', accountType: 'FIRM' })) },
    companyFirmAccess: { findMany: jest.fn(async () => acesso.map(companyId => ({ companyId, status: 'ACTIVE', role: 'ACCOUNTANT' }))) },
    portalClient: {
      findUnique: jest.fn(async ({ where }) => portais.find(p => p.id === where.id)),
      findMany: jest.fn(async () => portais), // Mesmo com retorno excessivo, ACL deve filtrar.
    },
    company: { findMany: jest.fn(async () => portais.map(p => ({ id: p.companyId, cnpj: p.cnpj }))) },
    apuracaoSnapshot: { findUnique: jest.fn(async ({ where }) => snapshots.find(s =>
      s.portalClientId === where.portalClientId_competencia.portalClientId && s.competencia === where.portalClientId_competencia.competencia) || null) },
    appSetting: { findUnique: jest.fn(async ({ where }) => settings.find(s => s.key === where.key) || null) },
    pendenciaPosFechamento: { findMany: jest.fn(async () => []) },
  };
  return { db, settings, snapshots };
}

test.each([undefined, 0, 125])('não participante conserva leitura própria, receita=%s, sem acesso aos participantes', async receita => {
  const { db, snapshots, settings } = banco(receita);
  const individual = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb: {} });
  expect(individual.calculation).toEqual(receita === undefined ? null : { receitaInterna: receita });
  expect(JSON.stringify(individual)).not.toContain('estabelecimentos');
  const adapter = { ...db };
  await prepararLeituraGrupoResumo(adapter, entrada, db, { portal: portais[2], snapshots, settings });
  const agrupado = await lerOperacao(adapter, 'p3', competencia, { fiscalDb: db, rootDb: {}, autorId: 'operador' });
  expect(agrupado).toEqual(individual);
  expect(db.apuracaoSnapshot.findUnique.mock.calls.every(([arg]) => arg.where.portalClientId_competencia.portalClientId === 'p3')).toBe(true);
});

test('perda do acesso próprio nega antes de snapshot e prova independente', async () => {
  const { db, snapshots, settings } = banco(100, ['p1', 'p2']);
  const rootDb = { apuracaoSnapshot: { findUnique: jest.fn() } };
  const conferirProva = jest.fn();
  await expect(lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb, conferirProva })).rejects.toMatchObject({ status: 403 });
  await expect(prepararLeituraGrupoResumo({}, entrada, db, { portal: portais[2], snapshots, settings })).rejects.toMatchObject({ status: 403 });
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(rootDb.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(conferirProva).not.toHaveBeenCalled();
});

test('cliente inadequado recusa antes de qualquer snapshot ou prova da raiz', async () => {
  const { db } = banco(100);
  const rootDb = { $transaction: jest.fn(), apuracaoSnapshot: { findUnique: jest.fn() } };
  const conferirProva = jest.fn();
  await expect(lerOperacao(db, 'p3', competencia, { autorId: 'operador', fiscalDb: {}, rootDb, conferirProva })).rejects.toMatchObject({ status: 403 });
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(rootDb.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(conferirProva).not.toHaveBeenCalled();
});

test('rootDb vazio não substitui cliente autoritativo e bloqueia somente prova automática', async () => {
  const { db, snapshots } = banco(100);
  snapshots[0].idempotencyKey = 'fech:auto:teste';
  const conferirProva = jest.fn();
  const out = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb: {}, conferirProva });
  expect(out.blocked).toMatch(/prova/);
  expect(db.user.findUnique).toHaveBeenCalled();
  expect(conferirProva).not.toHaveBeenCalled();
});

test.each(['snapshot', 'setting'])('não participante não recebe grupo histórico aninhado em %s', async origem => {
  const { db, snapshots, settings } = banco(10);
  const historico = { antigo: { grupoEstabelecimentos: grupo } };
  if (origem === 'snapshot') snapshots[0].simulacaoSerpro = historico;
  else settings.push({ key: `operations:v1:p3:${competencia}`, value: historico });
  await expect(autorizarLeituraGrupo(entrada, db)).rejects.toMatchObject({ status: 403 });
  await expect(prepararLeituraGrupoResumo({}, entrada, db, { portal: portais[2], snapshots, settings })).rejects.toMatchObject({ status: 403 });
});

test('participante com membro revogado não recebe grupo atual nem histórico', async () => {
  const { db, settings } = banco(undefined, ['p1']);
  const propria = { ...entrada, portalClientId: 'p1' };
  await expect(autorizarLeituraGrupo(propria, db)).rejects.toMatchObject({ status: 403 });
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  const snapshots = [{ portalClientId: 'p1', competencia, simulacaoSerpro: { antigo: { grupoEstabelecimentos: grupo } } }];
  await expect(prepararLeituraGrupoResumo({}, propria, db, { portal: portais[0], snapshots, settings: [] })).rejects.toMatchObject({ status: 403 });
  expect(settings[0].value).toBe(grupo);
});

test.each(['competencia', 'raiz', 'matriz'])('grupo inválido (%s) nega antes do snapshot', async caso => {
  const { db, settings } = banco(10);
  settings[0].value = { ...grupo,
    ...(caso === 'competencia' ? { competencia: '2026-09' } : {}),
    ...(caso === 'matriz' ? { matrizPortalClientId: 'estranha' } : {}),
    ...(caso === 'raiz' ? { estabelecimentos: grupo.estabelecimentos.map(e => ({ ...e, cnpj: '99888777000100' })) } : {}),
  };
  await expect(autorizarLeituraGrupo(entrada, db)).rejects.toMatchObject({ status: 403 });
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
});

test('identidade própria divergente e capacidade de outra empresa não autorizam leitura', async () => {
  const { db, settings } = banco(10);
  const adapter = {};
  await prepararLeituraGrupoResumo(adapter, entrada, db, { portal: portais[2], snapshots: [], settings });
  await expect(autorizarLeituraGrupo({ ...entrada, portalClientId: 'p1' }, db, adapter)).rejects.toMatchObject({ status: 403 });
  db.company.findMany.mockResolvedValue([{ id: 'c3', cnpj: '99888777000100' }]);
  await expect(autorizarLeituraGrupo(entrada, db)).rejects.toMatchObject({ code: 'GRUPO_IDENTIDADE_INVALIDA' });
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
});

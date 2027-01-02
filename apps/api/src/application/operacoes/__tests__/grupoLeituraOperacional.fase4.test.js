jest.mock('../../notas/apuracao/v2/RecuperacaoCalculo.js', () => ({
  contextoOrigemCalculo: jest.fn(async () => ({ hash: 'local', contribuinteCnpj: '11222333000343', regimeApuracao: 'COMPETENCIA' })),
  recuperarCalculo: jest.fn(snapshot => ({ calculoSalvo: snapshot ? { receitaInterna: snapshot.receitaInterna } : null })),
}));
import { lerOperacao } from '../OperationsService.js';
import { autorizarLeituraGrupo, prepararLeituraGrupoResumo } from '../../../composition/grupoEstabelecimentosPgdas.js';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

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
    user: { findUnique: jest.fn(async () => ({ status: 'active', role: 'assistente', accountType: 'FIRM' })) },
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

test.each(['semTransacao', 'semSnapshot', 'semFindUnique'])('raiz incompleta (%s) bloqueia antes de conferir prova', async caso => {
  const { db, snapshots } = banco(100);
  snapshots[0].idempotencyKey = 'fech:auto:teste';
  const rootDb = { $transaction: jest.fn(), apuracaoSnapshot: { findUnique: jest.fn() } };
  if (caso === 'semTransacao') delete rootDb.$transaction;
  if (caso === 'semSnapshot') delete rootDb.apuracaoSnapshot;
  if (caso === 'semFindUnique') delete rootDb.apuracaoSnapshot.findUnique;
  const conferirProva = jest.fn();
  const out = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb, conferirProva });
  expect(out.blocked).toMatch(/prova/);
  expect(out.calculation).toBeNull();
  expect(conferirProva).not.toHaveBeenCalled();
  if (rootDb.apuracaoSnapshot?.findUnique) expect(rootDb.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
});

test.each([null, {}, { contexto: null }, { contexto: {} }, { contexto: { hash: '' } }, { contexto: { hash: 'outro' } }])(
  'prova nula ou contexto inválido (%j) não lê snapshot da raiz', async prova => {
    const { db, snapshots } = banco(100);
    snapshots[0].idempotencyKey = 'fech:auto:teste';
    const rootDb = { $transaction: jest.fn(), apuracaoSnapshot: { findUnique: jest.fn() } };
    const conferirProva = jest.fn(async () => prova);
    const out = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb, conferirProva });
    expect(out.blocked).toMatch(/prova/);
    expect(out.calculation).toBeNull();
    expect(conferirProva).toHaveBeenCalledTimes(1);
    expect(rootDb.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  },
);

test('prova válida ainda exige a mesma versão no snapshot da raiz', async () => {
  const { db, snapshots } = banco(100);
  snapshots[0].idempotencyKey = 'fech:auto:teste';
  const rootDb = { $transaction: jest.fn(), apuracaoSnapshot: { findUnique: jest.fn(async () => ({ ...snapshots[0], receitaInterna: 999 })) } };
  const conferirProva = jest.fn(async () => ({ contexto: { hash: 'local' } }));
  const out = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb, conferirProva });
  expect(out.blocked).toMatch(/prova/);
  expect(out.calculation).toBeNull();
  expect(rootDb.apuracaoSnapshot.findUnique).toHaveBeenCalledTimes(1);
});

function snapshotManualLegado() {
  const fixture = banco(undefined, ['p1', 'p2']);
  const snapshot = { estado: 'calculada', receitaInterna: 75, simulacaoSerpro: {
    _portalCalculo: { portalClientId: 'p1', competencia, formulario: { grupoEstabelecimentos: grupo } },
  } };
  fixture.db.apuracaoSnapshot.findUnique.mockResolvedValue(snapshot);
  return { ...fixture, snapshot, propria: { ...entrada, portalClientId: 'p1' } };
}

test('consulta individual por chave aceita vínculo interno exato sem alterar envelope ou contrato void', async () => {
  const { db, snapshot, propria, settings } = snapshotManualLegado();
  const original = structuredClone(snapshot);
  await expect(autorizarLeituraGrupo(propria, db)).resolves.toBeUndefined();
  const out = await lerOperacao(db, 'p1', competencia, { autorId: 'operador', rootDb: {} });
  expect(out.calculation).toEqual({ receitaInterna: 75 });
  expect(out.fingerprint).toBe(createHash('sha256').update(JSON.stringify(['local', original, []])).digest('hex'));
  expect(snapshot).toEqual(original);
  expect(snapshot).not.toHaveProperty('portalClientId');
  expect(snapshot).not.toHaveProperty('competencia');
  expect(db.apuracaoSnapshot.findUnique).toHaveBeenCalledWith({ where: { portalClientId_competencia: { portalClientId: 'p1', competencia } } });
  // A mesma omissão continua recusada no resumo obtido por findMany.
  await expect(prepararLeituraGrupoResumo({}, propria, db, { portal: portais[0], snapshots: [snapshot], settings })).rejects.toMatchObject({ status: 403 });
});

test.each(['semVinculo', 'outroPortal', 'outroPeriodo', 'envelopeDivergente', 'semGrupoInterno', 'membroRevogado'])(
  'snapshot individual sem identidade externa recusa vínculo/ACL incompatível: %s', async caso => {
    const { db, snapshot, propria } = snapshotManualLegado();
    if (caso === 'semVinculo') snapshot.simulacaoSerpro = { antigo: { grupoEstabelecimentos: grupo } };
    if (caso === 'outroPortal') snapshot.simulacaoSerpro._portalCalculo.portalClientId = 'p2';
    if (caso === 'outroPeriodo') snapshot.simulacaoSerpro._portalCalculo.competencia = '2026-09';
    if (caso === 'envelopeDivergente') snapshot.portalClientId = 'p2';
    if (caso === 'semGrupoInterno') snapshot.simulacaoSerpro._portalCalculo.formulario = {};
    if (caso === 'membroRevogado') db.companyFirmAccess.findMany.mockResolvedValue([{ companyId: 'p1', status: 'ACTIVE', role: 'ACCOUNTANT' }]);
    await expect(autorizarLeituraGrupo(propria, db)).rejects.toMatchObject({ status: 403 });
    if (caso === 'membroRevogado') expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  },
);

test('leitura individual não relê snapshot e estado após autorizar uma versão', async () => {
  const { db, snapshots, settings } = banco(100);
  const operationKey = `operations:v1:p3:${competencia}`;
  const state = { key: operationKey, value: { status: 'IN_REVIEW', schedule: null } };
  settings.push(state);
  db.apuracaoSnapshot.findUnique.mockResolvedValueOnce(snapshots[0]).mockResolvedValue({
    ...snapshots[0], receitaInterna: 999, simulacaoSerpro: { grupoEstabelecimentos: grupo },
  });
  let leiturasEstado = 0;
  db.appSetting.findUnique.mockImplementation(async ({ where }) => {
    if (where.key === operationKey && ++leiturasEstado > 1) return { key: operationKey, value: { status: 'RELEASED', grupoEstabelecimentos: grupo } };
    return settings.find(s => s.key === where.key) || null;
  });
  const out = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb: {} });
  expect(out.calculation).toEqual({ receitaInterna: 100 });
  expect(out.status).toBe('IN_REVIEW');
  expect(db.apuracaoSnapshot.findUnique).toHaveBeenCalledTimes(1);
  expect(leiturasEstado).toBe(1);
  expect(JSON.stringify(out)).not.toContain('estabelecimentos');
});

test('resumo consome projeção autorizada congelada e capacidade uma única vez', async () => {
  const { db, snapshots, settings } = banco(100);
  settings.push({ key: `operations:v1:p3:${competencia}`, value: { status: 'IN_REVIEW', schedule: null } });
  const adapter = { ...db, apuracaoSnapshot: { findUnique: jest.fn() }, appSetting: { findUnique: jest.fn() } };
  await prepararLeituraGrupoResumo(adapter, entrada, db, { portal: portais[2], snapshots, settings });
  snapshots[0].receitaInterna = 999;
  snapshots[0].simulacaoSerpro = { grupoEstabelecimentos: grupo };
  settings[1].value.status = 'RELEASED';
  const out = await lerOperacao(adapter, 'p3', competencia, { autorId: 'operador', fiscalDb: db, rootDb: {} });
  expect(out.calculation).toEqual({ receitaInterna: 100 });
  expect(out.status).toBe('IN_REVIEW');
  expect(adapter.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(adapter.appSetting.findUnique).not.toHaveBeenCalled();
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  await expect(autorizarLeituraGrupo(entrada, db, adapter)).rejects.toMatchObject({ status: 403 });
  expect(db.apuracaoSnapshot.findUnique).toHaveBeenCalledTimes(1);
});

test('snapshot autorizado preserva Decimal, Date e fingerprint individual/resumo', async () => {
  const { db, snapshots, settings } = banco(100);
  snapshots[0].receitaInterna = new Prisma.Decimal('100.25');
  snapshots[0].updatedAt = new Date('2026-10-20T12:00:00Z');
  const fingerprint = createHash('sha256').update(JSON.stringify(['local', snapshots[0], []])).digest('hex');
  const individual = await lerOperacao(db, 'p3', competencia, { autorId: 'operador', rootDb: {} });
  const adapter = { ...db };
  await prepararLeituraGrupoResumo(adapter, entrada, db, { portal: portais[2], snapshots, settings });
  const resumo = await lerOperacao(adapter, 'p3', competencia, { autorId: 'operador', fiscalDb: db, rootDb: {} });
  expect(individual.fingerprint).toBe(fingerprint);
  expect(resumo.fingerprint).toBe(fingerprint);
  expect(individual.calculation.receitaInterna.toFixed(2)).toBe('100.25');
  expect(resumo).toEqual(individual);
});

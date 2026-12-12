import { consultarGrupo, confirmarGrupo, exigirGrupo } from '../grupoEstabelecimentosPgdas.js';
import { portasGrupoPgdas } from '../../infrastructure/prisma/grupoEstabelecimentosPgdas.js';
import { montarEstabelecimentosGrupo } from '../../domain/grupoEstabelecimentosPgdas.js';

// Diagnóstico sintético: organização é representada pelo escopo de acesso vigente,
// não por uma unicidade global de CNPJ inexistente neste contrato.
const entrada = { portalClientId: 'matriz', competencia: '2026-10', autorId: 'contador' };
const matriz = { id: 'matriz', companyId: 'cm', cnpj: '11222333000181', razao: 'Sintética' };
const filial = { id: 'filial', companyId: 'cf', cnpj: '11222333000262', razao: 'Filial sintética' };
function fixture(rows, acessos = rows.map(r => r.id)) {
  const settings = new Map();
  const companies = rows.map(r => ({ id: r.companyId, cnpj: r.cnpj }));
  const db = {
    $queryRaw: jest.fn(async () => []),
    user: { findUnique: jest.fn(async () => ({ role: 'user', status: 'active', accountType: 'FIRM' })) },
    companyFirmAccess: { findMany: jest.fn(async () => acessos.map(companyId => ({ companyId, role: 'ACCOUNTANT', status: 'ACTIVE' }))) },
    portalClient: { findUnique: jest.fn(async ({ where }) => rows.find(r => r.id === where.id)), findMany: jest.fn(async () => rows) },
    company: { findMany: jest.fn(async () => companies) },
    guideIngestionLock: { findUnique: jest.fn(async () => null) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
    appSetting: {
      findUnique: jest.fn(async ({ where }) => settings.has(where.key) ? { value: settings.get(where.key) } : null),
      upsert: jest.fn(async ({ where, create }) => { settings.set(where.key, create.value); return create; }),
      create: jest.fn(async ({ data }) => { settings.set(data.key, data.value); return data; }),
    },
  };
  return { db, settings, companies, p: portasGrupoPgdas(db) };
}
async function confirmar(f, ids, matrizId = 'matriz') {
  const atual = await consultarGrupo(entrada, f.p);
  return confirmarGrupo({ ...entrada, revisaoEsperada: atual.revisao, manifestoEsperado: atual.manifesto,
    matrizPortalClientId: matrizId, estabelecimentos: ids }, f.p);
}

test.each(['11222333000181', '11.222.333/0001-81'])('duplicata acessível %s: descoberta não deduplica, distribuição recusa', async cnpj => {
  const f = fixture([matriz, { ...matriz, id: 'duplicata', companyId: 'duplicada', cnpj }]);
  // Lacuna caracterizada: necessário conta CNPJs distintos; a tela conta cadastros.
  expect(await f.p.necessario(entrada)).toBe(false);
  expect(await exigirGrupo(entrada, f.p)).toBeNull();
  const atual = await consultarGrupo(entrada, f.p);
  expect(atual.exigeConfirmacao).toBe(true);
  expect(atual.opcoes.map(o => o.cnpj)).toEqual([matriz.cnpj, matriz.cnpj]);
  const grupo = await confirmar(f, ['matriz', 'duplicata']);
  expect(() => montarEstabelecimentosGrupo({ grupoEstabelecimentos: grupo, competencia: entrada.competencia,
    atividades: [], totaisEstabelecimentos: [], totaisConsolidados: { valorInterno: 0, valorExterno: 0 } }))
    .toThrow('CNPJ repetido');
});

test('mesmo CNPJ fora do escopo não mistura organizações nem exige composição', async () => {
  const f = fixture([matriz, { ...matriz, id: 'outra-organizacao', companyId: 'outra-company' }], ['matriz']);
  expect((await consultarGrupo(entrada, f.p)).opcoes).toEqual([
    { portalClientId: 'matriz', companyId: 'cm', cnpj: matriz.cnpj, identificacao: matriz.razao },
  ]);
  await expect(confirmar(f, ['matriz', 'outra-organizacao'])).rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
  expect(f.db.appSetting.upsert).not.toHaveBeenCalled();
});

test('histórico/inativo ainda acessível não é eliminado automaticamente pela descoberta atual', async () => {
  const f = fixture([matriz, { ...filial, status: 'INATIVA', archivedAt: '2025-01-01' }]);
  const atual = await consultarGrupo(entrada, f.p);
  expect(atual.opcoes.map(o => o.portalClientId)).toEqual(['matriz', 'filial']);
  expect(await f.p.necessario(entrada)).toBe(true);
  expect(f.db.appSetting.upsert).not.toHaveBeenCalled();
  // Caracterização, não homologação de vigência cadastral: a porta não filtra status.
});

test('vínculo Company/PortalClient realmente inconsistente impede confirmação', async () => {
  const f = fixture([matriz, filial]); f.companies[1].cnpj = '99888777000166';
  await expect(consultarGrupo(entrada, f.p)).rejects.toMatchObject({ code: 'GRUPO_IDENTIDADE_INVALIDA' });
  await expect(confirmar(f, ['matriz', 'filial'])).rejects.toMatchObject({ code: 'GRUPO_IDENTIDADE_INVALIDA' });
  expect(f.db.appSetting.create).not.toHaveBeenCalled();
});

test('matriz é escolha explícita do grupo; execução em outro membro não herda essa identidade', async () => {
  const f = fixture([matriz, filial]);
  const grupo = await confirmar(f, ['matriz', 'filial']);
  await expect(exigirGrupo({ ...entrada, grupoEstabelecimentos: grupo }, f.p)).resolves.toEqual(grupo);
  await expect(exigirGrupo({ ...entrada, portalClientId: 'filial', grupoEstabelecimentos: grupo }, f.p))
    .rejects.toMatchObject({ code: 'GRUPO_CONFIRMACAO_NECESSARIA' });
});

test('perda de acesso após confirmação impede leitura e redução silenciosa do grupo', async () => {
  const f = fixture([matriz, filial]); await confirmar(f, ['matriz', 'filial']);
  const antes = structuredClone([...f.settings]);
  f.db.companyFirmAccess.findMany.mockResolvedValue([{ companyId: 'matriz', role: 'ACCOUNTANT', status: 'ACTIVE' }]);
  f.db.appSetting.upsert.mockClear(); f.db.appSetting.create.mockClear();
  await expect(consultarGrupo(entrada, f.p)).rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
  await expect(confirmarGrupo({ ...entrada, revisaoEsperada: 1, estabelecimentos: ['matriz'] }, f.p))
    .rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
  expect([...f.settings]).toEqual(antes);
  expect(f.db.appSetting.upsert).not.toHaveBeenCalled(); expect(f.db.appSetting.create).not.toHaveBeenCalled();
});

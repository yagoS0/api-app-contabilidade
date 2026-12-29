import { autorizarLeituraGrupo, exigirGrupoEstabelecimentos } from '../../../composition/grupoEstabelecimentosPgdas.js';
import { portasGrupoPgdas } from '../../../modules/fiscal/infrastructure/prisma/grupoEstabelecimentosPgdas.js';
import { consultarGrupo, confirmarGrupo } from '../../../modules/fiscal/application/grupoEstabelecimentosPgdas.js';

const entrada = { portalClientId: 'p1', competencia: '2026-10', autorId: 'operador' };
function individual() {
  return {
    portalClient: { findUnique: jest.fn(async () => ({ cnpj: '11222333000181' })) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
  };
}
test('leitura individual legada não exige novos modelos nem findMany', async () => {
  const db = individual();
  await expect(autorizarLeituraGrupo(entrada, db)).resolves.toBeUndefined();
  await expect(exigirGrupoEstabelecimentos(entrada, db)).resolves.toBeNull();
});
test('adaptador individual não autoriza composição informada ou histórica', async () => {
  const db = individual();
  await expect(exigirGrupoEstabelecimentos({ ...entrada, grupoEstabelecimentos: {} }, db)).rejects.toMatchObject({ status: 403 });
  db.apuracaoSnapshot.findUnique.mockResolvedValue({ simulacaoSerpro: { _portalCalculo: { formulario: { grupoEstabelecimentos: { estabelecimentos: [] } } } } });
  await expect(autorizarLeituraGrupo(entrada, db)).rejects.toMatchObject({ status: 403 });
});
test('produção consulta CNPJs distintos, não quantidade de linhas', async () => {
  const db = individual();
  db.appSetting = { findUnique: jest.fn(async () => null) };
  db.$queryRaw = jest.fn(async () => []);
  db.user = { findUnique: jest.fn(async () => ({ status: 'active', role: 'assistente', accountType: 'FIRM' })) };
  db.companyFirmAccess = { findMany: jest.fn(async () => ['p1', 'p2'].map(companyId => ({ companyId, status: 'ACTIVE', role: 'ACCOUNTANT' }))) };
  db.portalClient.findMany = jest.fn(async () => ['a', 'b', 'c'].map(id => ({ id, cnpj: '11222333000181' })));
  await expect(portasGrupoPgdas(db).necessario(entrada)).resolves.toBe(false);
  expect(db.portalClient.findMany).toHaveBeenCalled();
  db.portalClient.findMany.mockResolvedValue([{ id: 'p1', companyId: 'c1', cnpj: '11222333000181' }, { id: 'p2', companyId: 'c2', cnpj: '11222333000262' }]);
  await expect(portasGrupoPgdas(db).necessario(entrada)).resolves.toBe(true);
  await expect(autorizarLeituraGrupo({ ...entrada, autorId: null }, db)).rejects.toMatchObject({ code: 'GRUPO_IDENTIDADE_INVALIDA' });
  db.companyFirmAccess.findMany.mockResolvedValue([{ companyId: 'p1', status: 'ACTIVE', role: 'ACCOUNTANT' }]);
  await expect(portasGrupoPgdas(db).necessario(entrada)).resolves.toBe(false);
});
test('fora do Simples não cria exigência, mas protege composição histórica', async () => {
  const db = individual();
  db.cadastroFiscal = { findUnique: jest.fn(async () => ({ regime: 'LUCRO_PRESUMIDO' })) };
  await expect(autorizarLeituraGrupo(entrada, db)).resolves.toBeUndefined();
  db.apuracaoSnapshot.findUnique.mockResolvedValue({ simulacaoSerpro: { _portalCalculo: { formulario: { grupoEstabelecimentos: {} } } } });
  await expect(autorizarLeituraGrupo(entrada, db)).rejects.toMatchObject({ status: 403 });
});
test.each([false, true])('filial fora do acesso: composição anterior=%s', async comComposicaoAnterior => {
  const matriz = { id: 'p1', companyId: 'c1', cnpj: '11222333000181', razao: 'Sintética' };
  const filial = { id: 'p2', companyId: 'c2', cnpj: '11222333000262' };
  const db = {
    $queryRaw: jest.fn(async () => []),
    user: { findUnique: jest.fn(async () => ({ status: 'active', role: 'assistente', accountType: 'FIRM' })) },
    companyFirmAccess: { findMany: jest.fn(async () => [{ companyId: 'p1', status: 'ACTIVE', role: 'ACCOUNTANT' }]) },
    portalClient: {
      findUnique: jest.fn(async () => matriz),
      // Simula adapter que devolve candidatos extras apesar do filtro de acesso.
      findMany: jest.fn(async () => [matriz, filial]),
    },
    company: { findMany: jest.fn(async () => [{ id: 'c1', cnpj: matriz.cnpj }]) },
    appSetting: {
      findUnique: jest.fn(async () => comComposicaoAnterior ? { value: {
        revisao: 1, matrizPortalClientId: 'p1', competencia: entrada.competencia,
        estabelecimentos: [matriz, filial].map(p => ({ portalClientId: p.id, companyId: p.companyId, cnpj: p.cnpj })),
      } } : null),
      upsert: jest.fn(), create: jest.fn(),
    },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
  };
  const portas = portasGrupoPgdas(db);
  if (comComposicaoAnterior) {
    const negado = { code: 'GRUPO_ACESSO_NEGADO', status: 403, message: 'Composição não autorizada.' };
    await expect(consultarGrupo(entrada, portas)).rejects.toMatchObject(negado);
    await expect(confirmarGrupo({ ...entrada, matrizPortalClientId: 'p1', estabelecimentos: ['p1', 'p2'], revisaoEsperada: 1 }, portas)).rejects.toMatchObject(negado);
  } else {
    await expect(portas.necessario(entrada)).resolves.toBe(false);
    await expect(exigirGrupoEstabelecimentos(entrada, db)).resolves.toBeNull();
    await expect(autorizarLeituraGrupo(entrada, db)).resolves.toBeUndefined();
    await expect(consultarGrupo(entrada, portas)).resolves.toMatchObject({
      composicao: null, exigeConfirmacao: false, revisao: 0,
      opcoes: [{ portalClientId: 'p1', companyId: 'c1', cnpj: matriz.cnpj, identificacao: matriz.razao }],
    });
  }
  expect(db.company.findMany).toHaveBeenCalled();
  for (const [consulta] of db.company.findMany.mock.calls) {
    expect(consulta.where.id.in).toEqual(['c1']);
  }
  expect(db.appSetting.upsert).not.toHaveBeenCalled();
  expect(db.appSetting.create).not.toHaveBeenCalled();
});

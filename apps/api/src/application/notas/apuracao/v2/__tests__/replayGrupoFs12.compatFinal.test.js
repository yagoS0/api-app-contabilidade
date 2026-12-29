import { autorizarProvaGrupo } from '../../../../../composition/grupoEstabelecimentosPgdas.js';
import { criarRuntimeFiscalFs12 } from '../../../../../composition/criarRuntimeFiscalFs12.js';
import { hashCalculo } from '../CalculoConfirmado.js';

const membros = [
  { portalClientId: 'p1', companyId: 'c1', cnpj: '11222333000181' },
  { portalClientId: 'p2', companyId: 'c2', cnpj: '11222333000262' },
];
const entrada = { portalClientId: 'p1', competencia: '2026-11', autorId: 'contador',
  grupoEstabelecimentos: { competencia: '2026-11', matrizPortalClientId: 'p1', estabelecimentos: membros } };
function fixture() {
  const portais = membros.map(e => ({ id: e.portalClientId, companyId: e.companyId, cnpj: e.cnpj }));
  return {
    $queryRaw: jest.fn(async () => []),
    user: { findUnique: jest.fn(async () => ({ status: 'active', role: 'assistente', accountType: 'FIRM' })) },
    companyFirmAccess: { findMany: jest.fn(async () => membros.map(e => ({ companyId: e.portalClientId, status: 'ACTIVE', role: 'ACCOUNTANT' }))) },
    portalClient: { findUnique: jest.fn(async () => portais[0]), findMany: jest.fn(async () => portais) },
    company: { findMany: jest.fn(async () => membros.map(e => ({ id: e.companyId, cnpj: e.cnpj }))) },
    appSetting: { findUnique: jest.fn(() => { throw Error('Não ler composição vigente'); }) },
    apuracaoSnapshot: { findUnique: jest.fn(() => { throw Error('Não ler snapshot atual'); }) },
  };
}
test('prova original autorizada independe do snapshot e da composição atual', async () => {
  const db = fixture();
  await expect(autorizarProvaGrupo(entrada, db)).resolves.toBeUndefined();
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(db.appSetting.findUnique).not.toHaveBeenCalled();
});
test('perda de acesso a qualquer membro original bloqueia replay consolidado', async () => {
  const db = fixture();
  db.companyFirmAccess.findMany.mockResolvedValue([{ companyId: 'p1', status: 'ACTIVE', role: 'ACCOUNTANT' }]);
  await expect(autorizarProvaGrupo(entrada, db)).rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
});
test('identidade remapeada ou competência divergente não expõem grupo', async () => {
  const db = fixture();
  db.portalClient.findMany.mockResolvedValue([{ id: 'p1', companyId: 'c1', cnpj: membros[0].cnpj }]);
  await expect(autorizarProvaGrupo(entrada, db)).rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
  await expect(autorizarProvaGrupo({ ...entrada, competencia: '2026-12' }, fixture())).rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
});

test.each(['SIMULAR', 'TRANSMITIR'])('runtime real de %s autoriza somente o grupo original antes da recuperação', async intencao => {
  const db = fixture();
  db.$transaction = jest.fn(async run => run(db));
  db.companyFirmAccess.findUnique = jest.fn(async () => ({ status: 'ACTIVE', role: 'ACCOUNTANT' }));
  const formulario = { grupoEstabelecimentos: entrada.grupoEstabelecimentos };
  const pedido = { ...entrada, intencao, calculoId: 'calculo-original', chaveIdempotencia: 'replay-original-sintetico',
    pedidoHash: 'hash-simulacao-original' };
  const pedidoHash = intencao === 'SIMULAR' ? pedido.pedidoHash : hashCalculo({ intencao, calculoId: pedido.calculoId,
    grupoEstabelecimentos: formulario.grupoEstabelecimentos, totaisEstabelecimentos: undefined, totaisConsolidados: undefined });
  const comando = { ...entrada, id: 'comando-original', tentativaId: 'tentativa-original', intencao,
    esperado: { preparacao: { pedidoHash, formulario }, custodia: { respostaId: 'resposta-original' } } };
  db.fs12Comando = { findUnique: jest.fn(async () => comando), findMany: jest.fn(async () => [comando]) };
  db.fs12ComandoResposta = { findUnique: jest.fn(async () => null) };
  const recuperarStage = jest.fn(async () => { throw Object.assign(Error('Sem resposta local sintética'), { code: 'ENOENT' }); });
  const runtime = criarRuntimeFiscalFs12({ db, cifraResposta: { decifrar: jest.fn() }, cifraEnvelope: {},
    stageResposta: { recuperar: recuperarStage }, custodianteId: 'custodia-sintetica', capacidadeId: 'capacidade-sintetica',
    keyIdAtivo: 'chave-sintetica', identificarEnvelope: jest.fn() });
  // A prova é autorizada, mas ausência de resposta nunca vira sucesso ou novo despacho.
  await expect(runtime.buscarReplay(pedido)).rejects.toMatchObject({ code: 'FS12_TENTATIVA_PENDENTE' });
  expect(recuperarStage).toHaveBeenCalledTimes(1);
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
  expect(db.appSetting.findUnique).not.toHaveBeenCalled();
  recuperarStage.mockClear(); db.fs12Comando.findMany.mockClear();
  db.companyFirmAccess.findMany.mockResolvedValue([{ companyId: 'p1', status: 'ACTIVE', role: 'ACCOUNTANT' }]);
  await expect(runtime.buscarReplay(pedido)).rejects.toMatchObject({ code: 'GRUPO_ACESSO_NEGADO' });
  expect(db.fs12Comando.findMany).not.toHaveBeenCalled();
  expect(recuperarStage).not.toHaveBeenCalled();
});

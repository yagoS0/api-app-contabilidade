import express from 'express';
import request from 'supertest';
import { createApuracaoV2Router } from '../apuracaoV2.js';
import { consultarRevisaoLocalSn, confirmarRevisaoLocalSn, listarRevisoesSn, tokenRevisaoLocalSn } from '../../../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js';
import { consultarGrupo } from '../../../modules/fiscal/application/grupoEstabelecimentosPgdas.js';
import { gravarGrupoSn } from '../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js';
import { recuperarPedidoFiscalFs12 } from '../../../composition/execucaoFs12.js';
import { acquireGuideLease } from '../../../application/guides/GuideLockService.js';
import { SerproHttpClient } from '../../../application/fiscal/serpro/SerproHttpClient.js';

jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {
  companyFirmAccess: { findUnique: async () => ({ role: 'ACCOUNTANT', status: 'ACTIVE', scopes: [] }) },
} }));
jest.mock('../../../application/fiscal/serpro/SerproHttpClient.js', () => ({ SerproHttpClient: jest.fn(() => { throw Error('TRANSPORTE_PROIBIDO'); }) }));
jest.mock('../../../application/guides/GuideLockService.js', () => ({ acquireGuideLease: jest.fn(async () => null) }));
jest.mock('../../../composition/execucaoFs12.js', () => ({ recuperarPedidoFiscalFs12: jest.fn() }));
jest.mock('../../../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js', () => ({
  ...jest.requireActual('../../../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js'),
  consultarRevisaoLocalSn: jest.fn(), confirmarRevisaoLocalSn: jest.fn(), listarRevisoesSn: jest.fn(),
}));
jest.mock('../../../modules/fiscal/infrastructure/prisma/persistenciaSn.js', () => ({
  persistenciaSnAtiva: () => true, transacaoSn: (db, fn) => fn(db), prepararGruposSn: jest.fn(),
  contextoSn: async () => ({ papel: 'MATRIZ' }), gravarGrupoSn: jest.fn(),
}));
jest.mock('../../../modules/fiscal/application/grupoEstabelecimentosPgdas.js', () => ({ consultarGrupo: jest.fn() }));
jest.mock('../../../modules/fiscal/infrastructure/prisma/grupoEstabelecimentosPgdas.js', () => ({
  portasGrupoPgdas: () => ({ hash: JSON.stringify, conferirDisponibilidade: async () => {} }),
}));

const app = express();
app.use(express.json());
app.use((req, res, next) => { req.auth = { user: { id: 'u', role: 'contador', status: 'active', accountType: 'FIRM' } }; next(); });
app.use('/firm/companies/:companyId', createApuracaoV2Router());
const membros = [
  { portalClientId: 'm', vinculoId: 'vm', cnpj: '12345678000100', papel: 'MATRIZ' },
  { portalClientId: 'f', vinculoId: 'vf', cnpj: '12345678000200', papel: 'FILIAL' },
];
const formulario = (m, valor) => ({
  valorInterno: valor, valorExterno: 0, semMovimento: valor === 0, regimeApuracao: 'COMPETENCIA',
  atividades: valor ? [{ idAtividade: 1, valorInterno: valor, valorExterno: 0, cnpjEstabelecimento: m.cnpj }] : [],
});
afterEach(() => {
  expect(SerproHttpClient).not.toHaveBeenCalled();
  expect(gravarGrupoSn).not.toHaveBeenCalled();
});
describe.each(['2026-10', '2026-11'])('Matriz %s', pa => {
  const base = '/firm/companies/m/fechamento/' + pa;
  const post = body => request(app).post(base + '/calcular').send(body);
  const token = tokenRevisaoLocalSn('r0');
  const pedido = { ...formulario(membros[0], 100), revisaoLocalEsperada: 2, tokenRevisaoLocalEsperado: token, chaveIdempotencia: 'teste' };
  let local, revisoes;
  beforeEach(() => {
    jest.clearAllMocks();
    revisoes = membros.map((m, i) => ({ ...m, id: 'r' + i, revisao: 2, formulario: formulario(m, i ? 40 : 100) }));
    local = { ...revisoes[0], grupo: true, tokenRevisao: token };
    consultarRevisaoLocalSn.mockResolvedValue(local);
    listarRevisoesSn.mockResolvedValue({ membros, pendencias: [], revisoes });
    consultarGrupo.mockResolvedValue({ opcoes: membros, manifesto: 'manifesto', revisao: 0, composicao: null });
  });
  test.each([
    ['revisão ausente', { revisaoLocalEsperada: undefined, grupoEstabelecimentos: { revisoesLocais: [] }, confirmacaoLocal: false }],
    ['versão antiga', { revisaoLocalEsperada: 1 }],
    ['vínculo anterior', { tokenRevisaoLocalEsperado: tokenRevisaoLocalSn('outro') }],
    ['formulário editado', formulario(membros[0], 120)],
    ['mercado ausente', { valorExterno: undefined }],
    ['outra atividade', { atividades: [{ idAtividade: 2, valorInterno: 100 }] }],
    ['outro CNPJ', formulario(membros[1], 100)],
    ['zero implícito', { semMovimento: undefined }],
    ['tratamento', { atividades: [{ idAtividade: 1, valorInterno: 100, isencoes: [{ codTributo: 1007, valor: 1, identificador: 1 }] }] }],
  ])('recusa antes de replay ou reserva – %s', async (_, mudanca) => {
    const r = await post({ ...pedido, ...mudanca });
    expect(r.status).toBe(409);
    expect(['SN_REVISAO_CONFLITO', 'SN_REVISAO_LOCAL_PENDENTE']).toContain(r.body.error);
    expect(listarRevisoesSn).not.toHaveBeenCalled();
    expect(recuperarPedidoFiscalFs12).not.toHaveBeenCalled();
    expect(acquireGuideLease).not.toHaveBeenCalled();
  });
  test('sem revisão persistida mesmo com prova enviada', async () => {
    local.formulario = null;
    expect((await post(pedido)).body.error).toBe('SN_REVISAO_LOCAL_PENDENTE');
    expect(recuperarPedidoFiscalFs12).not.toHaveBeenCalled();
  });
  test('troca de vínculo com mesmo número na prévia', async () => {
    revisoes[0].id = 'outra';
    expect((await post(pedido)).body.error).toBe('SN_CONSOLIDACAO_DESATUALIZADA');
    expect(recuperarPedidoFiscalFs12).not.toHaveBeenCalled();
    expect(acquireGuideLease).not.toHaveBeenCalled();
  });
  test('grupo desfeito não aceita prova obsoleta, solo sem prova segue', async () => {
    local.grupo = false;
    expect((await post(pedido)).body.error).toBe('SN_CONSOLIDACAO_DESATUALIZADA');
    expect((await post(formulario(membros[0], 100))).body.error).toBe('CALCULO_EM_ANDAMENTO');
    expect(acquireGuideLease).toHaveBeenCalledTimes(1);
  });
  test.each([100, 0])('confirmação válida (%i) chega à reserva simulada ocupada', async valor => {
    local.formulario = revisoes[0].formulario = formulario(membros[0], valor);
    const r = await post({ ...pedido, ...local.formulario });
    expect(r.body.error).toBe('CALCULO_EM_ANDAMENTO');
    expect(acquireGuideLease).toHaveBeenCalledTimes(1);
    if (pa === '2026-11') expect(recuperarPedidoFiscalFs12).toHaveBeenCalledWith(expect.objectContaining({
      totaisConsolidados: { valorInterno: valor + 40, valorExterno: 0 }, semMovimento: false,
    }));
  });
  test.each([
    [{ code: 'P2010', meta: { code: '40001' } }, 409, 'CONCORRENCIA'],
    [{ code: 'P2034' }, 409, 'CONCORRENCIA'],
    [{ code: 'P2002' }, 409, 'CONCORRENCIA'],
    [{ code: 'SN_REVISAO_CONFLITO', status: 409 }, 409, 'REVISAO_DESATUALIZADA'],
    [{ code: 'SN_REVISAO_LOCAL_INDISPONIVEL', status: 409 }, 409, 'CADASTRO'],
    [{ code: 'P2010', meta: { code: '42501' } }, 503, undefined],
  ])('POST revisão %j', async (erro, status, motivo) => {
    confirmarRevisaoLocalSn.mockRejectedValueOnce({ ...erro, message: 'segredo' });
    const r = await request(app).post(base + '/estabelecimento-local').send({ formulario: local.formulario, revisaoEsperada: 2 });
    expect(r.status).toBe(status);
    expect(r.body.error).toBe('SN_LOCAL_' + status);
    expect(r.body.motivo).toBe(motivo);
    expect(JSON.stringify(r.body)).not.toContain('segredo');
  });
  test('GET não converte 40001 em conflito de gravação', async () => {
    consultarRevisaoLocalSn.mockRejectedValueOnce({ code: 'P2010', meta: { code: '40001' } });
    expect((await request(app).get(base + '/estabelecimento-local')).status).toBe(503);
  });
});

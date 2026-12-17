jest.mock('../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../grupoEstabelecimentosPgdas.js', () => ({ persistenciaSnAtiva: jest.fn(), transacaoSn: jest.fn((db, fn) => fn(db)), consultarGrupoEstabelecimentos: jest.fn() }));
jest.mock('../../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js', () => ({ consultarRevisaoLocalSn: jest.fn(), confirmarRevisaoLocalSn: jest.fn() }));
import * as portas from '../grupoEstabelecimentosPgdas.js';
import * as adapter from '../../modules/fiscal/infrastructure/prisma/revisaoLocalSn.js';
import { consultarRevisaoLocalSn as ler, confirmarRevisaoLocalSn as salvar } from '../revisaoLocalSn.js';
import { prepararCalculoLocalSn } from '../revisaoLocalSn.js';
import { prepararConsolidacaoLocalSn } from '../../modules/fiscal/infrastructure/prisma/consolidacaoLocalSn.js';
jest.mock('../../modules/fiscal/infrastructure/prisma/consolidacaoLocalSn.js', () => ({ prepararConsolidacaoLocalSn: jest.fn() }));
const entrada = { portalClientId: 'p', competencia: '2026-12', autorId: 'a', formulario: {}, revisaoEsperada: 0 };
test('solo não materializa payload de grupo e grupo desaparecido recusa antes de gravar', async () => {
  adapter.consultarRevisaoLocalSn.mockResolvedValue({ grupo: false, papel: 'MATRIZ' });
  const pedido = { ...entrada, grupoEstabelecimentos: { revisoesLocais: [] } };
  expect(await prepararCalculoLocalSn(pedido)).toBe(pedido);
  await expect(prepararCalculoLocalSn(pedido, {}, { grupoEsperado: pedido.grupoEstabelecimentos }))
    .rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
  expect(prepararConsolidacaoLocalSn).not.toHaveBeenCalled();
});
beforeEach(() => { jest.clearAllMocks(); portas.persistenciaSnAtiva.mockReturnValue(true); });
test('filial não prepara declaração e matriz conserva formulário completo do servidor', async () => {
  adapter.consultarRevisaoLocalSn.mockResolvedValue({ grupo: true, papel: 'FILIAL' });
  await expect(prepararCalculoLocalSn(entrada)).rejects.toMatchObject({ code: 'SN_MATRIZ_OBRIGATORIA' });
  expect(prepararConsolidacaoLocalSn).not.toHaveBeenCalled();
  adapter.consultarRevisaoLocalSn.mockResolvedValue({ grupo: true, papel: 'MATRIZ' });
  const formulario = { regimeApuracao: 'COMPETENCIA', atividades: [], totaisEstabelecimentos: [], totaisConsolidados: { valorInterno: 0, valorExterno: 0 }, semMovimento: true };
  prepararConsolidacaoLocalSn.mockResolvedValue(formulario);
  expect(await prepararCalculoLocalSn(entrada, {}, { persistir: false })).toEqual({ ...entrada, ...formulario });
  expect(prepararConsolidacaoLocalSn).toHaveBeenCalledWith({}, entrada, { persistir: false });
});
test('autenticação e competência obrigatórias antes da leitura', async () => {
  await expect(ler({ ...entrada, autorId: null })).rejects.toMatchObject({ status: 403 });
  await expect(ler({ ...entrada, competencia: '2026-13' })).rejects.toMatchObject({ status: 400 });
  expect(adapter.consultarRevisaoLocalSn).not.toHaveBeenCalled();
});
test('legado não escreve e grupo conhecido recebe somente bloqueio', async () => {
  portas.persistenciaSnAtiva.mockReturnValue(false);
  portas.consultarGrupoEstabelecimentos.mockResolvedValue({ exigeConfirmacao: true, opcoes: [{ segredo: true }] });
  expect(await ler(entrada)).toEqual({ grupo: true, portalClientId: 'p', competencia: '2026-12', bloqueio: expect.any(String) });
  await expect(salvar(entrada)).rejects.toMatchObject({ status: 409 });
  portas.consultarGrupoEstabelecimentos.mockResolvedValue({ exigeConfirmacao: false });
  expect(await ler(entrada)).toBeNull();
  expect(adapter.confirmarRevisaoLocalSn).not.toHaveBeenCalled();
});
test('única não grava; grupo retorna resposta do adaptador e preserva conflitos', async () => {
  adapter.consultarRevisaoLocalSn.mockResolvedValue({ grupo: false, papel: 'MATRIZ' });
  expect(await ler(entrada)).toBeNull();
  await expect(salvar(entrada)).rejects.toMatchObject({ status: 409 });
  adapter.consultarRevisaoLocalSn.mockResolvedValue({ grupo: true, papel: 'FILIAL' });
  adapter.confirmarRevisaoLocalSn.mockResolvedValue({ revisao: 1 });
  expect(await salvar({ ...entrada, forjado: true })).toEqual({ revisao: 1 });
  expect(adapter.confirmarRevisaoLocalSn).toHaveBeenCalledWith({}, entrada);
  adapter.confirmarRevisaoLocalSn.mockRejectedValue({ status: 409 });
  await expect(salvar(entrada)).rejects.toMatchObject({ status: 409 });
});

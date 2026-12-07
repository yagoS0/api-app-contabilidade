jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: { appSetting: { findUnique: jest.fn() } } }));
jest.mock('../../../../guides/GuideLockService.js', () => ({ acquireGuideLease: jest.fn() }));
// Esta suíte isola a guarda da opção; a preparação documental tem cobertura própria.
jest.mock('../RbtExtratoService.js', () => ({
  comprovarReceitaAtual: jest.requireActual('../RbtExtratoService.js').comprovarReceitaAtual,
  ...jest.requireActual('../RbtExtratoService.js'),
  getRbt12: jest.fn(async () => ({ elegivel: false, pendencias: [] })),
}));
import { prisma } from '../../../../../infrastructure/db/prisma.js';
import { acquireGuideLease } from '../../../../guides/GuideLockService.js';
import { calcularFechamento, salvarFechamento } from '../FechamentoService.js';
import { coordenarEscopoFs12, transacaoCoordenadaFs12, transacaoCoordenadaCommitAutomatico } from '../../../../../modules/fiscal/infrastructure/prisma/coordenacaoFs12.js';
import { conferirTentativaAutomaticaDespacho } from '../../../../fiscal/automacaoCicloFiscalContext.js';
const args = { portalClientId: 'empresa', competencia: '2026-10', regimeApuracao: 'COMPETENCIA', userId: 'contador' };
test('coordenação FS12 preserva ator obrigatório; mutex automático não autoriza tentativa ausente', async () => {
  const tx = { $queryRaw: jest.fn(async () => [{ value: { v: 1, revision: 1 } }]) };
  const db = { $transaction: jest.fn(async f => f(tx)) }, gravar = jest.fn();
  await expect(coordenarEscopoFs12(tx, args)).rejects.toMatchObject({ code: 'FS12_SEM_AUTENTICACAO' });
  await expect(transacaoCoordenadaFs12(db, args, gravar)).rejects.toMatchObject({ code: 'FS12_SEM_AUTENTICACAO' });
  expect(tx.$queryRaw).not.toHaveBeenCalled();
  await expect(transacaoCoordenadaCommitAutomatico(db, args, async t => {
    await conferirTentativaAutomaticaDespacho(t, { portalClientId: args.portalClientId, requireAttempt: true });
    gravar();
  })).rejects.toMatchObject({ code: 'AUTOMACAO_EMPRESA_VERIFICADOR_AUSENTE' });
  expect(gravar).not.toHaveBeenCalled();
});
beforeEach(() => jest.clearAllMocks());
test.each([calcularFechamento, salvarFechamento])('recusa legado antes de cálculo ou confirmação e libera mesma reserva', async executar => {
  const lease = { assertActive: jest.fn(), release: jest.fn() };
  acquireGuideLease.mockResolvedValue(lease); prisma.appSetting.findUnique.mockResolvedValue(null);
  await expect(executar(args)).rejects.toMatchObject({ code: 'OPCAO_APURACAO_NAO_COMPROVADA' });
  expect(acquireGuideLease).toHaveBeenCalledTimes(1);
  expect(acquireGuideLease).toHaveBeenCalledWith('apuracao-calculo:empresa:2026-10');
  expect(lease.release).toHaveBeenCalledTimes(1);
});
test.each([calcularFechamento, salvarFechamento])('não permite formulário sobrepor opção conferida', async executar => {
  const lease = { assertActive: jest.fn(), release: jest.fn() };
  acquireGuideLease.mockResolvedValue(lease);
  prisma.appSetting.findUnique.mockResolvedValue({ value: { portalClientId: 'empresa', competencia: '2026-10', valor: 'CAIXA', revisao: 1, referencia: 'Documento sintético', autorId: 'contador' } });
  await expect(executar(args)).rejects.toMatchObject({ code: 'REGIME_APURACAO_NAO_SUPORTADO' });
  expect(lease.release).toHaveBeenCalledTimes(1);
});

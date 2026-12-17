jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../guides/GuideLockService.js', () => ({ acquireGuideLease: jest.fn() }));
jest.mock('../../../../../composition/revisaoLocalSn.js', () => ({ prepararCalculoLocalSn: jest.fn() }));
jest.mock('../../../../../composition/opcaoApuracaoCompetencia.js', () => ({
  ...jest.requireActual('../../../../../composition/opcaoApuracaoCompetencia.js'),
  exigirOpcaoDaCompetencia: jest.fn(),
}));
import { acquireGuideLease } from '../../../../guides/GuideLockService.js';
import { prepararCalculoLocalSn } from '../../../../../composition/revisaoLocalSn.js';
import { exigirOpcaoDaCompetencia } from '../../../../../composition/opcaoApuracaoCompetencia.js';
import { calcularFechamento } from '../FechamentoService.js';

beforeEach(() => jest.resetAllMocks());

test.each([undefined, 'COMPETENCIA'])('grupo autenticado valida opção antes de gravar, pedido %s', async regimeApuracao => {
  const eventos = [];
  const release = jest.fn(async () => eventos.push('liberar'));
  acquireGuideLease.mockImplementation(async () => { eventos.push('reservar'); return { release }; });
  prepararCalculoLocalSn.mockImplementation(async (entrada, db, opcoes) => {
    eventos.push(opcoes?.persistir === false ? 'previa' : 'gravar');
    return { ...entrada, regimeApuracao: 'COMPETENCIA', grupoEstabelecimentos: { revisoesLocais: [] } };
  });
  exigirOpcaoDaCompetencia.mockImplementation(async (entrada, db, informado) => {
    eventos.push('opcao');
    expect(informado).toBe('COMPETENCIA');
    throw Object.assign(new Error('Opção não comprovada'), { code: 'OPCAO_APURACAO_NAO_COMPROVADA' });
  });
  await expect(calcularFechamento({ portalClientId: 'empresa', competencia: '2026-10', autorId: 'contador', regimeApuracao }))
    .rejects.toMatchObject({ code: 'OPCAO_APURACAO_NAO_COMPROVADA' });
  expect(eventos).toEqual(['previa', 'reservar', 'opcao', 'liberar']);
  expect(prepararCalculoLocalSn).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});

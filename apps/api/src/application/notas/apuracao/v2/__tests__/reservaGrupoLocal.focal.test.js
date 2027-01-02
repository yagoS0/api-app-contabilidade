import { portasGrupoPgdas } from '../../../../../modules/fiscal/infrastructure/prisma/grupoEstabelecimentosPgdas.js';

const entrada = { portalClientId: 'm', competencia: '2026-12' };
test.each(['propria', 'alheia', 'ausente', 'transmitindo', 'erro_transmissao', 'filial'])('disponibilidade sob FOR UPDATE: %s', async caso => {
  const expiry = new Date(Date.now() + 60000);
  const db = {
    $queryRaw: jest.fn(async () => []),
    guideIngestionLock: { findUnique: jest.fn(async () => caso === 'ausente' ? null : ({ lockedUntil: expiry })) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => ({ estado: caso })) },
  };
  const lease = { possuiReserva: jest.fn((id, until) => caso !== 'alheia' && id === 'apuracao-calculo:m:2026-12' && until === expiry) };
  const membros = [{ portalClientId: 'm' }, ...(caso === 'filial' ? [{ portalClientId: 'f' }] : [])];
  const resultado = portasGrupoPgdas(db).conferirDisponibilidade(entrada, membros, { lease });
  if (caso === 'propria') await expect(resultado).resolves.toBeUndefined();
  else await expect(resultado).rejects.toMatchObject({ code: ['alheia', 'ausente'].includes(caso) ? 'GUIDE_LEASE_LOST' : 'GRUPO_EXECUCAO_PENDENTE' });
  expect(db.$queryRaw).toHaveBeenCalled();
});

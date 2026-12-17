// Test-only: the returned environment belongs exclusively to the FS12 suite.
import { assertDisposablePostgres, assertRotinasPostgresDestination } from './disposablePostgresGuard.js';

const refuse = () => { throw new Error('Explicit dedicated E2 disposable database required'); };

export function selecionarPerfilCustodiaLocal(env) {
  const copy = { ...env };
  if (env.ALTAN_CUSTODY_TEST_DATABASE_URL === undefined) return copy;
  // An explicit local override must never impersonate the reviewed CI profile.
  if (env.NODE_ENV !== 'test' || [env.CI, env.GITHUB_ACTIONS, env.GITHUB_JOB].some(value => value !== undefined && value !== '')) refuse();
  const raw = env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
  let pilot;
  try { pilot = new URL(raw); } catch { refuse(); }
  if (raw !== env.DATABASE_URL || pilot.protocol !== 'postgresql:'
    || pilot.hostname !== '127.0.0.1' || pilot.port !== '55490'
    || pilot.username !== 'usability_test' || pilot.pathname !== '/altan_piloto_governance_test'
    || pilot.search || pilot.hash) refuse();
  const custody = env.ALTAN_CUSTODY_TEST_DATABASE_URL;
  assertRotinasPostgresDestination({ raw: custody, env });
  if (env.TEST_CICLO_PG_URL !== custody) refuse();
  return { ...copy, DATABASE_URL: custody, ALTAN_GOVERNANCE_TEST_DATABASE_URL: custody, TEST_CICLO_PG_URL: custody };
}

export function assertIdentidadeCustodia({ raw, actual, env }) {
  assertDisposablePostgres({ raw, actual, env });
  if (!/^16[0-9]{4}$/.test(String(actual.versionNumber))) refuse();
  if (env.CI === 'true' && env.GITHUB_ACTIONS === 'true' && env.GITHUB_JOB === 'usability-regression'
    && (actual.address !== '172.18.0.2' || Number(actual.port) !== 5432)) refuse();
  if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(actual.address)
    && Number(actual.port) !== 54661) refuse();
}

import { isDeepStrictEqual } from 'node:util';
import { selecionarPerfilCustodiaLocal, assertIdentidadeCustodia } from '../perfilCustodiaLocal.js';

const pilot = 'postgresql://usability_test:synthetic@127.0.0.1:55490/altan_piloto_governance_test';
const custody = 'postgresql://altan_test:synthetic@127.0.0.1:54661/altan_rotinas_governance_test';
const local = () => ({ NODE_ENV: 'test', DATABASE_URL: pilot, ALTAN_GOVERNANCE_TEST_DATABASE_URL: pilot,
  ALTAN_CUSTODY_TEST_DATABASE_URL: custody, TEST_CICLO_PG_URL: custody, TEST_OPERATIONS_PG_URL: custody });
const actual = { name: 'altan_rotinas_governance_test', username: 'altan_test', address: '127.0.0.1', port: 54661, versionNumber: 160016 };

test('maps only the suite copy; other suites and process environment remain untouched', () => {
  const input = Object.freeze(local());
  const originalProcess = { ...process.env };
  const selected = selecionarPerfilCustodiaLocal(input);
  expect(selected).not.toBe(input);
  expect(selected).toEqual({ ...input, DATABASE_URL: custody, ALTAN_GOVERNANCE_TEST_DATABASE_URL: custody, TEST_CICLO_PG_URL: custody });
  selected.TEST_OPERATIONS_PG_URL = 'changed in copy';
  expect(input).toEqual(local());
  expect(isDeepStrictEqual({ ...process.env }, originalProcess)).toBe(true);
});

test.each([
  { NODE_ENV: 'production' }, { CI: 'true' }, { CI: 'false' }, { GITHUB_ACTIONS: 'true' }, { GITHUB_JOB: 'usability-regression' },
  { DATABASE_URL: custody }, { ALTAN_GOVERNANCE_TEST_DATABASE_URL: custody },
  { DATABASE_URL: custody, ALTAN_GOVERNANCE_TEST_DATABASE_URL: custody, ALTAN_CUSTODY_TEST_DATABASE_URL: pilot },
  { TEST_CICLO_PG_URL: pilot }, { TEST_CICLO_PG_URL: undefined },
  { ALTAN_CUSTODY_TEST_DATABASE_URL: '' }, { DATABASE_URL: undefined, ALTAN_GOVERNANCE_TEST_DATABASE_URL: undefined },
])('rejects mixed, inverted, incomplete or simulated CI profile %#', overrides => {
  expect(() => selecionarPerfilCustodiaLocal({ ...local(), ...overrides })).toThrow();
});

const invalidUrls = raw => [
  raw.replace('postgresql:', 'https:'), raw.replace('127.0.0.1', 'localhost'),
  raw.replace('127.0.0.1', '192.168.1.1'), raw.replace(/:\d+\//, ':5432/'),
  raw.replace(/\/altan_.*$/, '/production'), raw.replace(/\/altan_.*$/, '/other_governance_test'),
  raw.replace(/\/\/[^:]+:/, '//postgres:'), raw + '?schema=public', raw + '#fragment', 'invalid',
];

test.each(invalidUrls(pilot))('rejects altered pilot identity %# without exposing credentials', raw => {
  let error;
  try { selecionarPerfilCustodiaLocal({ ...local(), DATABASE_URL: raw, ALTAN_GOVERNANCE_TEST_DATABASE_URL: raw }); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(Error);
  expect(error.message).not.toContain('synthetic');
});
test.each(invalidUrls(custody))('rejects altered custody identity %# without exposing credentials', raw => {
  let error;
  try { selecionarPerfilCustodiaLocal({ ...local(), ALTAN_CUSTODY_TEST_DATABASE_URL: raw, TEST_CICLO_PG_URL: raw }); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(Error);
  expect(error.message).not.toContain('synthetic');
});

test.each([
  { NODE_ENV: 'test', DATABASE_URL: custody, ALTAN_GOVERNANCE_TEST_DATABASE_URL: custody },
  { NODE_ENV: 'test', CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_JOB: 'usability-regression', DATABASE_URL: custody, ALTAN_GOVERNANCE_TEST_DATABASE_URL: custody },
  { NODE_ENV: 'test' },
])('preserves direct, CI and unconfigured environments without override %#', input => {
  expect(selecionarPerfilCustodiaLocal(input)).toEqual(input);
  expect(selecionarPerfilCustodiaLocal(input)).not.toBe(input);
});

test('accepts observed local PG16 and existing reviewed CI identity', () => {
  expect(() => assertIdentidadeCustodia({ raw: custody, actual, env: { NODE_ENV: 'test' } })).not.toThrow();
  expect(() => assertIdentidadeCustodia({ raw: custody, actual: { ...actual, address: '172.18.0.2', port: 5432 },
    env: { NODE_ENV: 'test', CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_JOB: 'usability-regression' } })).not.toThrow();
});
test.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('refuses loopback %s in the complete CI profile', address => {
  expect(() => assertIdentidadeCustodia({ raw: custody, actual: { ...actual, address },
    env: { NODE_ENV: 'test', CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_JOB: 'usability-regression' } })).toThrow();
});
test.each([
  ['name', 'altan_piloto_governance_test'], ['username', 'usability_test'], ['address', '192.168.1.1'],
  ['address', '172.18.0.2'], ['port', 55490], ['versionNumber', 150016], ['versionNumber', 170000],
])('refuses incompatible observed server %s', (key, value) => {
  expect(() => assertIdentidadeCustodia({ raw: custody, actual: { ...actual, [key]: value }, env: { NODE_ENV: 'test' } })).toThrow();
});

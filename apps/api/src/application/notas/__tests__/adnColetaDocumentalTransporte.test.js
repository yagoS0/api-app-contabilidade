jest.mock('axios', () => ({ create: jest.fn() }));
jest.mock('node:https', () => ({ Agent: jest.fn() }));
jest.mock('../pfxToTls.js', () => ({ extractTlsMaterialFromPfx: jest.fn(() => ({ cert: 'cert', key: 'key' })) }));
jest.mock('../../fiscal/automacaoCicloFiscalContext.js', () => ({ conferirTransporteCicloFiscal: jest.fn(), conferirContribuinteCicloFiscal: jest.fn() }));
import axios from 'axios';
import https from 'node:https';
import { fetchDfeNFSe } from '../adn-nacional/AdnNacionalClient.js';
const get = jest.fn(), destroy = jest.fn();
const options = { cnpj: '53742042000164', ultNSU: '25', pfxBuffer: Buffer.from('fixture'), password: 'fixture' };
beforeEach(() => { jest.clearAllMocks(); axios.create.mockReturnValue({ get }); https.Agent.mockImplementation(() => ({ destroy })); });
test('desativação impede a primeira chamada e libera material TLS', async () => {
  const beforeRequest = jest.fn(async () => { throw Object.assign(Error(), { code: 'ADN_CONFIGURACAO_ALTERADA' }); });
  await expect(fetchDfeNFSe({ ...options, beforeRequest })).rejects.toMatchObject({ code: 'ADN_CONFIGURACAO_ALTERADA' });
  expect(get).not.toHaveBeenCalled(); expect(destroy).toHaveBeenCalledTimes(1);
});
test('revalida antes de cada tentativa de descoberta; desligamento não passa ao próximo NSU', async () => {
  get.mockResolvedValue({ status: 404, data: '', headers: {} });
  const beforeRequest = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValue(Object.assign(Error(), { code: 'PAUSED' }));
  await expect(fetchDfeNFSe({ ...options, ultNSU: '0', autoDiscover: true, beforeRequest })).rejects.toMatchObject({ code: 'PAUSED' });
  expect(get).toHaveBeenCalledTimes(1); expect(destroy).toHaveBeenCalledTimes(1);
});
test('Retry-After permanece disponível sem repetição no mesmo transporte', async () => {
  get.mockResolvedValue({ status: 429, data: '', headers: { 'retry-after': '7200' } });
  await expect(fetchDfeNFSe({ ...options, beforeRequest: jest.fn() })).rejects.toMatchObject({ code: 'HTTP_429', retryAfterSec: 7200 });
  expect(get).toHaveBeenCalledTimes(1);
});

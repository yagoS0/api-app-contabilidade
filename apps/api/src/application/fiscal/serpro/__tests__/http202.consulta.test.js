// Fronteira HTTP sintética; nenhuma rede, banco ou autorização fiscal real.
jest.mock('axios', () => ({ request: jest.fn(), isAxiosError: error => Boolean(error?.isAxiosError) }));
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../SerproCallGuard.js', () => ({
  autorizarChamada: jest.fn(), autorizarDespacho: jest.fn(), concluirChamada: jest.fn(),
}));
jest.mock('../SerproRespostaCache.js', () => ({ lerResposta: jest.fn(), guardarResposta: jest.fn() }));
jest.mock('../SerproRuntimeSettings.js', () => ({
  getResolvedSerproCredentials: jest.fn(async () => ({ baseUrl: 'https://qa.invalid', timeoutMs: 100 })),
}));
jest.mock('../SerproAuthService.js', () => ({ SerproAuthService: jest.fn() }));

import axios from 'axios';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { SerproPgdasdService } from '../SerproPgdasdService.js';
import { autorizarChamada, autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { lerResposta, guardarResposta } from '../SerproRespostaCache.js';

const parametros = {
  contratanteCnpj: '11111111000191', contribuinteCnpj: '11222333000181', periodoApuracao: '2026-10',
};
const ausencia = {
  mensagens: [{ codigo: '[Aviso-PGDASD-MSG_ISN_027]', texto: 'Ausência sintética de declaração.' }],
  dados: '',
};
let client;
beforeEach(() => {
  jest.clearAllMocks();
  axios.request.mockReset();
  autorizarChamada.mockResolvedValue({ id: 'reserva-sintetica', inicio: 0 });
  autorizarDespacho.mockResolvedValue(undefined);
  concluirChamada.mockResolvedValue(undefined);
  lerResposta.mockResolvedValue(null);
  guardarResposta.mockResolvedValue(undefined);
  client = new SerproHttpClient({ authService: {
    authenticate: jest.fn(async () => ({})), buildHttpsAgent: jest.fn(async () => null),
  } });
});

test.each([undefined, 200, 202, 400])('índice HTTP 202, corpo status %s, não comprova ausência', async status => {
  const body = { ...ausencia, ...(status === undefined ? {} : { status }) };
  axios.request.mockResolvedValue({ status: 202, data: body, headers: {} });
  const pgdas = new SerproPgdasdService({ client });
  await expect(pgdas.consultarDeclaracaoIndice(parametros)).rejects.toMatchObject({
    code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA', status: 202, details: body, retryable: false,
  });
  expect(axios.request).toHaveBeenCalledTimes(1);
  expect(axios.request.mock.calls[0][0].data.pedidoDados.idServico).toBe('CONSDECLARACAO13');
  expect(concluirChamada).toHaveBeenCalledTimes(1);
  expect(concluirChamada).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ httpStatus: 202 }));
  expect(guardarResposta).not.toHaveBeenCalled();
});

const payload = idServico => ({
  contribuinte: { numero: parametros.contribuinteCnpj },
  pedidoDados: { idSistema: 'PGDASD', idServico, dados: JSON.stringify({ indicadorTransmissao: false, pa: 202610 }) },
});

test.each(['TRANSDECLARACAO11', 'CONSDECLARACAO13', 'CONSULTIMADECREC14'])(
  '%s bloqueia outros 2xx e conflitos, preservando o pedido', async idServico => {
    const pedido = payload(idServico);
    const original = JSON.stringify(pedido);
    for (const [http, status] of [[201, 200], [204, undefined], [200, 202], [200, 400], [202, 400]]) {
      axios.request.mockResolvedValue({ status: http, data: { ...ausencia, status }, headers: {} });
      await expect(client.post('/Consultar', pedido)).rejects.toMatchObject({
        code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA', status: http,
      });
    }
    expect(JSON.stringify(pedido)).toBe(original);
    expect(axios.request).toHaveBeenCalledTimes(5);
    expect(guardarResposta).not.toHaveBeenCalled();
  },
);

test.each([[400, 200], [422, 400]])('HTTP %s rejeitado com corpo %s conflitante não vira recusa fiscal', async (http, status) => {
  axios.request.mockRejectedValue(Object.assign(new Error('recusa aparente'), {
    isAxiosError: true, response: { status: http, data: { ...ausencia, status } },
  }));
  await expect(client.post('/Consultar', payload('CONSDECLARACAO13'))).rejects.toMatchObject({
    code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA', status: http,
  });
  expect(concluirChamada).toHaveBeenCalledTimes(1);
});

test('HTTP 400 coerente mantém o mapeamento legítimo de erro', async () => {
  const body = { status: 400, mensagens: [{ codigo: '[Erro-PGDASD-001]', texto: 'Recusa legítima.' }] };
  axios.request.mockRejectedValue(Object.assign(new Error('HTTP 400'), {
    isAxiosError: true, response: { status: 400, data: body },
  }));
  await expect(client.post('/Consultar', payload('CONSDECLARACAO13'))).rejects.toMatchObject({
    code: 'SERPRO_BUSINESS_ERROR', status: 400, details: body, message: 'Recusa legítima.',
  });
});

test('HTTP 200 e cache legítimos conservam o contrato do corpo', async () => {
  const body = { ...ausencia, status: 200 };
  axios.request.mockResolvedValue({ status: 200, data: body, headers: {} });
  await expect(client.post('/Consultar', payload('CONSULTIMADECREC14'))).resolves.toBe(body);
  expect(guardarResposta).toHaveBeenCalledTimes(1);
  lerResposta.mockResolvedValue(body);
  await expect(client.post('/Consultar', payload('CONSULTIMADECREC14'))).resolves.toBe(body);
  expect(axios.request).toHaveBeenCalledTimes(1);
});

test('corpo conflitante no cache não libera fallback de rede', async () => {
  lerResposta.mockResolvedValue({ ...ausencia, status: 202 });
  await expect(client.post('/Consultar', payload('CONSULTIMADECREC14'))).rejects.toMatchObject({
    code: 'SERPRO_PGDAS_RESPOSTA_INCONCLUSIVA', status: 200,
  });
  expect(axios.request).not.toHaveBeenCalled();
  expect(autorizarChamada).not.toHaveBeenCalled();
});

test('raw e SITFIS preservam HTTP 202 e o corpo sem interpretação PGDAS', async () => {
  const response = { status: 202, data: { status: 200, protocolo: 'sintetico' }, headers: {} };
  axios.request.mockResolvedValue(response);
  await expect(client.post('/Consultar', payload('CONSDECLARACAO13'), { raw: true })).resolves.toEqual(response);
  await expect(client.post('/Apoiar', { pedidoDados: { idSistema: 'SITFIS', idServico: 'SOLICITAR' } }))
    .resolves.toBe(response.data);
});

// Regressão do ensaio http202.mjs: fronteira HTTP simulada, cadeia fiscal real.
// R06/R20 e seção 38: aceite HTTP inconclusivo não autoriza novo despacho.
// Não comprova persistência, concorrência ou recuperação após reinício.
jest.mock('axios', () => ({
  request: jest.fn(),
  isAxiosError: error => Boolean(error?.isAxiosError),
}));
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../SerproCallGuard.js', () => ({
  autorizarChamada: jest.fn(), autorizarDespacho: jest.fn(), concluirChamada: jest.fn(),
}));
jest.mock('../SerproRespostaCache.js', () => ({
  lerResposta: jest.fn(), guardarResposta: jest.fn(),
}));
jest.mock('../SerproRuntimeSettings.js', () => ({
  getResolvedSerproCredentials: jest.fn(async () => ({
    baseUrl: 'https://qa.invalid', timeoutMs: 100,
  })),
}));
jest.mock('../SerproAuthService.js', () => ({ SerproAuthService: jest.fn() }));

import axios from 'axios';
import { SerproHttpClient } from '../SerproHttpClient.js';
import { SerproPgdasdService } from '../SerproPgdasdService.js';
import { PgdasSimulacaoService } from '../PgdasSimulacaoService.js';
import { executarComAjusteDePeriodos } from '../../../notas/apuracao/v2/FechamentoService.js';
import { autorizarChamada, autorizarDespacho, concluirChamada } from '../SerproCallGuard.js';
import { lerResposta, guardarResposta } from '../SerproRespostaCache.js';

const clone = value => JSON.parse(JSON.stringify(value));
const parametros = {
  competencia: '2026-10', contratanteCnpj: '11111111000191', contribuinteCnpj: '11222333000181',
  atividades: [{ idAtividade: 14, valorInterno: 100, valorExterno: 0 }],
  receitasBrutasAnteriores: ['2026-08', '2026-09'].map(pa => ({ pa, valorInterno: 100, valorExterno: 0 })),
};
const recusaAjustavel = {
  mensagens: [{ codigo: '[Erro-PGDASD-001]', texto: 'SN-Entregar: Foi enviada receita bruta de um período desnecessário: 09/2026. Remova este período e tente novamente.' }],
};
const sucessoAparente = {
  mensagens: [],
  dados: JSON.stringify({
    cnpjCompleto: parametros.contribuinteCnpj, pa: 202610,
    indicadorTransmissao: true, idDeclaracao: 'DECLARACAO-SINTETICA-202',
    dataHoraTransmissao: '20261020123000', valoresDevidos: [{ codigoTributo: 1010, valor: 6 }],
  }),
};

beforeEach(() => {
  jest.clearAllMocks();
  axios.request.mockReset();
  autorizarChamada.mockResolvedValue({ id: 'reserva-sintetica', inicio: 0 });
  autorizarDespacho.mockResolvedValue(undefined);
  concluirChamada.mockResolvedValue(undefined);
  lerResposta.mockResolvedValue(null);
  guardarResposta.mockResolvedValue(undefined);
});

describe.each([200, 400])('HTTP %s com status de corpo inválido', http => {
  test.each([[200], { toString: 0 }, {}, true, null, '0200', '200.0', ' 200 ', 200.5].map(status => [status]))(
    '%j permanece inconclusivo sem ajuste e finaliza a reserva uma vez', async status => {
      const f = preparar([{ http, body: { ...recusaAjustavel, status } }]);
      // Exercise Axios' rejection branch for HTTP 400, preserving the same body.
      if (http === 400) {
        const responder = axios.request.getMockImplementation();
        axios.request.mockImplementation(async request => {
          const response = await responder(request);
          throw Object.assign(new Error('HTTP 400'), { isAxiosError: true, response });
        });
      }
      const outcome = await f.executar();
      expect(conferirTransportes(f, http)).toEqual([[202608, 202609]]);
      expect(axios.request).toHaveBeenCalledTimes(1);
      expect(concluirChamada).toHaveBeenCalledTimes(1);
      expect(guardarResposta).not.toHaveBeenCalled();
      expect(f.onPeriodoRemovido).not.toHaveBeenCalled();
      expect(outcome.value).toBeUndefined();
      expect(outcome.error).toMatchObject({ desfecho: { estado: 'RESULTADO_INCERTO', confirmada: false } });
      expect(outcome.error.desfecho.recusaComprovada).not.toBe(true);
    });
});

test('status canônico textual 200 preserva a resposta conclusiva', async () => {
  const f = preparar([{ http: 200, body: { ...sucessoAparente, status: '200' } }]);
  const outcome = await f.executar();
  expect(outcome.error).toBeUndefined();
  expect(outcome.value.resultado.desfecho).toMatchObject({ estado: 'TRANSMITIDA', confirmada: true });
  expect(axios.request).toHaveBeenCalledTimes(1);
  expect(concluirChamada).toHaveBeenCalledTimes(1);
});

// Injeta somente autenticação/infraestrutura; não substitui post, transmitir,
// transmitirDeclaracao, classificador ou o laço de ajuste de períodos.
function preparar(respostas) {
  const transportes = [];
  axios.request.mockImplementation(async request => {
    transportes.push(clone(request.data));
    const resposta = respostas[Math.min(transportes.length - 1, respostas.length - 1)];
    return { status: resposta.http, headers: {}, data: clone(resposta.body) };
  });
  const client = new SerproHttpClient({ authService: {
    authenticate: jest.fn(async () => ({})), buildHttpsAgent: jest.fn(async () => null),
  } });
  const service = new PgdasSimulacaoService({ pgdasService: new SerproPgdasdService({ client }) });
  const onPeriodoRemovido = jest.fn(async () => {});
  const desfechos = [];
  const entrada = clone(parametros);
  const executar = async () => {
    try {
      const value = await executarComAjusteDePeriodos(async p => {
        try {
          const result = await service.transmitir(p);
          desfechos.push(result.desfecho);
          return result;
        } catch (error) {
          desfechos.push(error.desfecho);
          throw error;
        }
      }, entrada, { onPeriodoRemovido });
      return { value };
    } catch (error) { return { error }; }
  };
  return { executar, transportes, desfechos, entrada, onPeriodoRemovido };
}

function conferirTransportes(f, http) {
  expect(axios.request).toHaveBeenCalledTimes(f.transportes.length);
  for (const [request] of axios.request.mock.calls) {
    expect(request).toMatchObject({ method: 'POST', url: 'https://qa.invalid/Declarar' });
  }
  for (const payload of f.transportes) {
    expect(payload).toMatchObject({
      contribuinte: { numero: parametros.contribuinteCnpj },
      pedidoDados: { idSistema: 'PGDASD', idServico: 'TRANSDECLARACAO11' },
    });
    expect(JSON.parse(payload.pedidoDados.dados)).toMatchObject({ indicadorTransmissao: true, pa: 202610 });
  }
  expect(concluirChamada.mock.calls.map(([, result]) => result.httpStatus))
    .toEqual(f.transportes.map(() => http));
  expect(f.entrada).toEqual(parametros);
  return f.transportes.map(payload => JSON.parse(payload.pedidoDados.dados).declaracao.receitasBrutasAnteriores.map(r => r.pa));
}

describe.each([
  ['202', 202], ['ausente', undefined], ['200 conflitante', 200],
])('HTTP 202 com status no corpo %s', (_nome, status) => {
  test.each([
    ['recusa ajustável', recusaAjustavel],
    ['sucesso aparente', sucessoAparente],
    ['sem conclusão', { mensagens: [] }],
  ])('%s não remove períodos, repete transporte ou conclui transmissão', async (_tipo, body) => {
    const f = preparar([{ http: 202, body: { ...body, ...(status === undefined ? {} : { status }) } }]);
    const outcome = await f.executar();
    const periodos = conferirTransportes(f, 202);

    expect(axios.request).toHaveBeenCalledTimes(1);
    expect(periodos).toEqual([[202608, 202609]]);
    expect(f.onPeriodoRemovido).not.toHaveBeenCalled();
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toMatchObject({ desfecho: { estado: 'RESULTADO_INCERTO', confirmada: false } });
    expect(f.desfechos).toHaveLength(1);
    expect(f.desfechos[0].recusaComprovada).not.toBe(true);
  });
});

test('HTTP 200 com recusa PGDASD legítima mantém o ajuste e conclui somente após a segunda resposta', async () => {
  const f = preparar([
    { http: 200, body: recusaAjustavel },
    { http: 200, body: { ...sucessoAparente, status: 200 } },
  ]);
  const outcome = await f.executar();
  expect(conferirTransportes(f, 200)).toEqual([[202608, 202609], [202608]]);
  expect(axios.request).toHaveBeenCalledTimes(2);
  expect(f.onPeriodoRemovido).toHaveBeenCalledTimes(1);
  expect(f.onPeriodoRemovido).toHaveBeenCalledWith({ lista: 'receitas', pa: '2026-09' });
  expect(f.onPeriodoRemovido.mock.invocationCallOrder[0]).toBeLessThan(axios.request.mock.invocationCallOrder[1]);
  expect(f.desfechos).toEqual([
    expect.objectContaining({ estado: 'ERRO_VALIDACAO', recusaComprovada: true, confirmada: false }),
    expect.objectContaining({ estado: 'TRANSMITIDA', confirmada: true }),
  ]);
  expect(outcome.error).toBeUndefined();
  expect(outcome.value).toMatchObject({
    resultado: { desfecho: { estado: 'TRANSMITIDA', confirmada: true } },
    receitasAceitas: [parametros.receitasBrutasAnteriores[0]],
    periodosRemovidos: { receitas: ['2026-09'], folhas: [] },
  });
});

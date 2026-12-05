import { consultarFs12DaApuracao } from '../consultarFs12DaApuracao.js';
test('consulta histórico escopado sem escrita e sem liberar cálculo', async () => {
  const entrada = { portalClientId: 'p', competencia: '2026-11', autorId: 'u' };
  const lerHistorico = jest.fn(async () => [{ id: 'r1', revisao: 1 }]);
  const autorizar = jest.fn();
  const result = await consultarFs12DaApuracao(entrada, { transacionar: fn => fn({ autorizar,
    lerContexto: async () => ({ empresaId: 'c', competenciaApuracao: '2026-11', inicioAtividade: '2026-11',
      regimeDoPeriodo: { empresaId: 'c', competencia: '2026-11', tipo: 'SIMPLES_NACIONAL', referencia: 'r1' } }),
    agora: () => '2026-11-16T12:00:00Z', hash: () => 'hash', lerHistorico }) });
  expect(autorizar).toHaveBeenCalledWith(entrada);
  expect(lerHistorico).toHaveBeenCalledWith({ ...entrada, companyId: 'c' });
  expect(result).toMatchObject({ revisaoVigente: 1, autorizaEfeitoFiscal: false, integracao: { permiteNovoCalculo: false } });
});
test('D063 consulta identifica cadastro antes da janela e mantém transação sem escrita', async () => {
  const entrada = { portalClientId: 'p', competencia: '2026-11', autorId: 'u' };
  const autorizar = jest.fn(), lerHistorico = jest.fn(async () => []);
  const transacionar = jest.fn(fn => fn({ autorizar, lerHistorico, hash: () => 'hash', agora: () => '2026-11-16T12:00:00Z',
    lerContexto: async () => ({ empresaId: 'c', competenciaApuracao: entrada.competencia, inicioAtividade: null, regimeDoPeriodo: null }) }));
  const out = await consultarFs12DaApuracao(entrada, { transacionar });
  expect(out.preparacao.permitePrepararFolha).toBe(false);
  expect(out.preparacao.itens.map(i => i.codigo)).toEqual(['ABERTURA_NAO_COMPROVADA', 'VIGENCIA_NAO_COMPROVADA']);
  expect(transacionar).toHaveBeenCalledWith(expect.any(Function), { escrita: false });
  expect(autorizar).toHaveBeenCalledWith(entrada);
  expect(lerHistorico).toHaveBeenCalledWith({ ...entrada, companyId: 'c' });
});

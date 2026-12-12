import { criarSalvamentoComposicaoManualRbt12 } from '../salvarComposicaoManualRbt12.js';
const manifesto = 'a'.repeat(64);
const entrada = { portalClientId: 'p', competencia: '2026-11', autorId: 'u', revisaoEsperada: 0, manifestoEsperado: manifesto, chaveIdempotencia: 'pedido-123', serie: [{ pa: '2026-10', valorInternoCentavos: 0, valorExternoCentavos: 101 }] };
function fixture() {
  const leitura = { manifesto, contextoTributario: { empresaId: 'c' } };
  const c = { ...leitura, abertura: '2026-10-01', meses: [{ pa: '2026-10', declarada: null }] };
  const portas = { autorizar: jest.fn(), lerFontes: jest.fn(async () => leitura), lerPedido: jest.fn(), conferirSemExecucao: jest.fn(), inserir: jest.fn() };
  const salvar = criarSalvamentoComposicaoManualRbt12({ consultar: async () => c, transacionar: async (e, run) => run(portas), hash: JSON.stringify, agora: () => '2026-12-12T12:00:00Z' });
  return { salvar, portas, leitura, c };
}

test('primeira série vazia mantém revisão zero e manifesto, sem persistir ou invalidar cálculo', async () => {
  const f = fixture();
  const antes = JSON.stringify(f.leitura);
  expect(await f.salvar({ ...entrada, serie: [] })).toMatchObject({ ok: true, semAlteracao: true,
    manual: { portalClientId: 'p', competencia: '2026-11', revisao: 0, serie: [] } });
  expect(JSON.stringify(f.leitura)).toBe(antes);
  expect(f.portas.autorizar).toHaveBeenCalledTimes(1);
  expect(f.portas.inserir).not.toHaveBeenCalled();
  expect(f.portas.conferirSemExecucao).not.toHaveBeenCalled();
});

test('limpar valores manuais anteriores cria revisão e conserva controle de execução', async () => {
  const f = fixture();
  f.leitura.manual = { revisao: 1, serie: entrada.serie };
  expect(await f.salvar({ ...entrada, revisaoEsperada: 1, serie: [] })).toMatchObject({
    manual: { revisao: 2, revisaoAnterior: 1, serie: [] }, repetido: false });
  expect(f.portas.inserir).toHaveBeenCalledTimes(1);
  expect(f.portas.conferirSemExecucao).toHaveBeenCalledTimes(1);
});
test('persiste autoria, revisão e valores completos sem documento; replay não escreve', async () => {
  const f = fixture(), r = await f.salvar(entrada);
  expect(r.manual).toMatchObject({ autorId: 'u', companyId: 'c', revisao: 1, origem: 'MANUAL_APURACAO', serie: entrada.serie });
  f.leitura.manual = r.manual; f.portas.lerPedido.mockResolvedValue(r.manual);
  expect(await f.salvar(entrada)).toMatchObject({ repetido: true });
  expect(f.portas.inserir).toHaveBeenCalledTimes(1); expect(f.portas.autorizar).toHaveBeenCalledTimes(2);
  await expect(f.salvar({ ...entrada, serie: [] })).rejects.toMatchObject({ code: 'RBT12_REPLAY_CONFLITANTE' });
});
test('revisão concorrente, fonte alterada, acesso negado e execução incerta não escrevem', async () => {
  for (const preparar of [f => { f.leitura.manifesto = 'b'.repeat(64); }, f => { f.leitura.manual = { revisao: 2 }; },
    f => f.portas.autorizar.mockRejectedValue(Error('acesso')), f => f.portas.conferirSemExecucao.mockRejectedValue(Error('incerta'))]) {
    const f = fixture(); preparar(f);
    await expect(f.salvar(entrada)).rejects.toThrow(); expect(f.portas.inserir).not.toHaveBeenCalled();
  }
});
test('sem autenticação, janela inválida e falha na auditoria não anunciam sucesso', async () => {
  const f = fixture();
  await expect(f.salvar({ ...entrada, autorId: null })).rejects.toMatchObject({ status: 401 });
  await expect(f.salvar({ ...entrada, competencia: '2026-13' })).rejects.toThrow();
  f.portas.inserir.mockRejectedValue(Error('auditoria'));
  await expect(f.salvar(entrada)).rejects.toThrow('auditoria');
});

test('restaurar série salva mantém revisão e não invalida cálculo', async () => {
  const f = fixture();
  f.leitura.manual = { portalClientId: 'p', competencia: '2026-11', revisao: 1, serie: entrada.serie };
  const r = await f.salvar({ ...entrada, revisaoEsperada: 1,
    serie: entrada.serie.map(m => ({ valorExternoCentavos: m.valorExternoCentavos, pa: m.pa, valorInternoCentavos: m.valorInternoCentavos })) });
  expect(r).toMatchObject({ ok: true, semAlteracao: true, manual: { revisao: 1 } });
  expect(f.portas.autorizar).toHaveBeenCalledTimes(1);
  expect(f.portas.inserir).not.toHaveBeenCalled();
  expect(f.portas.conferirSemExecucao).not.toHaveBeenCalled();
});

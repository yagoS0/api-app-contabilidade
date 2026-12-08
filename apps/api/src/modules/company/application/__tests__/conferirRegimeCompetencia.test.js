import { criarConferenciaRegimeCompetencia } from '../conferirRegimeCompetencia.js';
const entrada = { companyId: 'a', competencia: '2026-11' };
const fatos = { portal: { id: 'a' }, company: { id: 'legacy-a' }, historico: [], cadastro: null,
  documentos: [{ id: 'doc-a', competencia: '2026-10' }, { id: 'doc-b', competencia: '2026-11' }] };
function fixture() {
  const deps = { ler: jest.fn(async () => fatos), classificar: jest.fn(() => null),
    conferirDocumento: jest.fn(async d => ({ ...d, verificacao: 'VERIFICADO' })), revisao: JSON.stringify };
  return { deps, run: criarConferenciaRegimeCompetencia(deps) };
}
test('leitura preserva identidade, não promove documento a regime e isola falha de documento', async () => {
  const { deps, run } = fixture();
  deps.conferirDocumento.mockRejectedValueOnce(Error('storage interno'));
  const r = await run(entrada);
  expect(r.regime).toBeNull(); expect(r.companyId).toBe('a');
  expect(r.documentos.map(d => d.verificacao)).toEqual(['INDISPONIVEL', 'VERIFICADO']);
  expect(JSON.stringify(r)).not.toContain('storage interno');
  expect(deps.ler).toHaveBeenCalledTimes(2);
});
test('revisão material alterada durante leitura rejeita resultado obsoleto', async () => {
  const { deps, run } = fixture();
  deps.ler.mockResolvedValueOnce(fatos).mockResolvedValueOnce({ ...fatos, historico: [{ id: 'novo' }] });
  await expect(run(entrada)).rejects.toMatchObject({ status: 409 });
});
test.each(['2027-01', '2026-13', '2026-1', null])('competência inválida ou fora do incremento: %s', async competencia => {
  const { deps, run } = fixture();
  await expect(run({ ...entrada, competencia })).rejects.toMatchObject({ status: 422 });
  expect(deps.ler).not.toHaveBeenCalled();
});
test('empresa ausente ou identidade diferente é recusada antes de acessar documentos', async () => {
  const { deps, run } = fixture(); deps.ler.mockResolvedValue({ ...fatos, portal: { id: 'b' } });
  await expect(run(entrada)).rejects.toMatchObject({ status: 404 });
  expect(deps.conferirDocumento).not.toHaveBeenCalled();
});

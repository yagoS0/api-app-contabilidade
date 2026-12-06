import { criarConsultaComposicaoRbt12 } from '../consultarComposicaoRbt12.js';
test('leitura escopada, limite de PDFs e resposta sem texto/chaves internas', async () => {
  const lerFontes = jest.fn(async () => ({ fontes: Array.from({ length: 13 }, (_, i) => ({ id: `${i}`, competencia: '2026-10', situacao: 'VIGENTE', storageKey: 'secret', rawText: 'private' })), notas: [] }));
  let permitidos = 0;
  const lerDocumento = jest.fn(async (f, { reservarArquivo }) => { if (reservarArquivo()) permitidos++; return { receitas: [], erro: 'PDF_AUSENTE' }; });
  const r = await criarConsultaComposicaoRbt12({ lerFontes, lerDocumento })({ portalClientId: 'p', competencia: '2026-11' });
  expect(lerFontes).toHaveBeenCalledWith({ portalClientId: 'p', competencia: '2026-11' });
  expect(permitidos).toBe(12); expect(r.mesesDeclarados).toBe(0); expect(JSON.stringify(r)).not.toMatch(/secret|private|storageKey|rawText/);
});
test('valida antes de I/O, ausência não é zero, substituída não baixa PDF', async () => {
  const lerFontes = jest.fn(async () => null), lerDocumento = jest.fn();
  const consultar = criarConsultaComposicaoRbt12({ lerFontes, lerDocumento });
  await expect(consultar({ portalClientId: 'p', competencia: 'invalid' })).rejects.toMatchObject({ status: 400 });
  expect(lerFontes).not.toHaveBeenCalled();
  await expect(consultar({ portalClientId: 'p', competencia: '2026-11' })).rejects.toMatchObject({ status: 404 });
  lerFontes.mockResolvedValue({ fontes: [{ id: 'old', situacao: 'SUBSTITUIDA' }], notas: [] });
  await consultar({ portalClientId: 'p', competencia: '2026-11' }); expect(lerDocumento).not.toHaveBeenCalled();
});

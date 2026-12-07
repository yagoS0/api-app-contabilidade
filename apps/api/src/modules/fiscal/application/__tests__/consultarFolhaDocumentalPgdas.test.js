import { consultarFolhaDocumentalPgdas } from '../consultarFolhaDocumentalPgdas.js';
const entrada = { portalClientId: 'sintetica', competencia: '2026-11', meses: ['2026-09'] };
const texto = '2.3) Folha de Salários Anteriores (R$) 09/2026 321,00 2.4)';
test('consulta só versões vigentes, limita extração e mantém erro sem confirmação', async () => {
  const fontes = [...Array.from({ length: 13 }, (_, i) => ({ situacao: 'VIGENTE', competencia: '2026-10', numeroDeclaracao: String(i) })),
    { situacao: 'SUBSTITUIDA', numeroDeclaracao: 'antiga' }, { situacao: 'INCONCLUSIVA', numeroDeclaracao: 'incerta' }];
  const lerDocumento = jest.fn(async (f, { reservarArquivo }) => reservarArquivo()
    ? { rawText: texto, meio: 'PDF_ENVELOPE' } : { erro: 'LIMITE_ARQUIVOS' });
  const out = await consultarFolhaDocumentalPgdas(entrada, { lerFontes: async () => ({ fontes }), lerDocumento });
  expect(lerDocumento).toHaveBeenCalledTimes(13);
  expect(out.confirmada).toBe(false); expect(out.evidencias).toHaveLength(13);
  expect(out.evidencias[12]).toMatchObject({ erro: 'LIMITE_ARQUIVOS', serie: [] });
  expect(out.meses[0]).toMatchObject({ situacao: 'DISPONIVEL', valorCentavos: 32100 });
});
test('falha de leitura não fabrica ausência nem confirmação', async () => {
  await expect(consultarFolhaDocumentalPgdas(entrada, { lerFontes: async () => { throw Error('indisponível'); } }))
    .rejects.toThrow('indisponível');
  const out = await consultarFolhaDocumentalPgdas(entrada, { lerFontes: async () => ({ fontes: [{ situacao: 'VIGENTE', competencia: '2026-10' }] }),
    lerDocumento: async () => ({ erro: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' }) });
  expect(out).toMatchObject({ confirmada: false, evidencias: [{ serie: [], erro: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' }],
    meses: [{ situacao: 'AUSENTE', valorCentavos: null }] });
});

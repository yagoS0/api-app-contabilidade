import { prepararConsolidacaoLocalSn, verificarConsolidacaoLocalSn } from '../consolidacaoLocalSn.js';
import { listarRevisoesSn } from '../revisaoLocalSn.js';
import { consultarGrupo } from '../../../application/grupoEstabelecimentosPgdas.js';
import { gravarGrupoSn } from '../persistenciaSn.js';
jest.mock('../revisaoLocalSn.js', () => ({ listarRevisoesSn: jest.fn() }));
jest.mock('../persistenciaSn.js', () => ({ persistenciaSnAtiva: () => true, prepararGruposSn: jest.fn(), contextoSn: async () => ({ papel: 'MATRIZ' }), transacaoSn: (db, fn) => fn(db), gravarGrupoSn: jest.fn() }));
jest.mock('../../../application/grupoEstabelecimentosPgdas.js', () => ({ consultarGrupo: jest.fn() }));
jest.mock('../grupoEstabelecimentosPgdas.js', () => ({ portasGrupoPgdas: () => ({ hash: JSON.stringify, conferirDisponibilidade: async () => {} }) }));
const entrada = { portalClientId: 'm', autorId: 'autenticado', competencia: '2026-10' };
const membros = [{ portalClientId: 'm', vinculoId: 'vm', cnpj: '12345678000100', papel: 'MATRIZ' }, { portalClientId: 'f', vinculoId: 'vf', cnpj: '12345678000200', papel: 'FILIAL' }];
function fixture(valores) {
  const locais = { membros, pendencias: [], revisoes: membros.map((m,i) => ({ ...m, id: `r${i}`, revisao: 1, formulario: {
    regimeApuracao: 'COMPETENCIA', semMovimento: valores[i] === 0, valorInterno: valores[i], valorExterno: 0,
    atividades: valores[i] ? [{ idAtividade: 1, valorInterno: valores[i], valorExterno: 0, cnpjEstabelecimento: m.cnpj }] : [] } })) };
  listarRevisoesSn.mockResolvedValue(locais);
  consultarGrupo.mockResolvedValue({ opcoes: membros, manifesto: 'manifesto', revisao: 0, composicao: null });
  return locais;
}
beforeEach(() => jest.clearAllMocks());
test('mudança da composição autenticada impede materialização', async () => {
  const locais = fixture([60,40]);
  const previa = await prepararConsolidacaoLocalSn({}, entrada, { persistir: false });
  locais.revisoes[1].revisao++;
  await expect(prepararConsolidacaoLocalSn({}, entrada, { grupoEsperado: previa.grupoEstabelecimentos }))
    .rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
  expect(gravarGrupoSn).not.toHaveBeenCalled();
});
test('prévia determinística não cria composição e gravação preserva conteúdo', async () => {
  fixture([60,40]);
  const previa = await prepararConsolidacaoLocalSn({}, entrada, { persistir: false });
  expect(await prepararConsolidacaoLocalSn({}, entrada, { persistir: false })).toEqual(previa);
  expect(gravarGrupoSn).not.toHaveBeenCalled();
  const salvo = await prepararConsolidacaoLocalSn({}, { ...entrada, ...previa });
  expect(salvo.grupoEstabelecimentos).toMatchObject(previa.grupoEstabelecimentos);
  expect(salvo.atividades).toEqual(previa.atividades);
});
test.each([undefined, 'CAIXA'])('regime ausente ou divergente retorna erro de domínio: %s', async regimeApuracao => {
  fixture([60,40]);
  const r = await prepararConsolidacaoLocalSn({}, entrada);
  consultarGrupo.mockResolvedValue({ opcoes: membros, manifesto: 'manifesto', revisao: 1, composicao: r.grupoEstabelecimentos });
  await expect(verificarConsolidacaoLocalSn({}, { ...entrada, ...r, regimeApuracao }))
    .rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
});
test.each([[60,40],[100,0]])('compõe %s/%s sem duplicar receita', async (a,b) => {
  fixture([a,b]);
  const r = await prepararConsolidacaoLocalSn({}, entrada);
  expect(r.totaisConsolidados).toEqual({ valorInterno: 100, valorExterno: 0 });
  expect(r.totaisEstabelecimentos.map(t => t.valorInterno)).toEqual([a,b]);
  expect(r.totaisEstabelecimentos.map(t => t.semMovimento)).toEqual([a === 0,b === 0]);
  expect(r.grupoEstabelecimentos.revisoesLocais).toHaveLength(2);
  expect(gravarGrupoSn).toHaveBeenCalledTimes(1);
});
test('formulário consolidado deve corresponder às revisões do servidor', async () => {
  fixture([60,40]);
  const r = await prepararConsolidacaoLocalSn({}, entrada);
  consultarGrupo.mockResolvedValue({ opcoes: membros, manifesto: 'manifesto', revisao: 1, composicao: r.grupoEstabelecimentos });
  await expect(verificarConsolidacaoLocalSn({}, { ...entrada, ...r })).resolves.toEqual(r);
  await expect(verificarConsolidacaoLocalSn({}, { ...entrada, ...r,
    totaisConsolidados: { valorInterno: 999, valorExterno: 0 } })).rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
  await expect(verificarConsolidacaoLocalSn({}, { ...entrada, ...r,
    atividades: [] })).rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
});
test('pendência não vira zero', async () => {
  const l = fixture([60,40]); l.pendencias.push({ portalClientId: 'f', motivo: 'REVISAO_LOCAL_PENDENTE' });
  await expect(prepararConsolidacaoLocalSn({}, entrada)).rejects.toMatchObject({ code: 'SN_REVISAO_LOCAL_PENDENTE' });
  expect(gravarGrupoSn).not.toHaveBeenCalled();
});
test('repetição preserva revisão; alteração local recusa prova anterior e ausência de versão', async () => {
  const l = fixture([60,40]);
  const r = await prepararConsolidacaoLocalSn({}, entrada);
  consultarGrupo.mockResolvedValue({ opcoes: membros, manifesto: 'manifesto', revisao: 1, composicao: r.grupoEstabelecimentos });
  expect((await prepararConsolidacaoLocalSn({}, entrada)).grupoEstabelecimentos).toEqual(r.grupoEstabelecimentos);
  expect(gravarGrupoSn).toHaveBeenCalledTimes(1);
  await expect(verificarConsolidacaoLocalSn({}, entrada)).rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
  l.revisoes[1].revisao = 2;
  await expect(verificarConsolidacaoLocalSn({}, { ...entrada, grupoEstabelecimentos: r.grupoEstabelecimentos })).rejects.toMatchObject({ code: 'SN_CONSOLIDACAO_DESATUALIZADA' });
});

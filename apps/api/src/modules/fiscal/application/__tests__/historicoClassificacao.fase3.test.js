import { consultarSugestaoAtividadesPgdas } from '../consultarSugestaoAtividadesPgdas.js';
import { lerFontesSugestaoAtividadesPgdas } from '../../infrastructure/prisma/leituraFontesSugestaoAtividadesPgdas.js';
import { criarVinculoCalculo, validarCalculoConfirmado } from '../../../../application/notas/apuracao/v2/CalculoConfirmado.js';

const entrada = { portalClientId: 'matriz-sintetica', competencia: '2026-11' };
const cnpj = '11222333000181';
const descricao = 'Locação de bens móveis para o exterior';
function fixture({ grupo = false, beneficio = false } = {}) {
  const atividades = beneficio ? [{ idAtividade: 1, valorInterno: 100, valorExterno: 0,
    reducoes: [{ codTributo: 1007, identificador: 1, valor: 50, percentualReducao: 20 }],
    referenciasTributarias: [{ codigoTributo: 1007, tipo: 'reducoes', referencia: 'Fundamento sintético' }] }]
    : [{ idAtividade: 8, valorInterno: 0, valorExterno: 900 }];
  const formulario = { atividades, folhaMensal12: [], regimeApuracao: 'COMPETENCIA',
    ...(grupo ? { grupoEstabelecimentos: { estabelecimentos: [{ cnpj }], revisao: 1 } } : {}) };
  const vinculo = criarVinculoCalculo({ ...entrada, competencia: '2026-10', formulario,
    receitasBrutasAnteriores: [], folhasSalario: [], contribuinteCnpj: cnpj, contratanteCnpj: '11111111000191' });
  const snapshot = { portalClientId: entrada.portalClientId, competencia: '2026-10', estado: 'transmitida', numeroDeclaracao: 'd2',
    idempotencyKey: vinculo.calculoId, atividadesEscolhidas: atividades, folhaMensal12: [], createdAt: new Date('2026-10-30'),
    simulacaoSerpro: { _portalCalculo: vinculo, _portalTransmissao: { resultado: 'TRANSMITIDA', evidencia: {
      origem: 'ALTAN', contribuinteCnpj: cnpj, competencia: '2026-10', numeroDeclaracao: 'd2',
    } } } };
  const circular = { id: 'c', portalClientId: entrada.portalClientId, competencia: '2026-10', pgdasNumeroDeclaracao: 'd2',
    serproSyncStatus: 'SUCCESS', pgdasDeclaracaoFileId: 'pdf-retificadora', metadata: { pgdasHistoricoId: 'v2',
      declarationIndexResponse: { status: 200, dados: { numeroDeclaracao: 'd2', periodoApuracao: '202610', cnpj } } } };
  const company = { id: 'company', updatedAt: new Date('2026-01-01'), dataAbertura: new Date('2020-01-01'),
    regimeHistorico: [{ id: 'regime', companyId: 'company', regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'),
      vigenciaFim: null, updatedAt: new Date('2026-01-01') }] };
  const cadastro = { updatedAt: new Date('2026-01-01') };
  const historico = ['1', '2'].map(n => ({ key: `pgdas_historico:${entrada.portalClientId}:2026-10:v${n}`,
    value: { id: `v${n}`, companyId: entrada.portalClientId, competencia: '2026-10', numeroDeclaracao: `d${n}` } }));
  const db = {
    portalClient: { findUnique: jest.fn(async () => ({ id: entrada.portalClientId, companyId: 'company', cnpj })) },
    company: { findUnique: jest.fn(async () => company) }, cadastroFiscal: { findUnique: jest.fn(async () => cadastro) },
    companyMonthlyCircular: { findFirst: jest.fn(async () => circular) },
    apuracaoSnapshot: { findMany: jest.fn(async () => [snapshot]) },
    appSetting: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => historico),
      findUnique: jest.fn(async ({ where }) => ({ value: { portalClientId: entrada.portalClientId,
        competencia: where.key.slice(-7), valor: 'COMPETENCIA', revisao: 1, autorId: 'contador', referencia: 'Documento sintético' } })) },
    atividadePgdasd: { findMany: jest.fn(async () => [{ idAtividade: 8, descricao, mercado: 'EXTERNO' },
      { idAtividade: 1, descricao: 'Revenda', mercado: 'INTERNO' }]) },
  };
  const portas = { lerFontes: e => lerFontesSugestaoAtividadesPgdas(db, e),
    lerDocumento: jest.fn(async () => ({ rawText: `Valor do Débito por Tributo para a Atividade (R$):\n${descricao}\nReceita Bruta Informada: R$ 900,00` })) };
  return { db, portas, snapshot, circular, cadastro, company, historico };
}

test.each([false, true])('referência íntegra da retificadora, benefício parcial=%s, nunca vira confirmação', async beneficio => {
  const f = fixture({ beneficio }); const antes = structuredClone(f.snapshot);
  expect(validarCalculoConfirmado(f.snapshot, { ...entrada, competencia: '2026-10', calculoId: f.snapshot.idempotencyKey }))
    .toBe(f.snapshot.simulacaoSerpro._portalCalculo);
  const r = await consultarSugestaoAtividadesPgdas(entrada, f.portas);
  expect(r).toMatchObject({ situacao: 'SUGESTAO', origem: 'FORMULARIO_TRANSMITIDO', confirmada: false,
    fonte: { revisao: 'v2', numeroDeclaracao: 'd2' } });
  expect(r.atividades[0]).toMatchObject({ valorInterno: null, valorExterno: null, requerRevisao: true, executavel: !beneficio });
  if (beneficio) expect(r.atividades[0]).toMatchObject({ motivo: 'BENEFICIO_EXIGE_NOVOS_VALORES',
    reducoes: [{ valor: null, percentualReducao: null }] });
  expect(f.portas.lerDocumento).not.toHaveBeenCalled(); expect(f.snapshot).toEqual(antes);
});

test('histórico sem referência de revisão do regime não promove formulário transmitido', async () => {
  const f = fixture(); delete f.company.regimeHistorico[0].updatedAt;
  const r = await consultarSugestaoAtividadesPgdas(entrada, f.portas);
  expect(r).toMatchObject({ origem: 'DECLARACAO_ANTERIOR', confirmada: false, motivo: 'CONTEXTO_NAO_COMPROVADO' });
  expect(r.atividades.every(a => a.executavel === false && a.valorInterno === null && a.valorExterno === null)).toBe(true);
  expect(f.portas.lerDocumento).toHaveBeenCalledTimes(1);
});

test('grupo confirmado anterior só fornece sugestão documental parcial, sem replicar distribuição das filiais', async () => {
  const f = fixture({ grupo: true });
  const r = await consultarSugestaoAtividadesPgdas(entrada, f.portas);
  expect(r).toMatchObject({ origem: 'DECLARACAO_ANTERIOR', confirmada: false });
  expect(f.portas.lerDocumento).toHaveBeenCalledWith(expect.objectContaining({ storageKey: 'pdf-retificadora' }));
  expect(r.atividades[0]).toMatchObject({ valorInterno: null, valorExterno: null });
  expect(r).not.toHaveProperty('grupoEstabelecimentos');
  expect(r.atividades[0]).not.toHaveProperty('cnpjEstabelecimento');
});

test.each(['company', 'cadastro'])('cadastro %s posterior à transmissão invalida reaproveitamento do formulário', async campo => {
  const f = fixture(); f[campo].updatedAt = new Date('2026-11-01');
  expect((await consultarSugestaoAtividadesPgdas(entrada, f.portas)).origem).toBe('DECLARACAO_ANTERIOR');
  expect(f.portas.lerDocumento).toHaveBeenCalledTimes(1);
});

test.each(['2026-11', '2026-12'])('fonte de competência %s não é referência anterior', async competencia => {
  const f = fixture(); f.circular.competencia = competencia;
  expect(await consultarSugestaoAtividadesPgdas(entrada, f.portas)).toMatchObject({ situacao: 'PENDENTE',
    motivo: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA', atividades: [] });
  expect(f.portas.lerDocumento).not.toHaveBeenCalled();
});

test('retificadora nova no índice não promove formulário e PDF anteriores', async () => {
  const f = fixture(); f.circular.metadata.declarationIndexResponse.dados.numeroDeclaracao = 'd3';
  expect(await consultarSugestaoAtividadesPgdas(entrada, f.portas)).toMatchObject({ situacao: 'PENDENTE',
    motivo: 'REVISAO_DOCUMENTAL_INCONCLUSIVA', atividades: [] });
  expect(f.portas.lerDocumento).not.toHaveBeenCalled(); expect(f.historico).toHaveLength(2);
});

test('alteração cadastral durante leitura do PDF descarta sugestão do grupo anterior', async () => {
  const f = fixture({ grupo: true }); const ler = f.portas.lerDocumento.getMockImplementation();
  f.portas.lerDocumento.mockImplementation(async fonte => { f.company.updatedAt = new Date('2026-12-01'); return ler(fonte); });
  expect(await consultarSugestaoAtividadesPgdas(entrada, f.portas)).toMatchObject({ situacao: 'PENDENTE', motivo: 'FONTE_ALTERADA', atividades: [] });
});

jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
import { previaFiscalDoContador } from '../previaFiscalDoContador.js';

const historico = [{ regime: 'SIMPLES', vigenciaInicio: '2025-01-01', vigenciaFim: '2026-01-15' },
  { regime: 'LUCRO_PRESUMIDO', vigenciaInicio: '2026-01-16', vigenciaFim: null }];
function preparar(company = {}, extras = {}) {
  const db = { companyMonthlyCircular: { findFirst: jest.fn(async () => null) }, apuracao: { findUnique: jest.fn(async () => null) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) }, portalClient: { findUnique: jest.fn(async () => ({ companyId: 'legado' })) },
    company: { findUnique: jest.fn(async () => ({ regimeTributario: 'LUCRO_REAL', regimeHistorico: historico,
      codigoMunicipioIbge: '3304557', codigoServicoNacional: '170601', ...company })) } };
  const deps = { db, perfisHabilitados: false, ibscbsLigado: false, ambiente: 'homolog', ...extras };
  return { db, executar: (entrada = {}) => previaFiscalDoContador({ portalClientId: 'portal-1', competencia: '2025-12', ...entrada }, deps) };
}
function prepararDispensa(pAliq) {
  const perfil = { id: 'p1', ativo: true, codigoServicoNacional: '170601', categoriaObrigacaoIbscbs: 'SERVICO_ISS',
    tribISSQN: '1', regApTribSN: '1', pAliq };
  return preparar({ regimeHistorico: [{ regime: 'SIMPLES', vigenciaInicio: '2027-01-01', apuracaoIbsCbs: 'NO_DAS' }] },
    { perfisHabilitados: true, resolverPerfil: async () => ({ temPerfil: true, perfisAtivos: 1, perfil }) });
}
test('prévia do contador confere NO_DAS pelo relógio do servidor', async () => {
  const { executar } = prepararDispensa();
  jest.useFakeTimers().setSystemTime(new Date('2027-03-01T02:59:59Z'));
  try {
    expect(await executar({ competencia: '2027-02' })).toMatchObject({ ok: true, contextoFiscal: { ibscbs: { informar: false } } });
    const servico = { issRetido: 'sim', tpRetISSQN: 2, aliquota: 5 };
    expect(await executar({ competencia: '2027-02', servico })).toMatchObject({
      ok: true, iss: { retido: true, informar: true, pAliq: '5.00' },
    });
    expect(await executar({ competencia: '2027-02', servico: { ...servico, tpRetISSQN: 1 } }))
      .toMatchObject({ ok: false, pendencias: [{ codigo: 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE' }] });
    jest.setSystemTime(new Date('2027-03-01T03:00:00Z'));
    expect((await executar({ competencia: '2027-02' })).ok).toBe(false);
  } finally { jest.useRealTimers(); }
});
test.each([
  [{ pAliq: 5 }, null, '5.00', 'OPERACAO'],
  [{ aliquota: null, pAliq: null, pIss: '2,75' }, null, '2.75', 'OPERACAO'],
  [{ pAliq: '3,50', pIss: '' }, null, '3.50', 'OPERACAO'],
  [{ pIss: 5 }, 3, '3.00', 'PERFIL'],
])('prévia NO_DAS usa a alíquota da emissão para %j com perfil %s', async (campos, pAliq, esperado, fonteAliquota) => {
  const { executar } = prepararDispensa(pAliq);
  jest.useFakeTimers().setSystemTime(new Date('2027-02-10T12:00:00Z'));
  try {
    const servico = { issRetido: 'sim', tpRetISSQN: 2, ...campos };
    expect(await executar({ competencia: '2027-02', servico })).toMatchObject({
      ok: true, iss: { retido: true, informar: true, pAliq: esperado, fonteAliquota },
    });
  } finally { jest.useRealTimers(); }
});
test('prévia anterior à dispensa preserva a leitura estrita da retenção', async () => {
  expect(await preparar().executar({ servico: { issRetido: 'sim', aliquota: 5 } }))
    .toMatchObject({ ok: true, iss: { retido: false, informar: false } });
  expect(await preparar().executar({ servico: { issRetido: true, pAliq: 5 } }))
    .toMatchObject({ ok: false, pendencias: [{ codigo: 'NFSE_PALIQ_OBRIGATORIA_AUSENTE' }] });
});
test('prévia usa histórico e mesmo núcleo da emissão, sem escrita ou rede', async () => {
  const { executar, db } = preparar();
  const r = await executar();
  expect(r).toMatchObject({ ok: true, ambiente: 'homolog', validacaoIntegral: false,
    regimeVigente: { regime: 'SIMPLES', fonte: 'REGIME_HISTORICO' }, contextoFiscal: { obrigacao: { estado: 'FACULTATIVO' } } });
  expect(db.company.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'legado' } }));
});
test('mês com mudança bloqueia, dia resolve novo regime', async () => {
  const { executar } = preparar();
  expect((await executar({ competencia: '2026-01' })).pendencias[0].codigo).toBe('NFSE_REGIME_HISTORICO_AMBIGUO');
  expect(await executar({ competencia: '2026-01-16' })).toMatchObject({ ok: true, regimeVigente: { regime: 'LUCRO_PRESUMIDO' } });
});
test('regime atual não preenche histórico ausente', async () => {
  expect(await preparar({ regimeHistorico: [] }).executar()).toMatchObject({ ok: false, pendencias: [{ codigo: 'NFSE_REGIME_SEM_VIGENCIA' }] });
});
test('prévia preserva campos fiscais do perfil para detectar alteração antes de confirmar', async () => {
  const perfil = { id: 'p1', codigoServicoNacional: '170601', regApTribSN: '1', tribISSQN: '1', retencaoFederalArt30: true };
  const { executar } = preparar({}, { perfisHabilitados: true, resolverPerfil: async () => ({ temPerfil: true, perfisAtivos: 1, perfil }) });
  const antes = await executar({ perfilId: 'p1' });
  perfil.retencaoFederalArt30 = false;
  const depois = await executar({ perfilId: 'p1' });
  expect(antes.configuracaoFiscal.perfil.retencaoFederalArt30).toBe('true');
  expect(depois.configuracaoFiscal.perfil.retencaoFederalArt30).toBe('false');
});
test('mantém regime para formulário corrigir pendência municipal', async () => {
  expect(await preparar({ codigoServicoNacional: '070201' }).executar()).toMatchObject({ ok: false,
    regimeVigente: { regime: 'SIMPLES' }, pendencias: [{ codigo: 'NFSE_INCIDENCIA_MUNICIPAL_PENDENTE' }] });
});
test('perfil explícito tem escopo e indisponibilidade não cai no cadastro', async () => {
  const resolverPerfil = jest.fn(async () => ({ temPerfil: false, perfisAtivos: 0 }));
  const r = await preparar({}, { perfisHabilitados: true, resolverPerfil }).executar({ perfilId: 'outra-empresa' });
  expect(r.ok).toBe(false);
  expect(resolverPerfil).toHaveBeenCalledWith({ portalClientId: 'portal-1', perfilId: 'outra-empresa', exigirDisponibilidade: true });
});
test('prazo obrigatório não vira destaque facultativo com integração desligada', async () => {
  const perfil = { id: 'p1', codigoServicoNacional: '170601', categoriaObrigacaoIbscbs: 'SERVICO_ISS' };
  const r = await preparar({}, { perfisHabilitados: true, resolverPerfil: async () => ({ temPerfil: true, perfisAtivos: 1, perfil }) }).executar({ competencia: '2026-10-10', perfilId: 'p1' });
  expect(r.ok).toBe(false);
  expect(r.contextoFiscal.obrigacao.estado).toBe('OBRIGATORIO');
});

const periodosOpcao = [
 { regime: 'SIMPLES', vigenciaInicio: '2026-01-01', vigenciaFim: '2026-12-31' },
 { regime: 'SIMPLES', vigenciaInicio: '2027-01-01', vigenciaFim: '2027-06-30', apuracaoIbsCbs: 'REGULAR', comprovanteOpcaoIbsCbs: 'teste' },
 { regime: 'SIMPLES', vigenciaInicio: '2027-07-01', vigenciaFim: null, apuracaoIbsCbs: 'NO_DAS' },
];
test('resolve híbrido e retorno ao DAS por vigência sem liberar transmissão', async () => {
 const { executar } = preparar({ regimeHistorico: periodosOpcao });
 const antes = await executar({ competencia: '2026-12' });
 expect(antes.opcaoIbsCbs).toMatchObject({ apuracao: null, hibrido: false });
 const durante = await executar({ competencia: '2027-01' });
 expect(durante.opcaoIbsCbs).toMatchObject({ apuracao: 'REGULAR', hibrido: true, vigenciaInicio: '2027-01-01' });
 expect(durante.regimeVigente.regime).toBe('SIMPLES');
 expect(durante.ok).toBe(false);
 expect(durante.pendencias[0].codigo).toBe('NFSE_CONTRATO_SIMPLES_2027_PENDENTE');
 expect(durante.contextoFiscal.apuracaoIbsCbs.regApIBSCBSSN).toBe('3');
 expect(durante.configuracaoFiscal.regimeVigente.apuracaoIbsCbs).toBe('REGULAR');
 expect((await executar({ competencia: '2027-07' })).opcaoIbsCbs).toMatchObject({ apuracao: 'NO_DAS', hibrido: false });
});
test('2027 sem escolha exige cadastro, sem assumir opção pelo DAS', async () => {
 const r = await preparar({ regimeHistorico: [{ regime: 'SIMPLES', vigenciaInicio: '2020-01-01' }] }).executar({ competencia: '2027-01' });
 expect(r.pendencias[0].codigo).toBe('NFSE_IBSCBS_OPCAO_PENDENTE');
});
test('prévia conecta histórico municipal sem alterar alíquota nem percentual Simples', async () => {
 const { executar, db } = preparar({ codigoServicoMunicipal: '001' }, { parametrosHabilitados: true });
 db.nfseConsultaMunicipal = { findMany: jest.fn(async () => []) };
 const r = await executar({ competencia: '2025-12-01' });
 expect(r.ok).toBe(true); expect(r.conferenciaMunicipal.validacaoMunicipalCompleta).toBe(false);
 expect(db.nfseConsultaMunicipal.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'legado', ambiente: 'homolog', municipio: '3304557' }) }));
 expect(r.iss.informar).toBe(false);
});
test('mês sem dia e 2027 não consultam o histórico municipal', async () => {
 const { executar, db } = preparar({ codigoServicoMunicipal: '001', regimeHistorico: periodosOpcao }, { parametrosHabilitados: true });
 db.nfseConsultaMunicipal = { findMany: jest.fn() };
 expect((await executar({ competencia: '2026-12' })).conferenciaMunicipal.motivo).toBe('INFORMAR_DIA_PRESTACAO');
 expect((await executar({ competencia: '2027-01-01' })).ok).toBe(false);
 expect(db.nfseConsultaMunicipal.findMany).not.toHaveBeenCalled();
});
test('falha da fonte auxiliar é visível sem inviabilizar cenário corrente', async () => {
 const { executar, db } = preparar({ codigoServicoMunicipal: '001' }, { parametrosHabilitados: true });
 db.nfseConsultaMunicipal = { findMany: jest.fn(async () => { throw Error('segredo'); }) };
 const r = await executar({ competencia: '2025-12-01' });
 expect(r.ok).toBe(true); expect(r.conferenciaMunicipal.motivo).toBe('HISTORICO_MUNICIPAL_INDISPONIVEL');
 expect(JSON.stringify(r)).not.toContain('segredo');
});
test('não usa opção futura e recusa ambiguidade dentro do mês', async () => {
 const { executar } = preparar({ regimeHistorico: [
 { ...periodosOpcao[1], vigenciaFim: '2027-01-15' }, { ...periodosOpcao[2], vigenciaInicio: '2027-01-16' },
 ] });
 expect((await executar({ competencia: '2027-01' })).pendencias[0].codigo).toBe('NFSE_REGIME_HISTORICO_AMBIGUO');
 expect((await executar({ competencia: '2027-01-15' })).opcaoIbsCbs.hibrido).toBe(true);
 expect((await executar({ competencia: '2027-01-16' })).opcaoIbsCbs.hibrido).toBe(false);
});

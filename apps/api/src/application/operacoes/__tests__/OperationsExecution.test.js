import {adaptarGuias} from './../../fiscal/serpro/__tests__/fixtureCandidatosDas.js';
// Fronteira documental simulada; leitura de conteúdo/identidade tem testes do adaptador real.
jest.mock('../../../composition/documentosPgdas.js', () => ({ consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, { declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId }, dasManual: g?.source === 'LOCAL' && g?.mockProvaManual ? { guiaId: g.id, hash: g.hash, numeroDeclaracao: String(c?.pgdasNumeroDeclaracao || '') } : undefined }) }));
// A preparação documental e sua guarda transacional são exercitadas com composição real
// em preparacaoAutomaticaSimples.test.js; aqui permanecem as assertivas da operação fiscal.
jest.mock('../../../composition/composicaoRbt12.js', () => ({
  ...jest.requireActual('../../../composition/composicaoRbt12.js'),
  comDocumentosAutomaticosRbt12: (db, ids, competencia, run) => run(),
}));jest.mock('../../notas/apuracao/v2/RecuperacaoCalculo.js', () => ({ contextoOrigemCalculo: jest.fn(async () => ({ hash: 'fiscal', contribuinteCnpj: '123' })) }));
jest.mock('../OperationsService.js', () => ({ lerOperacao: jest.fn(async () => ({ status: 'RELEASED', revision: 'rev', calculation: { calculoId: 'calc' } })) }));
import { createHash } from 'node:crypto';
import { executarOperacao, conferirEvolucaoDocumental } from '../OperationsExecution.js';
import { completarDocumentosOperacao } from '../OperationsDocuments.js';
import { contextoSerproAtual } from '../../fiscal/serpro/serproCallContext.js';

// Prova documental desta borda é simulada explicitamente; integração PDF/custódia real está em lote17Das/structured8.
function guiaCustodiada(numeroDeclaracao = 'n', manual = false) {
  const pdfBytes = Buffer.from('DAS sintético identificado');
  const hash = createHash('sha256').update(pdfBytes).digest('hex');
  return { id: 'guide', portalClientId: 'a', competencia: '2026-09', tipo: 'SIMPLES', status: 'PROCESSED',
    source: manual ? 'LOCAL' : 'SERPRO', pdfBytes, hash, ...(manual ? { mockProvaManual: true } : {
      extracted: { custodiaDas: { numeroDeclaracao, portalClientId: 'a', competencia: '2026-09', hash } },
    }) };
}
test.each(['valido', 'empresa', 'cnpj', 'competencia', 'empresa-circular', 'arquivo-declaracao', 'arquivo-recibo'])('retorno documental (%s) exige identidade e preserva extrato na recusa', async mismatch => {
  const { db, values, args, deps, transmit } = setup();
  const originalProof = { calculoId: 'calc', fiscal: 'original' };
  const snapshot = { idempotencyKey: 'calc', estado: 'calculada', simulacaoSerpro: { _portalCalculo: originalProof } };
  db.apuracaoSnapshot = { findUnique: jest.fn(async () => snapshot) };
  db.portalClient = { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy', cnpj: '123' })) };
  values.set('operations:v1:a:2026-09', { status: 'RELEASED', releaseId: 'release', contextHash: 'fiscal' });
  const persisted = { id: 'circle', portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'declaration', pgdasDeclaracaoFileId: 'file-d', pgdasReciboFileId: 'file-r' };
  const sync = jest.fn(async input => {
    // O documento correto foi salvo; somente o retorno da fronteira diverge.
    db.companyMonthlyCircular.findUnique.mockResolvedValue(persisted);
    const result = { company: { id: 'a', cnpj: '123' }, circular: { ...persisted }, dados: { numeroDeclaracao: 'declaration' },
      files: { declaracaoFileId: 'file-d', reciboFileId: 'file-r' } };
    if (mismatch === 'empresa') result.company.id = 'outra';
    if (mismatch === 'cnpj') result.company.cnpj = '999';
    if (mismatch === 'competencia') result.circular.competencia = '2026-08';
    if (mismatch === 'empresa-circular') result.circular.portalClientId = 'outra';
    if (mismatch === 'arquivo-declaracao') result.files.declaracaoFileId = 'outro-arquivo';
    if (mismatch === 'arquivo-recibo') result.files.reciboFileId = 'outro-recibo';
    await input.antesRecuperarDas(result);
    await capture({ portalClientId: 'a', competencia: '2026-09', somenteDocumentos: true });
    return result;
  });
  const capture = jest.fn(async () => {
    if (mismatch !== 'valido') throw Error('DAS não pode ser consultado após recusa documental');
    db.guide.findFirst.mockResolvedValue(guiaCustodiada('declaration'));
  });
  transmit.mockImplementation(async () => {
    snapshot.estado = 'transmitida';
    return { ok: true, jaDeclarado: true, posTransmissao: await completarDocumentosOperacao(adaptarGuias(db),
      { portalClientId: 'a', competencia: '2026-09' }, { sync, capture }) };
  });
  const result = await executarOperacao(db, args, deps);
  expect(sync).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledWith(expect.objectContaining({ portalClientId: 'a', competencia: '2026-09', somenteDocumentos: true }));
  expect(result.posTransmissao.extrato.ok).toBe(true);
  const saved = values.get('operations_execution:a:2026-09:release');
  expect(saved.status).toBe('DONE');
  if (mismatch === 'valido') {
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith({ portalClientId: 'a', competencia: '2026-09', somenteDocumentos: true });
    expect(saved.evolucaoDocumental.documento).toMatchObject({ numeroDeclaracao: 'declaration', declaracaoFileId: 'file-d', reciboFileId: 'file-r' });
    expect(result.posTransmissao.guia.ok).toBe(true); expect(saved.message).toBeNull();
  } else {
    expect(capture).not.toHaveBeenCalled();
    expect(saved.evolucaoDocumental).toBeUndefined();
    expect(result.posTransmissao.guia).toMatchObject({ ok: false, skipped: true, code: 'AUTOMACAO_EMPRESA_VERIFICACAO_INDISPONIVEL' });
    expect(saved.documentos.guia.ok).toBe(false);
    expect(saved.message).toContain('Liberação não confirmada');
  }
  expect(await db.companyMonthlyCircular.findUnique({})).toEqual(persisted);
  expect(snapshot.simulacaoSerpro._portalCalculo).toEqual(originalProof);
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
  expect(sync).toHaveBeenCalledTimes(1); expect(capture).toHaveBeenCalledTimes(mismatch === 'valido' ? 1 : 0);
});

function setup() {
  const values = new Map([
    ['operations:v1:a:2026-09', { releaseId: 'release' }],
    ['serpro_procuration_status:a', { cnpj: '123', procuradorCnpj: '456', status: 'ATIVA', systems: ['PGDAS-D'], checkedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 86400000).toISOString() }],
  ]);
  const db = {
    user: { findUnique: jest.fn(async ({where}) => ({id:where.id, role:'accountant', accountType:'FIRM', status:'active'})) },
    companyFirmAccess: { findUnique: jest.fn(async () => ({ role: 'FIRM_ADMIN', status: 'ACTIVE' })) },
    apuracaoSnapshot:{findUnique:jest.fn(async()=>null)},
    portalClient: { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy', cnpj: '123' })) },
    regimeHistorico: { findMany: jest.fn(async () => [{ regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01') }]) },
    cadastroFiscal: { findUnique: jest.fn(async () => ({ regime: 'SIMPLES_NACIONAL', regimeApuracao: 'COMPETENCIA', dataOpcaoSN: new Date('2020-01-01') })) },
    company: { findUnique: jest.fn(async () => ({ id: 'legacy', regimeTributario: 'SIMPLES' })) },
    appSetting: { findMany: jest.fn(async()=>[]), findUnique: jest.fn(async ({ where }) => values.has(where.key) ? { value: values.get(where.key) } : null), create: jest.fn(async ({ data }) => { if (values.has(data.key)) throw Error('duplicate'); values.set(data.key, data.value); }), update: jest.fn(async ({ where, data }) => values.set(where.key, data.value)) },
    serproChamada: { findFirst: jest.fn(async () => null) },
    companyMonthlyCircular: { findUnique: jest.fn(async () => null) }, guide: { findFirst: jest.fn(async () => null) },
    pendenciaPosFechamento: { count: jest.fn(async () => 0) }, $queryRaw: jest.fn() };
  adaptarGuias(db);
  db.$transaction = fn => fn(db);
  const transmit = jest.fn(async args => { await args.antesDeTransmitir(); return { ok: true }; });
  const args = { companyId: 'a', competencia: '2026-09', userId: 'u', isAdmin: true, revision: 'rev' };
  const deps = { transmit, credentials: async () => ({ certificate: { document: '456' } }) };
  return { db, values, transmit, args, deps };
}
test('liberação executa uma vez e a tentativa não é reexecutada após resposta perdida', async () => {
  const { db, transmit, args, deps } = setup();
  await executarOperacao(db, args, deps);
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
  expect(transmit.mock.calls[0][0]).toMatchObject({ somenteDocumentosFaltantes: true, calculoId: 'calc' });
});

test.each([null, {}, { ok: false }])('resposta sem confirmação não grava execução concluída: %j', async result => {
  const { db, values, transmit, args, deps } = setup();
  transmit.mockResolvedValue(result);
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('não confirmou');
  expect(values.get('operations_execution:a:2026-09:release').status).toBe('ATTENTION');
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
});
test('procuração ausente ou vencida bloqueia antes da execução; não a consulta automaticamente', async () => {
  const { db, values, transmit, args, deps } = setup();
  values.delete('serpro_procuration_status:a');
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('Procuração');
  expect(transmit).not.toHaveBeenCalled(); expect(db.appSetting.create).not.toHaveBeenCalled();
});
test('nota retroativa entre aceite e transmissão bloqueia callback; resultado incerto não é repetido', async () => {
  const { db, transmit, args, deps } = setup();
  transmit.mockImplementation(async input => { db.pendenciaPosFechamento.count.mockResolvedValue(1); await input.antesDeTransmitir(); throw Error('não deveria chegar aqui'); });
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('posterior');
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
});
test('entrega comprovada com todos os documentos não transmite nem consulta', async () => {
  const { db, transmit, args, deps } = setup();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'n', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r' });
  db.guide.findFirst.mockResolvedValue(guiaCustodiada());
  const sync = jest.fn(), capture = jest.fn(); deps.documents = { sync, capture };
  expect((await executarOperacao(db, args, deps)).jaDeclarado).toBe(true);
  expect(transmit).not.toHaveBeenCalled(); expect(sync).not.toHaveBeenCalled(); expect(capture).not.toHaveBeenCalled();
});
test('extrato salvo e DAS ausente busca somente DAS; guia manual não é substituída', async () => {
  const { db } = setup();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'n', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r' });
  const capture = jest.fn(async () => db.guide.findFirst.mockResolvedValue(guiaCustodiada()));
  const sync = jest.fn(async () => { await capture(); return {}; });
  const out = await completarDocumentosOperacao(adaptarGuias(db), { portalClientId: 'a', competencia: '2026-09' }, { sync, capture });
  expect(out.guia.ok).toBe(true); expect(sync).toHaveBeenCalledTimes(1); expect(sync).toHaveBeenCalledWith(expect.objectContaining({ recuperarDas: true, somenteDocumentos: true })); expect(capture).toHaveBeenCalledTimes(1);
  await completarDocumentosOperacao(adaptarGuias(db), { portalClientId: 'a', competencia: '2026-09' }, { sync, capture });
  expect(capture).toHaveBeenCalledTimes(1);
});

test('pausa durante extrato interrompe a operação composta e preserva DAS manual', async () => {
  const { db } = setup();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'n' });
  db.guide.findFirst.mockResolvedValue(guiaCustodiada('n', true));
  const sync = jest.fn(async input => { throw Object.assign(new Error('interno'), { code: 'SERPRO_EMPRESA_PAUSADA' }); });
  const capture = jest.fn();
  const out = await completarDocumentosOperacao(adaptarGuias(db), { portalClientId: 'a', competencia: '2026-09' }, { sync, capture });
  expect(out.extrato).toMatchObject({ ok: false, skipped: true, code: 'SERPRO_EMPRESA_PAUSADA', reason: expect.stringContaining('Automação') });
  expect(out.guia).toEqual({ ok: true, reutilizado: true });
  expect(capture).not.toHaveBeenCalled();
});

test.each(['SERPRO_EMPRESA_PAUSADA', 'SERPRO_REGISTRO_INDETERMINADO', 'SERPRO_MEDICAO_INDISPONIVEL', 'SERPRO_CHAMADA_REPETIDA', 'CICLO_FISCAL_PAUSADO', 'CICLO_FISCAL_INDISPONIVEL', 'CICLO_FISCAL_REVISAO_ALTERADA', 'AUTOMACAO_EMPRESA_PAUSADA', 'AUTOMACAO_EMPRESA_INDISPONIVEL', 'AUTOMACAO_EMPRESA_VERIFICACAO_INDISPONIVEL'])('%s não dispara segunda consulta documental', async code => {
  const { db } = setup();
  const sync = jest.fn(async input => { throw Object.assign(new Error('texto sensível'), { code }); });
  const capture = jest.fn();
  const out = await completarDocumentosOperacao(adaptarGuias(db), { portalClientId: 'a', competencia: '2026-09' }, { sync, capture });
  expect(out.extrato.code).toBe(code); expect(out.guia.code).toBe(code);
  expect(JSON.stringify(out)).not.toContain('texto sensível');
  expect(capture).not.toHaveBeenCalled();
});

test('documentos completos não chegam aos conectores mesmo quando eles recusariam por pausa', async () => {
  const { db } = setup();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'n', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r' });
  db.guide.findFirst.mockResolvedValue(guiaCustodiada());
  const forbidden = jest.fn(async () => { throw Error('Nenhuma chamada é permitida'); });
  expect(await completarDocumentosOperacao(adaptarGuias(db), { portalClientId: 'a', competencia: '2026-09' }, { sync: forbidden, capture: forbidden }))
    .toEqual({ extrato: { ok: true, reutilizado: true }, guia: { ok: true, reutilizado: true } });
  expect(forbidden).not.toHaveBeenCalled();
});

test('motivo da pausa documental persiste na conferência sem rebaixar entrega comprovada', async () => {
  const { db, values, args, deps, transmit } = setup();
  db.companyMonthlyCircular.findUnique.mockResolvedValue({ pgdasNumeroDeclaracao: 'n' });
  deps.documents = { sync: jest.fn(async () => { throw Object.assign(new Error('pausada'), { code: 'SERPRO_EMPRESA_PAUSADA' }); }), capture: jest.fn() };
  const result = await executarOperacao(db, args, deps);
  expect(result.jaDeclarado).toBe(true); expect(transmit).not.toHaveBeenCalled();
  const execution = values.get('operations_execution:a:2026-09:release');
  expect(execution.message).toContain('pausadas');
  expect(execution.documentos.guia.code).toBe('SERPRO_EMPRESA_PAUSADA');
  expect(deps.documents.capture).not.toHaveBeenCalled();
});

test.each(['DONE', 'ATTENTION'])('evidência suplementar da claim sobrevive ao terminal %s', async terminal => {
  const { db, values, args, deps, transmit } = setup();
  const proof = { calculoId: 'calc', prova: 'original' };
  const snapshot = { idempotencyKey: 'calc', estado: 'transmitida', simulacaoSerpro: { _portalCalculo: proof } };
  db.apuracaoSnapshot = { findUnique: jest.fn(async () => snapshot) };
  db.portalClient = { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy', cnpj: '123' })) };
  const circular = { id: 'circle', portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'declaration', pgdasDeclaracaoFileId: 'file-d', pgdasReciboFileId: 'file-r' };
  values.set('operations:v1:a:2026-09', { status: 'RELEASED', releaseId: 'release', contextHash: 'fiscal' });
  transmit.mockImplementation(async () => {
    db.companyMonthlyCircular.findUnique.mockResolvedValue(circular);
    await contextoSerproAtual().registrarEvolucaoDocumental({ before: { id: null, numeroDeclaracao: null }, result: {
      company: { id: 'a', cnpj: '123' }, circular, dados: { numeroDeclaracao: 'declaration' }, files: { declaracaoFileId: 'file-d', reciboFileId: 'file-r' },
    } });
    if (terminal === 'ATTENTION') throw Error('Falha posterior à evidência');
    return { ok: true };
  });
  if (terminal === 'ATTENTION') await expect(executarOperacao(db, args, deps)).rejects.toThrow('posterior');
  else await executarOperacao(db, args, deps);
  const saved = values.get('operations_execution:a:2026-09:release');
  expect(saved.status).toBe(terminal);
  expect(saved.evolucaoDocumental).toMatchObject({ releaseId: 'release', calculoId: 'calc', documento: { numeroDeclaracao: 'declaration', declaracaoFileId: 'file-d', reciboFileId: 'file-r' } });
  expect(snapshot.simulacaoSerpro._portalCalculo).toEqual(proof);
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
});

test('releitura JSONB da evidência não depende da ordem das propriedades e preserva os ids', async () => {
  const { db, values, args, deps, transmit } = setup();
  const proof = { z: 'original', a: 'fiscal' };
  const snapshot = { idempotencyKey: 'calc', estado: 'transmitida', simulacaoSerpro: { _portalCalculo: proof } };
  db.apuracaoSnapshot = { findUnique: jest.fn(async () => snapshot) };
  db.portalClient = { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy', cnpj: '123' })) };
  const circular = { id: 'circle', portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'declaration', pgdasDeclaracaoFileId: 'file-d', pgdasReciboFileId: 'file-r' };
  values.set('operations:v1:a:2026-09', { status: 'RELEASED', releaseId: 'release', contextHash: 'fiscal' });
  transmit.mockImplementation(async () => {
    db.companyMonthlyCircular.findUnique.mockResolvedValue(circular);
    await contextoSerproAtual().registrarEvolucaoDocumental({ before: { id: null, numeroDeclaracao: null }, result: {
      company: { id: 'a', cnpj: '123' }, circular, dados: { numeroDeclaracao: 'declaration' }, files: { declaracaoFileId: 'file-d', reciboFileId: 'file-r' },
    } });
    const saved = values.get('operations_execution:a:2026-09:release');
    saved.evolucaoDocumental.documento = Object.fromEntries(Object.entries(saved.evolucaoDocumental.documento).reverse());
    const input = { companyId: 'a', competencia: '2026-09', releaseId: 'release', calculoId: 'calc', calculationProof: { a: 'fiscal', z: 'original' } };
    await expect(conferirEvolucaoDocumental(db, input)).resolves.toMatchObject({ documento: { declaracaoFileId: 'file-d' } });
    saved.evolucaoDocumental.documento.declaracaoFileId = 'other-file';
    await expect(conferirEvolucaoDocumental(db, input)).rejects.toMatchObject({ code: 'AUTOMACAO_EMPRESA_VERIFICACAO_INDISPONIVEL' });
    return { ok: true };
  });
  await executarOperacao(db, args, deps);
});


test.each(['reaberta', 'erro_transmissao', 'transmitindo'])('consulta externa recusa continuidade documental após cálculo mudar para %s', async estadoAlterado => {
  const { db, values, args, deps, transmit } = setup();
  const proof = { calculoId: 'calc', prova: 'original' };
  const snapshot = { idempotencyKey: 'calc', estado: 'calculada', numeroDeclaracao: null, simulacaoSerpro: { _portalCalculo: proof } };
  db.apuracaoSnapshot = { findUnique: jest.fn(async () => snapshot) };
  const circular = { id: 'circle', portalClientId: 'a', competencia: '2026-09', pgdasNumeroDeclaracao: 'external-declaration', pgdasDeclaracaoFileId: 'file-d', pgdasReciboFileId: 'file-r' };
  values.set('operations:v1:a:2026-09', { status: 'RELEASED', releaseId: 'release', contextHash: 'fiscal' });
  const capture = jest.fn();
  transmit.mockImplementation(async () => {
    db.companyMonthlyCircular.findUnique.mockResolvedValue(circular);
    const record = { before: { id: null, numeroDeclaracao: null }, result: {
      company: { id: 'a', cnpj: '123' }, circular, dados: { numeroDeclaracao: 'external-declaration' },
      files: { declaracaoFileId: 'file-d', reciboFileId: 'file-r' },
    } };
    await contextoSerproAtual().registrarEvolucaoDocumental(record);
    const input = { companyId: 'a', competencia: '2026-09', releaseId: 'release', calculoId: 'calc', calculationProof: proof };
    await expect(conferirEvolucaoDocumental(db, input)).resolves.toMatchObject({ origem: 'CONSULTA_EXTERNA', estadoCalculo: 'calculada' });
    snapshot.estado = estadoAlterado;
    await expect(contextoSerproAtual().registrarEvolucaoDocumental(record)).rejects.toMatchObject({ code: 'AUTOMACAO_EMPRESA_VERIFICACAO_INDISPONIVEL' });
    await conferirEvolucaoDocumental(db, input);
    await capture();
    return { ok: true };
  });
  await expect(executarOperacao(db, args, deps)).rejects.toMatchObject({ code: 'AUTOMACAO_EMPRESA_VERIFICACAO_INDISPONIVEL' });
  expect(capture).not.toHaveBeenCalled();
  expect(snapshot).toMatchObject({ estado: estadoAlterado, numeroDeclaracao: null, simulacaoSerpro: { _portalCalculo: proof } });
  expect(values.get('operations_execution:a:2026-09:release')).toMatchObject({ status: 'ATTENTION', evolucaoDocumental: { origem: 'CONSULTA_EXTERNA', estadoCalculo: 'calculada' } });
  await expect(executarOperacao(db, args, deps)).rejects.toThrow('já teve uma tentativa');
  expect(transmit).toHaveBeenCalledTimes(1);
});

test.each(['antes','pre-despacho'])('regime alterado %s impede transmissão de cálculo legado sem tentativa manual', async momento=>{
 const {db,transmit,args,deps}=setup();const change=()=>db.regimeHistorico.findMany.mockResolvedValue([{regime:'LUCRO_PRESUMIDO',vigenciaInicio:new Date('2020-01-01')}]);
 const fiscal=jest.fn();if(momento==='antes')change();else transmit.mockImplementation(async args=>{change();await args.antesDeTransmitir();fiscal();return{ok:true};});
 await expect(executarOperacao(db,args,deps)).rejects.toThrow('Simples não comprovado');expect(fiscal).not.toHaveBeenCalled();if(momento==='antes')expect(transmit).not.toHaveBeenCalled();
});

async function ponteDocumentalFixture() {
  const { createHash } = await import('node:crypto');
  const { janelaRbt12 } = await import('../../../modules/fiscal/domain/composicaoHistoricaRbt12.js');
  const { contextoOrigemCalculo } = await import('../../notas/apuracao/v2/RecuperacaoCalculo.js');
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  const digest = v => createHash('sha256').update(JSON.stringify(canonical(v ?? null))).digest('hex');
  const { db, values } = setup(), competencia = '2026-09', cnpj = '12345678000190';
  const base = { origem: 'EXTRATO_PGDAS', elegivelCalculo: true, manifesto: 'a'.repeat(64),
    detalhePorMes: janelaRbt12(competencia).map(pa => ({ pa, valorInterno: 10, valorExterno: 0 })) };
  const linhas = valor => base.detalhePorMes.map(r => `${r.pa.slice(5)}/${r.pa.slice(0, 4)} ${valor}`).join(' ');
  const rawText = `CNPJ da Matriz: ${cnpj} Número da Declaração: 1001 Período de Apuração (PA): 09/2026 2.2.1) Mercado Interno ${linhas('10,00')} 2.2.2) Mercado Externo ${linhas('0,00')} 2.3)`;
  const circular = { id: 'circular', portalClientId: 'a', competencia, pgdasNumeroDeclaracao: '1001', pgdasDeclaracaoFileId: 'serpro/pgdas/a/2026-09/PGDAS_DECLARACAO-new.pdf', pgdasReciboFileId: 'recibo', metadata: { parsedPgdas: { rawText } } };
  const calculationProof = { contextoOrigem: { hash: 'antes', manifestoRbt12: base.manifesto } };
  const snapshot = { idempotencyKey: 'calc', estado: 'calculada', numeroDeclaracao: null, simulacaoSerpro: { _portalCalculo: calculationProof, _rbt12Base: base } };
  db.portalClient.findUnique.mockResolvedValue({ id: 'a', cnpj, companyId: 'legacy' });
  db.companyMonthlyCircular.findUnique.mockResolvedValue(circular);
  db.apuracaoSnapshot = { findUnique: jest.fn(async () => snapshot) };
  const evidence = { origem: 'CONSULTA_EXTERNA', estadoCalculo: 'calculada', releaseId: 'release', calculoId: 'calc', proofHash: digest(calculationProof), cnpj,
    documento: { id: circular.id, portalClientId: 'a', competencia, numeroDeclaracao: '1001', declaracaoFileId: circular.pgdasDeclaracaoFileId, reciboFileId: 'recibo' },
    contextoDocumental: { antes: 'antes', depois: 'depois', demaisFatos: 'demais', serie: digest(base.detalhePorMes), manifestoBase: base.manifesto } };
  const execution = { status: 'RUNNING', companyId: 'a', competencia, evolucaoDocumental: evidence };
  values.set('operations_execution:a:2026-09:release', execution);
  values.set('operations:v1:a:2026-09', { status: 'RELEASED', releaseId: 'release', contextHash: 'antes' });
  const previous = contextoOrigemCalculo.getMockImplementation();
  contextoOrigemCalculo.mockResolvedValue({ hash: 'depois', hashSemDocumentoPa: 'demais', contribuinteCnpj: cnpj });
  return { db, circular, snapshot, base, execution, evidence, digest, args: { companyId: 'a', competencia, releaseId: 'release', calculoId: 'calc', calculationProof },
    restore: () => contextoOrigemCalculo.mockImplementation(previous) };
}

test('ponte documental RUNNING não promove consulta externa a transmissão; DONE só serve ao histórico', async () => {
  const f = await ponteDocumentalFixture();
  try {
    expect(await conferirEvolucaoDocumental(f.db, f.args)).toBe(f.evidence);
    expect(f.snapshot.estado).toBe('calculada'); expect(f.snapshot.numeroDeclaracao).toBeNull();
    f.execution.status = 'DONE';
    await expect(conferirEvolucaoDocumental(f.db, f.args)).rejects.toThrow();
    expect(await conferirEvolucaoDocumental(f.db, { ...f.args, modoHistorico: true })).toBe(f.evidence);
  } finally { f.restore(); }
});

test.each(['receita', 'cnpj', 'periodo', 'ilegivel', 'documento', 'base', 'identidade-calculo'])(
  'ponte documental não aceita alteração de %s', async change => {
    const f = await ponteDocumentalFixture();
    try {
      if (change === 'receita') f.circular.metadata.parsedPgdas.rawText = f.circular.metadata.parsedPgdas.rawText.replace('10,00', '11,00');
      if (change === 'cnpj') f.circular.metadata.parsedPgdas.rawText = f.circular.metadata.parsedPgdas.rawText.replace('12345678000190', '99999999000199');
      if (change === 'periodo') f.circular.metadata.parsedPgdas.rawText = f.circular.metadata.parsedPgdas.rawText.replace('(PA): 09/2026', '(PA): 08/2026');
      if (change === 'ilegivel') f.circular.metadata.parsedPgdas.rawText = 'não comprova série';
      if (change === 'documento') f.circular.pgdasDeclaracaoFileId = 'outro';
      if (change === 'base') f.base.manifesto = 'b'.repeat(64);
      if (change === 'identidade-calculo') f.snapshot.idempotencyKey = 'outro';
      await expect(conferirEvolucaoDocumental(f.db, f.args)).rejects.toThrow();
      expect(f.snapshot.estado).toBe('calculada'); expect(f.snapshot.numeroDeclaracao).toBeNull();
    } finally { f.restore(); }
  },
);

test('ponte reconhece a base efetivamente persistida no contrato FS12 individual', async () => {
  const f = await ponteDocumentalFixture();
  try {
    delete f.snapshot.simulacaoSerpro._rbt12Base;
    f.snapshot.simulacaoSerpro._portalCalculo.rbt12Base = f.base;
    f.evidence.proofHash = f.digest(f.args.calculationProof);
    expect(await conferirEvolucaoDocumental(f.db, f.args)).toBe(f.evidence);
    f.base.detalhePorMes[0].valorInterno = 999;
    await expect(conferirEvolucaoDocumental(f.db, f.args)).rejects.toThrow();
  } finally { f.restore(); }
});

async function pontePrimeiroPaFixture(origem = 'FORMULARIO_ATUAL') {
  const f = await ponteDocumentalFixture();
  const competencia = f.args.competencia, contextoHash = 'c'.repeat(64);
  Object.assign(f.base, { origem: 'RECEITA_CORRENTE_COMPROVADA', politica: { fase: 'PRIMEIRO_PERIODO' },
    detalhePorMes: [{ pa: competencia, valorInterno: 10000, valorExterno: 2000 }],
    evidencia: { portalClientId: 'a', competencia, contextoTributario: { inicioAtividade: competencia },
      receitaAtual: { portalClientId: 'a', competencia, origem, revisao: 'e'.repeat(64), contextoHash, valorInterno: 10000, valorExterno: 2000 } } });
  f.args.calculationProof.contextoOrigem.hash = contextoHash;
  f.args.calculationProof.rbt12Base = f.base;
  f.evidence.proofHash = f.digest(f.args.calculationProof);
  f.evidence.contextoDocumental.antes = contextoHash;
  f.evidence.contextoDocumental.serie = f.digest({ serie: f.base.detalhePorMes, provaCorrente: f.base.evidencia.receitaAtual });
  const estado = await f.db.appSetting.findUnique({ where: { key: `operations:v1:a:${competencia}` } });
  estado.value.contextHash = contextoHash;
  f.circular.metadata.parsedPgdas.rawText = `CNPJ Matriz: 12345678000190 Número da Declaração: 1001 Período de Apuração (PA): 09/2026 Receita Bruta do PA (RPA) - Competência: 10.000,00 2.000,00 12.000,00`;
  return f;
}

test.each(['FORMULARIO_ATUAL','COLETA_ADN_CONFERIDA'])('ponte do primeiro PA compara RPA segregada com prova %s sem promover confirmação', async origem => {
  const f = await pontePrimeiroPaFixture(origem);
  try {
    expect(await conferirEvolucaoDocumental(f.db, f.args)).toBe(f.evidence);
    expect(f.snapshot.estado).toBe('calculada'); expect(f.snapshot.numeroDeclaracao).toBeNull();
    f.execution.status = 'DONE';
    expect(await conferirEvolucaoDocumental(f.db, { ...f.args, modoHistorico: true })).toBe(f.evidence);
  } finally { f.restore(); }
});

test.each(['interno','externo','mercados-invertidos','total','sem-rpa','historico-nao-e-rpa','cnpj','pa','retificacao',
  'arquivo','fonte','revisao','contexto','empresa-base','origem-base','periodo-base','prova-ausente'])(
  'ponte primeiro PA recusa divergência ou troca de %s', async change => {
    const f = await pontePrimeiroPaFixture();
    try {
      const alterarTexto = (de, para) => { f.circular.metadata.parsedPgdas.rawText = f.circular.metadata.parsedPgdas.rawText.replace(de, para); };
      if (change === 'interno') alterarTexto('10.000,00 2.000,00 12.000,00', '11.000,00 2.000,00 13.000,00');
      if (change === 'externo') alterarTexto('10.000,00 2.000,00 12.000,00', '10.000,00 3.000,00 13.000,00');
      if (change === 'mercados-invertidos') alterarTexto('10.000,00 2.000,00', '2.000,00 10.000,00');
      if (change === 'total') alterarTexto('12.000,00', '13.000,00');
      if (change === 'sem-rpa') alterarTexto('Receita Bruta do PA (RPA)', 'Informação indisponível');
      if (change === 'historico-nao-e-rpa') alterarTexto('Receita Bruta do PA (RPA) - Competência: 10.000,00 2.000,00 12.000,00', '2.2.1) Mercado Interno 09/2026 10.000,00 2.2.2) Mercado Externo 09/2026 2.000,00 2.3)');
      if (change === 'cnpj') alterarTexto('12345678000190', '99999999000199');
      if (change === 'pa') alterarTexto('(PA): 09/2026', '(PA): 08/2026');
      if (change === 'retificacao') alterarTexto('Declaração: 1001', 'Declaração: 1002');
      if (change === 'arquivo') f.circular.pgdasDeclaracaoFileId = 'outro';
      if (change === 'fonte') f.snapshot.simulacaoSerpro._rbt12Base = { ...f.base, evidencia: { ...f.base.evidencia,
        receitaAtual: { ...f.base.evidencia.receitaAtual, origem: 'COLETA_ADN_CONFERIDA' } } };
      if (change === 'revisao') f.base.evidencia.receitaAtual.revisao = 'f'.repeat(64);
      if (change === 'contexto') f.base.evidencia.receitaAtual.contextoHash = 'f'.repeat(64);
      if (change === 'empresa-base') f.base.evidencia.receitaAtual.portalClientId = 'outra';
      if (change === 'origem-base') f.base.evidencia.receitaAtual.origem = 'NOTAS_PARCIAIS';
      if (change === 'periodo-base') f.base.evidencia.contextoTributario.inicioAtividade = '2026-08';
      if (change === 'prova-ausente') delete f.base.evidencia.receitaAtual;
      // Mantém a prova da execução consistente para testar a guarda interna da ponte.
      f.evidence.proofHash = f.digest(f.args.calculationProof);
      await expect(conferirEvolucaoDocumental(f.db, f.args)).rejects.toThrow();
      expect(f.snapshot.estado).toBe('calculada'); expect(f.snapshot.numeroDeclaracao).toBeNull();
    } finally { f.restore(); }
  },
);
test('equivalência documental não libera nova execução fiscal pelo hash antigo', async () => {
  const f = await ponteDocumentalFixture();
  const { conferirExecucao } = await import('../OperationsExecution.js');
  try {
    const input = { ...f.args, userId: 'u', isAdmin: true, contextHash: 'antes' };
    await expect(conferirExecucao(f.db, input, '456')).rejects.toThrow('dados fiscais mudaram');
    const record = await f.db.appSetting.findUnique({ where: { key: 'serpro_procuration_status:a' } });
    record.value.cnpj = '12345678000190';
    await expect(conferirExecucao(f.db, { ...input, despachoDocumental: true }, '456')).resolves.toBeUndefined();
    f.execution.status = 'DONE';
    await expect(conferirExecucao(f.db, { ...input, despachoDocumental: true }, '456')).rejects.toThrow();
  } finally { f.restore(); }
});

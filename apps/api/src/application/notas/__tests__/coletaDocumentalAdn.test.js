import { criarColetaDocumentalAdn } from '../adn/ColetaDocumentalAdnService.js';
import { criarPersistenciaColetaAdn, salvarAgendaColetaAdn } from '../../../infrastructure/notas/coletaDocumentalAdn.js';

function fixture() {
  const states = new Map(['simples', 'presumido', 'real'].map(id => [id, { identity: id, eligible: true, enabled: true,
    selection: `selection-${id}`, schedule: 'revision-1', changedAt: '2026-12-01T00:00:00Z' }]));
  const ports = {
    listarSelecionadas: jest.fn(async () => [...states.keys()]), lerContexto: jest.fn(async id => ({ ...states.get(id) })),
    conferirAutomacao: jest.fn(async () => {}), comEmpresa: jest.fn(async (id, run) => run()),
    coletar: jest.fn(async args => { await args.beforeRequest(); return { ok: true, complete: true, totalDocs: 0 }; }),
  };
  const options = { scheduledAt: '2026-12-05T10:00:00Z', assertActive: jest.fn() };
  return { states, ports, options, run: criarColetaDocumentalAdn(ports) };
}

test('coleta todos os regimes por capacidade documental sem porta fiscal/contábil', async () => {
  const f = fixture(), result = await f.run(f.options);
  expect(result).toMatchObject({ empresas: 3, failed: 0 });
  expect(f.ports.coletar.mock.calls.map(([arg]) => arg.portalClientId)).toEqual(['simples', 'presumido', 'real']);
  for (const [arg] of f.ports.coletar.mock.calls) expect(arg).toMatchObject({ env: 'prod', somenteColeta: true });
});
test.each(['eligible', 'enabled'])('%s falso não impede as demais empresas', async key => {
  const f = fixture(); f.states.get('simples')[key] = false;
  expect(await f.run(f.options)).toMatchObject({ empresas: 3, failed: 1 });
  expect(f.ports.coletar).toHaveBeenCalledTimes(2);
});
test.each(['selection', 'schedule', 'identity'])('revalida %s antes de nova página', async key => {
  const f = fixture();
  f.ports.coletar.mockImplementation(async args => { f.states.get(args.portalClientId)[key] = 'alterada'; await args.beforeRequest(); });
  expect(await f.run(f.options)).toMatchObject({ failed: 3 });
});
test('desligar após resposta permite custódia mas impede próxima chamada', async () => {
  const f = fixture();
  f.ports.coletar.mockImplementation(async args => {
    f.states.get(args.portalClientId).enabled = false;
    await expect(args.beforePersist()).resolves.toBeTruthy();
    await expect(args.beforeRequest()).rejects.toMatchObject({ code: 'ADN_CONFIGURACAO_ALTERADA' });
    return { ok: true, partial: true, totalDocs: 5 };
  });
  const result = await f.run(f.options);
  expect(result.failed).toBe(3); expect(result.results[0].totalDocs).toBe(5);
});
test('identidade alterada rejeita promoção do retorno tardio', async () => {
  const f = fixture();
  f.ports.coletar.mockImplementation(async args => { f.states.get(args.portalClientId).identity = 'outra'; await args.beforePersist(); });
  expect((await f.run(f.options)).results.every(r => r.reason === 'ADN_IDENTIDADE_ALTERADA')).toBe(true);
});
test('pausa e falha individual permanecem explícitas sem sucesso coletivo', async () => {
  const f = fixture(); f.ports.conferirAutomacao.mockImplementation(async id => { if (id === 'simples') throw Object.assign(Error(), { code: 'PAUSED' }); });
  f.ports.coletar.mockResolvedValueOnce({ ok: false, reason: 'backoff_active' });
  expect(await f.run(f.options)).toMatchObject({ empresas: 3, failed: 2 });
});
test('edição posterior ao slot não autoriza recuperar horário', async () => {
  const f = fixture(); f.states.get('real').changedAt = '2026-12-05T10:00:01Z';
  expect(await f.run(f.options)).toMatchObject({ failed: 1 });
  await expect(f.run({})).rejects.toMatchObject({ code: 'ADN_AGENDA_OBRIGATORIA' });
});

function database() {
  const rows = new Map();
  const db = { rows, user: { findUnique: jest.fn(async () => ({ status: 'active', accountType: 'FIRM', role: 'contador' })) },
    appSetting: {
      findUnique: jest.fn(async ({ where }) => rows.has(where.key) ? structuredClone(rows.get(where.key)) : null),
      findMany: jest.fn(async () => [...rows.values()]),
      create: jest.fn(async ({ data }) => { if (rows.has(data.key)) throw Object.assign(Error(), { code: 'P2002' }); rows.set(data.key, structuredClone(data)); }),
      updateMany: jest.fn(async ({ where, data }) => { if (JSON.stringify(rows.get(where.key)?.value) !== JSON.stringify(where.value.equals)) return { count: 0 }; rows.set(where.key, { key: where.key, ...structuredClone(data) }); return { count: 1 }; }),
    } };
  db.$transaction = async fn => { const snapshot = structuredClone(rows); try { return await fn(db); } catch (e) { rows.clear(); for (const [k, v] of snapshot) rows.set(k, v); throw e; } };
  return db;
}
test('agenda desligada editável, auditada e replay sem duplicar; outras configurações preservadas', async () => {
  const db = database(); db.rows.set('serpro_runtime_settings', { key: 'serpro_runtime_settings', value: { rotinas: { conferencia: { enabled: true } } } });
  const input = { requestId: 'request-123', coletaDocumentalAdn: { enabled: false, hour: 18, expectedRevision: null } };
  const saved = await salvarAgendaColetaAdn(db, { id: 'actor' }, input);
  expect(saved).toMatchObject({ enabled: false, hour: 18, frequency: 'DAILY', updatedBy: 'actor' });
  expect(await salvarAgendaColetaAdn(db, { id: 'actor' }, input)).toEqual(saved);
  expect(db.appSetting.create).toHaveBeenCalledTimes(2);
  expect(db.rows.get('serpro_runtime_settings').value.rotinas.conferencia.enabled).toBe(true);
  await expect(salvarAgendaColetaAdn(db, { id: 'actor' }, { ...input, requestId: 'request-456' })).rejects.toMatchObject({ code: 'ADN_AGENDA_ALTERADA' });
});
test('auditoria falha desfaz agenda e ator revogado não grava', async () => {
  const db = database(), create = db.appSetting.create.getMockImplementation();
  db.appSetting.create.mockImplementation(async args => { if (args.data.key.startsWith('coleta_adn_agenda_request:')) throw Error('audit'); return create(args); });
  const input = { requestId: 'request-123', coletaDocumentalAdn: { enabled: false, hour: 18, expectedRevision: null } };
  await expect(salvarAgendaColetaAdn(db, { id: 'actor' }, input)).rejects.toThrow('audit'); expect(db.rows.size).toBe(0);
  db.user.findUnique.mockResolvedValue({ status: 'inactive', accountType: 'FIRM', role: 'admin' });
  await expect(salvarAgendaColetaAdn(db, { id: 'actor' }, input)).rejects.toMatchObject({ status: 403 });
});
test('ausência de seleção não herda ciclo combinado ou conferência', async () => {
  const db = database();
  db.appSetting.findMany.mockResolvedValue([{ key: 'coleta_documental_adn_config:a', value: { enabled: false } }]);
  expect(await criarPersistenciaColetaAdn(db).listarSelecionadas()).toEqual([]);
});

test('resultado associa sucesso e pendência à própria empresa sem novas consultas de apresentação', async () => {
 const f=fixture(); for(const [id,state] of f.states) state.companyName='Empresa '+id;
 f.ports.coletar.mockImplementation(async args=>({ok:args.portalClientId!=='presumido',complete:args.portalClientId!=='presumido',reason:args.portalClientId==='presumido'?'backoff_active':null}));
 const result=await f.run(f.options);
 expect(result.failed).toBe(1);
 expect(result.results).toEqual(['simples','presumido','real'].map(id=>expect.objectContaining({portalClientId:id,companyId:id,companyName:'Empresa '+id,status:id==='presumido'?'PENDENTE':'CONCLUIDA',reason:id==='presumido'?'backoff_active':null})));
 expect(f.ports.lerContexto).toHaveBeenCalledTimes(6);
});
test('falha anterior à leitura conserva ID; falha posterior conserva nome sem herdar outra empresa', async()=>{
 const f=fixture();for(const [id,state] of f.states)state.companyName='Empresa '+id;
 f.ports.comEmpresa.mockImplementation(async(id,run)=>{if(id==='presumido')throw Object.assign(Error(),{code:'AUTOMACAO_EMPRESA_PAUSADA'});return run();});
 f.ports.coletar.mockImplementation(async args=>{if(args.portalClientId==='real')throw Object.assign(Error(),{code:'NO_COMPANY_CERT'});return {ok:true,complete:true};});
 const result=await f.run(f.options);expect(result.failed).toBe(2);
 expect(result.results[1]).toMatchObject({portalClientId:'presumido',companyId:'presumido',companyName:null,status:'PENDENTE',reason:'AUTOMACAO_EMPRESA_PAUSADA'});
 expect(result.results[2]).toMatchObject({portalClientId:'real',companyId:'real',companyName:'Empresa real',status:'PENDENTE',reason:'NO_COMPANY_CERT'});
 expect(f.ports.lerContexto).toHaveBeenCalledTimes(4);
});
test('nome usa leitura existente sem integrar identidade documental',async()=>{
 const db=database();let razao='Empresa A';db.portalClient={findUnique:jest.fn(async()=>({id:'a',companyId:'legacy-a',cnpj:'53742042000164',status:'ATIVA',razao}))};
 const adapter=criarPersistenciaColetaAdn(db),before=await adapter.lerContexto('a');razao='Empresa A atualizada';const after=await adapter.lerContexto('a');
 expect(before.companyName).toBe('Empresa A');expect(after.companyName).toBe(razao);expect(after.identity).toBe(before.identity);expect(db.portalClient.findUnique).toHaveBeenCalledTimes(2);
});

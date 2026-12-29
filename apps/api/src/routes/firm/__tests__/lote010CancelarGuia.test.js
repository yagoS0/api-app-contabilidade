// HTTP real com persistência e canais simulados. Rollback PostgreSQL é provado separadamente.
jest.mock('../../../infrastructure/db/prisma.js', () => {
  const models = {};
  const db = new Proxy({}, { get(target, key) {
    if (typeof key === 'symbol') return target[key];
    if (!models[key]) models[key] = key.startsWith('$') ? jest.fn() : new Proxy({}, {
      get(model, method) { if (!model[method]) model[method] = jest.fn(); return model[method]; },
    });
    return models[key];
  }});
  return { prisma: db };
});
jest.mock('../../../composition/envioDas.js', () => ({
  ...jest.requireActual('../../../composition/envioDas.js'),
  coordenarEnvioDas: jest.fn(async () => {}),
  cancelarEnvioDasNaTransacao: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../../application/accounting/fechamentoContabil.js', () => ({
  ...jest.requireActual('../../../application/accounting/fechamentoContabil.js'),
  bloquearFechamentoContabil: jest.fn(async () => {}),
  isMonthClosed: jest.fn(async () => false),
}));
import express from 'express';
import request from 'supertest';
import { createFirmPortalRouter } from '../index.js';
import { prisma } from '../../../infrastructure/db/prisma.js';
import { cancelarEnvioDasNaTransacao } from '../../../composition/envioDas.js';
import { isMonthClosed } from '../../../application/accounting/fechamentoContabil.js';

const user = { id: 'contador-010', role: 'contador', accountType: 'FIRM', status: 'active' };
let guide, entries, audits, app;
beforeEach(() => {
  jest.resetAllMocks();
  guide = { id: 'guia-010', portalClientId: 'empresa-010', competencia: '2026-09', tipo: 'SIMPLES',
    parcelamentoId: null, parcela: null, status: 'PROCESSED', hash: 'hash-original', sourceFileId: 'arquivo-original',
    pdfBytes: Buffer.from('%PDF-sintetico'), storageKey: 'sintetico/010.pdf', valor: 100, source: 'MANUAL',
    updatedAt: new Date('2026-12-01T00:00:00Z'), emailStatus: 'PENDING',
    extracted: { conferenciaManualDas: { autorId: user.id, conferidaEm: '2026-12-01T00:00:00Z', revisao: 'conferencia-original' } } };
  entries = [{ id: 'provisao-010', tipo: 'PROVISAO', status: 'RASCUNHO', statusPagamento: 'ABERTO', baixas: [] }];
  audits = [];
  prisma.user.findUnique.mockImplementation(async () => ({ ...user }));
  prisma.companyFirmAccess.findUnique.mockImplementation(async ({ where }) => where.companyId_userId.companyId === guide.portalClientId
    ? { status: 'ACTIVE', role: 'ACCOUNTANT' } : null);
  prisma.guide.findFirst.mockImplementation(async ({ where }) => where.id === guide.id ? { ...guide } : null);
  prisma.guide.findUnique.mockImplementation(async ({ where }) => where.id === guide.id ? { ...guide } : null);
  prisma.guide.updateMany.mockImplementation(async ({ where, data }) => {
    if (where.id !== guide.id || (where.portalClientId && where.portalClientId !== guide.portalClientId)
      || Number(new Date(where.updatedAt)) !== Number(new Date(guide.updatedAt))) return { count: 0 };
    guide = { ...guide, ...data }; return { count: 1 };
  });
  prisma.accountingEntry.findMany.mockImplementation(async () => entries.map(e => ({ ...e })));
  prisma.accountingEntry.delete.mockImplementation(async ({ where }) => { entries = entries.filter(e => e.id !== where.id); });
  prisma.accountingEntryLine.deleteMany.mockResolvedValue({ count: 2 });
  prisma.appSetting.create.mockImplementation(async ({ data }) => { audits.push(data); return data; });
  prisma.$transaction.mockImplementation(async run => {
    const oldGuide = { ...guide }, oldEntries = [...entries], oldAudits = [...audits];
    try { return await run(prisma); }
    catch (e) { guide = oldGuide; entries = oldEntries; audits = oldAudits; throw e; }
  });
  isMonthClosed.mockResolvedValue(false);
  cancelarEnvioDasNaTransacao.mockImplementation(async () => {
    guide = { ...guide, emailStatus: 'CANCELLED', extracted: { ...guide.extracted, cancelamentoEnvioDas: { id: 'envio-cancelado' } } };
    return { ok: true };
  });
  app = express(); app.use(express.json());
  const ensureAuthorized = async req => { req.auth = { user: { ...user } }; return true; };
  app.locals.ensureAuthorized = ensureAuthorized;
  app.use('/firm', createFirmPortalRouter({ ensureAuthorized, log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
});
const cancel = () => request(app).delete('/firm/guides/guia-010').send({ portalClientId: 'empresa-forjada', autorId: 'autor-forjado' });

test('010 cancelar guia preserva documento e provas, arquiva índices e cancela somente a entrega exata', async () => {
  const original = { ...guide };
  const r = await cancel();
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ ok: true, guideId: guide.id, cancelamentoConfirmado: true, provisoesRemovidas: 1 });
  expect(guide).toMatchObject({ status: 'CANCELLED', hash: null, sourceFileId: null, pdfBytes: original.pdfBytes,
    storageKey: original.storageKey, valor: 100, source: 'MANUAL', extracted: {
      conferenciaManualDas: original.extracted.conferenciaManualDas, cancelamentoEnvioDas: { id: 'envio-cancelado' },
      cancelamentoGuia: { autorId: user.id, hashOriginal: original.hash, sourceFileIdOriginal: original.sourceFileId, motivo: 'CANCELAMENTO_OPERACIONAL' },
    } });
  expect(cancelarEnvioDasNaTransacao).toHaveBeenCalledWith(expect.objectContaining({ guideId: guide.id,
    portalClientId: 'empresa-010', userId: user.id, cancelarGuia: true }), prisma);
  expect(prisma.guide.delete).not.toHaveBeenCalled();
  expect(audits).toHaveLength(1);
  expect(audits[0].value).toMatchObject({ evento: 'GUIA_CANCELADA', guideId: guide.id, hashOriginal: original.hash });
  expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
});
test('010 replay terminal revalida acesso sem repetir efeitos contábeis ou cancelamentos', async () => {
  expect((await cancel()).status).toBe(200);
  expect((await cancel()).body).toMatchObject({ cancelamentoConfirmado: true, provisoesRemovidas: 0 });
  expect(cancelarEnvioDasNaTransacao).toHaveBeenCalledTimes(1);
  expect(prisma.accountingEntry.delete).toHaveBeenCalledTimes(1);
  expect(audits).toHaveLength(1);
  prisma.user.findUnique.mockResolvedValue({...user,role:'assistente'});
  prisma.companyFirmAccess.findUnique.mockResolvedValue(null);
  expect((await cancel()).status).toBe(403);
});
test.each(['revogado', 'inativo'])('010 acesso %s impede cancelamento mesmo com corpo forjado', async scenario => {
  prisma.user.findUnique.mockResolvedValue({...user,role:'assistente'});
  if (scenario === 'revogado') prisma.companyFirmAccess.findUnique.mockResolvedValue({ status: 'REMOVED', role: 'ACCOUNTANT' });
  else prisma.user.findUnique.mockResolvedValue({ ...user, status: 'inactive' });
  expect((await cancel()).status).toBe(403);
  expect(guide.status).toBe('PROCESSED'); expect(cancelarEnvioDasNaTransacao).not.toHaveBeenCalled();
  expect(prisma.accountingEntry.delete).not.toHaveBeenCalled();
});
test('010 pagamento concorrente relido na transação impede remoção contábil e cancelamento', async () => {
  prisma.$transaction.mockImplementation(async run => { entries[0].statusPagamento = 'PAGO'; return run(prisma); });
  const r = await cancel();
  expect(r.status).toBe(409); expect(r.body.error).toBe('GUIA_COM_LANCAMENTO');
  expect(prisma.accountingEntry.delete).not.toHaveBeenCalled(); expect(cancelarEnvioDasNaTransacao).not.toHaveBeenCalled();
});
test('010 entrega incerta impede cancelamento e liberação das chaves dedup', async () => {
  cancelarEnvioDasNaTransacao.mockRejectedValue(Object.assign(Error('Envio em andamento.'), { code: 'SN_DAS_ENVIO_EM_ANDAMENTO', status: 409 }));
  expect((await cancel()).status).toBe(409);
  expect(guide).toMatchObject({ status: 'PROCESSED', hash: 'hash-original', sourceFileId: 'arquivo-original' });
  expect(entries).toHaveLength(1); expect(audits).toHaveLength(0);
});
test('010 falha de auditoria desfaz cancelamento e efeitos contábeis na transação simulada', async () => {
  prisma.appSetting.create.mockRejectedValue(Error('auditoria indisponível'));
  expect((await cancel()).status).toBe(500);
  expect(guide).toMatchObject({ status: 'PROCESSED', emailStatus: 'PENDING', hash: 'hash-original', sourceFileId: 'arquivo-original' });
  expect(guide.extracted).not.toHaveProperty('cancelamentoGuia'); expect(entries).toHaveLength(1); expect(audits).toHaveLength(0);
});
test('010 fechamento contábil impede cancelamento sem apagar documento', async () => {
  isMonthClosed.mockResolvedValue(true);
  expect((await cancel()).status).toBe(409);
  expect(cancelarEnvioDasNaTransacao).not.toHaveBeenCalled(); expect(prisma.guide.delete).not.toHaveBeenCalled();
});
test('010 mudança da empresa da guia entre leitura e transação recusa comando antigo', async () => {
  prisma.$transaction.mockImplementation(async run => { guide = { ...guide, portalClientId: 'empresa-outra' }; return run(prisma); });
  const r = await cancel();
  expect([403, 409]).toContain(r.status);
  expect(cancelarEnvioDasNaTransacao).not.toHaveBeenCalled(); expect(prisma.accountingEntry.delete).not.toHaveBeenCalled();
});

// 43.10 amplia a exclusão individual com histórico também às demais guias.
test.each([{tipo:'INSS'}, {tipo:'SIMPLES',parcelamentoId:'acordo-010',numeroParcela:1}, {tipo:'SIMPLES',numeroParcela:2}, {tipo:'SIMPLES',parcela:{id:'parcela-avulsa'}}])('016 exclusão individual conserva referência e histórico fora do DAS mensal: %j',async fields=>{
 guide={...guide,...fields};
 const original={...guide},historicoProvisoes=entries.map(e=>({...e}));
 const vizinha={id:'provisao-vizinha',sourceGuideId:'guia-vizinha',tipo:'PROVISAO',status:'RASCUNHO'};
 entries=[...entries,vizinha];
 prisma.accountingEntry.findMany.mockImplementation(async({where})=>entries.filter(e=>
   (e.sourceGuideId || original.id)===where.sourceGuideId && (!where.id?.in || where.id.in.includes(e.id))).map(e=>({...e})));
 const r=await cancel();
 expect(r.status).toBe(200);
 expect(r.body).toMatchObject({ok:true,guideId:original.id,cancelamentoConfirmado:true,provisoesRemovidas:1});
 expect(prisma.guide.delete).not.toHaveBeenCalled();expect(prisma.guide.deleteMany).not.toHaveBeenCalled();
 for(const [args] of prisma.guide.updateMany.mock.calls) expect(args.where.id).toBe(original.id);
 expect(cancelarEnvioDasNaTransacao).toHaveBeenCalledTimes(1);
 expect(cancelarEnvioDasNaTransacao).toHaveBeenCalledWith(expect.objectContaining({guideId:original.id,portalClientId:original.portalClientId,userId:user.id,cancelarGuia:true}),prisma);
 expect(guide).toMatchObject({...fields,id:original.id,portalClientId:original.portalClientId,competencia:original.competencia,
   status:'CANCELLED',hash:null,sourceFileId:null,pdfBytes:original.pdfBytes,storageKey:original.storageKey,
   extracted:{conferenciaManualDas:original.extracted.conferenciaManualDas,cancelamentoGuia:{autorId:user.id,
     hashOriginal:original.hash,sourceFileIdOriginal:original.sourceFileId,statusOriginal:'PROCESSED'}}});
 expect(audits).toHaveLength(1);
 expect(audits[0].value).toMatchObject({evento:'GUIA_CANCELADA',guideId:original.id,hashOriginal:original.hash,
   provisoesRemovidas:['provisao-010'],provisoesHistoricas:historicoProvisoes});
 expect(prisma.accountingEntry.delete).toHaveBeenCalledTimes(1);
 expect(prisma.accountingEntry.delete).toHaveBeenCalledWith({where:{id:'provisao-010'}});
 expect(entries).toEqual([vizinha]);
});

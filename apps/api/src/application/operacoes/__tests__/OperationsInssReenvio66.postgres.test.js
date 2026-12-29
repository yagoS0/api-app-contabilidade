import { liberarGuiaCliente, liberarGuiasCliente } from '../../guides/GuideLiberacaoService.js';
import request from 'supertest';
import express from 'express';
import { createFirmPortalRouter } from '../../../routes/firm/index.js';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import { prisma as db } from '../../../infrastructure/db/prisma.js';
import { assertDisposablePostgres } from '../../../test-support/disposablePostgresGuard.js';
import { createOperationsGuideEvidence } from '../OperationsGuideEvidence.js';
import { runGuideEmailWorkerSelected } from '../../../workers/guideEmailWorker.js';

// Só a fronteira externa e o lock global são simulados. O worker lê o PDF real,
// revalida a empresa e persiste reservas e desfechos no banco descartável.
jest.mock('../../../infrastructure/mail/EmailService.js', () => ({
  EmailService: jest.fn().mockImplementation(() => ({ send: payload => mockEmail(payload) })),
}));
jest.mock('../../guides/GuideLockService.js', () => ({
  tryAcquireGuideLock: async () => true, releaseGuideLock: async () => {},
}));

const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
async function checkDatabase() {
  const raw = process.env.DATABASE_URL;
  const url = new URL(raw);
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '55490'
      || url.pathname !== '/altan_piloto_governance_test' || url.search || url.hash) {
    throw new Error('PostgreSQL descartável do piloto obrigatório');
  }
  const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username,
    host(inet_server_addr()) AS address, inet_server_port() AS port,
    current_setting('server_version_num') AS "versionNumber"`;
  assertDisposablePostgres({ raw, actual });
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let mockBeforeDispatch;
const mockTransport = jest.fn();
const mockEmail = async payload => {
  const bytes = await readFile(payload.attachments[0].path);
  await mockBeforeDispatch?.();
  await payload.beforeDispatch();
  mockTransport(payload.to, hash(bytes));
  return { id: randomUUID(), accepted: [payload.to] };
};

const pdf = text => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ compress: false });
  const buffers = [];
  doc.on('data', part => buffers.push(part));
  doc.on('error', reject);
  doc.on('end', () => resolve(Buffer.concat(buffers)));
  doc.text(text);
  doc.end();
});

const competencia = '2026-10';
const anterior = new Date('2026-11-01T10:00:00Z');
const cnpj = () => (BigInt('0x' + randomUUID().replace(/-/g, '')) % 100000000000000n).toString().padStart(14, '0');

suite('INSS SERPRO — reenvio de Operações por e-mail em PostgreSQL', () => {
  beforeAll(checkDatabase);
  afterAll(() => db.$disconnect());
  let userId, portals, guides, keys;
  const service = createOperationsGuideEvidence({ db });
  const current = id => db.guide.findUnique({ where: { id } });
  const input = (companyId, ids) => ({
    userId, companyId, competencia, whatsappRequested: false,
    items: ids.map(guideId => ({ guideId, reenviarConfirmado: true })),
  });
  async function preview(selection) {
    const result = await service.preview(selection);
    if (result.token) keys.push('operations_guide_preview:' + result.token);
    return result;
  }
  async function guide(portal, text = 'CNPJ ' + portal.cnpj + ' Período de Apuração 10/2026') {
    const bytes = await pdf(text);
    const data = {
      id: randomUUID(), portalClientId: portal.id, competencia, cnpj: portal.cnpj, tipo: 'INSS',
      status: 'PROCESSED', source: 'SERPRO', paymentStatus: 'OPEN', valor: 100, hash: hash(bytes),
      pdfBytes: bytes, vencimento: new Date('2026-11-20'), emailAttempts: 1, emailSentAt: anterior, emailStatus: 'SENT',
    };
    guides.push(data.id);
    return db.guide.create({ data });
  }
  beforeEach(async () => {
    mockTransport.mockClear();
    mockBeforeDispatch = null;
    userId = randomUUID();
    portals = [0, 1].map(() => ({ id: randomUUID(), cnpj: cnpj(), razao: 'QA66 SINTETICO', status: 'ATIVA' }));
    guides = [];
    keys = [];
    await db.user.create({ data: {
      id: userId, email: userId + '@example.test', passwordHash: 'SYNTHETIC', role: 'contador', status: 'active', accountType: 'FIRM',
    } });
    for (const portal of portals) {
      await db.portalClient.create({ data: portal });
      await db.contatoWhatsapp.create({ data: { portalClientId: portal.id, nome: 'QA66', email: portal.id + '@example.test', ativo: true } });
    }
    await db.companyFirmAccess.create({ data: { companyId: portals[0].id, userId, role: 'ACCOUNTANT', status: 'ACTIVE' } });
  });
  afterEach(async () => {
    if (!portals) return;
    const owned = { in: portals.map(p => p.id) };
    await db.appSetting.deleteMany({ where: { key: { in: keys } } });
    await db.guide.deleteMany({ where: { id: { in: guides }, portalClientId: owned } });
    await db.contatoWhatsapp.deleteMany({ where: { portalClientId: owned, nome: 'QA66' } });
    await db.companyFirmAccess.deleteMany({ where: { companyId: owned, userId } });
    await db.portalClient.deleteMany({ where: { id: owned, razao: 'QA66 SINTETICO' } });
    await db.user.deleteMany({ where: { id: userId } });
  });

  describe('Focal69 — rotas diretas, sessão sintética e persistência real', () => {
    function enviar(ids, lote) {
      const app = express();
      app.use(express.json());
      const ensureAuthorized = async req => {
        req.auth = { user: { id:userId, accountType:'FIRM', role:'contador' } };
        return true;
      };
      app.locals.ensureAuthorized = ensureAuthorized;
      app.use('/firm', createFirmPortalRouter({ ensureAuthorized, log:console }));
      return lote ? request(app).post('/firm/guides/emails/send-selected').send({guideIds:ids})
        : request(app).post('/firm/guides/'+ids[0]+'/resend-email').send({});
    }
    test.each([true,false])('Focal69Liberacao vínculo revogado entre seleção e escrita lote %s', async lote => {
      const a = await guide(portals[0]);
      await db.companyFirmAccess.updateMany({where:{userId},data:{status:'REMOVED'}});
      await expect(lote ? liberarGuiasCliente({portalClientId:a.portalClientId,competencia,userId})
        : liberarGuiaCliente({guideId:a.id,userId,selecionada:a})).rejects.toMatchObject({status:403});
      expect((await current(a.id)).liberadaCliente).toBe(false);
      expect(mockTransport).not.toHaveBeenCalled();
    });
    test.each(['empresa','hash'])('Focal69Liberacao substituição da %s após seleção', async campo => {
      const a = await guide(portals[0]);
      const b = portals[campo==='empresa'?1:0];
      const bytes = await pdf('CNPJ '+b.cnpj+' Período de Apuração 10/2026 revisão');
      await db.guide.update({where:{id:a.id},data:{portalClientId:b.id,cnpj:b.cnpj,hash:hash(bytes),pdfBytes:bytes}});
      await expect(liberarGuiaCliente({guideId:a.id,userId,selecionada:a})).rejects.toMatchObject({status:409});
      expect((await current(a.id)).liberadaCliente).toBe(false);
    });
    test('lote misto rejeitado antes da primeira reserva', async () => {
      const a = await guide(portals[0]), b = await guide(portals[1]);
      expect((await enviar([a.id,b.id], true)).status).toBe(403);
      expect((await current(a.id)).emailAttempts).toBe(1);
      expect(mockTransport).not.toHaveBeenCalled();
    });
    describe.each([true,false])('lote %s', lote => {
      test('transporta somente o PDF elegível da empresa autorizada', async () => {
        const a = await guide(portals[0]);
        const r = await enviar([a.id], lote);
        expect(r.status).toBe(200);
        expect(mockTransport).toHaveBeenCalledWith(portals[0].id+'@example.test', a.hash);
        expect((await current(a.id)).emailAttempts).toBe(2);
      });
      test('revogação após reservar preserva histórico sem transporte ou retry', async () => {
        const a = await guide(portals[0]);
        mockBeforeDispatch = jest.fn(() => db.companyFirmAccess.updateMany({where:{userId}, data:{status:'REMOVED'}}));
        await enviar([a.id], lote);
        expect(mockBeforeDispatch).toHaveBeenCalledTimes(1);
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toMatchObject({emailStatus:'SENT',emailSentAt:anterior,emailNextRetryAt:null});
      });
      test.each(['CNPJ','PA'])('recusa PDF de %s divergente', async campo => {
        const a = await guide(portals[0], 'CNPJ '+portals[campo==='CNPJ'?1:0].cnpj+' Período de Apuração '+(campo==='PA'?'09':'10')+'/2026');
        await enviar([a.id], lote);
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toMatchObject({emailStatus:'SENT',emailSentAt:anterior,emailNextRetryAt:null});
      });
    });
  });

  test('individual: vínculo, hash do anexo, aceite, histórico e rejeição de replay', async () => {
    const [a, b] = portals;
    const valid = await guide(a);
    const foreign = await guide(b);
    await expect(preview(input(b.id, [foreign.id]))).rejects.toMatchObject({ status: 403 });
    expect((await preview(input(a.id, [foreign.id]))).token).toBeNull();
    const selection = input(a.id, [valid.id]);
    const { token, items } = await preview(selection);
    expect(items[0].arquivoHash).toBe(valid.hash);
    const operationsGuard = await service.reserve({ ...selection, token });
    const result = await runGuideEmailWorkerSelected({ guideIds: [valid.id], operationsGuard });
    expect(result).toMatchObject({ total: 1, sent: 1, errors: 0 });
    expect(mockTransport).toHaveBeenCalledWith(a.id + '@example.test', valid.hash);
    await expect(service.reserve({ ...selection, token })).rejects.toMatchObject({ code: 'OPERATIONS_PREVIEW_CHANGED' });
    expect(mockTransport).toHaveBeenCalledTimes(1);
    const record = await db.appSetting.findUnique({ where: { key: 'operations_guide_preview:' + token } });
    expect(record.value.dispatches[valid.id].EMAIL.status).toBe('ACEITO');
    expect(await current(valid.id)).toMatchObject({ emailAttempts: 2, emailStatus: 'SENT', paymentStatus: 'OPEN' });
    expect(await current(foreign.id)).toEqual(foreign);
  });

  test.each(['empresa', 'período', 'ausência'])('individual: divergência de %s preserva o histórico', async mismatch => {
    const [a, b] = portals;
    const text = mismatch === 'ausência' ? 'DARF' :
      'CNPJ ' + (mismatch === 'empresa' ? b.cnpj : a.cnpj) + ' Período de Apuração ' + (mismatch === 'período' ? '09' : '10') + '/2026';
    const invalid = await guide(a, text);
    const selection = input(a.id, [invalid.id]);
    const { token } = await preview(selection);
    await expect(service.reserve({ ...selection, token })).rejects.toMatchObject({ code: 'GUIA_DOCUMENTO_INVALIDO' });
    expect(await current(invalid.id)).toEqual(invalid);
    expect(mockTransport).not.toHaveBeenCalled();
  });

  test('revogação depois da reserva bloqueia a tentativa sem alterar a guia', async () => {
    const [a] = portals;
    const valid = await guide(a);
    const selection = input(a.id, [valid.id]);
    const { token } = await preview(selection);
    const operationsGuard = await service.reserve({ ...selection, token });
    await db.companyFirmAccess.update({
      where: { companyId_userId: { companyId: a.id, userId } }, data: { status: 'REMOVED' },
    });
    const result = await runGuideEmailWorkerSelected({ guideIds: [valid.id], operationsGuard });
    expect(result).toMatchObject({ total: 1, sent: 0, errors: 1, results: [
      { guideId: valid.id, status: 'ERROR', code: 'OPERATIONS_PREVIEW_CHANGED', willRetry: false },
    ] });
    expect(await current(valid.id)).toEqual(valid);
    expect(mockTransport).not.toHaveBeenCalled();
  });

  test('a reserva de um lote misto de Operações é atômica antes do despacho', async () => {
    const [a, b] = portals;
    const valid = await guide(a);
    const invalid = await guide(a, 'CNPJ ' + b.cnpj + ' Período de Apuração 10/2026');
    const selection = input(a.id, [valid.id, invalid.id]);
    const { token, items } = await preview(selection);
    expect(items.map(item => item.guideId)).toEqual([valid.id, invalid.id]);
    await expect(service.reserve({ ...selection, token })).rejects.toMatchObject({ code: 'GUIA_DOCUMENTO_INVALIDO' });
    const record = await db.appSetting.findUnique({ where: { key: 'operations_guide_preview:' + token } });
    expect(record.value.state).toBe('PREVIEW');
    expect(record.value.dispatches).toBeUndefined();
    expect(await current(valid.id)).toEqual(valid);
    expect(await current(invalid.id)).toEqual(invalid);
    expect(mockTransport).not.toHaveBeenCalled();
  });

  test('lote selecionado: falha no primeiro PDF não impede o válido nem troca os anexos', async () => {
    const [a, b] = portals;
    const invalid = await guide(a, 'CNPJ ' + b.cnpj + ' Período de Apuração 10/2026');
    const valid = await guide(b);
    const result = await runGuideEmailWorkerSelected({ guideIds: [invalid.id, valid.id, valid.id] });
    expect(result).toMatchObject({ total: 2, sent: 1, errors: 1, results: [
      { guideId: invalid.id, status: 'ERROR', code: 'GUIA_DOCUMENTO_INVALIDO' }, { guideId: valid.id, status: 'SENT' },
    ] });
    expect(mockTransport).toHaveBeenCalledTimes(1);
    expect(mockTransport).toHaveBeenCalledWith(b.id + '@example.test', valid.hash);
    expect(await current(invalid.id)).toMatchObject({ emailSentAt: anterior, emailStatus: 'ERROR', paymentStatus: 'OPEN' });
    expect(await current(valid.id)).toMatchObject({ emailStatus: 'SENT', emailAttempts: 2, paymentStatus: 'OPEN' });
  });
});

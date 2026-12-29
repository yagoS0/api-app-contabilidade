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
import { comAutomacaoCicloFiscal } from '../../fiscal/automacaoCicloFiscalContext.js';
import { conferirAutomacaoCicloFiscal } from '../../fiscal/AutomacaoCicloFiscalService.js';
import { chavePoliticaAutomacao } from '../../fiscal/serpro/CompanyAutomationPolicy.js';
import { runGuideEmailWorkerOnce, runGuideEmailWorkerSelected } from '../../../workers/guideEmailWorker.js';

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
  await mockTransport(payload.to, hash(bytes));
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
    function client() {
      const app = express();
      app.use(express.json());
      const ensureAuthorized = async req => {
        req.auth = { user: await db.user.findUniqueOrThrow({ where: { id:userId } }) };
        return true;
      };
      app.locals.ensureAuthorized = ensureAuthorized;
      app.use('/firm', createFirmPortalRouter({ ensureAuthorized, log:console }));
      return request(app);
    }
    function enviar(ids, lote) {
      return lote ? client().post('/firm/guides/emails/send-selected').send({guideIds:ids})
        : client().post('/firm/guides/'+ids[0]+'/resend-email').send({});
    }
    describe('QA74 agenda por empresa e retentativa automática', () => {
      // A agenda aceita ERROR, mas não reenvia uma guia já SENT. A rota selecionada
      // também aceita reenvio explícito. O worker automático aguarda a janela de retry.
      async function failed(portal, text) {
        const g = await guide(portal, text);
        return db.guide.update({ where: { id: g.id }, data: {
          emailStatus: 'ERROR', emailNextRetryAt: new Date(Date.now() - 60000),
        } });
      }
      test.each([false, true])('ERROR elegível na rota direta, lote %s, mantém o mesmo destinatário e PDF', async lote => {
        const a = await failed(portals[0]);
        const b = await failed(portals[1]);
        const sent = await enviar([a.id], lote);
        expect(sent.status).toBe(200);
        expect(sent.text).not.toContain(portals[1].id);
        expect(mockTransport.mock.calls).toEqual([[portals[0].id + '@example.test', a.hash]]);
        expect(await current(a.id)).toMatchObject({ emailStatus:'SENT', emailAttempts:2, emailNextRetryAt:null });
        expect(await current(b.id)).toEqual(b);
      });
      async function agenda(day, dryRun = false) {
        // O contador atende a carteira inteira. Limitar o banco do teste aos
        // dois registros sintéticos sem substituir nenhum filtro da aplicação.
        const original = db.portalClient.findMany.bind(db.portalClient);
        const filtro = jest.spyOn(db.portalClient, 'findMany').mockImplementation((args = {}) => original({
          ...args, where: { AND: [args.where || {}, { id: { in: portals.map(p => p.id) } }] },
        }));
        try {
          return await client().post('/firm/guides/emails/run-scheduled').send({day, dryRun}).expect(200);
        } finally { filtro.mockRestore(); }
      }
      test('agenda inclui empresa sem atribuição e separa dias, PDFs e destinatários', async () => {
        const a = await failed(portals[0]);
        const b = await failed(portals[1]);
        for (const [index, portal] of portals.entries()) {
          const key = 'guide_email_schedule:' + portal.id;
          keys.push(key);
          await db.appSetting.create({data:{key, value:{days:[22+index]}}});
        }
        const off = await agenda(13);
        expect(off.body.results).toHaveLength(2);
        expect(off.body.results.map(r=>r.status)).toEqual(['skipped_by_schedule','skipped_by_schedule']);
        const preview = await agenda(22, true);
        expect(preview.body.results).toEqual(expect.arrayContaining([
          expect.objectContaining({companyId:portals[0].id,to:portals[0].id+'@example.test',status:'dry_run_ready'}),
          expect.objectContaining({companyId:portals[1].id,status:'skipped_by_schedule'}),
        ]));
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toEqual(a);
        const sent = await agenda(22);
        expect(sent.body).toMatchObject({ sentCompanies:1, attachmentsCount:1, totalCompanies:2 });
        const replay = await agenda(22);
        expect(replay.body.nothingToSend).toBe(1);
        expect(mockTransport.mock.calls).toEqual([[portals[0].id+'@example.test',a.hash]]);
        expect(await current(a.id)).toMatchObject({ emailStatus:'SENT', emailAttempts:2, emailNextRetryAt:null });
        expect(await current(b.id)).toEqual(b);
        const dayB = await agenda(23);
        expect(dayB.body.sentCompanies).toBe(1);
        expect(mockTransport.mock.calls).toEqual([[portals[0].id+'@example.test',a.hash],[portals[1].id+'@example.test',b.hash]]);
      });
      test('agenda perde perfil durante o preparo, sem transporte, retry ou exposição na resposta', async () => {
        const a = await failed(portals[0]);
        mockBeforeDispatch = jest.fn(() => db.user.update({where:{id:userId},data:{status:'inactive'}}));
        const result = await agenda(13);
        expect(mockBeforeDispatch).toHaveBeenCalledTimes(1);
        expect(mockTransport).not.toHaveBeenCalled();
        expect(result.body).toMatchObject({ totalCompanies:2, results:[
          {status:'error',error:'forbidden'}, {status:'error',error:'forbidden'},
        ] });
        expect(result.text).not.toContain(portals[1].id);
        expect(result.text).not.toContain(portals[0].id);
        expect(result.text).not.toContain(portals[0].cnpj);
        expect(await current(a.id)).toEqual(a);
      });
      test.each(['CNPJ','PA'])('agenda recusa PDF com %s divergente antes de enviar', async campo => {
        const a = await failed(portals[0], 'CNPJ '+portals[campo==='CNPJ'?1:0].cnpj+' Período de Apuração '+(campo==='PA'?'09':'10')+'/2026');
        const result = await agenda(13);
        expect(result.body.failedCompanies).toBe(1);
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toMatchObject({ emailStatus:'ERROR', emailSentAt:anterior });
      });

      // A seleção continua consultando o banco com a condição real de retry.
      // Restringir a busca global às linhas desta fixture impede tocar outros ensaios.
      async function tick() {
        const original = db.guide.findMany.bind(db.guide);
        const filter = jest.spyOn(db.guide, 'findMany').mockImplementation(args => original({
          ...args, where: { AND: [args.where, { id: { in: guides } }] },
        }));
        try {
          expect(db.guide.findMany).toBe(filter);
          const policy = await conferirAutomacaoCicloFiscal({ db });
          return await comAutomacaoCicloFiscal(policy, () => runGuideEmailWorkerOnce(), db);
        } finally {
          filter.mockRestore();
        }
      }
      test('worker automático respeita janela própria, envia uma única vez e mantém empresa futura intacta', async () => {
        const a = await failed(portals[0]);
        const b = await failed(portals[1]);
        const future = await db.guide.update({ where:{id:b.id}, data:{emailNextRetryAt:new Date(Date.now()+3600000)} });
        expect(await tick()).toMatchObject({ total:1, sent:1 });
        expect(await tick()).toMatchObject({ total:0, sent:0 });
        expect(mockTransport.mock.calls).toEqual([[portals[0].id + '@example.test', a.hash]]);
        expect(await current(b.id)).toEqual(future);
        expect(await current(a.id)).toMatchObject({ emailStatus:'SENT', emailAttempts:2, emailNextRetryAt:null });
      });
      test.each(['CNPJ','PA'])('worker automático recusa PDF com %s divergente', async campo => {
        const a = await failed(portals[0], 'CNPJ '+portals[campo==='CNPJ'?1:0].cnpj+' Período de Apuração '+(campo==='PA'?'09':'10')+'/2026');
        expect(await tick()).toMatchObject({ total:1, sent:0, errors:1 });
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toMatchObject({ emailStatus:'ERROR', emailSentAt:anterior });
      });
      test.each(['individual','lote','agenda','worker'])('%s bloqueia destinatário desativado entre preparo e transporte', async canal => {
        const a = await failed(portals[0]);
        mockBeforeDispatch = jest.fn(() => db.contatoWhatsapp.updateMany({
          where: { portalClientId:portals[0].id }, data: { ativo:false },
        }));
        if (canal === 'worker') await tick();
        else if (canal === 'agenda') await agenda(13);
        else await enviar([a.id], canal === 'lote');
        expect(mockBeforeDispatch).toHaveBeenCalledTimes(1);
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toMatchObject({ emailSentAt:anterior, paymentStatus:'OPEN' });
      });
      test('pausa empresarial antes do transporte impede o retry automático', async () => {
        const a = await failed(portals[0]);
        const key = chavePoliticaAutomacao(portals[0].id);
        keys.push(key);
        mockBeforeDispatch = jest.fn(() => db.appSetting.create({ data: { key, value: {
          paused:true, reason:'sintético', version:1, updatedBy:userId, updatedAt:new Date().toISOString(), resumedAt:null,
        } } }));
        expect(await tick()).toMatchObject({ total:1, sent:0, errors:1 });
        expect(mockBeforeDispatch).toHaveBeenCalledTimes(1);
        expect(mockTransport).not.toHaveBeenCalled();
        expect(await current(a.id)).toMatchObject({ emailStatus:'ERROR', emailSentAt:anterior });
      });
    });

    test.each([true,false])('Focal69Liberacao perfil revogado entre seleção e escrita lote %s', async lote => {
      const a = await guide(portals[0]);
      await db.user.update({where:{id:userId},data:{status:'inactive'}});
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
    test('lote misto envia apenas o item autorizado', async () => {
      const a = await guide(portals[0]), b = await guide(portals[1]);
      const ausente = randomUUID();
      const r = await enviar([a.id,ausente], true);
      expect(r.status).toBe(200);
      expect(r.body.result.items).toContainEqual(expect.objectContaining({guideId:ausente,code:'forbidden',willRetry:false}));
      expect(await current(b.id)).toEqual(b);
      expect(mockTransport.mock.calls).toEqual([[portals[0].id+'@example.test', a.hash]]);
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
        mockBeforeDispatch = jest.fn(() => db.user.update({where:{id:userId},data:{status:'inactive'}}));
        expect((await enviar([a.id], lote)).status).toBe(403);
        expect(await current(a.id)).toEqual(a);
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

  test('QA74 reserva concorrente do mesmo token produz um único aceite', async () => {
    const a = await guide(portals[0]);
    const selection = input(a.portalClientId, [a.id]);
    const { token } = await preview(selection);
    const attempts = await Promise.allSettled([0, 1].map(() => service.reserve({ ...selection, token })));
    const won = attempts.filter(r => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    const result = await runGuideEmailWorkerSelected({ guideIds: [a.id], operationsGuard: won[0].value });
    expect(result.sent).toBe(1);
    expect(mockTransport.mock.calls).toEqual([[a.portalClientId + '@example.test', a.hash]]);
    expect(await current(a.id)).toMatchObject({ emailAttempts:2, emailStatus:'SENT', paymentStatus:'OPEN' });
  });

  test('QA74 timeout após possível aceite impede segunda reserva e repetição sem conciliação', async () => {
    const a = await guide(portals[0]);
    const selection = input(a.portalClientId, [a.id]);
    const first = await preview(selection);
    const second = await preview(selection);
    const guard = await service.reserve({ ...selection, token:first.token });
    const next = await service.reserve({ ...selection, token:second.token });
    mockTransport.mockRejectedValueOnce(Object.assign(new Error('tempo esgotado após envio simulado'), { code:'ETIMEDOUT' }));
    const uncertain = await runGuideEmailWorkerSelected({ guideIds:[a.id], operationsGuard:guard });
    expect(uncertain.results[0]).toMatchObject({ code:'OPERATIONS_EMAIL_INDETERMINADO', willRetry:false });
    const record = await db.appSetting.findUnique({ where: { key:'operations_guide_preview:' + first.token } });
    expect(record.value.dispatches[a.id].EMAIL.status).toBe('INICIADO');
    expect((await preview(selection)).token).toBeNull();
    const blocked = await runGuideEmailWorkerSelected({ guideIds:[a.id], operationsGuard:next });
    expect(blocked.sent).toBe(0);
    expect(mockTransport).toHaveBeenCalledTimes(1);
    expect(await current(a.id)).toMatchObject({ emailSentAt:anterior, emailStatus:'SENDING', emailNextRetryAt:null, paymentStatus:'OPEN' });
  });

  test('individual: vínculo, hash do anexo, aceite, histórico e rejeição de replay', async () => {
    const [a, b] = portals;
    const valid = await guide(a);
    const foreign = await guide(b);
    expect((await preview(input(b.id, [foreign.id]))).token).toBeTruthy();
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
    await db.user.update({where:{id:userId},data:{role:'assistente'}});
    const result = await runGuideEmailWorkerSelected({ guideIds: [valid.id], operationsGuard });
    expect(result).toMatchObject({ total: 1, sent: 0, errors: 1, results: [
      { guideId: valid.id, status: 'ERROR', code: 'forbidden', willRetry: false },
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

import { revisaoConferenciaDas } from '../../../modules/fiscal/publicPgdas.js';
function conferirManualFixture(guia, numeroDeclaracao = '123') {
 guia.extracted = {...(guia.extracted || {}), conferenciaManualDas:{autorId:'contador-sintetico',
 conferidaEm:'2026-12-16T00:00:00.001Z',numeroDeclaracao,revisao:revisaoConferenciaDas(guia)}};
 return guia;
}
import PDFDocument from 'pdfkit';
import {createHash} from 'node:crypto';
let pdfManual007;
beforeAll(async()=>{pdfManual007=await new Promise(resolve=>{const d=new PDFDocument({compress:false}),p=[];d.on('data',b=>p.push(b));d.on('end',()=>resolve(Buffer.concat(p)));d.text('CNPJ: 11222333000181\nPeriodo de Apuracao: 10/2026\nNumero Declaracao: 123');d.end();});});
jest.mock('../../operacoes/OperationsManualInss.js', () => ({ lerInssManual: jest.fn() }));
import { lerInssManual } from '../../operacoes/OperationsManualInss.js';
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../fiscal/serpro/CompanyAutomationService.js', () => ({ lerAutomacaoEmpresa: jest.fn() }));
jest.mock('../guideCompliance.js', () => ({ computeGuideComplianceMap: jest.fn() }));
jest.mock('../../whatsapp/ContatoWhatsappService.js', () => ({ destinatariosDeEnvio: jest.fn() }));
jest.mock('../../whatsapp/EnvioGuiaWhatsappService.js', () => ({ carregarCanal: jest.fn(), enviarGuiaPorWhatsapp: jest.fn() }));
jest.mock('../GuideCompanyEmailService.js', () => ({ enviarGuiasExatasDoCiclo: jest.fn() }));
import { createCicloEnvioGuiasService } from '../CicloEnvioGuiasService.js';
import { lerAutomacaoEmpresa } from '../../fiscal/serpro/CompanyAutomationService.js';
import { comAutomacaoCicloFiscal, comAutomacaoEmpresa } from '../../fiscal/automacaoCicloFiscalContext.js';
const scheduledAt = '2026-11-13T11:00:00Z';
function fixture({ time = scheduledAt, complete = true, folha = false, history = true } = {}) {
 const settings = new Map([['operations_manual_inss:v1:a:2026-10', { fixture: true }],['envio_guias_config:a', { enabled: true, selectionToken: 'v1' }], ['serpro_runtime_settings', { rotinas: { simples_envio_guias: { enabled: true, frequency: 'DAILY', hour: 8 } } }]]);
 lerInssManual.mockImplementation(async()=>({applicabilitySource:'month',changedBy:'contador-ficticio',changedAt:time,applicable:!complete,status:complete?'NOT_APPLICABLE':'PENDING_DOCUMENT'}));
 const guides = [{ id: 'g', portalClientId: 'a', competencia: '2026-10', source: 'LOCAL', tipo: 'SIMPLES', status: 'PROCESSED', valor: '100', hash: createHash('sha256').update(pdfManual007).digest('hex'), pdfBytes: pdfManual007, vencimento: new Date('2026-11-20T00:00:00Z'), updatedAt: new Date(time), paymentStatus: 'PENDING', emailStatus: 'PENDING' }];
 guides.forEach(g=>conferirManualFixture(g));
 const destinations = { emails: ['contador@example.test'], telefones: [] };
 const projection = { das: { required: true, ok: true }, inss: { required: !complete, ok: complete }, parcDas: { required: false, ok: true }, guiasParcelamentoMes: [], expectativaParcelamentoInconclusiva: false };
 const db = { apuracaoSnapshot:{findUnique:async()=>null}, companyMonthlyCircular:{findUnique:async()=>({portalClientId:'a',competencia:'2026-10',pgdasNumeroDeclaracao:'123',updatedAt:new Date(time)})}, portalClient: { findUnique: jest.fn(async () => ({ id: 'a', cnpj:'11222333000181', companyId: 'legacy', status: 'ATIVA', temFolha: folha, hasProlabore: false })) }, company: { findUnique: jest.fn(async () => ({ regimeTributario: 'SIMPLES' })) }, regimeHistorico: { findMany: jest.fn(async () => history ? [{ regime: 'SIMPLES', vigenciaInicio: '2020-01-01', vigenciaFim: null }] : []) }, feriado: { findMany: jest.fn(async () => []) }, guide: { findUnique:async({where})=>guides.find(g=>g.id===where.id), findMany: jest.fn(async () => guides) }, envioGuia: { findMany: jest.fn(async () => []) }, appSetting: { findMany:async()=>[],
  findUnique: jest.fn(async ({where}) => settings.has(where.key) ? { key: where.key, value: structuredClone(settings.get(where.key)) } : null),
  upsert: jest.fn(async ({where,create}) => { if (!settings.has(where.key)) settings.set(where.key, structuredClone(create.value)); }),
  updateMany: jest.fn(async ({where}) => ({ count: JSON.stringify(settings.get(where.key)) === JSON.stringify(where.value.equals) ? 1 : 0 })),
  update: jest.fn(async ({where,data}) => { settings.set(where.key, structuredClone(data.value)); }),
 } };
 db.$queryRaw = jest.fn(async()=>[{value:{v:1,revision:1}}]);
 db.$transaction = async fn => fn(db);
 lerAutomacaoEmpresa.mockImplementation(async () => ({ automationPolicy: { paused: false }, globalAutomationPolicy: { paused: false } }));
 const email = jest.fn(async input => { await input.beforeDispatch(); return { status: 'sent', providerReference: 'fake-message' }; });
 const deps = { db, now: () => new Date(time), compliance: jest.fn(async () => new Map([['a', projection]])), contatos: async () => destinations, canal: async () => ({ disponivel: false }), email, whatsapp: jest.fn() };
 const service = createCicloEnvioGuiasService(deps);
 const execute = (input = {}) => comAutomacaoCicloFiscal({ version: 0, scheduledAt }, () => comAutomacaoEmpresa('a', () => service.executar({ portalClientId: 'a', competencia: '2026-10', scheduledAt, assertActive() {}, ...input }), db, { scheduledAt }), db);
 return { settings, guides, destinations, projection, db, deps, email, service, execute };
}
beforeEach(() => jest.clearAllMocks());

test('008-P1: DAS suspenso não adquire reserva automática',async()=>{
 const f=fixture();f.db.apuracaoSnapshot.findUnique=async()=>({portalClientId:'a',competencia:'2026-10',estado:'aberta',numeroDeclaracao:'123',idempotencyKey:'reaberta:123'});
 await f.execute();
 expect(f.settings.get('envio_guias_ciclo:a:2026-10')?.attempts||[]).toHaveLength(0);
 expect(f.email).not.toHaveBeenCalled();
});

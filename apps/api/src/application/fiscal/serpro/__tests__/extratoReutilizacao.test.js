import {createHash} from 'node:crypto';
import {adaptarGuias} from './fixtureCandidatosDas.js';
// Fronteira de leitura documental simulada; conteúdo e identidade são cobertos pelo leitor real.
jest.mock('../../../../composition/documentosPgdas.js', () => ({ consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, {
    declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId },
    dasManual: g?.source==='UPLOAD'?{guiaId:g.id,hash:g.hash,numeroDeclaracao:String(c.pgdasNumeroDeclaracao)}:undefined,
  }) }));
import { syncPgdasByCompetencia } from '../SerproPgdasDeclaracaoService.js';
import { prisma } from '../../../../infrastructure/db/prisma.js';
import { getResolvedSerproCredentials } from '../SerproRuntimeSettings.js';
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: { apuracaoSnapshot: { findUnique: jest.fn(async () => null) }, appSetting: { findMany: jest.fn(async () => []) }, $transaction: jest.fn(), $queryRaw: jest.fn(async()=>[]), portalClient: { findUnique: jest.fn() }, guide: { findFirst: jest.fn() }, companyMonthlyCircular: { findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn(), updateMany: jest.fn(async()=>({count:1})) } } }));
jest.mock('../SerproRuntimeSettings.js', () => ({ getResolvedSerproCredentials: jest.fn(async () => { throw new Error('PARADA_ANTES_HTTP'); }) }));
function guia(id,source='SERPRO'){const pdfBytes=Buffer.from('%PDF-fixture'),hash=createHash('sha256').update(pdfBytes).digest('hex');return {id,source,status:'PROCESSED',tipo:'SIMPLES',portalClientId:'c1',competencia:'2026-08',pdfBytes,hash,extracted:source==='SERPRO'?{custodiaDas:{numeroDeclaracao:'123',portalClientId:'c1',competencia:'2026-08',hash}}:{}};}
const input = { portalClientId: 'c1', competencia: '2026-08' };
test('revalidação documental explícita não reutiliza extrato completo de mesmo número', async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', id: 'circ', serproSyncStatus: 'SUCCESS', pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'f1', pgdasReciboFileId: 'r', dasTotal: 101 });
  const autorizar = jest.fn(async () => {});
  await expect(syncPgdasByCompetencia({ ...input, atualizar: true, somenteDocumentos: true,
    indiceExistente: { dados: [{ numeroDeclaracao: '123' }] }, validacaoDocumental: { numeroDeclaracao: '123', autorizar } })).rejects.toThrow('Não foi possível concluir a consulta. Tente novamente.');
  expect(autorizar).toHaveBeenCalled(); expect(getResolvedSerproCredentials).toHaveBeenCalledTimes(1);
});
test('adaptador revalida acesso antes de atualizar extrato completo', async () => {
  const autorizar = jest.fn(async () => { throw Object.assign(Error('revogado'), { status: 403 }); });
  await expect(syncPgdasByCompetencia({ ...input, atualizar: true, somenteDocumentos: true,
    validacaoDocumental: { numeroDeclaracao: '123', autorizar } })).rejects.toMatchObject({ status: 403 });
  expect(getResolvedSerproCredentials).not.toHaveBeenCalled(); expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
});
beforeEach(() => { jest.clearAllMocks(); prisma.$transaction.mockImplementation(callback => callback(prisma)); prisma.portalClient.findUnique.mockResolvedValue({ id: 'c1', cnpj: '12345678000199' }); prisma.guide.findFirst.mockResolvedValue(guia('g1')); prisma.companyMonthlyCircular.upsert.mockResolvedValue({ id: 'circ' }); });
test('extrato completo reutiliza estado antes do upsert RUNNING', async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', id: 'circ', serproSyncStatus: 'SUCCESS', pgdasDeclaracaoFileId: 'f1', pgdasNumeroDeclaracao: '123', pgdasReciboFileId: 'recibo', dasNumeroDocumento: '123' });
  expect(await syncPgdasByCompetencia(input)).toMatchObject({ reutilizado: true, guide: { id: 'g1' } });
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
});
test('ausência recente evita consultar índice de novo', async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', id: 'circ', serproSyncStatus: 'NOT_FOUND', serproLastSyncAt: new Date(), metadata:{ultimaConsultaPgdas:{ausenciaConfirmada:true}} });
  expect(await syncPgdasByCompetencia(input)).toMatchObject({ reutilizado: true, guide: null });
  expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
});
test.each([{ atualizar: true }, { indiceExistente: { dados: '{}' } }])('atualização ou índice novo não reutiliza ausência: %j', async extra => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', id: 'circ', serproSyncStatus: 'NOT_FOUND', serproLastSyncAt: new Date(), metadata:{ultimaConsultaPgdas:{ausenciaConfirmada:true}} });
  await expect(syncPgdasByCompetencia({ ...input, ...extra })).rejects.toThrow('Não foi possível concluir a consulta. Tente novamente.');
  expect(getResolvedSerproCredentials).toHaveBeenCalledTimes(1);
});

test('sucesso sem recibo não interrompe recuperação', async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', serproSyncStatus: 'SUCCESS', pgdasNumeroDeclaracao: '123', pgdasDeclaracaoFileId: 'f1' });
  await expect(syncPgdasByCompetencia(input)).rejects.toThrow('Não foi possível concluir a consulta. Tente novamente.');
  expect(getResolvedSerproCredentials).toHaveBeenCalledTimes(1);
});


test('DAS por upload evita repetir extrato completo', async () => {
  prisma.guide.findFirst.mockImplementation(async ({ where }) => where.source ? null : guia('upload','UPLOAD'));
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', serproSyncStatus: 'SUCCESS', pgdasDeclaracaoFileId: 'f1', pgdasNumeroDeclaracao: '123', pgdasReciboFileId: 'r', dasNumeroDocumento: '123' });
  expect(await syncPgdasByCompetencia(input)).toMatchObject({ reutilizado: true, guide: { id: 'upload' } });
  expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
});

test('conciliação somente documental não repete extrato por falta de DAS', async () => {
  prisma.guide.findFirst.mockResolvedValue(null);
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ portalClientId:'c1',competencia:'2026-08', serproSyncStatus: 'SUCCESS', pgdasDeclaracaoFileId: 'f1', pgdasNumeroDeclaracao: '123', pgdasReciboFileId: 'r', dasNumeroDocumento: '123' });
  expect(await syncPgdasByCompetencia({ ...input, somenteDocumentos: true })).toMatchObject({ reutilizado: true });
  expect(getResolvedSerproCredentials).not.toHaveBeenCalled();
  expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
});

beforeEach(()=>adaptarGuias(prisma));

beforeEach(()=>{prisma.companyMonthlyCircular.update.mockImplementation(async({where,data})=>({...await prisma.companyMonthlyCircular.findUnique({where}),...data}));prisma.companyMonthlyCircular.upsert.mockImplementation(async({create})=>({...create,updatedAt:new Date()}));});

test('NOT_FOUND e data técnica sem prova de ausência não dispensam consulta', async () => {
  prisma.companyMonthlyCircular.findUnique.mockResolvedValue({ ...input, id:'circ', serproSyncStatus:'NOT_FOUND', serproLastSyncAt:new Date() });
  await expect(syncPgdasByCompetencia(input)).rejects.toThrow('Não foi possível concluir a consulta. Tente novamente.');
  expect(getResolvedSerproCredentials).toHaveBeenCalledTimes(1);
});

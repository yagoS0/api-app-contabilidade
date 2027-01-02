import {adaptarGuias} from '../../fiscal/serpro/__tests__/fixtureCandidatosDas.js';
// Fronteira documental simulada; leitura de conteúdo/identidade tem testes do adaptador real.
jest.mock('../../../composition/documentosPgdas.js', () => ({ consultarDisponibilidadePgdas: async (c, g) =>
  jest.requireActual('../../../modules/fiscal/publicPgdas.js').documentosPgdas(c, g, { declaracao: { ok: !!c?.pgdasDeclaracaoFileId }, recibo: { ok: !!c?.pgdasReciboFileId } }) }));
import { createHash } from 'node:crypto';
import { completarDocumentosOperacao } from '../OperationsDocuments.js';
import { recuperarDocumentosPgdas } from '../../../modules/fiscal/publicPgdas.js';

function fixture() {
  let circular = { portalClientId:'p1',competencia:'2026-10', pgdasNumeroDeclaracao: 'externa-1', dasTotal: 60 };
  let guide = null;
  const db = { appSetting:{findMany:jest.fn(async()=>[])}, serproChamada: { findFirst: jest.fn(async () => null) }, portalClient: { findUnique: jest.fn(async () => ({ id: 'p1', cnpj: '12345678000190' })) }, companyMonthlyCircular: { findUnique: jest.fn(async () => circular) },
    guide: { findFirst: jest.fn(async () => guide) }, apuracaoSnapshot: { findUnique: jest.fn(async () => null) } };
  adaptarGuias(db);
  return { db, extrato: () => { circular = { ...circular, pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r' }; },
    das: () => {
      const pdfBytes = Buffer.from('%PDF-fixture'), hash = createHash('sha256').update(pdfBytes).digest('hex');
      guide = { id: 'g', portalClientId: 'p1', competencia: '2026-10', source: 'SERPRO', tipo: 'SIMPLES', status: 'PROCESSED', pdfBytes, hash,
        extracted: { custodiaDas: { numeroDeclaracao: 'externa-1', portalClientId: 'p1', competencia: '2026-10', hash } } };
    } };
}
const entrada = { portalClientId: 'p1', competencia: '2026-10', userId: 'contador', confirmCompetencia: '2026-10' };
test('DAS pendente não apaga extrato ou declaração externa', async () => {
  const f = fixture();
  const out = await completarDocumentosOperacao(f.db, entrada, { sync: async () => f.extrato(), capture: async () => { throw new Error('temporário'); } });
  expect(out.extrato.ok).toBe(true);
  expect(out.guia.skipped).toBe(true);
  expect((await f.db.companyMonthlyCircular.findUnique()).pgdasNumeroDeclaracao).toBe('externa-1');
});
test('extrato ausente e DAS disponível são estados independentes', async () => {
  const f = fixture(); f.das();
  const out = await completarDocumentosOperacao(f.db, entrada, { sync: async () => {}, capture: async () => f.das() });
  expect(out.extrato.ok).toBe(false);
  expect(out.guia.ok).toBe(true);
});
test('recuperação repetida reutiliza documentos sem novas consultas', async () => {
  const f = fixture(); f.extrato(); f.das();
  const deps = { sync: jest.fn(), capture: jest.fn() };
  expect(await completarDocumentosOperacao(f.db, entrada, deps)).toMatchObject({ extrato: { ok: true }, guia: { ok: true } });
  expect(deps.sync).not.toHaveBeenCalled(); expect(deps.capture).not.toHaveBeenCalled();
});
test('comando documental exige confirmação e não possui porta de transmissão', async () => {
  const completar = jest.fn(async () => ({ extrato: { ok: false }, guia: { ok: true } }));
  await expect(recuperarDocumentosPgdas({ ...entrada, confirmCompetencia: '2026-09' }, { completar })).rejects.toMatchObject({ code: 'PGDAS_CONSULTA_NAO_CONFIRMADA' });
  expect(completar).not.toHaveBeenCalled();
  const portas = { autorizar: jest.fn(async () => {}), ler: jest.fn(async () => ({ company: { cnpj: '12345678000199' } })), consultarIndice: jest.fn(async () => ({ status: 200, dados: '', mensagens: [{ codigo: '[Aviso-PGDASD-MSG_ISN_027]' }] })) };
  expect(await recuperarDocumentosPgdas(entrada, portas)).toMatchObject({ ok: true, completos: false, partial: true });
});

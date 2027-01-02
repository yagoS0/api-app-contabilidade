import {getGuideNumeroDocumento} from '../../../guides/guideContract.js';
import { createHash } from 'node:crypto';
import { custodiaDasConfere } from '../../../../modules/fiscal/domain/disponibilidadeDocumentosPgdas.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const readSource = path => process.env.CUSTODIA_COMPARE_SHA ? execFileSync('git', ['show', process.env.CUSTODIA_COMPARE_SHA + ':' + path], { encoding: 'utf8' }) : readFileSync(resolve(__dirname, '../../../../../../../', path), 'utf8');
// Executes the unchanged private production function with synthetic boundaries.
// This is branch/contract evidence, not PostgreSQL or accounting integration proof.
const source = readSource('apps/api/src/application/fiscal/serpro/SerproPgdasDeclaracaoService.js');
const section = source.slice(source.indexOf('function onlyDigits('), source.indexOf('\n}', source.indexOf('function onlyDigits(')) + 2) + '\n' + source.slice(source.indexOf('async function ensureDasGuideRecord('), source.indexOf('function parseSerproDados('));
function fixture({ local = true, context = {}, custody } = {}) {
  const guide = { id: 'guide-a', portalClientId: 'portal-a', competencia: '2026-11', tipo: 'SIMPLES', source: 'SERPRO', status: 'PROCESSED', cnpj: '11222333000181', pdfBytes: Buffer.from('synthetic') };
  guide.hash=createHash('sha256').update(guide.pdfBytes).digest('hex');guide.extracted={numeroDocumento:'documento-a',custodiaDas:{numeroDeclaracao:'declaration-a',portalClientId:guide.portalClientId,competencia:guide.competencia,hash:guide.hash}};
  const db = {portalClient:{findUnique:jest.fn(async()=>({cnpj:guide.cnpj}))},companyMonthlyCircular:{findUnique:jest.fn(async()=>({pgdasNumeroDeclaracao:'declaration-a',pgdasDeclaracaoFileId:'file-A'}))}, serproChamada:{findFirst:jest.fn(async()=>null)}, guide: { findFirst: jest.fn(async () => local ? guide : null), findUnique: jest.fn(async () => guide) } };
  const capture = jest.fn(async () => { if(!local) await register({},guide); return { guide: { guideId: guide.id } }; });
  const register = custody || jest.fn(async () => ['document-a']);
  const paid = jest.fn(), open = jest.fn();
  const run = new Function('getGuideNumeroDocumento','selecionarDasDisponivel','consultarDisponibilidadePgdas','custodiaDasConfere','prisma', 'contextoSerproAtual', 'registrarCustodiaDasPgdas', 'capturePgdasGuideForCompany', 'SERPRO_PGDASD_SERVICE_NORMAL', 'markGuidePaidBySerpro', 'markGuideOpenBySerpro', section + ';return ensureDasGuideRecord;') (getGuideNumeroDocumento,async()=>({guide:null,disponibilidade:{das:false}}),async()=>({das:false}),custodiaDasConfere,db, () => ({ atualizar: true, reconsultarAposTransmissao: true, userId: 'user-a', ...context }), register, capture, 'normal', paid, open);
  const input = { cnpjOriginal: guide.cnpj, arquivoEsperado: 'file-A', portalClientId: 'portal-a', competencia: '2026-11', numeroDeclaracao: 'declaration-a', dasIndex: { numeroDeclaracao:'declaration-a', numeroDocumento:'documento-a', dasPago: false } };
  return { run, input, guide, db, capture, register, paid, open };
}
test('recovery uses exact locally validated custody without forced capture', async () => {
  const f = fixture();
  expect(await f.run(f.input)).toBe(f.guide);
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.register).toHaveBeenCalledWith(expect.objectContaining({ portalClientId: 'portal-a', competencia: '2026-11', numeroDeclaracao: 'declaration-a', autorId: 'user-a' }), f.guide);
  expect(f.db.guide.findFirst.mock.calls[0][0].where).toMatchObject({ portalClientId: 'portal-a', competencia: '2026-11', parcelamentoId: null });
  expect(f.open).toHaveBeenCalledTimes(1);
});
test('technical custody refusal never permits capture or payment promotion; retry recovers locally', async () => {
  const error = Object.assign(new Error('synthetic persistence failure'), { code: 'P2034' });
  const custody = jest.fn().mockRejectedValueOnce(error).mockResolvedValue(['document-a']);
  const f = fixture({ custody });
  await expect(f.run(f.input)).rejects.toBe(error);
  expect(f.capture).not.toHaveBeenCalled(); expect(f.open).not.toHaveBeenCalled(); expect(f.paid).not.toHaveBeenCalled();
  expect(await f.run(f.input)).toBe(f.guide);
  expect(f.capture).not.toHaveBeenCalled(); expect(f.open).toHaveBeenCalledTimes(1);
});
test.each(['missing declaration', 'wrong hash', 'wrong portal', 'oversized PDF', 'wrong version'])('ambiguous custody rejection (%s) never authorizes recapture', async reason => {
  const error = Object.assign(new Error(reason), { code: 'SN_DAS_CUSTODIA_PENDENTE' });
  const f = fixture({ custody: jest.fn().mockRejectedValue(error) });
  await expect(f.run(f.input)).rejects.toBe(error);
  expect(f.capture).not.toHaveBeenCalled(); expect(f.open).not.toHaveBeenCalled(); expect(f.paid).not.toHaveBeenCalled();
});
test('completed legacy custody revalidates locally without an external repeat', async () => {
  const f = fixture({ custody: jest.fn(async () => []) }); await f.run(f.input);
  expect(f.capture).not.toHaveBeenCalled();expect(f.register).toHaveBeenCalledTimes(1);
});
test('pending operation outside recovery delegates full capture contract', async () => {
  const f = fixture({ local:false,context: { reconsultarAposTransmissao: false } }); await f.run(f.input);
  expect(f.capture).toHaveBeenCalledTimes(1); expect(f.register).toHaveBeenCalledTimes(1);
});
test('first capture followed by custody failure is not promoted as available', async () => {
  const f = fixture({ local: false, custody: jest.fn(async () => { throw new Error('synthetic failure'); }) });
  await expect(f.run(f.input)).rejects.toThrow('synthetic failure');
  expect(f.capture).toHaveBeenCalledTimes(1); expect(f.open).not.toHaveBeenCalled();
});

test('sync failure after capture and accounting prevents a second external capture', async () => {
  const fechamento = readSource('apps/api/src/application/notas/apuracao/v2/FechamentoService.js');
  const body = fechamento.slice(fechamento.indexOf('async function sincronizarExtratoEGuia('), fechamento.indexOf('export async function transmitirFechamento('))
    .replace('const { syncPgdasByCompetencia } = await import("../../../fiscal/serpro/SerproPgdasDeclaracaoService.js");', '')
    .replace('const { capturePgdasGuideForCompany } = await import("../../../fiscal/serpro/CaptureSerproGuidesService.js");', '');
  const capture = jest.fn(); const ledger = [];
  const sync = jest.fn(async () => { capture(); ledger.push('provision'); throw new Error('metadata persistence failure'); });
  const db = { serproChamada:{findFirst:jest.fn(async()=>null)}, guide: { findFirst: jest.fn(), update: jest.fn() } };
  const run = new Function('prisma', 'contextoSerproAtual', 'syncPgdasByCompetencia', 'capturePgdasGuideForCompany', body + ';return sincronizarExtratoEGuia;')(db, () => ({ reconsultarAposTransmissao: true }), sync, capture);
  const result = await run({ portalClientId: 'portal-a', competencia: '2026-11', atualizar: true });
  expect(capture).toHaveBeenCalledTimes(1); expect(ledger).toEqual(['provision']);
  expect(result.guia).toEqual({ skipped: true, reason: 'metadata persistence failure' });
  expect(db.guide.findFirst).not.toHaveBeenCalled(); expect(db.guide.update).not.toHaveBeenCalled();
});

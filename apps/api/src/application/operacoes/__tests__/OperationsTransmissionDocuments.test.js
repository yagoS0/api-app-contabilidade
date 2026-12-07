jest.mock('../../fiscal/serpro/PgdasHistoricoService.js', () => ({ arquivoHistoricoPgdas: jest.fn(async () => 'private/file.pdf'), listarHistoricoPgdas: jest.fn(async () => ({versoes:[],limitado:false})),
  baixarArquivoHistoricoPgdas: jest.fn(async (companyId, competencia, id, tipo, db, ler) => ({
    ...await ler({ portalClientId: companyId, cnpj: '12345678000190', competencia, numeroDeclaracao: '123',
      storageKey: 'serpro/pgdas/a/2026-10/PGDAS_' + (tipo === 'recibo' ? 'RECIBO' : 'DECLARACAO') + '-fixture.pdf' }, { tipo }), revisaoDocumental: 'fixture' })) }));
import { arquivoHistoricoPgdas, listarHistoricoPgdas } from '../../fiscal/serpro/PgdasHistoricoService.js';
import { readTransmissionDocuments, downloadTransmissionDocument, prepareTransmissionArchive } from '../OperationsTransmissionDocuments.js';

import { pdfPgdasSintetico } from '../../fiscal/serpro/__tests__/fixtures/pgdasDocumentalSintetico.js';
let bufferSintetico;
beforeAll(async () => { bufferSintetico = await pdfPgdasSintetico('CNPJ Matriz: 12.345.678/0001-90 Número da Declaração: 123 Período de Apuração: 01/10/2026 a 31/10/2026'); });
const pdfFixture = () => bufferSintetico;
function setup() {
  const selection = { companyId: 'a', competencia: '2026-10', releaseId: 'release', versionId: 'a'.repeat(64), tipo: 'extrato' };
  const version = { id: selection.versionId, companyId: 'a', competencia: '2026-10', numeroDeclaracao: '123', receitaBruta: 0, dasTotal: 17, declaracaoFileId: 'private/file.pdf', reciboFileId: 'private/receipt.pdf' };
  const execution = { companyId: 'a', competencia: '2026-10', status: 'DONE', evolucaoDocumental: { releaseId: 'release', calculoId: 'old-calculation', proofHash: 'b'.repeat(64), documento: { portalClientId: 'a', competencia: '2026-10', numeroDeclaracao: '123', declaracaoFileId: version.declaracaoFileId, reciboFileId: version.reciboFileId } } };
  const records = [{ key: 'operations_execution:a:2026-10:release', value: execution }, { key: `pgdas_historico:a:2026-10:${version.id}`, value: version }];
  const db = { appSetting: { findMany: jest.fn(async ({ where }) => records.filter(r => r.key.startsWith(where.key.startsWith))) }, apuracaoSnapshot: { findUnique: jest.fn(() => { throw Error('Mutable snapshot must not be read'); }) } };
  const storage = { downloadBuffer: jest.fn(async () => pdfFixture()) };
  return { selection, version, execution, records, db, storage };
}
beforeEach(() => { jest.clearAllMocks(); listarHistoricoPgdas.mockResolvedValue({versoes:[],limitado:false}); });
test('binds historical values to calculation/document identity, never current reopened snapshot or storage keys', async () => {
  const { db, version } = setup();
  listarHistoricoPgdas.mockResolvedValue({ versoes: [{ id: version.id, temDeclaracao: true, temRecibo: true }] });
  const data = await readTransmissionDocuments(db, 'a', '2026-10');
  expect(data.items).toHaveLength(1);
  expect(data.items[0]).toMatchObject({ calculoId: 'old-calculation', receitaBruta: 0, dasTotal: 17, documentos: { extrato: true, recibo: true } });
  expect(JSON.stringify(data)).not.toContain('private/');
  expect(db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
});
test.each(['company', 'period', 'file', 'receipt', 'proof', 'release', 'legacy', 'missing', 'ambiguous', 'key'])('refuses incomplete or conflicting join: %s', async kind => {
  const { db, execution, version, records } = setup();
  if (kind === 'company') version.companyId = 'other';
  if (kind === 'period') version.competencia = '2026-09';
  if (kind === 'file') version.declaracaoFileId = 'other';
  if (kind === 'receipt') version.reciboFileId = 'other';
  if (kind === 'proof') execution.evolucaoDocumental.proofHash = null;
  if (kind === 'release') execution.evolucaoDocumental.releaseId = 'other';
  if (kind === 'legacy') version.legado = true;
  if (kind === 'missing') delete execution.evolucaoDocumental;
  if (kind === 'ambiguous') records.push({ key: `pgdas_historico:a:2026-10:${'c'.repeat(64)}`, value: { ...version, id: 'c'.repeat(64) } });
  if (kind === 'key') version.id = 'd'.repeat(64);
  const out = await readTransmissionDocuments(db, 'a', '2026-10');
  expect(out.items).toEqual([]); expect(out.unavailable).toHaveLength(1);
});
test('download resolves exact immutable version; receipt is distinct from extract', async () => {
  const { db, storage, selection } = setup();
  const result = await downloadTransmissionDocument(db, storage, { ...selection, tipo: 'recibo' });
  expect(result.buffer).toEqual(pdfFixture());
  expect(arquivoHistoricoPgdas).toHaveBeenCalledWith('a', '2026-10', selection.versionId, 'recibo', db);
  expect(storage.downloadBuffer).toHaveBeenCalledWith({ key: 'serpro/pgdas/a/2026-10/PGDAS_RECIBO-fixture.pdf' });
});
test.each(['corrupt', 'fake-pdf', 'large', 'missing', 'changed'])('download refuses %s without external recovery', async kind => {
  const { db, storage, selection, version } = setup();
  if (kind === 'corrupt') storage.downloadBuffer.mockResolvedValue(Buffer.from('<html>not PDF</html>'));
  if (kind === 'fake-pdf') storage.downloadBuffer.mockResolvedValue(Buffer.from('%PDF-1.4\nnot a document\n%%EOF\n'));
  if (kind === 'large') storage.downloadBuffer.mockResolvedValue(Buffer.alloc(8 * 1024 * 1024 + 1));
  if (kind === 'missing') storage.downloadBuffer.mockRejectedValue(Error('private/path'));
  if (kind === 'changed') version.declaracaoFileId = 'replaced';
  await expect(downloadTransmissionDocument(db, storage, selection)).rejects.toMatchObject({ status: kind === 'missing' || kind === 'changed' ? 404 : 422 });
});
test('partial archive authorizes every item, hides denied identity and reports missing file', async () => {
  const { db, storage, selection } = setup();
  const authorize = jest.fn(async id => id === 'a');
  const out = await prepareTransmissionArchive(db, storage, [selection, { ...selection, companyId: 'secret-company' }, { ...selection, versionId: 'c'.repeat(64) }], authorize);
  expect(out.files).toHaveLength(1);
  expect(out.manifest).toMatchObject({ completo: false, incluidos: 1, solicitados: 3 });
  expect(out.manifest.results[1]).toEqual({ item: 2, status: 'INDISPONIVEL' });
  expect(JSON.stringify(out.manifest)).not.toContain('secret-company');
  expect(storage.downloadBuffer).toHaveBeenCalledTimes(1);
});
test('ACL revoked after storage prevents inclusion; duplicate selection rejected', async () => {
  const { db, storage, selection } = setup();
  const authorize = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const out = await prepareTransmissionArchive(db, storage, [selection], authorize);
  expect(out.files).toEqual([]); expect(out.manifest.completo).toBe(false);
  await expect(prepareTransmissionArchive(db, storage, [selection, selection], authorize)).rejects.toMatchObject({ status: 422 });
});
test('bounds count and rejects invalid competence before database reads', async () => {
  const { db, storage, selection } = setup();
  await expect(prepareTransmissionArchive(db, storage, Array(31).fill(selection), jest.fn())).rejects.toMatchObject({ status: 422 });
  await expect(readTransmissionDocuments(db, 'a', '2026-13')).rejects.toMatchObject({ status: 422 });
  expect(db.appSetting.findMany).not.toHaveBeenCalled();
});

test('confirmation comes only from a persisted confirm result, never schedule timestamp', async()=>{
 const f=setup();f.records.push({key:'operations_request:u:confirm',value:{companyId:'a',competencia:'2026-10',action:'confirm',userId:'u',result:{companyId:'a',competencia:'2026-10',status:'CONFIRMED',changedAt:'2026-11-01T12:00:00Z',fingerprint:'revision'}}});
 expect((await readTransmissionDocuments(f.db,'a','2026-10')).confirmation).toEqual({at:'2026-11-01T12:00:00Z',by:'u',fingerprint:'revision'});
 f.records.at(-1).value.action='schedule';expect((await readTransmissionDocuments(f.db,'a','2026-10')).confirmation).toBeNull();
});

test('historical consultation without execution preserves zero and never invents calculation or FS12 binding', async () => {
  const f = setup(); f.records.splice(0, 1);
  listarHistoricoPgdas.mockResolvedValue({versoes:[{id:f.selection.versionId,numeroDeclaracao:'123',receitaBruta:0,dasTotal:17,temDeclaracao:true,temRecibo:true,legado:true,origem:'REGISTRO_ATUAL'}]});
  const data = await readTransmissionDocuments(f.db,'a','2026-10');
  expect(data.items).toEqual([]); expect(data.confirmation).toBeNull();
  expect(data.historicalItems).toEqual([expect.objectContaining({origem:'HISTORICO',receitaBruta:0,legado:true})]);
  expect(data.historicalItems[0]).not.toHaveProperty('releaseId');
  expect(data.historicalItems[0]).not.toHaveProperty('calculoId');
  const {releaseId,...selection} = f.selection;
  const historical = {...selection,origem:'HISTORICO'};
  await expect(downloadTransmissionDocument(f.db,f.storage,historical)).resolves.toHaveProperty('buffer');
  const archive = await prepareTransmissionArchive(f.db,f.storage,[historical],async()=>true);
  expect(archive.manifest).toMatchObject({completo:true,incluidos:1});
  await expect(downloadTransmissionDocument(f.db,f.storage,{...historical,releaseId})).rejects.toMatchObject({status:422});
  await expect(downloadTransmissionDocument(f.db,f.storage,f.selection)).rejects.toMatchObject({status:404});
});

test('historical version changed during storage read is not downloaded as the selected version', async () => {
  const f = setup(); f.records.splice(0,1);
  const version={id:f.selection.versionId,numeroDeclaracao:'123',temDeclaracao:true};
  listarHistoricoPgdas.mockResolvedValueOnce({versoes:[version]}).mockResolvedValueOnce({versoes:[]});
  const {releaseId,...selection}=f.selection;
  await expect(downloadTransmissionDocument(f.db,f.storage,{...selection,origem:'HISTORICO'})).rejects.toMatchObject({status:409});
});

test('current rectification remains historical while the earlier declaration retains its execution link', async () => {
  const f = setup();
  const currentId = 'c'.repeat(64);
  listarHistoricoPgdas.mockResolvedValue({ versoes: [
    { id: currentId, numeroDeclaracao: '124', atual: true, receitaBruta: 300, dasTotal: 30, temDeclaracao: true },
    { id: f.version.id, numeroDeclaracao: '123', atual: false, temDeclaracao: true },
  ] });
  const data = await readTransmissionDocuments(f.db, 'a', '2026-10');
  expect(data.items).toEqual([expect.objectContaining({ versionId: f.version.id, atual: false, calculoId: 'old-calculation' })]);
  expect(data.historicalItems).toEqual([expect.objectContaining({ versionId: currentId, atual: true, origem: 'HISTORICO', dasTotal: 30 })]);
  expect(data.historicalItems[0]).not.toHaveProperty('calculoId');
  expect(data.historicalItems[0]).not.toHaveProperty('releaseId');
  const archive = await prepareTransmissionArchive(f.db, f.storage, [{ companyId: 'a', competencia: '2026-10', origem: 'HISTORICO', versionId: currentId, tipo: 'extrato' }], async () => true);
  expect(archive.manifest).toMatchObject({ completo: true, results: [expect.objectContaining({ versionId: currentId })] });
  expect(arquivoHistoricoPgdas).toHaveBeenCalledWith('a', '2026-10', currentId, 'declaracao', f.db);
  expect(f.db.apuracaoSnapshot.findUnique).not.toHaveBeenCalled();
});
test('historical storage reference changed during download is refused even when DTO stays equal',async()=>{
 const f=setup();f.records.splice(0,1);
 listarHistoricoPgdas.mockResolvedValue({versoes:[{id:f.selection.versionId,numeroDeclaracao:'123',temDeclaracao:true}]});
 arquivoHistoricoPgdas.mockResolvedValueOnce('private/original').mockResolvedValueOnce('private/replacement');
 const {releaseId,...selection}=f.selection;
 await expect(downloadTransmissionDocument(f.db,f.storage,{...selection,origem:'HISTORICO'})).rejects.toMatchObject({status:409});
});


test.each([5 * 1024 * 1024 + 1, 8 * 1024 * 1024])('download preserva PDF válido de %i bytes e lê apenas uma vez', async size => {
 const f = setup();
 const pdf = Buffer.concat([pdfFixture(), Buffer.alloc(size - pdfFixture().length, 32)]);
 f.storage.downloadBuffer.mockResolvedValue(pdf);
 expect((await downloadTransmissionDocument(f.db, f.storage, f.selection)).buffer).toEqual(pdf);
 expect(f.storage.downloadBuffer).toHaveBeenCalledTimes(1);
});

test.each([false,true])('histórico não verificado abre sob demanda, sem promover disponibilidade; arquivo presente=%s', async present => {
 const f=setup(); f.records.splice(0,1);
 listarHistoricoPgdas.mockResolvedValue({versoes:[{id:f.version.id,numeroDeclaracao:'123',temDeclaracao:null,temRecibo:null,podeAbrirDeclaracao:true,podeAbrirRecibo:true}]});
 const data=await readTransmissionDocuments(f.db,'a','2026-10');
 expect(data.historicalItems[0]).toMatchObject({documentos:{extrato:null,recibo:null},podeAbrirDocumentos:{extrato:true,recibo:true}});
 const {releaseId,...selection}=f.selection;
 if(!present) f.storage.downloadBuffer.mockRejectedValue(Object.assign(Error('missing'),{code:'ENOENT'}));
 const result=downloadTransmissionDocument(f.db,f.storage,{...selection,origem:'HISTORICO'});
 if(present) await expect(result).resolves.toHaveProperty('buffer');
 else await expect(result).rejects.toMatchObject({status:404});
 expect(f.storage.downloadBuffer).toHaveBeenCalledTimes(1);
});

test('vínculo de execução e identificador não comprovam disponibilidade',async()=>{
 const f=setup();
 const data=await readTransmissionDocuments(f.db,'a','2026-10');
 expect(data.items[0]).toMatchObject({documentos:{extrato:null,recibo:null},podeAbrirDocumentos:{extrato:true,recibo:true}});
});

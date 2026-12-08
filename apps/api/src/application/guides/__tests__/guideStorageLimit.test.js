import { Readable } from 'node:stream';
import fs from 'node:fs';
jest.mock('node:fs', () => ({ ...jest.requireActual('node:fs'), statSync: jest.fn(), createReadStream: jest.fn(), readFileSync: jest.fn() }));
import { GuideStorageService } from '../GuideStorageService.js';
beforeEach(() => jest.clearAllMocks());
test('LOCAL recusa tamanho conhecido sem leitura e detecta crescimento depois do stat', async () => {
  const storage = new GuideStorageService('LOCAL');
  fs.statSync.mockReturnValue({ size: 9 });
  await expect(storage.downloadBuffer({ key: 'synthetic.pdf', maxBytes: 8 })).rejects.toMatchObject({ code: 'GUIDE_STORAGE_MAX_BYTES_EXCEEDED' });
  expect(fs.createReadStream).not.toHaveBeenCalled(); expect(fs.readFileSync).not.toHaveBeenCalled();
  fs.statSync.mockReturnValue({ size: 8 });
  const stream = Readable.from([Buffer.alloc(8), Buffer.alloc(1)]); fs.createReadStream.mockReturnValue(stream);
  await expect(storage.downloadBuffer({ key: 'synthetic.pdf', maxBytes: 8 })).rejects.toMatchObject({ code: 'GUIDE_STORAGE_MAX_BYTES_EXCEEDED' });
  expect(stream.destroyed).toBe(true);
});
test.each(['S3', 'R2'])('%s limita stream sem ContentLength e aborta excedente mesmo se Range for ignorado', async provider => {
  const storage = new GuideStorageService(provider), stream = Readable.from([Buffer.alloc(5), Buffer.alloc(4), Buffer.alloc(100)]);
  const request = { createReadStream: jest.fn(() => stream), abort: jest.fn() };
  const s3 = { getObject: jest.fn(() => request) }; jest.spyOn(storage, 'ensureS3').mockResolvedValue(s3);
  await expect(storage.downloadBuffer({ key: 'synthetic.pdf', maxBytes: 8 })).rejects.toMatchObject({ code: 'GUIDE_STORAGE_MAX_BYTES_EXCEEDED' });
  expect(s3.getObject).toHaveBeenCalledWith(expect.objectContaining({ Key: 'synthetic.pdf', Range: 'bytes=0-8' }));
  expect(request.abort).toHaveBeenCalledTimes(1); expect(stream.destroyed).toBe(true);
});
test('limite exato é completo; sem opção preserva leitura legada LOCAL e S3', async () => {
  const local = new GuideStorageService('LOCAL'), bytes = Buffer.from('12345678');
  fs.statSync.mockReturnValue({ size: 8 }); fs.createReadStream.mockReturnValue(Readable.from([bytes]));
  expect(await local.downloadBuffer({ key: 'synthetic.pdf', maxBytes: 8 })).toEqual(bytes);
  fs.readFileSync.mockReturnValue(bytes);
  expect(await local.downloadBuffer({ key: 'synthetic.pdf' })).toBe(bytes);
  expect(fs.readFileSync).toHaveBeenCalledTimes(1);
  const remote = new GuideStorageService('S3'), promise = jest.fn(async () => ({ Body: bytes }));
  const s3 = { getObject: jest.fn(() => ({ promise })) }; jest.spyOn(remote, 'ensureS3').mockResolvedValue(s3);
  expect(await remote.downloadBuffer({ key: 'synthetic.pdf' })).toBe(bytes);
  expect(s3.getObject.mock.calls[0][0].Range).toBeUndefined(); expect(promise).toHaveBeenCalledTimes(1);
});

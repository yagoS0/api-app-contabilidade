const mockDownload = jest.fn();
jest.mock('../../guides/GuideStorageService.js', () => ({ GuideStorageService: jest.fn(() => ({ downloadBuffer: mockDownload })) }));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: { companyDocument: { findFirst: jest.fn() }, guide: { findFirst: jest.fn() } } }));
import { prisma } from '../../../infrastructure/db/prisma.js';
import { baixarBuffer } from '../CompanyDocumentsService.js';
beforeEach(() => jest.clearAllMocks());
test('propaga limite opcional sem mudar chamada legada', async () => {
  prisma.companyDocument.findFirst.mockResolvedValue({ id: 'd', portalClientId: 'p', bytes: 4, fileKey: 'documentos/p/d.pdf' });
  mockDownload.mockResolvedValue(Buffer.from('test'));
  await baixarBuffer({ portalClientId: 'p', documentId: 'd', maxBytes: 8 });
  expect(mockDownload).toHaveBeenLastCalledWith({ key: 'documentos/p/d.pdf', maxBytes: 8 });
  await baixarBuffer({ portalClientId: 'p', documentId: 'd' });
  expect(mockDownload).toHaveBeenLastCalledWith({ key: 'documentos/p/d.pdf' });
});
test('PDF reclassificado acima do limite é recusado antes de copiar/conferir hash', async () => {
  prisma.companyDocument.findFirst.mockResolvedValue({ id: 'd', portalClientId: 'p', bytes: 4, fileKey: 'guia-documento:g' });
  prisma.guide.findFirst.mockResolvedValue({ status: 'DOCUMENTO_NAO_ARRECADATORIO', extracted: { documentoNaoArrecadatorio: { documentId: 'd' } }, pdfBytes: Buffer.alloc(9), hash: 'invalid' });
  await expect(baixarBuffer({ portalClientId: 'p', documentId: 'd', maxBytes: 8 })).rejects.toMatchObject({ code: 'arquivo_grande', status: 413 });
  expect(mockDownload).not.toHaveBeenCalled();
});

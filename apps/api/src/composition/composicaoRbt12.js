import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { prisma } from '../infrastructure/db/prisma.js';
import { GuideStorageService } from '../application/guides/GuideStorageService.js';
import { criarConsultaComposicaoRbt12 } from '../modules/fiscal/application/consultarComposicaoRbt12.js';
import { lerFontesRbt12 } from '../modules/fiscal/infrastructure/prisma/leituraFontesRbt12.js';
import { criarLeituraDocumentoRbt12 } from '../modules/fiscal/infrastructure/documentos/leituraDocumentoRbt12.js';

export const consultarComposicaoRbt12 = criarConsultaComposicaoRbt12({
  lerFontes: entrada => prisma.$transaction(tx => lerFontesRbt12(tx, entrada), { isolationLevel: 'RepeatableRead' }),
  lerDocumento: criarLeituraDocumentoRbt12({
    downloadBuffer: entrada => GuideStorageService.create().downloadBuffer(entrada), parsePdf: pdfParse,
  }),
});

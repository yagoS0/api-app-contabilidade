jest.mock('../persistenciaSn.js', () => ({
  persistenciaSnAtiva: jest.fn(() => true),
  transacaoSn: jest.fn((db, fn) => fn(db)),
  contextoSn: jest.fn(async () => ({ orgId: 'org', carteiraId: 'carteira', vinculoId: 'matriz', identidadeFiscal: 'identidade' })),
}));
jest.mock('../../../../../utils/crypto.js', () => ({ encryptSecret: jest.fn(async () => 'v1:prova') }));
jest.mock('../../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../../../../../application/guides/GuideStorageService.js', () => ({ GuideStorageService: {} }));
jest.mock('../../../../../composition/custodiaSn.js', () => ({
  autorizarHistoricoSn: jest.fn(), lerDocumentoCustodiadoSn: jest.fn(),
}));
import { chaveCorrecaoDespachoSn, reservarDespachoSn, hashDespachoSn } from '../despachoSn.js';
import { resolverModoRespostaFs12 } from '../aplicacaoRespostaFs12.js';
import { contextoSn, persistenciaSnAtiva } from '../persistenciaSn.js';
import { conferirDisponibilidadePgdas, lerFolhaDocumentalCustodiadaPgdas, restringirEntregaPgdas } from '../../../../../composition/documentosPgdas.js';
import { autorizarHistoricoSn, lerDocumentoCustodiadoSn } from '../../../../../composition/custodiaSn.js';

const entrada = { portalClientId: 'p', competencia: '2026-10', autorId: 'u', calculoId: 'calc',
  chave: 'calculo:calc:TRANSMITIR', rejeicaoAnterior: { envioId: 'rejeitado', hash: 'a'.repeat(64) } };
const rejeitado = { id: 'rejeitado', hash: 'a'.repeat(64), estado: 'REJEITADO', prova: 'b'.repeat(64),
  recibo: { rejeicaoProtegida: 'v1:cifrado' }, composicao: 'composicao' };
beforeEach(() => { jest.clearAllMocks(); persistenciaSnAtiva.mockReturnValue(true); });

test('correção deriva chave estável da rejeição, composição e novo payload', () => {
  const chave = chaveCorrecaoDespachoSn(entrada, 'c'.repeat(64), [rejeitado]);
  expect(chave).toMatch(/^correcao:[a-f0-9]{64}$/);
  expect(chaveCorrecaoDespachoSn(entrada, 'c'.repeat(64), [rejeitado])).toBe(chave);
  expect(chaveCorrecaoDespachoSn(entrada, 'd'.repeat(64), [rejeitado])).not.toBe(chave);
});
test.each(['RESERVADO', 'ENVIADO', 'INCERTO', 'CONFIRMADO'])('estado %s nunca autoriza novo despacho', estado => {
  expect(() => chaveCorrecaoDespachoSn(entrada, 'c'.repeat(64), [{ ...rejeitado, estado }])).toThrow();
});
test('payload repetido, rejeição sem prova ou referência diferente são recusados', () => {
  expect(() => chaveCorrecaoDespachoSn(entrada, rejeitado.hash, [rejeitado])).toThrow();
  expect(() => chaveCorrecaoDespachoSn(entrada, 'c'.repeat(64), [{ ...rejeitado, prova: null }])).toThrow();
  expect(() => chaveCorrecaoDespachoSn({ ...entrada, rejeicaoAnterior: { envioId: 'outro' } }, 'c'.repeat(64), [rejeitado])).toThrow();
  expect(() => chaveCorrecaoDespachoSn(entrada, 'c'.repeat(64), [rejeitado, { ...rejeitado, id: 'segunda', hash: 'c'.repeat(64) }])).toThrow();
});
test('reserva devolve a chave corrigida para confirmação e usa a mesma transação', async () => {
  const db = { $queryRaw: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([rejeitado]).mockResolvedValueOnce([{ id: 'nova' }]) };
  const parametros = { valor: 1 };
  const reserva = await reservarDespachoSn(db, entrada, parametros);
  expect(reserva.chave).toBe(chaveCorrecaoDespachoSn(entrada, hashDespachoSn(parametros), [rejeitado]));
  expect(db.$queryRaw.mock.calls[2]).toContain(reserva.chave);
  expect(contextoSn).toHaveBeenCalledWith(db, entrada);
});

const comando = { id: 'cmd', portalClientId: 'p', companyId: 'co', competencia: '2026-11', autorId: 'u', intencao: 'TRANSMITIR' };
test('modo anterior sem campo exige reserva estruturada positiva do comando e resposta', async () => {
  const db = { $queryRaw: jest.fn(async () => [{ id: 'envio' }]) };
  await expect(resolverModoRespostaFs12(db, comando, { calculoId: 'calc' }, { id: 'resposta' }, 'u')).resolves.toBe('estruturada');
  expect(db.$queryRaw.mock.calls[0]).toContain('resposta');
  expect(db.$queryRaw.mock.calls[0]).toContain('cmd');
});
test('ausência de modo não promove legado; ausência ou ambiguidade da prova recusa', async () => {
  for (const rows of [[], [{ id: 'um' }, { id: 'dois' }]]) {
    await expect(resolverModoRespostaFs12({ $queryRaw: async () => rows }, comando, {}, { id: 'r' }, 'u'))
      .rejects.toMatchObject({ code: 'FS12_MODO_ORIGINAL_NAO_COMPROVADO' });
  }
  persistenciaSnAtiva.mockReturnValue(false);
  await expect(resolverModoRespostaFs12({}, comando, {}, { id: 'r' }, 'u')).rejects.toMatchObject({ code: 'FS12_MODO_ORIGINAL_NAO_COMPROVADO' });
});
test('modo explícito preserva identidade, sem inferência pelo modo atual', async () => {
  await expect(resolverModoRespostaFs12({}, comando, { snModo: 'legado' }, {}, 'u')).resolves.toBe('legado');
});
test('sem declaração não lê documento ou ACL histórica nem quebra listagem', async () => {
  const ler = jest.fn();
  const out = await conferirDisponibilidadePgdas({}, { id: 'p' }, '2026-10', ler);
  expect(out.declaracao.ok).toBeNull(); expect(ler).not.toHaveBeenCalled();
  expect(autorizarHistoricoSn).not.toHaveBeenCalled();
});
const fonte = { portalClientId: 'p', competencia: '2026-10', numeroDeclaracao: 'oficial', rawText: 'cache', metadata: { segredo: true } };
test('folha documental confere versão exata antes e depois da leitura', async () => {
  autorizarHistoricoSn.mockResolvedValue({ declaracaoId: 'exata' });
  lerDocumentoCustodiadoSn.mockResolvedValue({ rawText: 'validado' });
  await expect(lerFolhaDocumentalCustodiadaPgdas(entrada, fonte, {})).resolves.toEqual({ rawText: 'validado' });
  expect(autorizarHistoricoSn).toHaveBeenCalledTimes(2);
  expect(autorizarHistoricoSn).toHaveBeenCalledWith(expect.objectContaining({ numeroDeclaracao: 'oficial', autorId: 'u' }));
  expect(lerDocumentoCustodiadoSn.mock.calls[0][1]).toMatchObject({ rawText: null, metadata: null });
});
test('ACL negada ou revogada não expõe fatos documentais', async () => {
  autorizarHistoricoSn.mockRejectedValueOnce(new Error('negado'));
  await expect(lerFolhaDocumentalCustodiadaPgdas(entrada, fonte, {})).rejects.toThrow('negado');
  expect(lerDocumentoCustodiadoSn).not.toHaveBeenCalled();
  autorizarHistoricoSn.mockResolvedValueOnce({ declaracaoId: 'a' }).mockResolvedValueOnce({ declaracaoId: 'b' });
  lerDocumentoCustodiadoSn.mockResolvedValue({ rawText: 'restrito' });
  await expect(lerFolhaDocumentalCustodiadaPgdas(entrada, fonte, {})).rejects.toThrow('SN_CUSTODIA_INCOMPATIVEL');
});
test('isolamento conserva dados locais e remove consolidados e enriquecimentos', () => {
  const out = restringirEntregaPgdas({ portalClientId: 'p', totalNotas: 3, receitaEmitida: 10, dasTransmitido: 100,
    rbt12: 500, documento: 'restrito', entregaPgdas: { numeroDeclaracaoRfb: 'restrita' } });
  expect(out).toMatchObject({ portalClientId: 'p', totalNotas: 3, receitaEmitida: 10, rbt12: null, dasTransmitido: null });
  expect(out).not.toHaveProperty('documento'); expect(out.entregaPgdas).not.toHaveProperty('numeroDeclaracaoRfb');
});

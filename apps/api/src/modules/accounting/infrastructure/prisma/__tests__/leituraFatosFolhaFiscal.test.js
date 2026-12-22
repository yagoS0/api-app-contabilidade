import { lerFatosFolhaFiscal } from '../leituraFatosFolhaFiscal.js';
const entrada = { portalClientId: 'empresa-a', meses: ['2026-10'] };
test('leitura escopa origem e baixas, inclusive provisão anterior com baixa na janela', async () => {
  const db = { accountingEntry: { findMany: jest.fn(async () => []) } };
  expect(await lerFatosFolhaFiscal(db, entrada)).toMatchObject({ candidatos: [], cobertura: [], componentes: [] });
  expect(db.accountingEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { portalClientId: 'empresa-a', tipo: 'FOLHA', OR: [{ competencia: { in: ['2026-10'] } },
      { baixas: { some: { portalClientId: 'empresa-a', competencia: { in: ['2026-10'] } } } }] },
    select: expect.objectContaining({ historico: true, descricaoImportacao: true, baixas: expect.objectContaining({ where: { portalClientId: 'empresa-a' }, take: 101 }) }), take: 501 }));
});
test.each([{ portalClientId: '' }, { meses: [] }, { meses: ['2026-13'] }])('recusa contexto inválido antes da consulta %#', async patch => {
  const db = { accountingEntry: { findMany: jest.fn() } };
  await expect(lerFatosFolhaFiscal(db, { ...entrada, ...patch })).rejects.toThrow('Contexto');
  expect(db.accountingEntry.findMany).not.toHaveBeenCalled();
});
test('limite não certifica cobertura nem omite sua incompletude', async () => {
  const db = { accountingEntry: { findMany: async () => Array.from({ length: 501 }, (_, i) => ({
    id: String(i), portalClientId: 'empresa-a', competencia: '2026-10', lines: [], baixas: [] })) } };
  const r = await lerFatosFolhaFiscal(db, entrada);
  expect(r.candidatos).toHaveLength(500); expect(r.limitado).toBe(true); expect(r.cobertura).toEqual([]);
});

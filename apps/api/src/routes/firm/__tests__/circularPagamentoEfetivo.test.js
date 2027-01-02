jest.mock('../../../middlewares/requireFirmCompanyAccess.js', () => ({
  requireFirmCompanyAccess: () => (req, res, next) => next(),
}));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {
    // Nenhuma confirmação R25 neste cenário legado; consulta real permanece exercitada.
    appSetting: { findMany: jest.fn(async () => []) },
  accountingEntry: { findMany: jest.fn() }, guide: { findMany: jest.fn() },
  companyMonthlyCircular: { findMany: jest.fn() },
} }));
import { createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { prisma } from '../../../infrastructure/db/prisma.js';
import { createAccountingEntriesRouter } from '../accountingEntries.js';

let guia, movimentos, provisoes;
const entry = (id, tipoLinha, valor, extra = {}) => ({ id, tipo: 'BAIXA', tipoLinha,
  portalClientId: 'empresa', sourceGuideId: 'guia', data: '2026-06-20', status: 'CONFIRMADO',
  competencia: '2026-06', lines: [{ tipo: 'D', valor }, { tipo: 'C', valor }], ...extra });
beforeEach(() => {
  prisma.parcelamentoDebitoOrigem = { findMany: jest.fn(async () => []) };
  provisoes = [];
  guia = { id: 'guia', competencia: '2026-06', tipo: 'INSS', valor: 1100, valorOriginal: 1100,
    paymentStatus: 'PAID', source: 'SERPRO', extracted: { comprovante: { total: 1000, principal: 1000,
      juros: 0, multa: 0, dataArrecadacao: '20/06/2026' } } };
  movimentos = [entry('baixa', 'PRINCIPAL', 1000)];
  // Emula o select: retirar extracted da query deve fazer o teste falhar.
  prisma.guide.findMany.mockImplementation(async ({ where, select }) => where.tipo === 'INSS'
    ? [Object.fromEntries(Object.keys(select).filter(k => select[k]).map(k => [k, guia[k]]))] : []);
  prisma.accountingEntry.findMany.mockImplementation(async ({ where }) => where.tipo?.in?.includes('BAIXA') ? movimentos : where.tipo === 'PROVISAO' ? provisoes : []);
  prisma.companyMonthlyCircular.findMany.mockResolvedValue([{ competencia: '2026-06', acrescimos: { INSS: { principal: 1050, juros: 30, multa: 20 } } }]);
});
async function ler(todas = false) {
  const app = express();
  app.use('/companies/:companyId', createAccountingEntriesRouter({ log: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
  const r = await request(app).get('/companies/empresa/entries/circular?year=2026');
  expect(r.status).toBe(200);
  return todas ? r.body.provisoes : r.body.provisoes.find(p => p.subtipo === 'INSS');
}
it('consulta tardia → baixa original → edição → recarga mantém a baixa, mesmo com composição antiga', async () => {
  expect(await ler()).toMatchObject({ valor: 1000, totalD: 1000, statusPagamento: 'PAGO', valorObrigacao: 1050,
    pagamentoEfetivo: { total: 1000, principal: 1000, juros: 0, multa: 0 } });
  movimentos = [entry('baixa', 'PRINCIPAL', 980)];
  expect(await ler()).toMatchObject({ valor: 980, pagamentoEfetivo: { divergencia: true } });
  guia.valor = 1200;
  expect(await ler()).toMatchObject({ valor: 980, pagamentoEfetivo: { valorDocumento: 1200 } });
});
it('DARF consolidado não atribui o comprovante inteiro a cada tributo', async () => {
  const sourceGuide = { id: 'darf', tipo: 'OUTRO', valor: 550, extracted: { comprovante: { total: 500, dataArrecadacao: '20/06/2026' } } };
  provisoes = [['PIS', 100], ['COFINS', 400]].map(([subtipo, valor]) => ({
    id: subtipo, portalClientId: 'empresa', tipo: 'PROVISAO', subtipo, competencia: '2026-06',
    status: 'CONFIRMADO', statusPagamento: 'PAGO', sourceGuideId: 'darf', sourceGuide,
    lines: [{ tipo: 'D', valor }, { tipo: 'C', valor }],
    baixas: [entry(`baixa-${subtipo}`, 'PRINCIPAL', valor, { sourceGuideId: 'darf', openEntryId: subtipo })],
  }));
  const result = await ler(true);
  expect(result.find(p => p.id === 'PIS').pagamentoEfetivo.total).toBe(100);
  expect(result.find(p => p.id === 'COFINS').pagamentoEfetivo.total).toBe(400);
  provisoes.forEach(p => { p.baixas = []; });
  expect((await ler(true)).filter(p => ['PIS', 'COFINS'].includes(p.id)).every(p => p.pagamentoEfetivo === null)).toBe(true);
});
it('comprovante chega à tela e não torna pagamento localizado uma baixa lançada', async () => {
  movimentos = [];
  expect(await ler()).toMatchObject({ statusPagamento: 'ABERTO', pagamentoLocalizado: true,
    comprovante: { total: 1000 }, pagamentoEfetivo: { fonte: 'COMPROVANTE', total: 1000 } });
});

it('PIS e COFINS confirmados no DARF aparecem como localizados sem baixar nem repetir o total da guia', async () => {
  movimentos = [];
  provisoes = ['PIS', 'COFINS'].map(subtipo => ({ id: subtipo, tipo: 'PROVISAO', subtipo,
    competencia: '2026-06', statusPagamento: 'ABERTO', lines: [{ tipo: 'D', valor: 100 }], baixas: [],
    sourceGuide: { id: 'darf', tipo: 'OUTRA', paymentStatus: 'PAID', paymentStatusSource: 'SERPRO',
      extracted: { comprovante: { total: 200 } } },
  }));
  const result = (await ler(true)).filter(p => ['PIS', 'COFINS'].includes(p.id));
  expect(result).toHaveLength(2);
  for (const p of result) expect(p).toMatchObject({ pagamentoLocalizado: true, statusPagamento: 'ABERTO', valorProvisionado: 100, pagamentoEfetivo: null });
});
it('declaração do WhatsApp chega à circular com data e sem baixa automática', async () => {
  movimentos = [];
  Object.assign(guia, { extracted: {}, paymentStatusSource: 'CLIENTE', paymentConfirmedAt: new Date('2026-06-19T00:00:00Z') });
  expect(await ler()).toMatchObject({ statusPagamento: 'ABERTO', pagamentoLocalizado: true, baixas: [],
    sourceGuide: { paymentStatus: 'PAID', paymentStatusSource: 'CLIENTE', paymentConfirmedAt: '2026-06-19T00:00:00.000Z' } });
});
it('encargos legítimos integram total uma vez e estorno não mantém baixa ativa', async () => {
  movimentos.push(entry('juros', 'JUROS', 30), entry('multa', 'MULTA', 20));
  expect(await ler()).toMatchObject({ valor: 1050, pagamentoEfetivo: { principal: 1000, juros: 30, multa: 20 } });
  movimentos.push(...movimentos.map(b => ({ ...b, id: `est-${b.id}`, tipo: 'ESTORNO', estornoDeEntryId: b.id })));
  expect(await ler()).toMatchObject({ statusPagamento: 'ABERTO', baixas: [], baixaEntry: null, pagamentoLocalizado: true });
});

it.each([true, false])('LP71 a Circular anual separa principal declarado da provisão, prova íntegra %s', async integra => {
  const competencia = '2026-06', cnpj = '12345678000199';
  const pdfBase64 = Buffer.from('documento interno de teste').toString('base64');
  const digest = createHash('sha256').update(Buffer.from(pdfBase64, 'base64')).digest('hex');
  const registro = { guia: 'lp1', empresa: 'empresa', cnpj, competencia, recibo: 'RET003', digest,
    principais: { PIS: 140, COFINS: 0, IRPJ: 0, CSLL: 0 }, assinaturas: {} };
  prisma.portalClient = { findUnique: jest.fn(async () => ({ cnpj, companyId: 'empresa-lp' })) };
  prisma.company = { findUnique: jest.fn(async () => ({ regimeTributario: 'LUCRO_PRESUMIDO' })) };
  prisma.guide.findMany.mockImplementation(async ({ where }) => where.tipo === 'OUTRA' ? [{
    id: 'lp1', portalClientId: 'empresa', cnpj, competencia, sourceFileId: 'serpro:dctfweb:lp:' + cnpj + ':' + competencia,
    extracted: { numeroRecibo: 'RET003', declaracaoLp: { pdfBase64: integra ? pdfBase64 : 'AAAA', sha256: digest } },
  }] : []);
  const key = 'lp:provisao:empresa:' + competencia;
  prisma.appSetting.findMany.mockImplementation(async ({ where }) => where.key?.in?.includes(key) ? [{ key, value: registro }] : []);
  const app = express();
  app.use('/companies/:companyId', createAccountingEntriesRouter({ log: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
  const r = await request(app).get('/companies/empresa/entries/circular?year=2026');
  expect(r.status).toBe(200);
  const dado = r.body.declaracoesLp[competencia];
  expect(dado.principais).toEqual(integra ? registro.principais : null);
  expect(dado.warnings).toContainEqual(expect.objectContaining({ companyId: 'empresa', competencia,
    code: integra ? 'LP_DIVERGENCIA_CONTABIL' : 'LP_DECLARACAO_NAO_COMPROVADA' }));
  expect(r.body.provisoes).toHaveLength(0);
  expect(r.text).not.toMatch(/pdfBase64|RET003|assinaturas/);
  const filtros = prisma.guide.findMany.mock.calls.map(([q]) => q.where).filter(w => w.tipo === 'OUTRA');
  expect(filtros.at(-1)).toMatchObject({ portalClientId: 'empresa', source: 'SERPRO' });
  expect(filtros.at(-1).competencia.in).toHaveLength(12);
});

it('LP71 Circular com provisão não serializa prova fiscal ou recibo da declaração', async () => {
  const sourceGuide = { id: 'lp2', tipo: 'OUTRA', valor: 300,
    extracted: { declaracaoLp: { pdfBase64: 'DOCUMENTO_PRIVADO' }, numeroRecibo: 'RECIBO_PRIVADO',
      referenciaPagamentoLp: [{ tributo: 'PIS', total: 300 }], comprovante: { total: 300 } } };
  provisoes = [{ id: 'provisao', portalClientId: 'empresa', tipo: 'PROVISAO', subtipo: 'PIS',
    competencia: '2026-06', status: 'CONFIRMADO', statusPagamento: 'ABERTO', sourceGuideId: 'lp2',
    sourceGuide, lines: [{ tipo: 'D', valor: 300 }, { tipo: 'C', valor: 300 }], baixas: [] }];
  const resposta = (await ler(true)).find(p => p.id === 'provisao');
  expect(resposta.sourceGuide).toMatchObject({ id: 'lp2', extracted: { comprovante: { total: 300 } } });
  expect(JSON.stringify(resposta)).not.toMatch(/DOCUMENTO_PRIVADO|RECIBO_PRIVADO|referenciaPagamentoLp/);
});

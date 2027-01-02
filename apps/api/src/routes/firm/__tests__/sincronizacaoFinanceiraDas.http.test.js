jest.mock('../../../middlewares/requireFirmCompanyAccess.js', () => ({
  requireFirmCompanyAccess: () => (req, res, next) => { req.auth = {user:{id:'contador'}}; next(); },
}));
jest.mock('../../../infrastructure/db/prisma.js', () => ({ prisma: {
  companyMonthlyCircular: { upsert: jest.fn(async () => ({})) },
} }));
jest.mock('../../../application/accounting/fechamentoContabil.js', () => ({ isMonthClosed: async () => false }));
jest.mock('../../../application/accounting/AccountingEntryGeneratorService.js', () => ({ ...jest.requireActual("../../../application/accounting/AccountingEntryGeneratorService.js"), generateEntriesFromCircular: jest.fn() }));
jest.mock('../../../application/fiscal/serpro/SerproPgdasDeclaracaoService.js', () => ({ syncPgdasByCompetencia: jest.fn() }));
import express from 'express';
import request from 'supertest';
import { prisma } from '../../../infrastructure/db/prisma.js';
import { syncPgdasByCompetencia } from '../../../application/fiscal/serpro/SerproPgdasDeclaracaoService.js';
import { manualTasks } from '../../../application/tasks/ManualTaskService.js';
import { createAccountingEntriesRouter } from '../accountingEntries.js';

const app = express();
app.use(express.json());
app.use('/:companyId',createAccountingEntriesRouter({log:{error:jest.fn()}}));
const url = '/empresa/circular/2026-10';
const sync = url + '/sync-pgdas';
afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });
test.each([['forbidden',403],['GUIA_ALTERADA',409],['SN_DAS_CUSTODIA_PENDENTE',409]])(
  'recusa %s não expõe o extrato, inclusive em tarefa e reutilização', async (code,status) => {
    const error = { code, message:'detalhe-privado' };
    syncPgdasByCompetencia.mockResolvedValue({ reutilizado:true, company:{id:'privado'}, guideFetchError:error, accounting:{ok:true} });
    const direct = await request(app).post(sync).send({});
    expect(direct.status).toBe(status);
    expect(direct.body).toMatchObject({ok:false,error:code});
    expect(direct.text).not.toContain('privado');
    let saved;
    jest.spyOn(manualTasks,'start').mockImplementation(async (_,run) => {
      saved = await run(async () => {});
      return {id:'task',newlyStarted:true};
    });
    await request(app).post(sync).set('Prefer','respond-async').send({}).expect(202);
    expect(saved).toEqual({statusCode:status,body:direct.body});
    syncPgdasByCompetencia.mockRejectedValueOnce(Object.assign(new Error(error.message),{code}));
    const thrown = await request(app).post(sync).send({});
    expect(thrown.status).toBe(status);
    expect(thrown.body).toEqual(direct.body);
  });
test('pendência de pagamento preserva a provisão sem indicar sucesso integral',async()=>{
  const result={ guideFetchError:{code:'DAS_PAGAMENTO_INDISPONIVEL'}, accounting:{ok:true} };
  syncPgdasByCompetencia.mockResolvedValueOnce(result);
  const res=await request(app).post(sync).send({});
  expect(res.body).toMatchObject({ok:false,result});
  syncPgdasByCompetencia.mockResolvedValueOnce({accounting:{ok:true}});
  expect((await request(app).post(sync).send({})).body.ok).toBe(true);
});
test.each([{dasPago:true},{dasStatus:'SUCCESS_PAID'},{metadata:null},{dasNumeroDocumento:'outra'},{pgdasDeclaracaoFileId:'troca'}])(
  'edição de valores não pode forjar baixa, trocar referência ou apagar pendência %j',async patch=>{
    await request(app).patch(url).send(patch).expect(400);
    expect(prisma.companyMonthlyCircular.upsert).not.toHaveBeenCalled();
  });
test('edição de acréscimos não altera a situação financeira',async()=>{
  await request(app).patch(url).send({acrescimos:{DAS:{juros:2}}}).expect(200);
  expect(prisma.companyMonthlyCircular.upsert.mock.calls[0][0].update).toEqual({acrescimos:{DAS:{juros:2}}});
});

test('pendência anterior por revogação não é uma recusa do operador atual',async()=>{
  syncPgdasByCompetencia.mockResolvedValueOnce({reutilizado:true,guideFetchError:{code:'forbidden',anterior:true}});
  const res=await request(app).post(sync).send({}).expect(200);
  expect(res.body).toMatchObject({ok:false,result:{guideFetchError:{code:'DAS_PAGAMENTO_INDISPONIVEL',motivo:'forbidden'}}});
});

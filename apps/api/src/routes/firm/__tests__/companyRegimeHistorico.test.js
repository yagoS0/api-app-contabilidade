import { lerContextoFs12 } from '../../../modules/fiscal/infrastructure/prisma/leituraContextoFs12.js';
import request from "supertest";
import express from "express";

jest.mock("../../../infrastructure/db/prisma.js", () => {
  const models = {};
  const raiz = {};
  const proxy = new Proxy(raiz, {
    get(alvo, prop) {
      if (typeof prop === "symbol") return alvo[prop];
      if (prop === "$transaction") return alvo.$transaction;
      if (prop === "$connect" || prop === "$disconnect") {
        if (!alvo[prop]) alvo[prop] = jest.fn(async () => {});
        return alvo[prop];
      }
      if (!models[prop]) {
        const metodos = {};
        models[prop] = new Proxy(metodos, {
          get(m, metodo) {
            if (typeof metodo === "symbol") return m[metodo];
            if (!m[metodo]) m[metodo] = jest.fn();
            return m[metodo];
          },
        });
      }
      return models[prop];
    },
  });
  raiz.$transaction = jest.fn(async (arg) => {
    if (typeof arg === "function") return arg(proxy);
    return Promise.all(arg);
  });
  return { prisma: proxy };
});

jest.mock("../../../application/guides/guideCompliance.js", () => {
  const real = jest.requireActual("../../../application/guides/guideCompliance.js");
  return {
    ...real,
    computeGuideComplianceMap: jest.fn(async () => new Map()),
  };
});

import { createFirmPortalRouter } from "../index.js";
import { prisma as prismaMock } from "../../../infrastructure/db/prisma.js";


const PORTAL_ID = "portal-1";
const COMPANY_LEGACY_ID = "company-legacy-1";
const CNPJ = "11222333000181";

const USUARIO_LOGADO = { id: "user-firm-1", role: "admin", status: "active", accountType: "FIRM", email: "admin@escritorio.com" };

function montarApp() {
  const app = express();
  app.use(express.json());
  app.locals.ensureAuthorized = async (req) => {
    req.auth = { user: { ...USUARIO_LOGADO } };
    return true;
  };
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  app.use("/firm", createFirmPortalRouter({ ensureAuthorized: app.locals.ensureAuthorized, log }));
  return app;
}

function payload(companyExtra = {}) {
  return {
    company: {
      razaoSocial: "EMPRESA TESTE LTDA",
      cnpj: CNPJ,
      regimeTributario: "SIMPLES",
      cnaePrincipal: "6201501",
      endereco: {
        rua: "Rua das Flores",
        numero: "100",
        bairro: "Centro",
        cidade: "Rio de Janeiro",
        uf: "RJ",
        cep: "20000-000",
      },
      ...companyExtra,
    },
  };
}

function bancoNoCaminhoFeliz() {
  prismaMock.portalClient.findUnique.mockResolvedValue({ id: PORTAL_ID, companyId: COMPANY_LEGACY_ID, cnpj: CNPJ });
  prismaMock.portalClient.update.mockImplementation(async ({ data }) => ({
    id: PORTAL_ID, companyId: COMPANY_LEGACY_ID, cnpj: CNPJ, ...data,
  }));
  prismaMock.company.update.mockImplementation(async ({ data }) => ({ id: COMPANY_LEGACY_ID, ...data }));
  prismaMock.company.findUnique.mockResolvedValue({ id: COMPANY_LEGACY_ID });
  prismaMock.companyClientUser.findFirst.mockResolvedValue(null);
  prismaMock.guide.findMany.mockResolvedValue([]);
}

function dadosDoUpdateDaCompany() {
  expect(prismaMock.company.update).toHaveBeenCalledTimes(1);
  return prismaMock.company.update.mock.calls[0][0];
}


const periodo = { id: 'hist-a', companyId: COMPANY_LEGACY_ID, regime: 'SIMPLES', vigenciaInicio: new Date('2020-01-01'), vigenciaFim: null, updatedAt: new Date('2026-01-01'), impostos: [], desoneracao: false, observacao: null, apuracaoIbsCbs: null, comprovanteOpcaoIbsCbs: null };
beforeEach(() => {
  jest.clearAllMocks(); bancoNoCaminhoFeliz();
  prismaMock.company.findUnique.mockResolvedValue({ id: COMPANY_LEGACY_ID, updatedAt: periodo.updatedAt });
  prismaMock.regimeHistorico.findMany.mockResolvedValue([periodo]);
  prismaMock.regimeHistorico.updateMany.mockResolvedValue({ count: 1 });
});
test.each([true, false])('abertura atualizada preserva períodos idênticos; IDs presentes=%s', async ids => {
 const row = { ...periodo }; if (!ids) { delete row.id; delete row.updatedAt; }
 const res = await request(montarApp()).patch('/firm/companies/'+PORTAL_ID).send({ company: { dataAbertura: '2020-01-02', regimeHistorico: [row] } });
 expect(res.status).toBe(200);
 expect(prismaMock.regimeHistorico.deleteMany).not.toHaveBeenCalled();
 expect(prismaMock.regimeHistorico.createMany).not.toHaveBeenCalled();
 expect(prismaMock.regimeHistorico.updateMany).not.toHaveBeenCalled();
 const {data}=dadosDoUpdateDaCompany();
 expect(data.dataAbertura).toEqual(new Date('2020-01-02'));
 for(const key of ['regimeTributario','tipoTributario','cnaePrincipal','email','endereco','atividades','simplesAnexo','codigoServicoMunicipal','desoneracao']) expect(data[key]).toBeUndefined();
});
test('edição real atualiza ID na mesma empresa e não recria o conjunto', async () => {
 const res=await request(montarApp()).patch('/firm/companies/'+PORTAL_ID).send({ company: { expectedCompanyId: COMPANY_LEGACY_ID, expectedCompanyUpdatedAt: periodo.updatedAt.toISOString(), expectedRegimeHistorico: [{id:periodo.id,updatedAt:periodo.updatedAt.toISOString()}], regimeHistorico: [{...periodo, vigenciaFim:'2026-12-31'}] } });
 expect(res.status).toBe(200);
 expect(prismaMock.regimeHistorico.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{companyId:COMPANY_LEGACY_ID,id:periodo.id,updatedAt:periodo.updatedAt}}));
 expect(prismaMock.regimeHistorico.deleteMany).not.toHaveBeenCalled();
});
test.each([{expectedCompanyId:'outra',expectedCompanyUpdatedAt:periodo.updatedAt.toISOString()}, {expectedCompanyId:COMPANY_LEGACY_ID,expectedCompanyUpdatedAt:'2025-01-01T00:00:00.000Z'}, {regimeHistorico:[]}])('conflito é recusado antes de escrever cadastro: %j', async extra=>{
 const res=await request(montarApp()).patch('/firm/companies/'+PORTAL_ID).send({company:{dataAbertura:'2020-01-02',...extra}});
 expect(res.status).toBe(409); expect(prismaMock.company.update).not.toHaveBeenCalled(); expect(prismaMock.portalClient.update).not.toHaveBeenCalled();
});

test.each([
 { simples: { dataOpcao: '2020-01-01' } },
 { regimeTributario: 'SIMPLES', simples: { dataOpcao: '2020-01-01' } },
 { regimeTributario: 'SIMPLES', simples: { anexo: 'III' } },
])('bloco Simples incompleto não apaga campos omitidos: %j', async company => {
 const res = await request(montarApp()).patch('/firm/companies/'+PORTAL_ID).send({ company });
 expect(res.status).toBe(400);
 expect(res.body.error).toBe('company_simples_contexto_incompleto');
 expect(prismaMock.company.update).not.toHaveBeenCalled();
 expect(prismaMock.portalClient.update).not.toHaveBeenCalled();
});

test('consumidor FS12 conserva referência no salvamento irrelevante e percebe abertura material',async()=>{
 let company={id:COMPANY_LEGACY_ID,updatedAt:periodo.updatedAt,dataAbertura:new Date('2020-01-01'),regimeHistorico:[periodo]};
 prismaMock.company.findUnique.mockImplementation(async()=>company);
 prismaMock.company.update.mockImplementation(async({data})=>{company={...company,...Object.fromEntries(Object.entries(data).filter(([,v])=>v!==undefined))};return company;});
 const args={portalClientId:PORTAL_ID,competencia:'2026-11'};
 const before=await lerContextoFs12(prismaMock,args);
 const app=montarApp();
 expect((await request(app).patch('/firm/companies/'+PORTAL_ID).send({company:{nomeFantasia:'Nome sintético',regimeHistorico:[periodo]}})).status).toBe(200);
 expect(await lerContextoFs12(prismaMock,args)).toEqual(before);
 expect((await request(app).patch('/firm/companies/'+PORTAL_ID).send({company:{dataAbertura:'2021-02-01',regimeHistorico:[periodo]}})).status).toBe(200);
 const after=await lerContextoFs12(prismaMock,args);
 expect(after.inicioAtividade).toBe('2021-02'); expect(after.regimeDoPeriodo.referencia).toBe(before.regimeDoPeriodo.referencia);
 expect(prismaMock.regimeHistorico.updateMany).not.toHaveBeenCalled();
});

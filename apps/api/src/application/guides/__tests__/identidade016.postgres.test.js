import PDFDocument from 'pdfkit';
let pdfIdentificacao;
import { PrismaClient } from '@prisma/client';
jest.mock('../../accounting/GuideToProvisionService.js',()=>({generateProvisionsFromGuide:jest.fn()}));
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { prisma as shared } from '../../../infrastructure/db/prisma.js';
import { createFirmPortalRouter } from '../../../routes/firm/index.js';
import { atualizarGuiaComEvidencia, MENSAGEM_GUIA_ALTERADA } from '../atualizarGuiaComEvidencia.js';
import { vincularGuiaParcelamentoTx } from '../../accounting/parcelamento/GuiaAvulsaParcelamentoService.js';
const suite=process.env.ALTAN_TESTE_POSTGRES==='1'?describe:describe.skip;
// Same synthetic identity pattern used by the existing guide-cycle PostgreSQL fixtures.
const cnpjSintetico=()=> (BigInt(`0x${randomUUID().replace(/-/g,'')}`)%100000000000000n).toString().padStart(14,'0');
suite('016 snapshot original PostgreSQL duas conexões',()=>{
  let a,b;
  beforeAll(async()=>{
    const u=new URL(process.env.DATABASE_URL);
    if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test') throw Error('isolated pilot required');
    pdfIdentificacao=await new Promise(resolve=>{const d=new PDFDocument({compress:false}),chunks=[];d.on('data',c=>chunks.push(c));d.on('end',()=>resolve(Buffer.concat(chunks)));d.text('Documento sintetico para conferencia manual');d.end();});
    a=new PrismaClient(); b=new PrismaClient();
    expect((await a.$queryRaw`SELECT current_database() AS name`)[0].name).toBe('altan_piloto_governance_test');
  });
  afterAll(async()=>{await a?.$disconnect();await b?.$disconnect();await shared.$disconnect();});
  test.each([{tipo:'DARF'},{competencia:'2026-09'},{status:'PROCESSED'}])('GI09 recusa escrita concorrente %j',async data=>{
    const guia=await a.guide.create({data:{tipo:'INSS',competencia:'2026-08',status:'ERROR',source:'UPLOAD'}});
    let release, entered;
    const ready=new Promise(resolve=>{entered=resolve;});
    const gate=new Promise(resolve=>{release=resolve;});
    const adapter={guide:{
      findUnique:args=>a.guide.findUnique(args),
      updateMany:async args=>{entered();await gate;return a.guide.updateMany(args);},
    }};
    const attempt=atualizarGuiaComEvidencia(adapter,guia.id,()=>({status:'VAZIO'}),{esperado:guia}).catch(error=>error);
    await ready; await b.guide.update({where:{id:guia.id},data}); release();
    const error=await attempt; expect(error.code).toBe('GUIA_ALTERADA');expect(error.message).toBe(MENSAGEM_GUIA_ALTERADA);
    expect(await a.guide.findUnique({where:{id:guia.id}})).toMatchObject(data);
  });
  test('GI11 mudança entre snapshot e transação recusa sem efeitos parciais',async()=>{
    const guia=await a.guide.create({data:{tipo:'INSS',status:'ERROR',source:'UPLOAD'}});
    await b.guide.update({where:{id:guia.id},data:{status:'PROCESSED'}});
    await expect(a.$transaction(tx=>atualizarGuiaComEvidencia(tx,guia.id,()=>({tipo:'DARF'}),{esperado:guia}),{isolationLevel:'Serializable'})).rejects.toMatchObject({code:'GUIA_ALTERADA'});
    expect((await a.guide.findUnique({where:{id:guia.id}})).tipo).toBe('INSS');
  });
  test('GI07 índice ativo permite nova referência e religa prestação preservando PDF antigo',async()=>{
    const portal=await a.portalClient.create({data:{razao:'016 SYNTHETIC',cnpj:cnpjSintetico()}});
    const contrato=await a.parcelamento.create({data:{portalClientId:portal.id,label:'016 SYNTHETIC',kind:'SIMPLES',tipo:'PARCSN'}});
    const antiga=await a.guide.create({data:{portalClientId:portal.id,parcelamentoId:contrato.id,numeroParcela:1,tipo:'SIMPLES',status:'CANCELLED',source:'UPLOAD',pdfBytes:Buffer.from('%PDF-OLD')}});
    const parcela=await a.parcela.create({data:{portalClientId:portal.id,parcelamentoId:contrato.id,numeroParcela:1,guiaId:antiga.id,origem:'GUIA'}});
    const nova=await a.guide.create({data:{portalClientId:portal.id,parcelamentoId:contrato.id,numeroParcela:1,tipo:'SIMPLES',status:'PROCESSED',source:'UPLOAD',pdfBytes:Buffer.from('%PDF-NEW')}});
    await a.$transaction(tx=>vincularGuiaParcelamentoTx(tx,{portalClientId:portal.id,guideId:nova.id,parcelamentoId:contrato.id,numeroParcela:1}));
    expect((await a.parcela.findUnique({where:{id:parcela.id}})).guiaId).toBe(nova.id);
    expect(await a.guide.findUnique({where:{id:antiga.id}})).toMatchObject({status:'CANCELLED',parcelamentoId:contrato.id,numeroParcela:1,pdfBytes:Buffer.from('%PDF-OLD')});
    await expect(b.guide.create({data:{portalClientId:portal.id,parcelamentoId:contrato.id,numeroParcela:1,tipo:'SIMPLES',status:'PROCESSED',source:'UPLOAD'}})).rejects.toMatchObject({code:'P2002'});
  });
  test('GI11 rollback real após escrita conserva revisão original',async()=>{
    const guia=await a.guide.create({data:{tipo:'INSS',status:'ERROR',source:'UPLOAD'}});
    await expect(a.$transaction(async tx=>{
      await atualizarGuiaComEvidencia(tx,guia.id,()=>({status:'PROCESSED'}),{esperado:guia});
      throw Error('synthetic rollback');
    })).rejects.toThrow('synthetic rollback');
    expect((await b.guide.findUnique({where:{id:guia.id}})).status).toBe('ERROR');
  });
  test.each([false,true])('GI02/GI10 HTTP real identifica ou recusa vínculo revogado concorrentemente=%s',async revogar=>{
    const user=await a.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',role:'contador',accountType:'FIRM',status:'active'}});
    const portal=await a.portalClient.create({data:{razao:'016 HTTP SYNTHETIC',cnpj:cnpjSintetico()}});
    const link=await a.companyFirmAccess.create({data:{companyId:portal.id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
    const guia=await a.guide.create({data:{portalClientId:portal.id,tipo:'OUTRA',status:'ERROR',source:'UPLOAD',pdfBytes:pdfIdentificacao,extracted:{identificacaoTipoPendente:true}}});
    const app=express();app.use(express.json());
    const log={info:()=>{},warn:()=>{},error:()=>{},debug:()=>{}};
    const ensureAuthorized=async req=>{req.auth={user};return true;};
    app.locals.ensureAuthorized=ensureAuthorized;
    app.use('/firm',createFirmPortalRouter({log,ensureAuthorized}));
    const original=shared.guide.findFirst.bind(shared.guide);
    const spy=jest.spyOn(shared.guide,'findFirst').mockImplementation(async args=>{
      const result=await original(args);
      if(revogar && args.where.id===guia.id) {
        await b.user.update({where:{id:user.id},data:{status:'inactive'}});
        await b.companyFirmAccess.update({where:{id:link.id},data:{status:'REMOVED'}});
      }
      return result;
    });
    try {
      const res=await request(app).post(`/firm/companies/${portal.id}/guides/${guia.id}/identify`).send({tipo:'INSS',competencia:'2026-08'});
      expect(res.status).toBe(revogar?403:200);
      expect((await b.guide.findUnique({where:{id:guia.id}})).status).toBe(revogar?'ERROR':'PROCESSED');
    } finally {spy.mockRestore();}
  });
  test('GI08 HTTP exclui somente referência selecionada e mantém bytes históricos',async()=>{
    const user=await a.user.create({data:{email:randomUUID()+'@example.test',passwordHash:'SYNTHETIC',role:'contador',accountType:'FIRM',status:'active'}});
    const portal=await a.portalClient.create({data:{razao:'016 DELETE SYNTHETIC',cnpj:cnpjSintetico()}});
    await a.companyFirmAccess.create({data:{companyId:portal.id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
    const bytes=Buffer.from('%PDF-016-DELETE');
    const guia=await a.guide.create({data:{portalClientId:portal.id,tipo:'INSS',competencia:'2026-08',status:'PROCESSED',source:'UPLOAD',pdfBytes:bytes}});
    const outra=await a.guide.create({data:{portalClientId:portal.id,tipo:'DARF',competencia:'2026-08',status:'PROCESSED',source:'UPLOAD',pdfBytes:bytes}});
    const app=express();app.use(express.json());
    const ensureAuthorized=async req=>{req.auth={user};return true;};
    app.locals.ensureAuthorized=ensureAuthorized;
    app.use('/firm',createFirmPortalRouter({log:{info:()=>{},warn:()=>{},error:()=>{},debug:()=>{}},ensureAuthorized}));
    const res=await request(app).delete(`/firm/guides/${guia.id}`);
    expect(res.status).toBe(200);
    expect(await b.guide.findUnique({where:{id:guia.id}})).toMatchObject({status:'CANCELLED',pdfBytes:bytes});
    expect(await b.guide.findUnique({where:{id:outra.id}})).toMatchObject({status:'PROCESSED',pdfBytes:bytes});
    expect(await b.appSetting.findUnique({where:{key:'guia_cancelamento_operacional:'+guia.id}})).toBeTruthy();
  });
});

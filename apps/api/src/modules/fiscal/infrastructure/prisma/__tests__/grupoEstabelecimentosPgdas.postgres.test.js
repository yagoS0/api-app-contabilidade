import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { assertDisposablePostgres } from '../../../../../test-support/disposablePostgresGuard.js';
import { portasGrupoPgdas } from '../grupoEstabelecimentosPgdas.js';
import { consultarGrupo, confirmarGrupo, exigirGrupo } from '../../../application/grupoEstabelecimentosPgdas.js';
const raw=process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
const suite=raw?describe:describe.skip;
suite('grupo PGDAS: PostgreSQL sintético, sem schema novo',()=>{
  let db,other;
  beforeAll(async()=>{
    const url=new URL(raw);
    if(process.env.NODE_ENV!=='test'||!['postgresql:','postgres:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||url.port!=='55490'||url.username!=='usability_test'||url.pathname!=='/altan_piloto_governance_test'||url.search||url.hash) throw Error('Perfil isolado obrigatório');
    db=new PrismaClient({datasources:{db:{url:raw}}});other=new PrismaClient({datasources:{db:{url:raw}}});
    for(const connection of [db,other]) {
      const [actual]=await connection.$queryRaw`SELECT current_database() AS name,current_user AS username,host(inet_server_addr()) AS address,inet_server_port() AS port,current_setting('server_version_num') AS "versionNumber"`;
      assertDisposablePostgres({raw,actual});
      // O helper valida a identidade Docker completa; fora dela, manter o loopback estrito do piloto.
      if(actual.address!=='127.0.0.1'&&actual.address!=='172.18.0.2') throw Error('Banco isolado não confirmado');
    }
  });
  afterAll(async()=>{await db?.$disconnect();await other?.$disconnect();});
  test('JSONB, duas conexões, perda de acesso e reserva preservam revisão',async()=>{
    const id=randomUUID(),root=String(parseInt(id.replace(/-/g,'').slice(0,8),16)).padStart(8,'0').slice(-8);
    const competencia='2026-10',portais=[],companies=[];
    const client=await db.client.create({data:{name:'SYNTHETIC GROUP',login:id,email:`${id}@example.test`,passwordHash:'not-a-login'}});
    const user=await db.user.create({data:{email:`group-${id}@example.test`,passwordHash:'not-a-login',role:'assistente',status:'active',accountType:'FIRM'}});
    const key=`pgdas_grupo:${root}:${competencia}`;
    const run=(database,fn)=>database.$transaction(tx=>fn(portasGrupoPgdas(tx)),{isolationLevel:'Serializable'});
    try {
      for(const suffix of ['000100','000200']) {
        const company=await db.company.create({data:{clientId:client.id,razaoSocial:'SYNTHETIC GROUP',cnpj:root+suffix,atividades:[]}});companies.push(company.id);
        const portal=await db.portalClient.create({data:{companyId:company.id,razao:'SYNTHETIC GROUP',cnpj:` ${root.slice(0,2)}.${root.slice(2,5)}.${root.slice(5)}/${suffix.slice(0,4)}-${suffix.slice(4)} `}});portais.push(portal.id);
        await db.companyFirmAccess.create({data:{companyId:portal.id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
      }
      const e={portalClientId:portais[0],competencia,autorId:user.id};
      expect(await run(db,p=>p.necessario(e))).toBe(true);
      // Filial nunca confirmada e sem acesso não bloqueia nem é revelada.
      await db.companyFirmAccess.update({where:{companyId_userId:{companyId:portais[1],userId:user.id}},data:{status:'REMOVED'}});
      expect(await run(db,p=>p.necessario(e))).toBe(false);
      const individual=await run(db,p=>consultarGrupo(e,p));
      expect(individual.exigeConfirmacao).toBe(false);
      expect(individual.opcoes.map(o=>o.portalClientId)).toEqual([portais[0]]);
      expect(await run(db,p=>exigirGrupo(e,p))).toBeNull();
      await db.companyFirmAccess.update({where:{companyId_userId:{companyId:portais[1],userId:user.id}},data:{status:'ACTIVE'}});
      const atual=await run(db,p=>consultarGrupo(e,p));
      expect(atual.exigeConfirmacao).toBe(true);
      expect(atual.opcoes.map(o=>o.cnpj)).toEqual([root+'000100',root+'000200']);
      const pedido={...e,matrizPortalClientId:portais[0],estabelecimentos:portais,revisaoEsperada:0,manifestoEsperado:atual.manifesto};
      const results=await Promise.allSettled([run(db,p=>confirmarGrupo(pedido,p)),run(other,p=>confirmarGrupo(pedido,p))]);
      expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      const grupo=results.find(r=>r.status==='fulfilled').value;
      expect((await run(db,p=>exigirGrupo({...e,grupoEstabelecimentos:grupo},p))).revisao).toBe(1);
      const lockId=`apuracao-calculo:${portais[0]}:${competencia}`;
      await db.guideIngestionLock.create({data:{id:lockId,lockedUntil:new Date(Date.now()+60000)}});
      await expect(run(db,p=>confirmarGrupo({...pedido,revisaoEsperada:1},p))).rejects.toMatchObject({code:'GRUPO_EXECUCAO_PENDENTE'});
      await db.companyFirmAccess.update({where:{companyId_userId:{companyId:portais[1],userId:user.id}},data:{status:'REMOVED'}});
      await expect(run(db,p=>consultarGrupo(e,p))).rejects.toMatchObject({status:403});
      await expect(run(db,p=>confirmarGrupo({...pedido,revisaoEsperada:1,estabelecimentos:[portais[0]]},p))).rejects.toMatchObject({status:403});
      expect((await db.appSetting.findUnique({where:{key}})).value.revisao).toBe(1);
    } finally {
      await db.guideIngestionLock.deleteMany({where:{id:{in:portais.map(p=>`apuracao-calculo:${p}:${competencia}`)}}});
      await db.appSetting.deleteMany({where:{OR:[{key},{key:{startsWith:`pgdas_grupo_historico:${portais[0]}:${competencia}:`}}]}});
      await db.companyFirmAccess.deleteMany({where:{userId:user.id}});
      await db.portalClient.deleteMany({where:{id:{in:portais}}});await db.company.deleteMany({where:{id:{in:companies}}});
      await db.user.delete({where:{id:user.id}});await db.client.delete({where:{id:client.id}});
    }
  });
});

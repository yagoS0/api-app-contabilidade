import PDFDocument from 'pdfkit';
const pdfIntegro = texto => new Promise(resolve=>{const doc=new PDFDocument();const chunks=[];doc.on('data',c=>chunks.push(c));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.text(texto);doc.end();});
import { criarEmpresaFiscalDas } from '../../test-support/dasFiscalFixture.js';
import { cancelarEnvioDasNaTransacao, exigirEnvioDasNaoCancelado } from '../envioDas.js';
import { atualizarGuiaComEvidencia } from '../../application/guides/atualizarGuiaComEvidencia.js';
import { createOrUpdateGuideFromProcessing } from '../../application/guides/GuideService.js';
import { getGuidePdfBuffer } from '../../modules/guides/infrastructure/documentos/leituraPdfGuia.js';
import { createOperationsGuideEvidence } from '../../application/operacoes/OperationsGuideEvidence.js';
import { registrarEnvio, marcarEnviando } from '../../application/guides/EnvioGuiaService.js';
import { contextoPedidoManualEnvio, pedidoManualEnvioAtual } from '../../application/tasks/ManualTaskService.js';
import { PrismaClient } from '@prisma/client';
import { randomUUID, createHash } from 'node:crypto';
import { revisaoConferenciaDas } from '../../modules/fiscal/publicPgdas.js';
import { chaveCoordenacaoFs12 } from '../../modules/fiscal/infrastructure/prisma/coordenacaoFs12.js';
import { cancelarEnvioDas, revisaoCancelamentoEnvioDas, conferirEnvioDasAntesEfeito, pendenciasEnvioDas } from '../envioDas.js';
import { reservarSemEntregaExterna, revisaoEntrega } from '../../application/guides/EntregaExternaGuiaService.js';
import { reabrirFechamento } from '../../application/notas/apuracao/v2/FechamentoService.js';
const suite = process.env.ALTAN_TESTE_POSTGRES === '1' ? describe : describe.skip;
suite('Lote33: mutex e cancelamento com duas conexões PostgreSQL',()=>{
 let db, other; const applicationName='lote33-'+randomUUID(); const fixtures=[]; const competencia='2026-11';
 beforeAll(()=>{const u=new URL(process.env.DATABASE_URL);if(process.env.NODE_ENV!=='test'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/altan_piloto_governance_test')throw Error('Banco sintético isolado obrigatório');db=new PrismaClient();u.searchParams.set('application_name',applicationName);other=new PrismaClient({datasources:{db:{url:u.toString()}}});});
 afterAll(async()=>{for(const f of fixtures){await db.envioGuiaTentativa.deleteMany({where:{envioGuia:{guide:{portalClientId:f.id}}}});await db.envioGuia.deleteMany({where:{guide:{portalClientId:f.id}}});await db.guide.deleteMany({where:{portalClientId:f.id}});await db.contatoWhatsapp.deleteMany({where:{portalClientId:f.id}});await db.apuracaoSnapshot.deleteMany({where:{portalClientId:f.id}});await db.companyMonthlyCircular.deleteMany({where:{portalClientId:f.id}});await db.appSetting.deleteMany({where:{OR:[{value:{path:['portalClientId'],equals:f.id}},{value:{path:['companyId'],equals:f.id}},{key:{in:[chaveCoordenacaoFs12({portalClientId:f.id,competencia}),`envio_guias_ciclo:${f.id}:${competencia}`,`guide_email_schedule:${f.id}`,`envio_guias_config:${f.id}`]}}]}});await db.companyFirmAccess.deleteMany({where:{companyId:f.id}});if (!f.fiscal) {await db.portalClient.delete({where:{id:f.id}});await db.user.delete({where:{id:f.user.id}});} /* Fiscal synthetic identities retain protected audit references. */}await db?.$disconnect();await other?.$disconnect();});
 async function aguardarBloqueioReal(){const deadline=Date.now()+5000;while(Date.now()<deadline){const rows=await db.$queryRaw`SELECT pid FROM pg_stat_activity WHERE application_name=${applicationName} AND wait_event_type='Lock'`;if(rows.length)return;}throw Error('Segunda conexão não comprovou espera pelo mutex PostgreSQL');}
 async function seed(){const id=randomUUID();await db.portalClient.create({data:{id,cnpj:BigInt('0x'+id.replace(/-/g,'').slice(0,10)).toString().padStart(14,'0'),razao:'SINTETICO LOTE33'}});
 const user=await db.user.create({data:{email:id+'@synthetic.invalid',passwordHash:'synthetic-no-login',role:'contador',accountType:'FIRM',status:'active'}});fixtures.push({id,user});
 await db.companyFirmAccess.create({data:{companyId:id,userId:user.id,role:'ACCOUNTANT',status:'ACTIVE'}});
 await db.apuracaoSnapshot.create({data:{portalClientId:id,competencia,rbt12:1200,receitaPorTipo:{servico:100},receitaInterna:100,receitaExterna:0,estado:'transmitida',numeroDeclaracao:'A',transmitidoEm:new Date('2026-12-01'),dasRetornadoSerpro:100,idempotencyKey:'confirmada:'+id}});
 await db.companyMonthlyCircular.create({data:{portalClientId:id,competencia,pgdasNumeroDeclaracao:'A',receitaBruta:100,dasTotal:100,serproSyncStatus:'SUCCESS',serproLastSyncAt:new Date('2026-12-01')}});
 const bytes=await pdfIntegro('SINTETICO '+id);const raw=await db.guide.create({data:{portalClientId:id,competencia,tipo:'SIMPLES',source:'UPLOAD',status:'PROCESSED',valor:100,pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex'),emailStatus:'PENDING'}});
 const guia=await db.guide.update({where:{id:raw.id},data:{extracted:{conferenciaManualDas:{autorId:user.id,conferidaEm:new Date().toISOString(),numeroDeclaracao:'A',revisao:revisaoConferenciaDas(raw)}}}});
 return {id,user,guia,entrada:{portalClientId:id,competencia,userId:user.id},cancel:{requestId:randomUUID(),portalClientId:id,competencia,userId:user.id,guideId:guia.id,revisaoDocumento:revisaoCancelamentoEnvioDas(guia)}};}
 const reserve=(f,client=db,inside=async()=>{})=>reservarSemEntregaExterna(client,[f.guia],async tx=>{await inside();return tx.guide.update({where:{id:f.guia.id},data:{emailStatus:'SENDING'}});});
 test('03/12: disponível reabre; reserva e reenvio antigo ficam suspensos',async()=>{const f=await seed();expect((await reabrirFechamento(f.entrada,db)).ok).toBe(true);await expect(reserve(f)).rejects.toMatchObject({code:'SN_RETIFICACAO_PENDENTE'});});
 test('04/08/11/20/22: cancelamento individual de agendamento, idempotência e fila antiga',async()=>{const f=await seed(), untouched=await seed();await db.appSetting.create({data:{key:`guide_email_schedule:${f.id}`,value:{updatedBy:f.user.id,days:[20]}}});
 await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_PENDENTE',details:{cancelavel:true}});
 const before=await db.guide.findUnique({where:{id:untouched.guia.id}});
 expect(await cancelarEnvioDas(f.cancel,db)).toMatchObject({ok:true,cancelamentoConfirmado:true,guideId:f.guia.id});expect(await cancelarEnvioDas(f.cancel,other)).toMatchObject({cancelamentoConfirmado:true});
 await expect(reserve(f)).rejects.toMatchObject({code:'GUIA_ALTERADA'});await expect(reserve({...f,guia:await db.guide.findUnique({where:{id:f.guia.id}})})).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});await expect(conferirEnvioDasAntesEfeito(f.guia,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
 expect(await db.guide.findUnique({where:{id:untouched.guia.id}})).toEqual(before);expect((await reabrirFechamento(f.entrada,db)).ok).toBe(true);});
 test.each(['enviando','indeterminado'])('06/09: %s não confirma cancelamento nem permite retificar',async status=>{const f=await seed();await db.envioGuia.create({data:{guideId:f.guia.id,canal:'WHATSAPP',destino:'synthetic',status}});await expect(cancelarEnvioDas(f.cancel,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_EM_ANDAMENTO'});await expect(reabrirFechamento(f.entrada,other)).rejects.toMatchObject({code:'SN_DAS_ENVIO_EM_ANDAMENTO'});expect((await db.guide.findUnique({where:{id:f.guia.id}})).extracted.cancelamentoEnvioDas).toBeUndefined();});
 test.each(['enviado','entregue','lido','falhou','cancelado'])('07/08/F: histórico %s sem outra tentativa permite reabertura',async status=>{const f=await seed();const e=await db.envioGuia.create({data:{guideId:f.guia.id,canal:'WHATSAPP',destino:'synthetic',status}});expect((await reabrirFechamento(f.entrada,db)).ok).toBe(true);expect(await db.envioGuia.findUnique({where:{id:e.id}})).toEqual(e);});
 test('05/20/21: cancela só guia afetada, todos canais, preservando outro item do ciclo',async()=>{const f=await seed();const ids=['EMAIL','WHATSAPP'];for(const canal of ids)await db.envioGuia.create({data:{guideId:f.guia.id,canal,destino:canal+'synthetic',status:'pendente'}});
 const key=`envio_guias_ciclo:${f.id}:${competencia}`, otherAttempt={id:'outro',guideId:'outra-guia',channel:'EMAIL',status:'STARTED'};
 await db.appSetting.create({data:{key,value:{portalClientId:f.id,competencia,revision:1,attempts:[{id:'afetado',guideId:f.guia.id,channel:'EMAIL',status:'STARTED'},otherAttempt],warnings:[]}}});
 const pending=await pendenciasEnvioDas(db,f.entrada);expect(pending.pendencias).toHaveLength(1);expect(pending.pendencias[0].cancelavel).toBe(true);
 await cancelarEnvioDas(f.cancel,db);expect((await db.envioGuia.findMany({where:{guideId:f.guia.id}})).every(e=>e.status==='cancelado')).toBe(true);const cycle=(await db.appSetting.findUnique({where:{key}})).value;expect(cycle.attempts[0].status).toBe('CANCELLED');expect(cycle.attempts[1]).toEqual(otherAttempt);});
 test('10: reserva ganha mutex, reabertura concorrente vê envio ativo',async()=>{const f=await seed();let entered,release;const arrived=new Promise(r=>entered=r),hold=new Promise(r=>release=r);const reserving=reserve(f,db,async()=>{entered();await hold;});await arrived;const reopening=reabrirFechamento(f.entrada,other);try{await aguardarBloqueioReal();}finally{release();}await reserving;await expect(reopening).rejects.toMatchObject({code:'SN_DAS_ENVIO_EM_ANDAMENTO'});expect((await db.apuracaoSnapshot.findUnique({where:{portalClientId_competencia:{portalClientId:f.id,competencia}}})).estado).toBe('transmitida');});
 test('10: reabertura ganha mutex, reserva concorrente é rejeitada após aguardar',async()=>{const f=await seed();let entered,release;const arrived=new Promise(r=>entered=r),hold=new Promise(r=>release=r);const wrapped={$transaction:(fn,opts)=>db.$transaction(async tx=>{const proxy=new Proxy(tx,{get(t,k){if(k==='apuracaoSnapshot')return {...t.apuracaoSnapshot,updateMany:async args=>{const r=await t.apuracaoSnapshot.updateMany(args);entered();await hold;return r;}};return t[k];}});return fn(proxy);},opts)};
 const reopening=reabrirFechamento(f.entrada,wrapped);await arrived;const reserving=reserve(f,other);try{await aguardarBloqueioReal();}finally{release();}expect((await reopening).ok).toBe(true);await expect(reserving).rejects.toMatchObject({code:'SN_RETIFICACAO_PENDENTE'});expect((await db.guide.findUnique({where:{id:f.guia.id}})).emailStatus).toBe('PENDING');});
 test('22/ACL: vínculo revogado, usuário inativo e guia de outra empresa não alteram dados',async()=>{const f=await seed(),g=await seed();await expect(cancelarEnvioDas({...f.cancel,guideId:g.guia.id},db)).rejects.toMatchObject({code:'GUIA_ALTERADA'});await db.user.update({where:{id:f.user.id},data:{role:'assistente'}});
  await db.companyFirmAccess.update({where:{companyId_userId:{companyId:f.id,userId:f.user.id}},data:{status:'REVOKED'}});await expect(cancelarEnvioDas(f.cancel,db)).rejects.toMatchObject({code:'forbidden'});await db.user.update({where:{id:g.user.id},data:{status:'inactive'}});await expect(cancelarEnvioDas(g.cancel,db)).rejects.toMatchObject({code:'forbidden'});expect((await db.guide.findUnique({where:{id:f.guia.id}})).emailStatus).toBe('PENDING');});
 test('11/13: pedido antigo e fila permanecem cancelados; nova intenção manual autenticada permite apenas documento vigente',async()=>{
 const f=await seed();const req={params:{guideId:f.guia.id},auth:{user:{id:f.user.id}},body:{aceitoEm:'2099-01-01',autorId:'forged'}};
 await contextoPedidoManualEnvio(req,null,async()=>{
   const original=pedidoManualEnvioAtual();await cancelarEnvioDas(f.cancel,db);
   const atual=await db.guide.findUnique({where:{id:f.guia.id}});
   await expect(reserve({...f,guia:atual})).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
   await contextoPedidoManualEnvio(req,null,async()=>{expect(pedidoManualEnvioAtual()).toBe(original);await expect(conferirEnvioDasAntesEfeito(atual,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});});
 });
 const cancelada=await db.guide.findUnique({where:{id:f.guia.id}});
 await contextoPedidoManualEnvio(req,null,async()=>{await reserve({...f,guia:cancelada});await conferirEnvioDasAntesEfeito(cancelada,db);},db);
 const atual=await db.guide.findUnique({where:{id:f.guia.id}});expect(atual.extracted.cancelamentoEnvioDas).toEqual(cancelada.extracted.cancelamentoEnvioDas);
 await expect(conferirEnvioDasAntesEfeito(atual,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
 await db.guide.update({where:{id:atual.id},data:{emailStatus:'CANCELLED'}});
 await db.companyFirmAccess.update({where:{companyId_userId:{companyId:f.id,userId:f.user.id}},data:{status:'REVOKED'}});
 await contextoPedidoManualEnvio(req,null,async()=>{await expect(conferirEnvioDasAntesEfeito(atual,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});});
 });
 test('17/21: recibo WhatsApp antigo não conclui nova prévia; somente tentativa correlacionada de todos canais libera',async()=>{
 const f=await seed();const key='operations_guide_preview:'+randomUUID();const reserved=new Date();
 const row={companyId:f.id,competencia,state:'RESERVED',reservadaEm:reserved.toISOString(),items:[{guideId:f.guia.id,arquivoHash:f.guia.hash,canais:['EMAIL','WHATSAPP'],destinatarios:{emails:['synthetic@example.invalid'],telefones:[{telefoneE164:'+5511999990000'}]}}],dispatches:{[f.guia.id]:{EMAIL:{status:'ACEITO'}}}};
 await db.appSetting.create({data:{key,value:row}});
 const send=await db.envioGuia.create({data:{guideId:f.guia.id,canal:'WHATSAPP',destino:'+5511999990000',status:'enviado'}});
 const old=await db.envioGuiaTentativa.create({data:{envioGuiaId:send.id,status:'enviado',arquivoSha256:f.guia.hash,criadoEm:new Date(reserved.getTime()-1000)}});
 await db.envioGuia.update({where:{id:send.id},data:{tentativaAtualId:old.id}});
 await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_PENDENTE'});
 const current=await db.envioGuiaTentativa.create({data:{envioGuiaId:send.id,status:'enviado',arquivoSha256:f.guia.hash,criadoEm:new Date(reserved.getTime()+1)}});
 await db.envioGuia.update({where:{id:send.id},data:{tentativaAtualId:current.id}});
 expect((await pendenciasEnvioDas(db,f.entrada)).pendencias).toHaveLength(1);
 await db.appSetting.update({where:{key},data:{value:{...row,items:[{...row.items[0],destinatarios:{...row.items[0].destinatarios,telefones:[{telefoneE164:'+5511888880000'}]}}]}}});
 await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_PENDENTE'});
 });

 test('11 C1/pedido/C2: corte novo invalida pedido anterior e retry C1 não muda o corte C2',async()=>{
 const f=await seed();await cancelarEnvioDas(f.cancel,db);const c1=await db.guide.findUnique({where:{id:f.guia.id}});
 const req={params:{guideId:f.guia.id},auth:{user:{id:f.user.id}}};const c2={...f.cancel,requestId:randomUUID()};
 await contextoPedidoManualEnvio(req,null,async()=>{
   await cancelarEnvioDas(c2,db);const atual=await db.guide.findUnique({where:{id:f.guia.id}});
   expect(atual.extracted.cancelamentoEnvioDas.id).toBe(c2.requestId);
   await expect(reserve({...f,guia:atual})).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
   await cancelarEnvioDas(f.cancel,db);expect((await db.guide.findUnique({where:{id:f.guia.id}})).extracted.cancelamentoEnvioDas.id).toBe(c2.requestId);
 },db);
 await contextoPedidoManualEnvio(req,null,async()=>{await reservarSemEntregaExterna(db,[await db.guide.findUnique({where:{id:f.guia.id}})],async()=>{});},db);
 expect(c1.extracted.cancelamentoEnvioDas.id).toBe(f.cancel.requestId);
 });

 test('21: reservas EMAIL e WHATSAPP simultâneas preservam tentativas e bloqueiam reabertura',async()=>{
 const f=await seed();const out=await Promise.all([registrarEnvio({guideId:f.guia.id,canal:'EMAIL',destino:'sintetico@example.invalid',tx:db}),registrarEnvio({guideId:f.guia.id,canal:'WHATSAPP',destino:'+551199990000',tx:other})]);
 const reservations=await Promise.all(out.map((o,i)=>marcarEnviando(o.envio.id,i?other:db)));expect(reservations.every(r=>r.reservado)).toBe(true);
 expect((await pendenciasEnvioDas(db,f.entrada)).pendencias).toHaveLength(1);await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_EM_ANDAMENTO'});
 });
 test('07 agenda automática: canais concluídos não produzem pendência eterna',async()=>{
 const f=await seed();await db.contatoWhatsapp.create({data:{portalClientId:f.id,nome:'SINTETICO',email:'sintetico@example.invalid',ativo:true}});
 await db.appSetting.create({data:{key:`envio_guias_config:${f.id}`,value:{enabled:true}}});
 await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_PENDENTE'});
 await db.envioGuia.create({data:{guideId:f.guia.id,canal:'EMAIL',destino:'sintetico@example.invalid',status:'enviado'}});
 expect((await reabrirFechamento(f.entrada,db)).ok).toBe(true);
 });

 test('009 conferencia legada permanece valida apos reserva PG alterar updatedAt',async()=>{
 const f=await seed();const reviewed=new Date('2026-12-02');
 const legacy=await db.guide.update({where:{id:f.guia.id},data:{extracted:{},reviewedByUserId:f.user.id,reviewedAt:reviewed,updatedAt:reviewed}});
 await conferirEnvioDasAntesEfeito(legacy,db);
 const reserved=await reserve({...f,guia:legacy});
 expect(reserved.updatedAt.getTime()).not.toBe(reviewed.getTime());
 await expect(conferirEnvioDasAntesEfeito(reserved,db)).resolves.toBeUndefined();
 });

 test('009 preview exige sua propria tentativa WA; capability reserva exata libera somente o dono',async()=>{
 const f=await seed();const destino='+5511999990000';
 const service=createOperationsGuideEvidence({db,recipients:async()=>({emails:[],telefones:[{telefoneE164:destino}]})});
 const input={userId:f.user.id,companyId:f.id,competencia,items:[{guideId:f.guia.id,reenviarConfirmado:true}],whatsappRequested:true};
 const preview=await service.preview(input);expect(preview.items).toHaveLength(1);
 const capability=await service.reserve({...input,token:preview.token});
 const independent=await registrarEnvio({guideId:f.guia.id,canal:'WHATSAPP',destino,tx:db});
 const r1=await marcarEnviando(independent.envio.id,db);
 await db.envioGuiaTentativa.update({where:{id:r1.tentativaId},data:{status:'enviado',arquivoSha256:f.guia.hash}});
 await db.envioGuia.update({where:{id:independent.envio.id},data:{status:'enviado'}});
 await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_PENDENTE'});
 await registrarEnvio({guideId:f.guia.id,canal:'WHATSAPP',destino,reenviar:true,tx:db});
 const r2=await capability.reserveWhatsapp({guide:f.guia,canal:'WHATSAPP',destino},tx=>marcarEnviando(independent.envio.id,tx));
 expect(r2.reservado).toBe(true);expect(r2.tentativaId).not.toBe(r1.tentativaId);
 const row=(await db.appSetting.findUnique({where:{key:'operations_guide_preview:'+preview.token}})).value;
 expect(row.whatsappReservations[f.guia.id][destino]).toMatchObject({claim:row.claim,tentativaId:r2.tentativaId});
 await db.envioGuiaTentativa.update({where:{id:r2.tentativaId},data:{status:'enviado',arquivoSha256:f.guia.hash}});
 await db.envioGuia.update({where:{id:independent.envio.id},data:{status:'enviado'}});
 for(const field of ['claim','tentativaId','arquivoHash']){
   const altered=structuredClone(row);altered.whatsappReservations[f.guia.id][destino][field]='independente';
   await db.appSetting.update({where:{key:'operations_guide_preview:'+preview.token},data:{value:altered}});
   expect((await pendenciasEnvioDas(db,f.entrada)).pendencias).toHaveLength(1);
 }
 await db.appSetting.update({where:{key:'operations_guide_preview:'+preview.token},data:{value:row}});
 expect((await pendenciasEnvioDas(db,f.entrada)).pendencias).toHaveLength(0);
 await expect(capability.reserveWhatsapp({guide:f.guia,canal:'WHATSAPP',destino},tx=>marcarEnviando(independent.envio.id,tx))).rejects.toMatchObject({code:'OPERATIONS_PREVIEW_CHANGED'});
 await registrarEnvio({guideId:f.guia.id,canal:'WHATSAPP',destino,reenviar:true,tx:db});
 const r3=await marcarEnviando(independent.envio.id,db);
 expect(r3.tentativaId).not.toBe(r2.tentativaId);
 await expect(reabrirFechamento(f.entrada,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_EM_ANDAMENTO'});
 await db.envioGuiaTentativa.update({where:{id:r3.tentativaId},data:{status:'falhou'}});
 await db.envioGuia.update({where:{id:independent.envio.id},data:{status:'falhou'}});
 expect((await pendenciasEnvioDas(db,f.entrada)).pendencias).toHaveLength(0);
 expect((await reabrirFechamento(f.entrada,db)).ok).toBe(true);

 });

 test.each(['valor','pdf','empresa','declaracao'])('009 conferencia legada preservada nao permite alteracao material %s',async mode=>{
 const f=await seed();const stamp=new Date('2026-12-02');
 const legacy=await db.guide.update({where:{id:f.guia.id},data:{extracted:{},reviewedByUserId:f.user.id,reviewedAt:stamp,updatedAt:stamp}});
 const reserved=await reserve({...f,guia:legacy});
 if(mode==='valor')await db.guide.update({where:{id:f.guia.id},data:{valor:101}});
 if(mode==='pdf')await db.guide.update({where:{id:f.guia.id},data:{pdfBytes:Buffer.from('%PDF-alterado')}});
 if(mode==='declaracao')await db.apuracaoSnapshot.update({where:{portalClientId_competencia:{portalClientId:f.id,competencia}},data:{numeroDeclaracao:'B',transmitidoEm:new Date()}});
 const expected=mode==='empresa'?{...reserved,portalClientId:randomUUID()}:reserved;
 await expect(conferirEnvioDasAntesEfeito(expected,db)).rejects.toBeDefined();
 });

 test('009 conferencia legada ja alterada nao e promovida pela reserva',async()=>{
 const f=await seed();const stamp=new Date('2026-12-02');
 const altered=await db.guide.update({where:{id:f.guia.id},data:{extracted:{},reviewedByUserId:f.user.id,reviewedAt:stamp,updatedAt:new Date(stamp.getTime()+1)}});
 await expect(reserve({...f,guia:altered})).rejects.toMatchObject({code:'SN_DAS_CONFERENCIA_PENDENTE'});
 const saved=await db.guide.findUnique({where:{id:f.guia.id}});expect(saved.extracted.conferenciaManualDas).toBeUndefined();expect(saved.emailStatus).toBe('PENDING');
 });
 test('009 capability WA nao ignora entrega externa sem reenvio explicitamente confirmado',async()=>{
 const f=await seed();const destino='+5511999990000';
 const external=await db.envioGuia.create({data:{guideId:f.guia.id,canal:'EXTERNO',status:'declarado_externo'}});
 const t=await db.envioGuiaTentativa.create({data:{envioGuiaId:external.id,status:'declarado_externo',snapshot:{guideId:f.guia.id,companyId:f.id,atorId:f.user.id,registradoEm:new Date().toISOString(),revisaoDocumento:revisaoEntrega(f.guia)}}});
 await db.envioGuia.update({where:{id:external.id},data:{tentativaAtualId:t.id}});
 const service=createOperationsGuideEvidence({db,recipients:async()=>({emails:[],telefones:[{telefoneE164:destino}]})});
 const input={userId:f.user.id,companyId:f.id,competencia,items:[{guideId:f.guia.id}],whatsappRequested:true};
 const p=await service.preview(input);const capability=await service.reserve({...input,token:p.token});const callback=jest.fn();
 await expect(capability.reserveWhatsapp({guide:f.guia,canal:'WHATSAPP',destino},callback)).rejects.toMatchObject({code:'GUIA_ENTREGA_EXTERNA'});expect(callback).not.toHaveBeenCalled();
 });

 test('010 cancelamento tecnico preserva conferencia manual legada e nova intencao',async()=>{
 const f=await seed();const stamp=new Date('2026-12-02');
 const legacy=await db.guide.update({where:{id:f.guia.id},data:{extracted:{},reviewedByUserId:f.user.id,reviewedAt:stamp,updatedAt:stamp}});
 await conferirEnvioDasAntesEfeito(legacy,db);
 await cancelarEnvioDas({...f.cancel,revisaoDocumento:revisaoCancelamentoEnvioDas(legacy)},db);
 const cancelled=await db.guide.findUnique({where:{id:legacy.id}});
 expect(cancelled.updatedAt.getTime()).not.toBe(stamp.getTime());
 expect(cancelled.extracted.conferenciaManualDas).toMatchObject({autorId:f.user.id,conferidaEm:stamp.toISOString(),revisao:revisaoConferenciaDas(legacy),legada:true});
 await contextoPedidoManualEnvio({params:{guideId:legacy.id},auth:{user:{id:f.user.id}}},null,async()=>{
   await expect(reserve({...f,guia:cancelled})).resolves.toMatchObject({emailStatus:'SENDING'});
 },db);
 });

 async function terminal(f, {falhar=false}={}) {
   return db.$transaction(async tx=>{
     await cancelarEnvioDasNaTransacao({...f.cancel,cancelarGuia:true},tx);
     const g=await tx.guide.findUnique({where:{id:f.guia.id}});
     const cancelamentoGuia={autorId:f.user.id,canceladaEm:new Date().toISOString(),statusOriginal:g.status,hashOriginal:g.hash,sourceFileIdOriginal:g.sourceFileId};
     await tx.guide.update({where:{id:g.id},data:{status:'CANCELLED',hash:null,sourceFileId:null,extracted:{...g.extracted,cancelamentoGuia}}});
     if(falhar)throw Error('synthetic audit failure');
   },{isolationLevel:'Serializable'});
 }
 test('010 terminalidade preserva bytes e bloqueia recaptura CAS mesmo com PDF igual ou diferente',async()=>{
   const f=await seed();await terminal(f);
   for(const bytes of [Buffer.from(f.guia.pdfBytes),Buffer.from('%PDF-novo')])await expect(atualizarGuiaComEvidencia(db,f.guia.id,()=>({status:'PROCESSED',pdfBytes:bytes,extracted:{}}))).rejects.toMatchObject({code:'GUIA_CANCELADA'});
   const g=await db.guide.findUnique({where:{id:f.guia.id}});expect(g.status).toBe('CANCELLED');expect(Buffer.from(g.pdfBytes)).toEqual(Buffer.from(f.guia.pdfBytes));
   await expect(conferirEnvioDasAntesEfeito(f.guia,db)).rejects.toBeDefined();
   expect(await getGuidePdfBuffer(g,{autorId:f.user.id,historico:true})).toEqual(Buffer.from(f.guia.pdfBytes));
   await expect(getGuidePdfBuffer(g,{autorId:f.user.id})).rejects.toMatchObject({code:'GUIA_CANCELADA'});
 });
 test('010 falha de auditoria desfaz terminalidade indices e cancelamento de envio',async()=>{
   const f=await seed();await expect(terminal(f,{falhar:true})).rejects.toThrow('synthetic audit failure');
   expect(await db.guide.findUnique({where:{id:f.guia.id}})).toEqual(f.guia);
   expect(await db.appSetting.findUnique({where:{key:`guia_cancelamento_envio:${f.cancel.requestId}`}})).toBeNull();
 });
 async function prepararInclusaoFiscal(f) {
   const portal = await criarEmpresaFiscalDas(db, { portalId: f.id, autorId: f.user.id });
   f.guia.cnpj = portal.cnpj;
   fixtures.find(item => item.id === f.id).fiscal = true;
 }
 const importar = (f,bytes=Buffer.from(f.guia.pdfBytes),autor=f.user.id)=>createOrUpdateGuideFromProcessing({portalClientId:f.id,source:'UPLOAD',sourceFileId:'synthetic:'+createHash('sha256').update(bytes).digest('hex'),parsed:{tipo:'SIMPLES',competencia,cnpj:f.guia.cnpj,valor:100},pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex'),status:'PROCESSED',autorIdRecuperacao:autor,extracted:{}});
 test('010 nova importacao cria ID sem herdar intencao e permite nova solicitacao autenticada',async()=>{
   const f=await seed();await prepararInclusaoFiscal(f);await terminal(f);const nova=await importar(f);
   expect(nova.id).not.toBe(f.guia.id);expect(nova.extracted.novaReferenciaGuia.anteriorId).toBe(f.guia.id);expect(nova.emailStatus).toBeNull();
   await expect(exigirEnvioDasNaoCancelado(nova,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
   await contextoPedidoManualEnvio({params:{guideId:nova.id},auth:{user:{id:f.user.id}}},null,()=>exigirEnvioDasNaoCancelado(nova,db),db);
   expect((await db.guide.findUnique({where:{id:f.guia.id}})).status).toBe('CANCELLED');
 });
 test('010 novas importacoes concorrentes de bytes diferentes nao duplicam operacao ativa',async()=>{
   const f=await seed();await prepararInclusaoFiscal(f);await terminal(f);const results=await Promise.allSettled([importar(f),importar(f,await pdfIntegro('SINTETICO outro '+f.id))]);
   expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
   expect(await db.guide.count({where:{portalClientId:f.id,status:'PROCESSED'}})).toBe(1);
 });
 test('010 nova referencia exige acesso atual',async()=>{
   const f=await seed();await prepararInclusaoFiscal(f);await terminal(f);await db.companyFirmAccess.update({where:{companyId_userId:{companyId:f.id,userId:f.user.id}},data:{status:'REVOKED'}});
   await expect(importar(f)).rejects.toMatchObject({code:'DAS_VINCULO_FISCAL_NECESSARIO'});
   expect(await db.guide.count({where:{portalClientId:f.id,status:'PROCESSED'}})).toBe(0);
 });
 test('010 payload nao cria cancelamento nem conferencia e nao apaga nova referencia persistida',async()=>{
   const f=await seed();
   const forged={cancelamentoGuia:{autorId:'forged'},novaReferenciaGuia:{autorId:'forged'},conferenciaManualDas:{autorId:'forged'},cancelamentoEnvioDas:{id:'forged'}};
   const saved=await atualizarGuiaComEvidencia(db,f.guia.id,()=>({extracted:forged}));
   expect(saved.extracted.cancelamentoGuia).toBeUndefined();expect(saved.extracted.novaReferenciaGuia).toBeUndefined();expect(saved.extracted.cancelamentoEnvioDas).toBeUndefined();
   expect(saved.extracted.conferenciaManualDas).toEqual(f.guia.extracted.conferenciaManualDas);
   const marker={anteriorId:'synthetic-old',criadaEm:new Date().toISOString(),autorId:f.user.id};
   await db.guide.update({where:{id:saved.id},data:{extracted:{...saved.extracted,novaReferenciaGuia:marker}}});
   const kept=await atualizarGuiaComEvidencia(db,saved.id,()=>({extracted:forged}));
   expect(kept.extracted.novaReferenciaGuia).toEqual(marker);
 });
 test('010 recuperacao SERPRO explicita cria nova referencia sem reativar reserva anterior',async()=>{
   const f=await seed();await prepararInclusaoFiscal(f);await terminal(f);
   const bytes=Buffer.from(f.guia.pdfBytes);
   const nova=await createOrUpdateGuideFromProcessing({portalClientId:f.id,source:'SERPRO',sourceFileId:'synthetic-serpro:'+f.id,parsed:{tipo:'SIMPLES',competencia,cnpj:f.guia.cnpj,valor:100},pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex'),status:'PROCESSED',autorIdRecuperacao:f.user.id,extracted:{}});
   expect(nova.id).not.toBe(f.guia.id);expect(nova.extracted.novaReferenciaGuia.anteriorId).toBe(f.guia.id);expect(nova.emailStatus).toBeNull();
   await expect(exigirEnvioDasNaoCancelado(nova,db)).rejects.toMatchObject({code:'SN_DAS_ENVIO_CANCELADO'});
   expect(await db.envioGuia.count({where:{guideId:nova.id}})).toBe(0);
 });
});

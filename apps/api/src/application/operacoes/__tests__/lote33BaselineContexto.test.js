
import {createHash} from 'node:crypto';
import {revisaoConferenciaDas} from '../../../modules/fiscal/publicPgdas.js';
import {consultarDisponibilidadePgdas} from '../../../composition/documentosPgdas.js';
import {completarDocumentosOperacao} from '../OperationsDocuments.js';
test('008-P2: Operações não reutiliza manual A quando índice confirmado exige B',async()=>{
 const company={id:'synthetic',cnpj:'12345678000199'},competencia='2026-10';
 const circular={portalClientId:company.id,competencia,pgdasNumeroDeclaracao:'A',serproSyncStatus:'SUCCESS',serproLastSyncAt:new Date('2026-11-01'),dasTotal:100};
 const bytes=Buffer.from('%PDF-synthetic-only');
 const guide={id:'manual',portalClientId:company.id,competencia,source:'LOCAL',tipo:'SIMPLES',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex')};
 guide.extracted={conferenciaManualDas:{autorId:'synthetic-accountant',conferidaEm:'2026-11-01',numeroDeclaracao:'A',revisao:revisaoConferenciaDas(guide)}};
 const consulta={versao:1,portalClientId:company.id,competencia,cnpj:company.cnpj,numeroDeclaracao:'B',atorId:'synthetic-accountant',servico:'CONSDECLARACAO13',consultadoEm:'2026-11-02'};
 const db={companyMonthlyCircular:{findUnique:async()=>circular},portalClient:{findUnique:async()=>company},apuracaoSnapshot:{findUnique:async()=>null},guide:{findMany:async()=>[guide]},appSetting:{findMany:async()=>[{value:consulta}]},serproChamada:{findFirst:async()=>null}};
 const disponibilidade=async(...args)=>({...await consultarDisponibilidadePgdas(...args),extrato:true});
 expect((await disponibilidade(circular,guide,company,competencia,{estadoDas:{consulta}})).das).toBe(false);
 const sync=jest.fn(async()=>{throw Object.assign(Error('synthetic unresolved'),{code:'SERPRO_CHAMADA_EM_ANDAMENTO'});});
 const result=await completarDocumentosOperacao(db,{portalClientId:company.id,competencia},{sync,disponibilidade});
 expect(result.guia.ok).toBe(false);expect(sync).toHaveBeenCalledTimes(1);
});

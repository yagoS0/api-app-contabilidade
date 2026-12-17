
import {createHash} from 'node:crypto';
import {revisaoConferenciaDas} from '../../../modules/fiscal/publicPgdas.js';
import {consultarDisponibilidadePgdas} from '../../../composition/documentosPgdas.js';
import {completarDocumentosOperacao} from '../OperationsDocuments.js';
test.each(['LOCAL','SERPRO'])('009-P1: Operações não reutiliza %s A quando índice confirmado exige B',async(source)=>{
 const company={id:'synthetic',cnpj:'12345678000199'},competencia='2026-10';
 const circular={portalClientId:company.id,competencia,pgdasNumeroDeclaracao:'A',serproSyncStatus:'SUCCESS',serproLastSyncAt:new Date('2026-11-01'),dasTotal:100};
 const bytes=Buffer.from('%PDF-synthetic-only');
 const guide={id:'manual',portalClientId:company.id,competencia,source,tipo:'SIMPLES',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex')};
 guide.extracted={conferenciaManualDas:{autorId:'synthetic-accountant',conferidaEm:'2026-11-01',numeroDeclaracao:'A',revisao:revisaoConferenciaDas(guide)}};
 if(source==='SERPRO')guide.extracted={custodiaDas:{numeroDeclaracao:'A',portalClientId:company.id,competencia,hash:guide.hash}};
 const consulta={versao:1,portalClientId:company.id,competencia,cnpj:company.cnpj,numeroDeclaracao:'B',atorId:'synthetic-accountant',servico:'CONSDECLARACAO13',consultadoEm:'2026-11-02'};
 const db={companyMonthlyCircular:{findUnique:async()=>circular},portalClient:{findUnique:async()=>company},apuracaoSnapshot:{findUnique:async()=>null},guide:{findMany:async()=>[guide]},appSetting:{findMany:async()=>[{value:consulta}]},serproChamada:{findFirst:async()=>null}};
 const disponibilidade=async(...args)=>({...await consultarDisponibilidadePgdas(...args),extrato:true});
 expect((await disponibilidade(circular,guide,company,competencia,{estadoDas:{consulta}})).das).toBe(false);
 const sync=jest.fn(async()=>{throw Object.assign(Error('synthetic unresolved'),{code:'SERPRO_CHAMADA_EM_ANDAMENTO'});});
 const result=await completarDocumentosOperacao(db,{portalClientId:company.id,competencia},{sync,disponibilidade});
 expect(result.guia.ok).toBe(false);expect(sync).toHaveBeenCalledTimes(1);
});

import {selecionarDasDisponivel} from '../../fiscal/serpro/pgdasDocumentos.js';
import {disponibilidadeEnvioDas} from '../../../modules/fiscal/domain/disponibilidadeEnvioDas.js';
test('009 automática B é selecionada para recuperação, lista e envio apesar da circular histórica A',async()=>{
 const company={id:'synthetic',cnpj:'12345678000199'},competencia='2026-10';
 const circular={portalClientId:company.id,competencia,pgdasNumeroDeclaracao:'A',serproSyncStatus:'SUCCESS',serproLastSyncAt:new Date('2026-11-01'),dasTotal:100};
 const consulta={versao:1,portalClientId:company.id,competencia,cnpj:company.cnpj,numeroDeclaracao:'B',atorId:'synthetic-accountant',servico:'CONSDECLARACAO13',consultadoEm:'2026-11-02'};
 const automatic=numero=>{
  const bytes=Buffer.from('%PDF-synthetic-'+numero);
  const guide={id:'automatic-'+numero,portalClientId:company.id,competencia,source:'SERPRO',tipo:'SIMPLES',status:'PROCESSED',pdfBytes:bytes,hash:createHash('sha256').update(bytes).digest('hex')};
  guide.extracted={custodiaDas:{numeroDeclaracao:numero,portalClientId:company.id,competencia,hash:guide.hash}};return guide;
 };
 const old=automatic('A'),current=automatic('B');
 const db={companyMonthlyCircular:{findUnique:async()=>circular},portalClient:{findUnique:async()=>company},apuracaoSnapshot:{findUnique:async()=>null},guide:{findMany:async()=>[old,current]},appSetting:{findMany:async()=>[{value:consulta}]},serproChamada:{findFirst:async()=>null}};
 const disponibilidade=async(...args)=>({...await consultarDisponibilidadePgdas(...args),extrato:true});
 expect((await consultarDisponibilidadePgdas(circular,current,company,competencia,{estadoDas:{consulta}})).das).toBe(true);
 expect(disponibilidadeEnvioDas(current,{circular,consulta}).estado).toBe('ENVIAR');
 expect(disponibilidadeEnvioDas(old,{circular,consulta}).estado).toBe('ATUALIZAR_DAS');
 const selected=await selecionarDasDisponivel({db,circular,company,competencia,disponibilidade});
 expect(selected.guide.id).toBe(current.id);
 const sync=jest.fn();
 expect((await completarDocumentosOperacao(db,{portalClientId:company.id,competencia},{sync,disponibilidade})).guia).toEqual({ok:true,reutilizado:true});
 expect(sync).not.toHaveBeenCalled();
});

import { documentosPgdas } from '../../../modules/fiscal/publicPgdas.js';
test.each([['A',true],['B',false]])('009 zero confirmado em A dispensa DAS somente na mesma versao %s', (numeroDeclaracaoDas,expected)=>{
 const result=documentosPgdas({pgdasNumeroDeclaracao:'A',dasTotal:0},null,{declaracao:{ok:true},recibo:{ok:true}},{numeroDeclaracaoDas});
 expect(result.das).toBe(expected);expect(result.extrato).toBe(true);
});

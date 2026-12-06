import { lerOrigemCursorAdn, adotarOrigemCursorAdn } from '../../../infrastructure/notas/coletaDocumentalAdn.js';
function fixture() {
 const settings=new Map(), portal={id:'p',companyId:'c',cnpj:'53742042000164'}, state={adnNsuCursor:25n};
 const lease={assertActive:jest.fn(),release:jest.fn()};
 const db={portalClient:{findUnique:jest.fn(async()=>portal)},portalSyncState:{findUnique:jest.fn(async()=>state)},
 user:{findUnique:jest.fn(async()=>({status:'active',role:'contador',accountType:'FIRM'}))},companyFirmAccess:{findUnique:jest.fn(async()=>({status:'ACTIVE',role:'ACCOUNTANT'}))},
 appSetting:{findUnique:jest.fn(async({where})=>settings.has(where.key)?{value:settings.get(where.key)}:null),create:jest.fn(async({data})=>{settings.set(data.key,data.value);return data;})},$queryRaw:jest.fn(async()=>[])};
 db.$transaction=jest.fn(async run=>run(db));
 return {db,settings,portal,state,lease,acquire:jest.fn(async()=>lease)};
}
async function input(f){return {expectedRevision:(await lerOrigemCursorAdn(f.db,'p')).revision,requestId:'request-1234',evidenceReference:'Registro documental da origem conferida',confirmedOrigin:true};}
test('adoção auditada preserva NSU e não habilita nenhuma rotina; repetição idempotente',async()=>{
 const f=fixture(), body=await input(f); const result=await adotarOrigemCursorAdn(f.db,f.acquire,'p','u',body);
 expect(result).toMatchObject({status:'CONFIRMADO',nsu:'25',portalClientId:'p',companyId:'c'});
 expect(f.state.adnNsuCursor).toBe(25n); expect([...f.settings.keys()]).toEqual(['adn_cursor_context:p','adn_cursor_adoption:u:request-1234']);
 expect(f.settings.get('adn_cursor_context:p')).toMatchObject({observedNsu:'25',confirmedBy:'u',env:'prod',modalidade:'company_a1'});
 expect(await adotarOrigemCursorAdn(f.db,f.acquire,'p','u',body)).toEqual(result);expect(f.db.appSetting.create).toHaveBeenCalledTimes(2);expect(f.lease.release).toHaveBeenCalledTimes(2);
});
test.each(['nsu','company','cnpj'])('recusa mudança concorrente de %s',async field=>{const f=fixture(),body=await input(f);if(field==='nsu')f.state.adnNsuCursor=26n;else if(field==='company')f.portal.companyId='other';else f.portal.cnpj='11111111111111';await expect(adotarOrigemCursorAdn(f.db,f.acquire,'p','u',body)).rejects.toMatchObject({code:'ADN_ORIGEM_ALTERADA'});expect(f.db.appSetting.create).not.toHaveBeenCalled();expect(f.lease.release).toHaveBeenCalled();});
test('acesso revogado impede adoção',async()=>{const f=fixture(),body=await input(f);f.db.companyFirmAccess.findUnique.mockResolvedValue({status:'REVOKED',role:'ACCOUNTANT'});await expect(adotarOrigemCursorAdn(f.db,f.acquire,'p','u',body)).rejects.toMatchObject({status:403});expect(f.db.appSetting.create).not.toHaveBeenCalled();});
test('não presume origem nem aceita contexto divergente',async()=>{const f=fixture(),body=await input(f);await expect(adotarOrigemCursorAdn(f.db,f.acquire,'p','u',{...body,confirmedOrigin:false})).rejects.toMatchObject({status:422});f.settings.set('adn_cursor_context:p',{companyId:'other'});const next=await input(f);await expect(adotarOrigemCursorAdn(f.db,f.acquire,'p','u',next)).rejects.toMatchObject({code:'ADN_ORIGEM_ALTERADA'});expect(f.db.appSetting.create).not.toHaveBeenCalled();});
test('lease concorrente recusa antes da transação',async()=>{const f=fixture(),body=await input(f);f.acquire.mockResolvedValue(null);await expect(adotarOrigemCursorAdn(f.db,f.acquire,'p','u',body)).rejects.toMatchObject({code:'ADN_SYNC_IN_PROGRESS'});expect(f.db.$transaction).not.toHaveBeenCalled();});

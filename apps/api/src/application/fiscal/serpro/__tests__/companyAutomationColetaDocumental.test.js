jest.mock('../SerproRuntimeSettings.js', () => ({ ROTINA_KEYS: ['das', 'inss'] }));
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));
jest.mock('../CompanyRotinasService.js', () => ({ ROTINA_LABELS: { das: 'DAS', inss: 'INSS' } }));
import { lerAutomacaoEmpresa, salvarAutomacaoEmpresa, identidadeSelecaoCicloSimples } from '../CompanyAutomationService.js';

function database() {
  const rows = [], settings = new Map([['serpro_runtime_settings', { value: { clientSecret: 'nunca-expor', rotinas: { das: { enabled: true, day: 5, hour: 7 } } } }]]);
  const db = {
    user: { findUnique: jest.fn(async () => ({ status: "active", role: "contador", accountType: "FIRM" })) },
    portalClient: { findUnique: jest.fn(async () => ({ id: 'a', companyId: 'legacy-a' })) },
    company: { findUnique: jest.fn(async () => ({ regimeTributario: 'SIMPLES' })) },
    companyFirmAccess: { findUnique: jest.fn(async () => ({ status: 'ACTIVE', role: 'ACCOUNTANT' })) },
    companyRotina: { findMany: jest.fn(async ({ where }) => rows.filter(r => r.portalClientId === where.portalClientId)), upsert: jest.fn(async ({ create, update }) => { const old = rows.find(r => r.rotina === create.rotina && r.portalClientId === create.portalClientId); if (old) Object.assign(old, update); else rows.push(create); }) },
    appSetting: { findUnique: jest.fn(async ({ where }) => settings.get(where.key) || null), create: jest.fn(async ({ data }) => settings.set(data.key, data)), upsert: jest.fn(async ({ create }) => settings.set(create.key, create)) },
    $queryRaw: jest.fn(),
  };
  db.$transaction = jest.fn(fn => fn(db));
  return db;
}

test.each(['SIMPLES','LUCRO_PRESUMIDO','LUCRO_REAL'])('adesão documental independente em %s',async regime=>{const db=database();db.company.findUnique.mockResolvedValue({regimeTributario:regime});const before=await lerAutomacaoEmpresa(db,'a');const input={expectedRevision:before.revision,requestId:'coleta-adesao',coletaDocumentalAdn:{enabled:true}};const result=await salvarAutomacaoEmpresa(db,'a','user',input);expect(result.coletaDocumentalAdn.enabled).toBe(true);expect(result.cicloSimples).toEqual(before.cicloSimples);expect(result.rotinas).toEqual(before.rotinas);expect(db.companyRotina.upsert).not.toHaveBeenCalled();expect(await salvarAutomacaoEmpresa(db,'a','user',input)).toEqual(result);expect(db.appSetting.create).toHaveBeenCalledTimes(1);});
test('revogação de acesso recusa seleção sem escrita',async()=>{const db=database();const before=await lerAutomacaoEmpresa(db,'a');db.user.findUnique.mockResolvedValue({status:'inactive'});await expect(salvarAutomacaoEmpresa(db,'a','user',{expectedRevision:before.revision,requestId:'coleta-revogada',coletaDocumentalAdn:{enabled:true}})).rejects.toMatchObject({status:403});expect(db.appSetting.create).not.toHaveBeenCalled();});

import { executarConsultaAutomatica, conferirModoConsultaDespacho } from '../ConsultaPagamentoAutomaticaService.js';
jest.mock('../../../../infrastructure/db/prisma.js', () => ({ prisma: {} }));

const dia = '2026-12-16T14:00:00Z';
beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(dia)));
afterEach(() => jest.useRealTimers());
function cenario(campo = {}, data = dia) {
  const guia = { id: 'g', portalClientId: 'e', status: 'PROCESSED', hash: 'h', updatedAt: new Date(dia),
    vencimento: new Date('2026-12-14T00:00:00Z'), ...campo };
  const registros = new Map();
  const feriados = [];
  const db = {
    appSetting: {
      findUnique: async ({where}) => registros.get(where.key),
      create: async ({data}) => registros.set(data.key, data),
      update: async ({where,data}) => registros.set(where.key,data),
    },
    guide: { findUnique: async () => guia },
    parcela: { findFirst: async () => ({ id:'p', guiaId: null, origem:'DOCUMENTO', vencimento: guia.vencimento, portalClientId:'e' }) },
    portalClient: {findUnique: async () => ({municipio:'Curitiba'})},
    feriado: {findMany: async () => feriados},
    $transaction: fn => fn(db),
  };
  const executar = jest.fn(async () => ({ pago:false, negativaConfirmada:true }));
  const input = {scheduledAt:data, guideId:'g', companyId:'e'};
  return {db, guia, feriados, registros, executar, input, iniciar: () => executarConsultaAutomatica(input,executar,db)};
}
test.each([
  ['D+1',{vencimento:new Date('2026-12-15Z')}],
  ['após janela',{vencimento:new Date('2026-12-11Z')}],
  ['recalculada',{extracted:{recalculoGuia:{guiaId:'g',recalculadoEm:dia}}}],
  ['paga',{paymentStatus:'PAID'}],
  ['empresa divergente',{portalClientId:'outra'}],
])('legado sem acompanhamento não reserva em %s', async (_,dados) => {
  const c = cenario(dados);
  await c.iniciar();
  expect(c.executar).not.toHaveBeenCalled();
  expect(c.registros.size).toBe(0);
});
test('D+2 útil, uma reserva por guia',async () => {
  const c = cenario();
  await c.iniciar();
  await c.iniciar();
  expect(c.executar).toHaveBeenCalledTimes(1);
});
test('agenda obsoleta não consome reserva',async () => {
  const c = cenario({},'2026-12-15T14:00:00Z');
  await c.iniciar();
  expect(c.registros.size).toBe(0);
});
test('recálculo após a reserva bloqueia despacho',async () => {
  const c=cenario();
  c.executar.mockImplementation(async () => {
    c.guia.extracted={recalculoGuia:{guiaId:'g',recalculadoEm:dia}};
    await conferirModoConsultaDespacho(c.db,{portalClientId:'e'});
  });
  await expect(c.iniciar()).rejects.toMatchObject({code:'AUTOMACAO_EMPRESA_AGENDA_ALTERADA'});
});
test('parcela direta sem guia respeita o dia útil',async () => {
  const c=cenario({vencimento:new Date('2026-12-15Z')});
  c.input.guideId=null;
  c.input.parcelaId='p';
  await c.iniciar();
  expect(c.executar).not.toHaveBeenCalled();
});
test('ação explícita não depende da janela',async () => {
  const c=cenario({},null);
  await c.iniciar();
  expect(c.executar).toHaveBeenCalledTimes(1);
  expect(c.registros.size).toBe(0);
});

test('feriado municipal adia D+2 e não consome a reserva',async()=>{
  const c = cenario();
  c.feriados.push({data:'2026-12-15', abrangencia:'MUNICIPAL', municipio:'Curitiba'});
  await c.iniciar();
  expect(c.registros.size).toBe(0);
  expect(c.executar).not.toHaveBeenCalled();
  c.input.scheduledAt='2026-12-17T12:00:00Z';
  jest.setSystemTime(new Date(c.input.scheduledAt));
  await c.iniciar();
  expect(c.executar).toHaveBeenCalledTimes(1);
});

jest.mock('../../../guides/autorizarPagamentoEmpresa.js',()=>({autorizarPagamentoAgendado:jest.fn()}));
import { autorizarPagamentoAgendado } from '../../../guides/autorizarPagamentoEmpresa.js';
test('revogação entre reserva e despacho impede transporte legado',async()=>{
  const c=cenario(), transportar=jest.fn();
  autorizarPagamentoAgendado.mockRejectedValueOnce(Object.assign(new Error('negado'),{status:403}));
  c.executar.mockImplementation(async()=>{
    await conferirModoConsultaDespacho(c.db,{portalClientId:'e',despacho:true});
    transportar();
  });
  await expect(c.iniciar()).rejects.toMatchObject({status:403});
  expect(autorizarPagamentoAgendado).toHaveBeenCalledWith(c.db,'e','pagamento');
  expect(transportar).not.toHaveBeenCalled();
});

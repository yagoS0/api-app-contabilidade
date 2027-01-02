jest.mock('../../../composition/grupoEstabelecimentosPgdas.js',()=>({exigirGrupoEstabelecimentos:jest.fn(),persistenciaSnAtiva:jest.fn(()=>false)}));
import {exigirGrupoEstabelecimentos} from '../../../composition/grupoEstabelecimentosPgdas.js';
import {conferirExecucao} from '../OperationsExecution.js';
import {prepararSimplesConsistente} from '../../notas/apuracao/v2/PreparacaoAutomaticaSimples.js';
beforeEach(()=>{jest.clearAllMocks();exigirGrupoEstabelecimentos.mockRejectedValue(Object.assign(Error('Confirme grupo'),{code:'GRUPO_CONFIRMACAO_NECESSARIA'}));});
test('execução de lote não ultrapassa guarda quando composição é omitida',async()=>{
  await expect(conferirExecucao({}, {companyId:'p1',competencia:'2026-10',userId:'u'},'')).rejects.toMatchObject({code:'GRUPO_CONFIRMACAO_NECESSARIA'});
  expect(exigirGrupoEstabelecimentos).toHaveBeenCalledWith(expect.objectContaining({portalClientId:'p1',autorId:'u'}),{});
});
test('preparação automática não consulta fontes antes da recusa de grupo',async()=>{
  const getDados=jest.fn();
  await expect(prepararSimplesConsistente({portalClientId:'p1',competencia:'2026-10'},{db:{},getDados})).rejects.toMatchObject({code:'GRUPO_CONFIRMACAO_NECESSARIA'});
  expect(getDados).not.toHaveBeenCalled();
});

jest.mock('../../composition/coletaDocumentalAdn.js',()=>({executarColetaDocumentalAdn:jest.fn()}));
jest.mock('../runRoutineLoop.js',()=>({runRoutineLoop:jest.fn()}));
import { executarColetaDocumentalAdn } from '../../composition/coletaDocumentalAdn.js';
import { runRoutineLoop } from '../runRoutineLoop.js';
import { runColetaDocumentalAdnWorkerOnce, runColetaDocumentalAdnWorkerLoop } from '../coletaDocumentalAdnWorker.js';
test('worker usa agenda própria independente sem chamar ciclo fiscal',()=>{runColetaDocumentalAdnWorkerLoop();expect(runRoutineLoop).toHaveBeenCalledWith({worker:'COLETA_DOCUMENTAL_ADN_WORKER_ENABLED',routines:['coleta_documental_adn'],independent:true,run:runColetaDocumentalAdnWorkerOnce});const options={scheduledAt:'fixture',assertActive:jest.fn()};runColetaDocumentalAdnWorkerOnce(options);expect(executarColetaDocumentalAdn).toHaveBeenCalledWith(options);});

import { executarColetaDocumentalAdn } from '../composition/coletaDocumentalAdn.js';
import { runRoutineLoop } from './runRoutineLoop.js';

export const runColetaDocumentalAdnWorkerOnce = options => executarColetaDocumentalAdn(options);
export function runColetaDocumentalAdnWorkerLoop() {
  return runRoutineLoop({ worker: 'COLETA_DOCUMENTAL_ADN_WORKER_ENABLED', routines: ['coleta_documental_adn'], independent: true, run: runColetaDocumentalAdnWorkerOnce });
}

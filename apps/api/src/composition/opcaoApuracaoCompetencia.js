import { createHash } from 'node:crypto';
import { prisma } from '../infrastructure/db/prisma.js';
import { acquireGuideLease } from '../application/guides/GuideLockService.js';
import { criarConsultaOpcao, criarConfirmacaoOpcao, exigirOpcaoCompativel } from '../modules/fiscal/publicOpcaoApuracao.js';
import { lerConsultaOpcao, lerOpcaoPersistida, transacionarOpcao } from '../modules/fiscal/infrastructure/prisma/opcaoApuracaoCompetencia.js';
export async function comReservaOpcao(entrada, executar) {
  const lease = await acquireGuideLease(`apuracao-calculo:${entrada.portalClientId}:${entrada.competencia}`);
  if (!lease) throw Object.assign(new Error('Há uma operação em andamento nesta competência. Aguarde antes de continuar.'), { code: 'OPCAO_EXECUCAO_PENDENTE', status: 409 });
  try { return await executar(lease); } finally { await lease.release(); }
}
export const resolverOpcaoDaCompetencia = (entrada, db = prisma) => lerOpcaoPersistida(db, entrada);
export async function exigirOpcaoDaCompetencia(entrada, db = prisma, informado) {
  const opcao = await resolverOpcaoDaCompetencia(entrada, db);
  exigirOpcaoCompativel(opcao, informado);
  return opcao;
}
export const consultarOpcaoDaCompetencia = criarConsultaOpcao({ ler: e => prisma.$transaction(tx => lerConsultaOpcao(tx, e), { isolationLevel: 'RepeatableRead' }) });
export const confirmarOpcaoDaCompetencia = criarConfirmacaoOpcao({ transacionar: transacionarOpcao(prisma, comReservaOpcao),
  hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), agora: () => new Date().toISOString() });

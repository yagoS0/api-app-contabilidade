import { conferirRevisaoCadastro, planejarAtualizacaoRegimeHistorico } from '../../domain/planejarAtualizacaoRegimeHistorico.js';

// O chamador coordena a transação Serializable com as demais escritas cadastrais.
export async function prepararAtualizacaoRegimeHistorico(tx, companyId, entrada) {
  const atual = await tx.company.findUnique({ where: { id: companyId }, select: { id: true, updatedAt: true } });
  const cadastroConferido = conferirRevisaoCadastro(atual, entrada);
  const atuais = entrada.regimeHistorico == null ? [] : await tx.regimeHistorico.findMany({ where: { companyId } });
  const assinatura = rows => JSON.stringify(rows.map(r => [r.id, new Date(r.updatedAt).toISOString()]).sort((a, b) => a[0].localeCompare(b[0])));
  const historicoConferido = Array.isArray(entrada.expectedRegimeHistorico);
  if (entrada.regimeHistorico != null && historicoConferido && assinatura(atuais) !== assinatura(entrada.expectedRegimeHistorico)) throw Object.assign(new Error('Histórico alterado. Reabra o cadastro.'), { code: 'COMPANY_CADASTRO_CONFLITO', status: 409 });
  return planejarAtualizacaoRegimeHistorico({ atuais, propostos: entrada.regimeHistorico, revisaoConferida: cadastroConferido && historicoConferido });
}

export async function aplicarAtualizacaoRegimeHistorico(tx, companyId, plano) {
  const exigirUma = result => {
    if (result.count !== 1) throw Object.assign(new Error('Histórico alterado. Reabra o cadastro.'), { code: 'COMPANY_CADASTRO_CONFLITO', status: 409 });
  };
  for (const row of plano.excluir) exigirUma(await tx.regimeHistorico.deleteMany({ where: { companyId, id: row.id, updatedAt: row.updatedAt } }));
  for (const row of plano.atualizar) exigirUma(await tx.regimeHistorico.updateMany({ where: { companyId, id: row.id, updatedAt: row.updatedAt }, data: row.data }));
  if (plano.criar.length) await tx.regimeHistorico.createMany({ data: plano.criar.map(row => ({ ...row, companyId })) });
}

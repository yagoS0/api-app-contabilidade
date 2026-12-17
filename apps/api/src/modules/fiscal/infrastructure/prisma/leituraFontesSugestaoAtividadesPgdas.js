import { createHash } from 'node:crypto';
import { interpretarContextoMensalFs12 } from '../../domain/contextoMensalFs12.js';
import { lerOpcaoPersistida } from './opcaoApuracaoCompetencia.js';
import { identificarDeclaracaoNoIndice } from '../../domain/evidenciaDocumentalPgdas.js';
import { validarCalculoConfirmado } from '../../../../application/notas/apuracao/v2/CalculoConfirmado.js';

// Leitura interna chamada somente depois da autorização do fechamento. Não faz
// sync, recuperação com escrita, consulta fiscal ou promoção de histórico órfão.
export async function lerFontesSugestaoAtividadesPgdas(db, { portalClientId, competencia }) {
  const portal = await db.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, cnpj: true, companyId: true } });
  if (!portal || portal.id !== portalClientId) return { motivo: 'EMPRESA_NAO_IDENTIFICADA' };
  const circular = await db.companyMonthlyCircular.findFirst({
    where: { portalClientId, competencia: { lt: competencia }, pgdasNumeroDeclaracao: { not: null } },
    orderBy: { competencia: 'desc' },
    select: { id: true, portalClientId: true, competencia: true, pgdasNumeroDeclaracao: true,
      pgdasDeclaracaoFileId: true, serproSyncStatus: true, serproLastSyncAt: true, metadata: true },
  });
  if (!circular) return { motivo: 'DECLARACAO_ANTERIOR_AUSENTE' };
  if (circular.portalClientId !== portalClientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(circular.competencia)
    || circular.competencia >= competencia) return { motivo: 'IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA' };
  const pa = circular.competencia;
  const [company, snapshots, historico, atual, anterior, catalogo, consulta] = await Promise.all([
    portal.companyId ? db.company.findUnique({ where: { id: portal.companyId }, select: { id: true, dataAbertura: true, updatedAt: true,
      regimeHistorico: { select: { id: true, companyId: true, regime: true, vigenciaInicio: true, vigenciaFim: true, updatedAt: true } } } }) : null,
    db.apuracaoSnapshot.findMany({ where: { portalClientId, competencia: { gte: pa, lt: competencia } },
      select: { portalClientId: true, competencia: true, estado: true, numeroDeclaracao: true,
        idempotencyKey: true, simulacaoSerpro: true, atividadesEscolhidas: true, folhaMensal12: true, createdAt: true } }),
    db.appSetting.findMany({ where: { key: { startsWith: `pgdas_historico:${portalClientId}:${pa}:` } },
      orderBy: { key: 'asc' }, take: 101, select: { key: true, value: true } }),
    lerOpcaoPersistida(db, { portalClientId, competencia }),
    lerOpcaoPersistida(db, { portalClientId, competencia: pa }),
    db.atividadePgdasd.findMany({ where: { vigenciaInicio: { lte: new Date(`${pa}-01T00:00:00Z`) },
      OR: [{ vigenciaFim: null }, { vigenciaFim: { gte: new Date(`${competencia}-01T00:00:00Z`) } }] }, orderBy: { idAtividade: 'asc' } }),
    db.appSetting.findFirst({ where: { key: { startsWith: `pgdas_indice_documental:${encodeURIComponent(portalClientId)}:${pa}:` } },
      orderBy: [{ createdAt: 'desc' }, { key: 'desc' }], select: { value: true } }),
  ]);
  const id = circular.metadata?.pgdasHistoricoId;
  const revisoes = historico.filter(r => r.value?.companyId === portalClientId && r.value?.competencia === pa
    && r.key === `pgdas_historico:${portalClientId}:${pa}:${r.value.id}`);
  const vigente = revisoes.find(r => r.value.id === id);
  const numero = String(circular.pgdasNumeroDeclaracao || '');
  let indice;
  try {
    indice = identificarDeclaracaoNoIndice(circular.metadata?.declarationIndexResponse,
      { competencia: pa, contribuinteCnpj: portal.cnpj });
  } catch { /* Ausência/ambiguidade do índice não comprova a versão vigente. */ }
  const prova = consulta?.value;
  const provaCompativel = prova?.versao === 1 && prova.portalClientId === portalClientId && prova.competencia === pa
    && prova.cnpj === String(portal.cnpj || '').replace(/\D/g, '') && prova.servico === 'CONSDECLARACAO13' && prova.atorId;
  const provaMaisAntiga = Number.isFinite(new Date(prova?.consultadoEm).getTime())
    && Number.isFinite(new Date(circular.serproLastSyncAt).getTime())
    && new Date(prova.consultadoEm).getTime() < new Date(circular.serproLastSyncAt).getTime();
  const conflito = (!indice?.confirmada && !(provaCompativel && prova.numeroDeclaracao === numero))
    || (indice?.confirmada && indice.numeroDeclaracao !== numero)
    || (prova && (!provaCompativel || (prova.numeroDeclaracao !== numero && !provaMaisAntiga)))
    || historico.length > 100 || circular.serproSyncStatus !== 'SUCCESS'
    || snapshots.some(s => s.portalClientId !== portalClientId || ['transmitindo', 'erro_transmissao'].includes(s.estado)
      || (s.numeroDeclaracao && (s.competencia !== pa || String(s.numeroDeclaracao) !== numero)))
    || (id && (!vigente || String(vigente.value.numeroDeclaracao) !== numero))
    || (!id && revisoes.some(r => String(r.value.numeroDeclaracao) !== numero));
  const regime = periodo => company?.id === portal.companyId
    ? interpretarContextoMensalFs12(company, periodo).regimeDoPeriodo?.tipo : null;
  const contextoCompativel = regime(pa) === 'SIMPLES_NACIONAL' && regime(competencia) === 'SIMPLES_NACIONAL'
    && atual.comprovada === true && anterior.comprovada === true && atual.valor === anterior.valor;
  const fonte = { portalClientId, cnpj: portal.cnpj, competencia: pa, numeroDeclaracao: numero,
    id: id || circular.id, metadata: circular.metadata,
    storageKey: circular.pgdasDeclaracaoFileId || vigente?.value.declaracaoFileId || null };
  let formularioTransmitido = null;
  // A versão oficial selecionada prevalece: formulário local de outra declaração
  // nunca é usado como referência da versão corrente; nesse caso resta o extrato.
  const snapshot = snapshots.find(s => s.competencia === pa && s.estado === 'transmitida' && String(s.numeroDeclaracao) === numero);
  const cadastro = snapshot && db.cadastroFiscal?.findUnique ? await db.cadastroFiscal.findUnique({ where: { portalClientId }, select: { updatedAt: true } }) : null;
  try {
    if (snapshot && contextoCompativel && !conflito && company?.updatedAt && cadastro?.updatedAt
      && new Date(company.updatedAt) <= new Date(snapshot.createdAt) && new Date(cadastro.updatedAt) <= new Date(snapshot.createdAt)) {
      const vinculo = validarCalculoConfirmado(snapshot, { portalClientId, competencia: pa, calculoId: snapshot.idempotencyKey });
      const entrega = snapshot.simulacaoSerpro?._portalTransmissao;
      const provaEntrega = entrega?.evidencia;
      const cnpj = String(portal.cnpj || '').replace(/\D/g, '');
      if (entrega?.resultado === 'TRANSMITIDA' && provaEntrega?.origem === 'ALTAN'
        && provaEntrega.numeroDeclaracao === numero && provaEntrega.competencia === pa
        && String(provaEntrega.contribuinteCnpj || '').replace(/\D/g, '') === cnpj
        && String(vinculo.contribuinteCnpj || '').replace(/\D/g, '') === cnpj
        && !vinculo.formulario.grupoEstabelecimentos) formularioTransmitido = vinculo.formulario;
    }
  } catch { /* Legado sem vínculo íntegro conserva fallback documental. */ }
  return { fonte, catalogo, contextoCompativel, formularioTransmitido,
    motivo: conflito ? 'REVISAO_DOCUMENTAL_INCONCLUSIVA' : null,
    revisao: createHash('sha256').update(JSON.stringify({ portal, circular, company, cadastro, snapshots, historico, atual, anterior, catalogo, consulta })).digest('hex') };
}

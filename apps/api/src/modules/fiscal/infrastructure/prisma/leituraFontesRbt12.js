import { createHash } from 'node:crypto';
import { janelaRbt12 } from '../../domain/composicaoHistoricaRbt12.js';
import { politicaCalculoSimples } from '../../domain/politicaCalculoSimples.js';
import { interpretarContextoMensalFs12 } from '../../domain/contextoMensalFs12.js';
import { lerOpcaoPersistida } from './opcaoApuracaoCompetencia.js';
import { chaveManualRbt12, manualRbt12DoEscopo } from '../../domain/composicaoManualRbt12.js';
import { lerDecisoesRbt12 } from './decisaoComposicaoRbt12.js';

// Somente SELECTs. IDs do histórico e chaves documentais nunca vêm da requisição.
export async function lerFontesRbt12(db, { portalClientId, competencia }) {
  const janela = janelaRbt12(competencia);
  const portal = await db.portalClient.findUnique({ where: { id: portalClientId }, select: { id: true, companyId: true, cnpj: true } });
  if (!portal || portal.id !== portalClientId) return null;
  const company = portal.companyId ? await db.company.findUnique({ where: { id: portal.companyId }, select: { id: true, dataAbertura: true,
    regimeHistorico: { select: { id: true, companyId: true, regime: true, vigenciaInicio: true, vigenciaFim: true, updatedAt: true } } } }) : null;
  const contexto = company && company.id === portal.companyId ? interpretarContextoMensalFs12(company, competencia) : null;
  const opcao = await lerOpcaoPersistida(db, { portalClientId, competencia });
  const manual = manualRbt12DoEscopo((await db.appSetting.findUnique({ where: { key: chaveManualRbt12({ portalClientId, competencia }) } }))?.value,
    { portalClientId, competencia, companyId: portal.companyId });
  const periodo = { gte: janela[0], lte: competencia };
  const [circulares, snapshots, historico, notas] = await Promise.all([
    db.companyMonthlyCircular.findMany({ where: { portalClientId, competencia: periodo }, orderBy: { competencia: 'desc' },
      select: { id: true, competencia: true, pgdasNumeroDeclaracao: true, pgdasDeclaracaoFileId: true, serproSyncStatus: true, metadata: true } }),
    db.apuracaoSnapshot.findMany({ where: { portalClientId, competencia: periodo },
      select: { competencia: true, estado: true, numeroDeclaracao: true } }),
    db.appSetting.findMany({ where: { OR: [...janela, competencia].map(pa => ({ key: { startsWith: `pgdas_historico:${portalClientId}:${pa}:` } })) },
      orderBy: { key: 'asc' }, take: 501, select: { key: true, value: true } }),
    db.portalInvoice.findMany({ where: { clientId: portalClientId, papel: 'EMIT', statusEfetivo: 'autorizada',
      competencia: { gte: new Date(`${janela[0]}-01T00:00:00Z`), lt: new Date(`${competencia}-01T00:00:00Z`) } },
      select: { id: true, competencia: true, total: true }, orderBy: { id: 'asc' }, take: 10001 }),
  ]);
  const fontes = [];
  for (const c of circulares) {
    if (!c.pgdasNumeroDeclaracao) continue;
    const snap = snapshots.find(s => s.competencia === c.competencia);
    const idAtual = c.metadata?.pgdasHistoricoId;
    const registros = historico.slice(0, 500).filter(r => r.value?.companyId === portalClientId && r.value?.competencia === c.competencia
      && r.key === `pgdas_historico:${portalClientId}:${c.competencia}:${r.value.id}`).map(r => r.value);
    const atualHistorico = registros.find(r => r.id === idAtual && String(r.numeroDeclaracao) === String(c.pgdasNumeroDeclaracao));
    const numeroTexto = c.metadata?.dados?.numeroDeclaracao;
    const inconclusiva = c.serproSyncStatus !== 'SUCCESS' || ['transmitindo', 'erro_transmissao'].includes(snap?.estado)
      || (snap?.numeroDeclaracao && String(snap.numeroDeclaracao) !== String(c.pgdasNumeroDeclaracao))
      || (numeroTexto && String(numeroTexto) !== String(c.pgdasNumeroDeclaracao));
    fontes.push({ id: idAtual || c.id, competencia: c.competencia, numeroDeclaracao: String(c.pgdasNumeroDeclaracao),
      situacao: inconclusiva ? 'INCONCLUSIVA' : 'VIGENTE', portalClientId, cnpj: String(portal.cnpj || '').replace(/\D/g, ''),
      rawText: c.metadata?.parsedPgdas?.rawText || null, metadata: c.metadata || null,
      storageKey: c.pgdasDeclaracaoFileId || atualHistorico?.declaracaoFileId || null });
    for (const r of registros) {
      if (r.id === idAtual) continue;
      fontes.push({ id: r.id, competencia: c.competencia, numeroDeclaracao: String(r.numeroDeclaracao || ''), situacao: 'SUBSTITUIDA' });
    }
  }
  // Histórico órfão não comprova vigência; permanece consultável sem promover totais agregados.
  for (const r of historico.slice(0, 500)) {
    const v = r.value;
    if (v?.companyId !== portalClientId || ![...janela, competencia].includes(v.competencia)
      || r.key !== `pgdas_historico:${portalClientId}:${v.competencia}:${v.id}` || fontes.some(f => f.id === v.id)) continue;
    fontes.push({ id: v.id, competencia: v.competencia, numeroDeclaracao: String(v.numeroDeclaracao || ''), situacao: 'INCONCLUSIVA' });
  }
  const abertura = company && company.id === portal.companyId && company.dataAbertura && !Number.isNaN(new Date(company.dataAbertura).getTime())
    ? new Date(company.dataAbertura).toISOString().slice(0, 10) : null;
  const leitura = { fontes, abertura, manual, contextoTributario: { empresaId: contexto?.empresaId || null,
    inicioAtividade: contexto?.inicioAtividade || null, regimeDoPeriodo: contexto?.regimeDoPeriodo?.tipo || null,
    opcao: opcao.comprovada ? opcao.valor : null, opcaoRevisao: opcao.comprovada ? opcao.revisao : null },
    limitado: historico.length > 500, notasLimitadas: notas.length > 10000,
    notas: notas.slice(0, 10000).map(n => ({ id: n.id, pa: new Date(n.competencia).toISOString().slice(0, 7), total: n.total == null ? null : Number(n.total) })) };
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  // O produtor PGDAS usa nova key por conteúdo; não é garantia contra adulteração externa do storage.
  const material = { versao: 1, portalClientId, competencia, cnpj: String(portal.cnpj || '').replace(/\D/g, ''),
    ...(manual ? { manual: [manual.revisao, manual.companyId, manual.autorId, manual.registradoEm,
      manual.serie.map(m => [m.pa, m.valorInternoCentavos, m.valorExternoCentavos]).sort((a, b) => a[0].localeCompare(b[0]))] } : {}),
    abertura, contextoTributario: leitura.contextoTributario, limitado: leitura.limitado, notasLimitadas: leitura.notasLimitadas,
    vigencias: (company?.regimeHistorico || []).map(h => [h.id, h.companyId, h.regime, h.vigenciaInicio, h.vigenciaFim]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    fontes: fontes.map(f => [f.id, f.competencia, f.numeroDeclaracao, f.situacao, f.storageKey || null, digest(f.rawText || '')].concat(f.metadata?.dados || f.metadata?.rawPayload ? [digest([f.metadata?.dados, f.metadata?.rawPayload])] : []))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
  // Contextos efetivamente alterados invalidam confirmações dependentes na próxima ação;
  // nenhuma escrita/revisão histórica é produzida por esta leitura.
  const politica = politicaCalculoSimples({ competencia, inicioAtividade: contexto?.inicioAtividade || null });
  if (politica.competencias.length !== 12 || competencia >= '2027-01') material.politicaCalculo = politica;
  leitura.fontesDocumentoPa = material.fontes.filter(f => f[1] === competencia);
  leitura.manifesto = digest(material);
  leitura.manifestoSemDocumentoPa = digest({ ...material, fontes: material.fontes.filter(f => f[1] !== competencia) });
  leitura.manifestoFontes = leitura.manifesto;
  leitura.decisoes = await lerDecisoesRbt12(db, { portalClientId, competencia });
  // Sem decisão, manter a identidade das evidências legadas. Com decisão, as
  // revisões entram na identidade já revalidada pelos consumidores fiscais.
  if (leitura.decisoes.atuais.length) {
    leitura.manifesto = digest([leitura.manifesto, leitura.decisoes.atuais]);
    leitura.manifestoSemDocumentoPa = digest([leitura.manifestoSemDocumentoPa, leitura.decisoes.atuais]);
  }
  return leitura;
}

import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { InternalLink } from '../../components/ui/InternalLink';
import { companyTabPath } from '../companies/detail/lib/rotasDaEmpresa';
import { operationMoney as money, operationInstant, readCalculationDetails } from './operationsDetails';
import { operationsReadQueue } from './operationsReadQueue';
import { formatarCentavosFs12 } from '../apuracao/lib/fs12Formulario';

const guideDocumentState = g => ({ PROCESSED: 'Disponível', ERROR: 'Erro de processamento', NEEDS_REVIEW: 'Em conferência', PROCESSING: 'Em processamento', VAZIO: g.vazioPor && g.vazioEm ? 'Dispensado' : 'Ausência registrada', DOCUMENTO_NAO_ARRECADATORIO: 'Documento não arrecadatório' })[g.status] || 'A verificar';

const canOpenDocument = (item, tipo) => (item?.podeAbrirDocumentos?.[tipo] ?? item?.documentos?.[tipo]) === true;
const documentState = (item, tipo) => !item ? 'Indisponível' : item.documentos?.[tipo] === true ? 'Disponível' : item.documentos?.[tipo] === false ? 'Indisponível' : 'Disponibilidade não verificada';

const evidenceSources = { snapshot: 'Cálculo salvo', auditoria: 'Auditoria de notas', history: 'Histórico PGDAS' };
const auditReasons = {
  SEM_NOTAS: 'Sem notas no conjunto desta verificação; não comprova ausência de movimento.',
  EMPRESA_SEM_CODIGOS_CADASTRADOS: 'Empresa sem códigos de serviço cadastrados para esta verificação.',
  NENHUMA_NOTA_AVALIAVEL: 'Nenhuma nota possui os dados necessários para esta verificação.',
};

export function CalculationEvidence({ details, fs12 }) {
  if (!details) return <h3 role="status" tabIndex={0} data-modal-autofocus>Lendo cálculo e auditoria salvos…</h3>;
  const snapshot = details.snapshot?.value, audit = details.auditoria?.value;
  // The history DTO has no calculation revision key. Do not join by declaration
  // number/date/current flag: reopening and recalculation preserve old identifiers.
  const history = details.history?.value;
  return <>
    <h3 tabIndex={0} data-modal-autofocus>Fontes da conferência</h3>
    <dl className="operacoes-checklists operacoes-evidencias-fontes">
      {Object.entries(evidenceSources).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{!details[key] ? 'Não consultado nesta conferência' : details[key].error ? 'Indisponível · erro de leitura' : details[key].value ? (key === 'history' && details[key].value.limitado ? 'Disponível parcialmente · histórico limitado' : 'Disponível para conferência') : 'Sem evidência salva disponível'}</dd></div>)}
    </dl>
    {Object.entries(details).filter(([, source]) => source.error).map(([key, source]) => <p role="alert" key={key}>Leitura de {({ snapshot: 'cálculo salvo', auditoria: 'auditoria de notas', history: 'histórico PGDAS' })[key]}: {source.error}. Atualize a conferência ou abra a empresa para verificar.</p>)}
    <h3>Cálculo e retorno salvos</h3>
    <dl className="operacoes-checklists">
      <div><dt>Faturamento interno salvo</dt><dd>{money(snapshot?.receitaInterna)}</dd></div>
      <div><dt>Faturamento externo salvo</dt><dd>{money(snapshot?.receitaExterna)}</dd></div>
      <div><dt>Cálculo simulado salvo</dt><dd>{money(snapshot?.dasSimuladoSerpro)}</dd></div>
      <div><dt>Estado do cálculo salvo</dt><dd>{({ aberta: 'Aberta', calculada: 'Calculada', fechada: 'Fechada', revisada: 'Revisada', transmitida: 'Transmitida', erro_transmissao: 'Erro de transmissão' })[snapshot?.estado] || snapshot?.estado || 'Não disponível'}</dd></div>
      <div><dt>Declaração do snapshot</dt><dd>{snapshot?.numeroDeclaracao || 'Não registrada'}</dd></div>
      <div><dt>Retorno salvo da transmissão SERPRO</dt><dd>{money(snapshot?.dasRetornadoSerpro)}</dd></div>
      <div><dt>Data salva da transmissão</dt><dd>{operationInstant(snapshot?.transmitidoEm)}</dd></div>
      <div><dt>Correspondência do extrato com esta revisão</dt><dd>A verificar</dd></div>
    </dl>
    <p>Valor zero salvo não significa dispensa de obrigação. Valor não disponível não equivale a zero.</p>
    {fs12 && <details>
      <summary>Folha manual vigente · revisão {fs12.revisao || 'não confirmada'}</summary>
      <p>Declaração manual do contador. Esta série vigente não comprova, sozinha, vínculo com um cálculo anterior nem ausência de movimento.</p>
      {fs12.situacao === 'CONFIRMADA' && Array.isArray(fs12.serie) && fs12.serie.length > 0
        ? <dl>{fs12.serie.map(month => <div key={month.mes}><dt>{month.mes}</dt><dd>{formatarCentavosFs12(month.valorCentavos) ?? '—'}</dd></div>)}</dl>
        : <p>Folha ainda não confirmada para este contexto. Confira os meses exigidos no preparo do cálculo.</p>}
    </details>}
    <p>O estado salvo não comprova uma transmissão atual. Na apuração da empresa, confira a origem e a evidência fiscal; DAS, extrato e pagamento são acompanhados separadamente. Recuperar documentos não retransmite a declaração.</p>
    <h3>Extratos salvos</h3>
    <p>Extrato sem vínculo comprovado com a revisão do cálculo. Número da declaração e valores iguais não comprovam correspondência. O retorno salvo pode pertencer à transmissão anterior quando o cálculo foi reaberto ou recalculado.</p>
    {history && <>
      {(history.declaracaoDiferenteDaInterna || history.entregaSemTransmissaoInterna || history.mudancaDetectada) && <p role="alert">O histórico indica mudança ou divergência de declaração. Confira as versões na apuração da empresa.</p>}
      {history.versoes.length > 0 && <div className="operacoes-tabela-scroll" role="region" aria-label="Extratos salvos, sem conciliação de revisão" tabIndex={0}><table className="operacoes-tabela"><thead><tr><th>Declaração / versão</th><th>Imposto do extrato salvo</th><th>Origem</th><th>Consulta</th><th>Registro</th></tr></thead><tbody>{history.versoes.map((v, i) => <tr key={`${v.id || 'legado'}-${i}`}><td>{v.numeroDeclaracao || 'Não registrada'}<br />{v.id || 'Versão não identificada'}</td><td>{money(v.dasTotal)}</td><td>{v.origem || 'Não registrada'}</td><td>{operationInstant(v.consultadaEm)}</td><td>{v.atual ? 'Atual na circular' : 'Histórico'}{v.legado ? ' · Legado' : ''}</td></tr>)}</tbody></table></div>}
      {!history.versoes.length && <p>Nenhum extrato salvo disponível.</p>}
      {history.limitado && <p>Histórico limitado pela fonte. Abra a apuração para conferir os documentos disponíveis.</p>}
    </>}
    <h3>Atividades do cálculo salvo</h3>
    {snapshot?.atividadesEscolhidas?.length > 0 && <div className="operacoes-tabela-scroll" role="region" aria-label="Atividades do cálculo salvo" tabIndex={0}><table className="operacoes-tabela"><thead><tr><th>Atividade salva</th><th>Anexo do formulário</th><th>Receita interna / externa</th></tr></thead><tbody>{(Array.isArray(snapshot?.atividadesEscolhidas) ? snapshot.atividadesEscolhidas : []).map((activity, i) => <tr key={i}><td>{activity.descricao || activity.idAtividade || 'Não informado'}</td><td>{activity.anexoImplicito ?? 'Não registrado no formulário'}</td><td>{money(activity.valorInterno)} / {money(activity.valorExterno)}</td></tr>)}</tbody></table></div>}
    {!snapshot?.atividadesEscolhidas?.length && <p>Atividades/anexo não disponíveis no snapshot. O cadastro atual não substitui o formulário histórico.</p>}
    <h3>Auditoria de notas</h3>
    <p>Auditoria: {audit ? `${audit.totalAchados ?? 'A verificar'} achados · ${audit.foraDaConferencia?.total ?? 'A verificar'} notas fora da conferência` : 'Indisponível; ausência não significa aprovação.'}</p>
    {audit && <div className="operacoes-tabela-scroll" role="region" aria-label="Auditoria da competência" tabIndex={0}><table className="operacoes-tabela"><thead><tr><th scope="col">Verificação</th><th scope="col">Situação da verificação</th><th scope="col">Achados / notas não avaliadas</th><th scope="col">Causa / próximo passo</th></tr></thead><tbody>{[...(audit.perguntas || []), ...(audit.manutencao?.leitura ? [audit.manutencao.leitura] : [])].map(p => <tr key={p.id}><th scope="row">{p.titulo || p.id}</th><td>{({ CONFERIDA: 'Verificação realizada', NAO_CONFERIVEL: 'Sem evidência suficiente para conferir' })[p.situacao] || p.situacao || 'A verificar'}</td><td>{p.achados?.length ?? 'A verificar'} achados / {p.naoAvaliadas?.length ?? 'A verificar'} notas não avaliadas{p.situacao === 'NAO_CONFERIVEL' && <p>Ausência de achados não comprova aprovação.</p>}</td><td>{auditReasons[p.motivo] || p.motivo || (p.achados?.length ? 'Revisar as notas apontadas na auditoria' : 'Conferir evidências da verificação')}</td></tr>)}</tbody></table></div>}
  </>;
}

export function OperationsCalculationDetails({ api, companyId, competencia }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let active = true; setData(null);
    readCalculationDetails(api, companyId, competencia).then(value => { if (active) setData(value); });
    return () => { active = false; };
  }, [api, companyId, competencia]);
  return <CalculationEvidence details={data} />;
}

export function OperationsTransmissionTable({ api, rows, visibleRows, filteredRows = rows, competencia, footerTarget, onDetailChange, onBusyChange }) {
  const [data, setData] = useState({}), [selected, setSelected] = useState({}), [versions, setVersions] = useState({});
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [preview, setPreview] = useState(null);
  const generation = useRef(0), lock = useRef(false);
  const [detail,setDetail]=useState(null),[limits,setLimits]=useState(false);
  const detailTrigger=useRef(null),detailHeading=useRef(null),detailScroll=useRef(null);
  useEffect(()=>{onBusyChange?.(busy);return()=>onBusyChange?.(false);},[busy,onBusyChange]);
  useEffect(()=>{onDetailChange?.(Boolean(detail));if(detail)detailHeading.current?.focus({preventScroll:true});return()=>onDetailChange?.(false);},[detail,onDetailChange]);
  const back=()=>{setDetail(null);requestAnimationFrame(()=>{if(detailScroll.current)detailScroll.current.node.scrollTop=detailScroll.current.top;detailTrigger.current?.focus({preventScroll:true});});};
  const ids = rows.map(r => r.company.companyId).sort().join('|');
  useEffect(() => {
    const run = ++generation.current;
    setDetail(null);setData({}); setSelected({}); setVersions({}); setPreview(null); setMessage(''); setBusy(false); lock.current = false;
    void operationsReadQueue(ids.split('|').filter(Boolean), async companyId => {
        let value;
        try {
          if (!api?.getOperationsTransmissionDocuments) throw Error('Leitura vinculada indisponível nesta conexão.');
          value = await api.getOperationsTransmissionDocuments(companyId, competencia);
          if (generation.current !== run) return;
          if (value?.ok !== true || value.companyId !== companyId || value.competencia !== competencia || !Array.isArray(value.items)
            || value.items.some(i => i.companyId !== companyId || i.competencia !== competencia || !i.releaseId || !i.versionId || !i.calculoId || !i.proofHash || !i.documentos)) throw Error('Identidade ou revisão documental incompatível.');
          const historicalItems = value.historicalItems ?? [];
          if (!Array.isArray(historicalItems) || historicalItems.some(i => i.companyId !== companyId || i.competencia !== competencia ||
            i.origem !== 'HISTORICO' || !i.versionId || i.releaseId != null || i.calculoId != null || i.proofHash != null || !i.documentos)) throw Error('Identidade do histórico incompatível.');
          value = { ...value, items: [...value.items, ...historicalItems] };
          if (api.getCompanyGuides) {
            try {
              const guides = await api.getCompanyGuides(companyId);
              if (!Array.isArray(guides) || guides.some(g=>g.companyId!==companyId || !g.guideId)) throw Error('Identidade das guias incompatível.');
              value = {...value, guides:guides.filter(g=>g.competencia===competencia && !['SUBSTITUIDA','SUBSTITUIDO','SUPERSEDED'].includes(g.status))};
            } catch(error) { value={...value, guideError:error.message}; }
          }
        } catch (e) { value = { error: e.message }; }
        if (generation.current !== run) return;
        setData(old => ({ ...old, [companyId]: { api, competencia, value } }));
    }, { isActive: () => generation.current === run });
    return () => { generation.current++; };
  }, [api, ids, competencia]);
  const sourceFor = id => data[id]?.api === api && data[id]?.competencia === competencia ? data[id].value : null;
  const versionKey = item => `${item.origem || 'EXECUCAO'}:${item.releaseId || ''}:${item.versionId}`;
  const versionLabel = item => item.atual === true ? 'Atual na circular' : item.atual === false ? 'Versão anterior' : 'Atualidade a conferir';
  const current = id => {
    const items = sourceFor(id)?.items || [];
    const explicit = items.find(i => versionKey(i) === versions[id]);
    if (explicit) return explicit;
    const marked = items.filter(i => i.atual === true);
    // Never choose an older linked execution over the current historical record.
    // Ambiguous current versions require an explicit choice in the details.
    return new Set(marked.map(i => i.versionId)).size > 1 ? null : marked[0] || items[0];
  };
  const selection = id => {
    const item = current(id);
    return canOpenDocument(item, 'extrato') ? { companyId: id, competencia, ...(item.origem === 'HISTORICO' ? { origem: 'HISTORICO' } : { releaseId: item.releaseId }), versionId: item.versionId, tipo: 'extrato' } : null;
  };
  const chosen = filteredRows.filter(r => selected[r.company.companyId]).map(r => selection(r.company.companyId)).filter(Boolean);
  const visibleIds = new Set(visibleRows.map(r => r.company.companyId));
  const hidden = chosen.filter(i => !visibleIds.has(i.companyId)).length;
  const eligible = filteredRows.filter(r => selection(r.company.companyId));
  async function download(items, zip) {
    if (lock.current || (items[0]?.guideId ? !api?.fetchGuidePdfBlob : !api?.downloadOperationsTransmissionDocuments)) return;
    const run = generation.current;
    lock.current = true; setBusy(true); setMessage('');
    try {
      const blob = items[0]?.guideId ? await api.fetchGuidePdfBlob(items[0].companyId, items[0].guideId) : await api.downloadOperationsTransmissionDocuments(items, zip);
      if (generation.current !== run) return;
      if (!(blob instanceof Blob) || !blob.size || !(zip ? ['application/zip', 'application/x-zip-compressed'] : ['application/pdf']).includes(blob.type)) throw Error('Arquivo inválido.');
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = zip ? `extratos-${competencia}.zip` : `pgdas-${items[0].tipo}-${competencia}.pdf`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(zip ? 'ZIP entregue ao navegador. Confira resultado.json: arquivos indisponíveis ou recusados tornam o lote parcial.' : 'PDF entregue ao navegador.');
    } catch (e) { if (generation.current === run) setMessage(`Download não confirmado: ${e.message}`); }
    finally { if (generation.current === run) { lock.current = false; setBusy(false); setPreview(null); } }
  }
  return <section aria-label="Declarações transmitidas e documentos vinculados">
    {detail && sourceFor(detail)?.items?.length > 1 && <label>Versão da transmissão<select aria-label={`Versão de ${rows.find(r => r.company.companyId === detail)?.company.razao || detail}`} disabled={busy} value={current(detail) ? versionKey(current(detail)) : ''} onChange={e => { setPreview(null); setSelected(old => ({ ...old, [detail]: false })); setVersions(old => ({ ...old, [detail]: e.target.value })); }}>{!current(detail) && <option value="" disabled>Versão atual ambígua; escolha o documento</option>}{sourceFor(detail).items.map(i => <option key={versionKey(i)} value={versionKey(i)}>{i.numeroDeclaracao} · {versionLabel(i)} · {i.origem === 'HISTORICO' ? 'Histórico sem vínculo' : i.calculoId} · {i.versionId.slice(0, 12)}</option>)}</select></label>}
    {!detail && <div className="operacoes-acoes operacoes-selection-summary"><span>{chosen.length} selecionadas · {hidden} fora da página ou busca atual</span><Button size="sm" variant="secondary" disabled={busy || !chosen.length} onClick={()=>{setSelected({});setPreview(null);}}>Limpar seleção</Button><Button size="sm" variant="secondary" aria-expanded={limits} onClick={()=>setLimits(!limits)}>Limites do download</Button></div>}
    {limits && !detail && <p>Limite de 30 PDFs, 8 MiB por arquivo e 32 MiB por ZIP. Documentos históricos sem vínculo com execução são identificados separadamente. Baixar não consulta o Fisco.</p>}
    {footerTarget ? createPortal(detail?<Button variant="secondary" disabled={busy} onClick={back}>Voltar</Button>:<div className="operacoes-acoes operacoes-transmission-footer"><Button aria-label={`Selecionar elegíveis do filtro (${eligible.length})`} variant="secondary" disabled={busy||!eligible.length} onClick={()=>setSelected(old=>({...old,...Object.fromEntries(eligible.map(r=>[r.company.companyId,true]))}))}>Selecionar filtro ({eligible.length})</Button><Button disabled={busy||!chosen.length||chosen.length>30||!api?.downloadOperationsTransmissionDocuments} onClick={()=>setPreview(chosen.map(i=>({...i})))}>Baixar extratos selecionados ({chosen.length})</Button></div>,footerTarget):detail?<Button variant="secondary" disabled={busy} onClick={back}>Voltar</Button>:<div className="operacoes-acoes operacoes-transmission-footer"><Button aria-label={`Selecionar elegíveis do filtro (${eligible.length})`} variant="secondary" disabled={busy||!eligible.length} onClick={()=>setSelected(old=>({...old,...Object.fromEntries(eligible.map(r=>[r.company.companyId,true]))}))}>Selecionar filtro ({eligible.length})</Button><Button disabled={busy||!chosen.length||chosen.length>30||!api?.downloadOperationsTransmissionDocuments} onClick={()=>setPreview(chosen.map(i=>({...i})))}>Baixar extratos selecionados ({chosen.length})</Button></div>}
    {message && <p role="status">{message}</p>}
    {preview && <div className="operacoes-previa"><h3>Conferir documentos selecionados</h3><ul>{preview.map(i => <li key={i.companyId}>{rows.find(r => r.company.companyId === i.companyId)?.company.razao || i.companyId} · {i.competencia} · versão {i.versionId}</li>)}</ul><p>Somente arquivos armazenados. Acesso e vínculo serão revalidados por item; resultado parcial será identificado no ZIP. Nenhuma consulta paga, transmissão ou envio.</p><div className="operacoes-acoes"><Button disabled={busy} onClick={() => download(preview, true)}>Confirmar download</Button><Button variant="secondary" disabled={busy} onClick={() => setPreview(null)}>Cancelar</Button></div></div>}
    <div hidden={Boolean(detail)} className="operacoes-tabela-scroll" role="region" aria-label="Transmissões vinculadas" tabIndex={0}><table className="operacoes-tabela operacoes-transmission-tabela"><thead><tr><th className="operacoes-coluna-selecao"><label className="operacoes-selecao-alvo"><input type="checkbox" aria-label="Selecionar extratos elegíveis do filtro" disabled={busy || !eligible.length} checked={eligible.length > 0 && eligible.every(r => selected[r.company.companyId])} onChange={e => { setPreview(null); setSelected(old => ({ ...old, ...Object.fromEntries(eligible.map(r => [r.company.companyId, e.target.checked])) })); }} /></label></th><th>Empresa</th><th>Receita transmitida</th><th>Tributos</th><th>Documentos</th><th>Ações</th></tr></thead><tbody>{visibleRows.map(({ company, operation }) => {
      const id = company.companyId, source = sourceFor(id), item = current(id), name = company.razao || company.razaoSocial || company.cnpj;
      const href = `${companyTabPath(id, 'cadastroFiscal')}?competencia=${encodeURIComponent(competencia)}`;
      return <tr key={id}>
        <td className="operacoes-coluna-selecao"><label className="operacoes-selecao-alvo"><input type="checkbox" aria-label={`Selecionar extrato de ${name}`} disabled={busy || !selection(id)} checked={Boolean(selected[id])} onChange={e => { setPreview(null); setSelected(old => ({ ...old, [id]: e.target.checked })); }} /></label></td>
        <th scope="row">{name}<small>{({SIMPLES:'Simples Nacional',PRESUMIDO:'Lucro Presumido',REAL:'Lucro Real'})[operation?.regime] || 'Regime a conferir'}</small><small>{company.cnpj || 'CNPJ não informado'}</small>{operation?.blocked && <p role="alert">{operation.blocked}</p>}{operation?.execution?.message && <p>{operation.execution.message}</p>}{source?.error ? <p role="alert">{source.error}</p> : !source ? <p role="status">Lendo documentos salvos…</p> : !item && !source.items?.length ? <p>Nenhum documento salvo disponível. Confira o histórico na apuração.</p> : null}{source?.unavailable?.length > 0 && <p>{source.unavailable.length} execução(ões) sem vínculo documental comprovado.</p>}{source?.limitado && <p>Histórico limitado; confira os detalhes.</p>}</th>
        <td data-label="Receita transmitida">{money(item?.receitaBruta)}{item && <small>{versionLabel(item)}</small>}{!item && source?.items?.length > 0 && <p role="alert">Versão atual ambígua. Escolha o documento nos detalhes.</p>}{item?.origem === 'HISTORICO' && <small>Histórico · sem vínculo com execução</small>}</td>
        <td><div className="operacoes-guide-tags">{source?.guides?.map(g=><button type="button" key={g.guideId} className={`operacoes-guide-tag ${g.status==='PROCESSED'?'operacoes-guide-tag-valid':g.status==='ERROR'?'operacoes-guide-tag-error':g.status==='NEEDS_REVIEW'?'operacoes-guide-tag-pending':''}`} title={`${g.parcelamentoLabel||g.tipo} · ${guideDocumentState(g)}`} aria-label={`${g.parcelamentoLabel||g.tipo} · ${guideDocumentState(g)}`} disabled={busy || g.status!=='PROCESSED' || !api?.fetchGuidePdfBlob} onClick={()=>download([{companyId:id,guideId:g.guideId,tipo:'guia'}],false)}>{g.parcelamentoLabel||g.tipo}{!['Disponível','Indisponível'].includes(guideDocumentState(g)) && <small>{guideDocumentState(g)}</small>}</button>)}</div>{source?.guideError ? <p role="alert">{source.guideError}</p> : source && !source.error && !Array.isArray(source.guides) ? <p>Leitura de guias indisponível.</p> : source && Array.isArray(source.guides) && !source.guides.length ? <p>Nenhuma guia identificada.</p> : null}</td>
        <td><div className="operacoes-guide-tags"><button type="button" className={`operacoes-guide-tag ${item?.documentos.recibo ? 'operacoes-guide-tag-valid' : ''}`} aria-label={`Baixar recibo · ${documentState(item, 'recibo')}`} title={`${documentState(item, 'recibo')}`} disabled={busy || !canOpenDocument(item, 'recibo') || !api?.downloadOperationsTransmissionDocuments} onClick={() => download([{companyId:id,competencia,...(item.origem === 'HISTORICO' ? {origem:'HISTORICO'} : {releaseId:item.releaseId}),versionId:item.versionId,tipo:'recibo'}], false)}>Recibo</button><button type="button" className={`operacoes-guide-tag ${item?.documentos.extrato ? 'operacoes-guide-tag-valid' : ''}`} aria-label={`Baixar extrato · ${documentState(item, 'extrato')}`} title={`${documentState(item, 'extrato')}`} disabled={busy || !selection(id) || !api?.downloadOperationsTransmissionDocuments} onClick={() => download([selection(id)], false)}>Extrato</button></div></td>
        <td><div className="operacoes-acoes"><InternalLink className="btn btn-secondary btn-sm" href={href}>Retificar</InternalLink><Button size="sm" variant="secondary" disabled={busy} aria-label={`Detalhes da transmissão de ${name}`} onClick={e=>{detailTrigger.current=e.currentTarget;const node=e.currentTarget.closest('.modal-corpo');detailScroll.current=node?{node,top:node.scrollTop}:null;setDetail(id);}}>Detalhes</Button><InternalLink className="btn btn-secondary btn-sm" href={href}>Abrir empresa</InternalLink></div></td>
      </tr>;
    })}</tbody></table></div>
    {detail && (()=>{const row=rows.find(r=>r.company.companyId===detail),item=current(detail),source=sourceFor(detail),href=`${companyTabPath(detail,'cadastroFiscal')}?competencia=${encodeURIComponent(competencia)}`;return <section aria-label="Detalhes da transmissão"><h3 ref={detailHeading} tabIndex={-1}>{row?.company.razao||row?.company.razaoSocial||detail} · {competencia}</h3>{source?.error&&<p role="alert">{source.error}</p>}{row?.operation?.blocked&&<p role="alert">{row.operation.blocked}</p>}{row?.operation?.execution?.message&&<p>{row.operation.execution.message}</p>}<table className="operacoes-tabela operacoes-detail-table"><tbody>{[['Declaração',item?.numeroDeclaracao||'A verificar'],['Receita transmitida',money(item?.receitaBruta)],['DAS',money(item?.dasTotal)],['Cálculo',item?.calculoId||'A verificar'],['Revisão',item?.versionId||'A verificar'],['Recibo',documentState(item, 'recibo')],['Extrato',documentState(item, 'extrato')]].map(([key,value])=><tr key={key}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table><p>{item?.origem === 'HISTORICO' ? 'Documento histórico consultável, sem vínculo comprovado com execução, cálculo ou revisão FS12. Não comprova confirmação humana ou fiscal desta execução.' : 'Valores do histórico vinculado à revisão transmitida. Reabrir a apuração não altera estes valores.'} Baixar não consulta o Fisco.</p>{source?.unavailable?.length>0&&<p>{source.unavailable.length} execução(ões) sem vínculo documental comprovado.</p>}{source?.limitado&&<p>Histórico limitado; não representa todas as versões.</p>}<div className="operacoes-acoes"><Button variant="secondary" disabled={busy||!canOpenDocument(item, 'recibo')||!api?.downloadOperationsTransmissionDocuments} onClick={()=>download([{companyId:detail,competencia,...(item.origem === 'HISTORICO' ? {origem:'HISTORICO'} : {releaseId:item.releaseId}),versionId:item.versionId,tipo:'recibo'}],false)}>Baixar recibo</Button><Button variant="secondary" disabled={busy||!selection(detail)||!api?.downloadOperationsTransmissionDocuments} onClick={()=>download([selection(detail)],false)}>Baixar extrato</Button><InternalLink className="btn btn-secondary btn-md" href={href}>Abrir apuração</InternalLink><InternalLink className="btn btn-secondary btn-md" href={href}>Retificar</InternalLink></div><small>Retificar abre a apuração; não executa reabertura.</small></section>;})()}
  </section>;
}

// Read-only summary: these are distinct saved sources, never proof of reconciliation.
export function OperationsTransmissionValues({ api, companyId, competencia }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    readCalculationDetails(api, companyId, competencia).then(details => {
      if (active) setResult({ api, companyId, competencia, details });
    });
    return () => { active = false; };
  }, [api, companyId, competencia]);
  const details = result && result.api === api && result.companyId === companyId && result.competencia === competencia ? result.details : null;
  if (!details) return <><td>Lendo cálculo salvo…</td><td>Lendo extrato salvo…</td></>;
  const snapshot = details.snapshot?.value, history = details.history?.value;
  const failed = Object.values(details).some(source => source.error);
  const versions = history?.versoes || [];
  const current = versions.filter(version => version.atual);
  const divergent = history?.declaracaoDiferenteDaInterna || history?.entregaSemTransmissaoInterna || history?.mudancaDetectada;
  const incompatible = versions.some(version =>
    (version.competencia != null && version.competencia !== competencia) ||
    (version.companyId != null && version.companyId !== companyId) ||
    (version.portalClientId != null && version.portalClientId !== companyId));
  const ambiguous = current.length > 1 || (history?.atualId != null && (current.length !== 1 || current[0].id !== history.atualId));
  const declarationConflict = (history?.numeroDeclaracaoInterna && snapshot?.numeroDeclaracao && String(history.numeroDeclaracaoInterna) !== String(snapshot.numeroDeclaracao)) ||
    (current.length === 1 && snapshot?.numeroDeclaracao && current[0].numeroDeclaracao && String(current[0].numeroDeclaracao) !== String(snapshot.numeroDeclaracao));
  const unknown = failed || incompatible || ambiguous || divergent || declarationConflict;
  return <>
    <td>{unknown || !snapshot ? 'A verificar' : <><span>{money(snapshot.dasSimuladoSerpro)}</span><br /><small>Simulação · {snapshot.idempotencyKey}</small></>}</td>
    <td>{unknown || !versions.length ? 'A verificar' : versions.map((version, index) => <div key={version.id || index}>
      <span>{!version.id || !version.numeroDeclaracao || money(version.dasTotal) === 'Não disponível' ? 'A verificar' : money(version.dasTotal)}</span><br />
      <small>Declaração {version.numeroDeclaracao || 'a verificar'} · versão {version.id || 'a verificar'}<br />{version.atual ? 'Atual na circular' : 'Histórico'}</small>
    </div>)}</td>
  </>;
}

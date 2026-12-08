import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import { PANEL, fmtMoney } from '../../notas/components/notasStyles.shared.js';

const tipos = { REMUNERACOES: 'Remunerações', PRO_LABORE: 'Pró-labore', CPP_DAS: 'CPP dentro do DAS', CPP_FORA_DAS: 'CPP fora do DAS', FGTS: 'FGTS' };
const controle = { background: PANEL.field, color: PANEL.text, border: `1px solid ${PANEL.border}`, borderRadius: 'var(--radius-sm)', padding: 8, width: '100%', minWidth: 0, boxSizing: 'border-box', font: 'inherit', minHeight: 44 };
const identificacao = c => c.historico?.trim() || c.descricaoImportacao?.trim() || 'Lançamento sem descrição';
const rotuloLinha = l => `${l.competencia} · ${l.descricao} · ${l.lado === 'D' ? 'Débito' : 'Crédito'} · conta ${l.conta} · ${l.valorCentavos == null ? '—' : fmtMoney(l.valorCentavos / 100)}`;
export function Fs12FontesPanel({ api, portalClientId, competencia, dados, disabled, onPrepared, onDirty }) {
  const [itens, setItens] = useState({}), [cobertura, setCobertura] = useState({});
  const [referencia, setReferencia] = useState(''), [confirmado, setConfirmado] = useState(false);
  const [ocupado, setOcupado] = useState(false), [erro, setErro] = useState('');
  const ativa = useRef(true);
  const contexto = useRef({ api, portalClientId, competencia });
  if (contexto.current.api !== api || contexto.current.portalClientId !== portalClientId || contexto.current.competencia !== competencia) contexto.current = { api, portalClientId, competencia };
  const dirty = useRef(onDirty); dirty.current = onDirty;
  useEffect(() => { ativa.current = true; return () => { ativa.current = false; }; }, []);
  useEffect(() => { dirty.current?.(); }, [itens, cobertura, referencia]);
  const documentos = dados.documentosParaConferencia || [], meses = dados.politica?.janela?.competencias || [];
  const candidatos = (dados.documental?.contabilidade?.candidatos || []).filter(c => c.empresaId === portalClientId);
  const fgts = [...new Map((dados.documental?.composicao || []).flatMap(m => m.componentes || []).filter(c => c.tipo === 'FGTS').map(c => [c.guiaId, c])).values()];
  const encargos = [...fgts, ...(dados.documental?.pendenciasRecolhimentos || []).filter(p => p.tipo === 'SIMPLES' && p.motivo === 'CPP_COMPOSICAO_E_VINCULO_NECESSARIOS').map(p => ({ ...p, tipo: 'CPP_DAS' }))];
  const linhas = candidatos.flatMap(c => c.linhas.map(l => ({ ...l, referencia: JSON.stringify({ lancamentoId: c.lancamentoId, linhaId: l.id }), competencia: c.competencia, descricao: identificacao(c) })));
  const atualizar = (id, campo, valor) => { setItens(p => ({ ...p, [id]: { ...p[id], [campo]: valor } })); setConfirmado(false); };
  const doc = (label, value, change) => <label>{label}<select style={controle} value={value || ''} disabled={disabled || ocupado} onChange={e => change(e.target.value)}>
    <option value="">Selecionar documento interno</option>{documentos.map(d => <option key={d.id} value={d.id}>{d.nome} · conteúdo ainda não verificado</option>)}
  </select></label>;
  async function preparar() {
    if (!confirmado || ocupado) return;
    const origem = contexto.current;
    setOcupado(true); setErro('');
    const fontes = { versao: 1, confirmado: true, referencia,
      itens: Object.entries(itens).filter(([, v]) => v.selecionado).map(([lancamentoId, v]) => ({ ...v, lancamentoId,
        referencias: [v.brutoLinhaId && { ...JSON.parse(v.brutoLinhaId), papel: 'BRUTO' }, v.liquidoLinhaId && { ...JSON.parse(v.liquidoLinhaId), papel: 'LIQUIDO' }, ...(v.retencoesLinhaIds || []).map(id => ({ ...JSON.parse(id), papel: 'RETENCAO' }))].filter(Boolean), relacaoConferida: true, declaracaoConferida: true, pagamentoConferido: true })),
      cobertura: Object.values(cobertura).filter(c => c.completa).map(c => ({ ...c, conferenciaDocumental: true, referencia })) };
    try {
      const out = await api.confirmarFs12Fechamento(portalClientId, competencia, { preverFontes: true, fontes });
      if (!ativa.current || contexto.current !== origem) return;
      if (out?.ok !== true || out.preparacao?.portalClientId !== portalClientId || out.preparacao?.competencia !== competencia
        || out.preparacao.autorizaEfeitoFiscal !== false || !out.preparacao.completa || !/^[a-f0-9]{64}$/.test(out.preparacao.fontesHash || '')) throw new Error(out?.message || 'A composição permanece incompleta. Confira documentos, pagamentos e cobertura de cada natureza.');
      onPrepared({ fontes: { ...fontes, fontesHash: out.preparacao.fontesHash }, serie: out.preparacao.serie });
    } catch (e) { if (ativa.current && contexto.current === origem) setErro(e.message || 'Não foi possível preparar as fontes. Nenhuma confirmação foi gravada.'); }
    finally { if (ativa.current && contexto.current === origem) setOcupado(false); }
  }
  return <details className="fs12-historico fs12-fontes"><summary>Conferir fontes existentes sem redigitar valores</summary>
    <p>Selecione as linhas e os documentos que comprovam declaração, pagamento e cobertura mensal. A prévia verifica os arquivos internos; a confirmação da folha continua separada. Conta, baixa ou documento ausente não comprovam pagamento nem zero.</p>
    {candidatos.map(c => { const v = itens[c.lancamentoId] || {}; return <fieldset key={c.lancamentoId} disabled={disabled || ocupado}>
      <legend>{c.competencia} · {identificacao(c)}</legend>
      <p className="fs12-situacao">Registro {c.dataRegistro || 'sem data informada'} · {c.status || 'situação indisponível'}</p>
      <label><input type="checkbox" checked={!!v.selecionado} onChange={e => atualizar(c.lancamentoId, 'selecionado', e.target.checked)} /> Conferir este lançamento</label>
      {v.selecionado && <>
        <label>Natureza<select style={controle} value={v.tipo || ''} onChange={e => atualizar(c.lancamentoId, 'tipo', e.target.value)}><option value="">Selecionar</option><option value="REMUNERACOES">Remunerações</option><option value="PRO_LABORE">Pró-labore</option></select></label>
        <label>Mês do pagamento<select style={controle} value={v.mes || ''} onChange={e => atualizar(c.lancamentoId, 'mes', e.target.value)}><option value="">Selecionar</option>{meses.map(m => <option key={m}>{m}</option>)}</select></label>
        {['brutoLinhaId', 'liquidoLinhaId'].map((campo, i) => <label key={campo}>{i ? 'Linha do líquido' : 'Linha do bruto'}<select style={controle} value={v[campo] || ''} onChange={e => atualizar(c.lancamentoId, campo, e.target.value)}><option value="">Selecionar linha</option>{linhas.filter(l => l.competencia === c.competencia).map(l => <option key={l.referencia} value={l.referencia}>{rotuloLinha(l)}</option>)}</select></label>)}
        <fieldset><legend>Linhas das retenções</legend>{linhas.filter(l => l.competencia === c.competencia).map(l => <label key={l.referencia}><input type="checkbox" checked={(v.retencoesLinhaIds || []).includes(l.referencia)} onChange={e => atualizar(c.lancamentoId, 'retencoesLinhaIds', e.target.checked ? [...(v.retencoesLinhaIds || []), l.referencia] : (v.retencoesLinhaIds || []).filter(id => id !== l.referencia))} /> {rotuloLinha(l)}</label>)}
        <label><input type="checkbox" checked={!!v.semRetencaoComprovada} onChange={e => atualizar(c.lancamentoId, 'semRetencaoComprovada', e.target.checked)} /> Documento comprova ausência de retenções.</label></fieldset>
        {doc('Declaração da folha', v.declaracaoId, id => atualizar(c.lancamentoId, 'declaracaoId', id))}
        {doc('Comprovante do pagamento', v.pagamentoId, id => atualizar(c.lancamentoId, 'pagamentoId', id))}
        <label>Data efetiva no comprovante<input style={controle} type="date" value={v.dataPagamento || ''} onChange={e => atualizar(c.lancamentoId, 'dataPagamento', e.target.value)} /></label>
      </>}
    </fieldset>; })}
    {encargos.map(c => { const id = `encargo:${c.guiaId}`, v = itens[id] || {}; return <fieldset key={id} disabled={disabled || ocupado}><legend>{tipos[c.tipo]} · guia {c.competenciaGuia || c.mes} · pagamento {c.dataPagamento}</legend>
      <label><input type="checkbox" checked={!!v.selecionado} onChange={e => { setItens(p => ({ ...p, [id]: { ...p[id], selecionado: e.target.checked, tipo: c.tipo, guiaId: c.guiaId, mes: c.mes, pagamentoId: `comprovante:${c.guiaId}` } })); setConfirmado(false); }} /> Conferir este recolhimento e seu comprovante interno</label>
      {v.selecionado && c.tipo === 'CPP_DAS' && <>
        <label>Declaração vigente<select style={controle} value={v.fonteId || ''} onChange={e => atualizar(id, 'fonteId', e.target.value)}><option value="">Selecionar declaração</option>{(dados.documental?.tributosDeclarados || []).map(t => <option key={t.fonteId} value={t.fonteId}>{t.competencia} · {t.numeroDeclaracao} · CPP apurada {(t.cppApuradaCentavos / 100).toFixed(2)}</option>)}</select></label>
        <label><input type="checkbox" checked={!!v.ordemConferida} onChange={e => atualizar(id, 'ordemConferida', e.target.checked)} /> Conferi no documento a posição e o valor da CPP na repartição.</label>
        <label><input type="checkbox" checked={!!v.vinculoConferido} onChange={e => atualizar(id, 'vinculoConferido', e.target.checked)} /> Esta declaração corresponde à guia e ao recolhimento integral indicado.</label>
      </>}
    </fieldset>; })}
    {meses.filter(m => !dados.documental?.meses?.some(d => d.mes === m && d.situacao === 'DISPONIVEL')).map(mes => <details key={mes}><summary>Cobertura documental de {mes}</summary>
      {Object.entries(tipos).map(([tipo, label]) => { const key = `${mes}:${tipo}`, c = cobertura[key] || {}; const change = (campo, valor) => { setCobertura(p => ({ ...p, [key]: { ...p[key], mes, tipo, [campo]: valor } })); setConfirmado(false); }; return <fieldset key={tipo} disabled={disabled || ocupado}><legend>{label}</legend>
        {doc('Fonte da cobertura', c.documentoId, id => change('documentoId', id))}
        <label><input type="checkbox" checked={!!c.completa} onChange={e => change('completa', e.target.checked)} /> Conferi que os itens selecionados cobrem integralmente esta natureza no mês.</label>
        <label><input type="checkbox" checked={!!c.zeroComprovado} onChange={e => change('zeroComprovado', e.target.checked)} /> Se não há itens, a fonte comprova expressamente valor zero.</label>
      </fieldset>; })}</details>)}
    <label>Referência da conferência (páginas e identificação dos fatos)<textarea style={{ ...controle, minHeight: 80 }} maxLength={1000} value={referencia} disabled={disabled || ocupado} onChange={e => { setReferencia(e.target.value); setConfirmado(false); }} /></label>
    <label><input type="checkbox" checked={confirmado} disabled={disabled || ocupado} onChange={e => setConfirmado(e.target.checked)} /> Conferi empresa, meses, declaração, pagamento efetivo e cobertura nos documentos selecionados. Esta é uma conferência humana documental.</label>
    {erro && <p role="alert">{erro}</p>}
    <Button type="button" disabled={disabled || ocupado || !confirmado || !referencia.trim()} onClick={preparar}>{ocupado ? 'Verificando fontes…' : 'Preparar valores das fontes selecionadas'}</Button>
  </details>;
}

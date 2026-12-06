import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import { PANEL } from '../../notas/components/notasStyles.shared';
const rotulo = valor => ({ CAIXA: 'Caixa', COMPETENCIA: 'Competência' }[valor] || '—');
export function OpcaoApuracaoCompetencia({ api, companyId, competencia, onCompetenciaChange, podeEditar }) {
  const [dados, setDados] = useState(null), [erro, setErro] = useState(''), [busy, setBusy] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [valor, setValor] = useState(''), [referencia, setReferencia] = useState(''), [motivo, setMotivo] = useState(''), [confirmado, setConfirmado] = useState(false);
  const seq = useRef(0), gravacao = useRef(0), chave = useRef(null), alive = useRef(true);
  async function carregar() {
    const pedido = ++seq.current; setBusy(true); setErro('');
    try {
      const out = await api.getOpcaoApuracao(companyId, competencia);
      if (!out?.ok || out.opcao?.portalClientId !== companyId || out.opcao?.competencia !== competencia) throw Error('Não foi possível consultar a opção.');
      if (!alive.current || pedido !== seq.current) return;
      setDados(out.opcao); setValor(out.opcao.valor || out.opcao.sugestao?.valor || '');
      setReferencia(out.opcao.referencia || out.opcao.sugestao?.referencia || ''); setMotivo(''); setConfirmado(false); chave.current = null;
    } catch (e) { if (alive.current && pedido === seq.current) { setDados(null); setErro(e.message || 'Opção indisponível.'); } }
    finally { if (alive.current && pedido === seq.current) setBusy(false); }
  }
  useEffect(() => { alive.current = true; setDados(null); setValor(''); setReferencia(''); setMotivo(''); setConfirmado(false); setSalvando(false); chave.current = null; carregar(); return () => { alive.current = false; seq.current++; gravacao.current++; }; }, [companyId, competencia]);
  function editar(fn, v) { fn(v); setConfirmado(false); chave.current = null; }
  async function salvar(e) {
    e.preventDefault(); const pedido = ++seq.current, tentativa = ++gravacao.current; setBusy(true); setSalvando(true); setErro('');
    chave.current ||= crypto.randomUUID();
    try {
      const out = await api.confirmarOpcaoApuracao(companyId, competencia, { valor, referencia, motivo, confirmado,
        revisaoEsperada: dados.revisao, chaveIdempotencia: chave.current });
      if (!out?.ok || out.opcao?.portalClientId !== companyId || out.opcao?.competencia !== competencia) throw Error(out?.message || 'Registro não confirmado.');
      if (alive.current && pedido === seq.current) await carregar();
    } catch (e) { if (alive.current && pedido === seq.current) setErro(e.message || 'Não foi possível confirmar. Recarregue antes de repetir.'); }
    finally { if (alive.current && tentativa === gravacao.current) { setSalvando(false); if (pedido === seq.current) setBusy(false); } }
  }
  const field = { background: PANEL.field, border: `1px solid ${PANEL.border}`, borderRadius: 6, color: PANEL.text, padding: '8px 12px', width: '100%', boxSizing: 'border-box' };
  return <section style={{ padding: 12, border: `1px solid ${PANEL.border}`, borderRadius: 8, color: PANEL.text, minWidth: 0 }} aria-label="Opção de apuração da competência">
    <h3 style={{ marginTop: 0 }}>Opção de apuração · {competencia || '—'}</h3>
    <label>Competência da opção<input type="month" style={field} value={competencia || ''} disabled={salvando || !onCompetenciaChange} onChange={e => onCompetenciaChange(e.target.value)} /></label>
    <p>Enquadramento tributário e opção de apuração são informações distintas. Este registro vale somente para a competência exibida.</p>
    {busy && <p role="status">Atualizando opção…</p>}
    {erro && <p role="alert">{erro}</p>}
    <Button variant="secondary" size="sm" disabled={busy} onClick={carregar}>Recarregar opção</Button>
    {dados && <>
      <p>Opção conferida: <strong>{rotulo(dados.valor)}</strong> · revisão {dados.revisao}</p>
      {!dados.comprovada && <p>Sem comprovação desta competência. O valor legado {rotulo(dados.legado)} não é evidência.</p>}
      {dados.valor === 'CAIXA' && <p role="status">Caixa registrado. Cálculo e transmissão por caixa continuam indisponíveis neste fluxo.</p>}
      {dados.sugestao && <p>{dados.sugestao.motivo}{dados.sugestao.valor && ` Sugestão: ${rotulo(dados.sugestao.valor)} · ${dados.sugestao.referencia}`}</p>}
      {podeEditar && <form onSubmit={salvar} style={{ display: 'grid', gap: 12, marginTop: 12 }}>
        <label>Opção documentada<select style={field} value={valor} disabled={busy} onChange={e => editar(setValor, e.target.value)} required>
          <option value="">Selecione conforme a evidência</option><option value="COMPETENCIA">Competência</option><option value="CAIXA">Caixa</option>
        </select></label>
        <label>Referência documental<input style={field} value={referencia} maxLength={500} minLength={3} required disabled={busy} onChange={e => editar(setReferencia, e.target.value)} /></label>
        <label>Motivo da conferência ou substituição<input style={field} value={motivo} maxLength={500} minLength={3} required disabled={busy} onChange={e => editar(setMotivo, e.target.value)} /></label>
        <label><input type="checkbox" checked={confirmado} disabled={busy} onChange={e => setConfirmado(e.target.checked)} /> Conferi a evidência e a competência. Não estou confirmando cálculo nem transmissão.</label>
        <Button type="submit" disabled={busy || !confirmado || !valor || referencia.trim().length < 3 || motivo.trim().length < 3}>Registrar opção conferida</Button>
      </form>}
      <details><summary>Histórico da competência ({dados.historico?.length || 0})</summary><ul>{(dados.historico || []).map(r => <li key={r.revisao}>
        Revisão {r.revisao} · {rotulo(r.valor)} · {r.referencia} · {r.motivo} · {r.confirmadoEm}
      </li>)}</ul></details>
      <p>{dados.aviso}</p>
    </>}
  </section>;
}

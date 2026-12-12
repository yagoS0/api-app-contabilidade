import { useEffect, useState } from 'react';
import { Button } from '../../../components/ui/Button';

export function GrupoEstabelecimentosPanel({ grupo, composicao, totais, erro, busy, onConfirmar, onRevalidar, onTotais }) {
  const [matriz, setMatriz] = useState('');
  const [ids, setIds] = useState([]);
  const membrosAutorizados = (composicao?.estabelecimentos || []).filter(e => grupo?.opcoes?.some(o => o.portalClientId === e.portalClientId && o.companyId === e.companyId && o.cnpj === e.cnpj));
  useEffect(() => {
    setMatriz(composicao?.matrizPortalClientId || '');
    setIds(composicao?.estabelecimentos?.map(e => e.portalClientId) || []);
  }, [composicao]);
  if (!grupo?.exigeConfirmacao && !erro && !busy && !composicao) return null;
  return <section className="fechamento-secao ap-ind-grupo" aria-label="Estabelecimentos da competência" aria-busy={busy}>
    <h3>Estabelecimentos da competência</h3>
    {erro && <p role="alert">{erro}</p>}
    {busy && <p role="status">Conferindo estabelecimentos…</p>}
    {grupo?.exigeConfirmacao && <fieldset disabled={busy}>
      <legend>Confirme a matriz e todos os estabelecimentos vigentes</legend>
      <label>Matriz<select aria-label="Matriz" value={matriz} onChange={e => { setMatriz(e.target.value); setIds(prev => [...new Set([...prev, e.target.value])]); }}>
        <option value="">Selecione a matriz</option>{grupo.opcoes.map(e => <option key={e.portalClientId} value={e.portalClientId}>{e.identificacao} · {e.cnpj}</option>)}
      </select></label>
      {grupo.opcoes.map(e => <label key={e.portalClientId}><input type="checkbox" checked={ids.includes(e.portalClientId)} disabled={e.portalClientId === matriz} onChange={event => setIds(prev => event.target.checked ? [...prev, e.portalClientId] : prev.filter(id => id !== e.portalClientId))} />{e.identificacao} · {e.cnpj}</label>)}
      <Button variant="secondary" disabled={!matriz || !ids.includes(matriz)} onClick={() => onConfirmar({ matrizPortalClientId: matriz, estabelecimentos: ids })}>Confirmar estabelecimentos</Button>
    </fieldset>}
    <Button variant="secondary" disabled={busy} onClick={onRevalidar}>Revalidar estabelecimentos</Button>
    {composicao && <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label="Receitas por estabelecimento"><table className="ap-ind-table"><caption>Receitas por estabelecimento · valores em reais</caption><thead><tr><th>CNPJ</th><th>Interno</th><th>Externo</th></tr></thead><tbody>{membrosAutorizados.map(e => <tr key={e.cnpj}><th>{e.cnpj}{e.portalClientId === composicao.matrizPortalClientId ? ' · Matriz' : ' · Filial'}</th>{['valorInterno', 'valorExterno'].map(campo => <td key={campo}><input type="number" min="0" step="0.01" aria-label={`${campo === 'valorInterno' ? 'Interno' : 'Externo'} de ${e.cnpj}`} value={totais.find(t => t.cnpj === e.cnpj)?.[campo] ?? ''} onChange={event => onTotais(e.cnpj, campo, event.target.value)} /></td>)}</tr>)}</tbody></table></div>}
  </section>;
}

import { useEffect, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import { selecaoGrupoPendente, centavosGrupo } from './grupoEstabelecimentos';

export const estabelecimentoZerado = total => centavosGrupo(total?.valorInterno) === 0 && centavosGrupo(total?.valorExterno) === 0;

export function GrupoEstabelecimentosPanel({ grupo, composicao, totais, erro, busy, onConfirmar, onRevalidar, onTotais, onPendenciaChange }) {
  const [matriz, setMatriz] = useState('');
  const [ids, setIds] = useState([]);
  const membrosAutorizados = (composicao?.estabelecimentos || []).filter(e => grupo?.opcoes?.some(o => o.portalClientId === e.portalClientId && o.companyId === e.companyId && o.cnpj === e.cnpj));
  useEffect(() => {
    setMatriz(composicao?.matrizPortalClientId || '');
    setIds(composicao?.estabelecimentos?.map(e => e.portalClientId) || []);
  }, [composicao]);
  const pendente = Boolean(grupo?.exigeConfirmacao && selecaoGrupoPendente(composicao, matriz, ids));
  useEffect(() => { onPendenciaChange?.(pendente); }, [pendente, onPendenciaChange]);
  function selecionar(novaMatriz, novosIds) {
    setMatriz(novaMatriz); setIds(novosIds);
    onPendenciaChange?.(selecaoGrupoPendente(composicao, novaMatriz, novosIds));
  }
  if (!grupo?.exigeConfirmacao && !erro && !busy && !composicao) return null;
  return <section className="fechamento-secao ap-ind-grupo" aria-label="Estabelecimentos da competência" aria-busy={busy}>
    <h3>Estabelecimentos da competência</h3>
    {erro && <p role="alert">{erro}</p>}
    {busy && <p role="status">Conferindo estabelecimentos…</p>}
    {grupo?.exigeConfirmacao && <fieldset disabled={busy}>
      <legend>Confirme a matriz e todos os estabelecimentos vigentes</legend>
      <label>Matriz<select aria-label="Matriz" value={matriz} onChange={e => selecionar(e.target.value, [...new Set([...ids, e.target.value].filter(Boolean))])}>
        <option value="">Selecione a matriz</option>{grupo.opcoes.map(e => <option key={e.portalClientId} value={e.portalClientId}>{e.identificacao} · {e.cnpj}</option>)}
      </select></label>
      {grupo.opcoes.map(e => <label key={e.portalClientId}><input type="checkbox" checked={ids.includes(e.portalClientId)} disabled={e.portalClientId === matriz} onChange={event => selecionar(matriz, event.target.checked ? [...ids, e.portalClientId] : ids.filter(id => id !== e.portalClientId))} />{e.identificacao} · {e.cnpj}</label>)}
      {pendente && <p role="status">Composição pendente. Confirme os estabelecimentos ou restaure a composição confirmada.</p>}
      {pendente && composicao && <Button variant="secondary" onClick={() => selecionar(composicao.matrizPortalClientId, composicao.estabelecimentos.map(e => e.portalClientId))}>Restaurar composição confirmada</Button>}
      <Button variant="secondary" disabled={!matriz || !ids.includes(matriz)} onClick={() => onConfirmar({ matrizPortalClientId: matriz, estabelecimentos: ids })}>Confirmar estabelecimentos</Button>
    </fieldset>}
    <Button variant="secondary" disabled={busy} onClick={onRevalidar}>Revalidar estabelecimentos</Button>
    {composicao && <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label="Receitas por estabelecimento"><table className="ap-ind-table"><caption>Receitas por estabelecimento · valores em reais</caption><thead><tr><th>CNPJ</th><th>Interno</th><th>Externo</th></tr></thead><tbody>{membrosAutorizados.map(e => {
      const total = totais.find(t => t.cnpj === e.cnpj);
      return <tr key={e.cnpj}><th>{e.cnpj}{e.portalClientId === composicao.matrizPortalClientId ? ' · Matriz' : ' · Filial'}
        {estabelecimentoZerado(total) && <label><input type="checkbox" aria-label={`Sem movimento de ${e.cnpj}`} checked={total.semMovimento === true} disabled={busy} onChange={event => onTotais(e.cnpj, 'semMovimento', event.target.checked)} />Sem movimento</label>}
      </th>{['valorInterno', 'valorExterno'].map(campo => <td key={campo}><input type="number" min="0" step="0.01" aria-label={`${campo === 'valorInterno' ? 'Interno' : 'Externo'} de ${e.cnpj}`} value={total?.[campo] ?? ''} onChange={event => onTotais(e.cnpj, campo, event.target.value)} /></td>)}</tr>;
    })}</tbody></table></div>}
  </section>;
}

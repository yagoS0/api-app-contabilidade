import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import { moedaApuracao } from './ApuracaoIndividualViews';

export function centavosRbt12(texto) {
  if (typeof texto !== 'string' || !/^\d+(?:[.,]\d{1,2})?$/.test(texto.trim())) return null;
  const [reais, centavos = ''] = texto.trim().replace(',', '.').split('.');
  const valor = Number(reais) * 100 + Number(centavos.padEnd(2, '0'));
  return Number.isSafeInteger(valor) ? valor : null;
}
const campos = composicao => composicao.meses.map(m => ({ pa: m.pa,
  interno: m.declarada == null ? m.manual ? (m.manual.valorInternoCentavos / 100).toFixed(2) : '' : Number(m.declarada.valorInterno).toFixed(2),
  externo: m.declarada == null ? m.manual ? (m.manual.valorExternoCentavos / 100).toFixed(2) : '' : Number(m.declarada.valorExterno).toFixed(2),
  documental: !!m.fonteId, conflito: m.situacao === 'CONFLITO', origem: m.origem,
}));

export const PreenchimentoRbt12 = forwardRef(function PreenchimentoRbt12({ api, companyId, competencia, disabled, salvarDisabled = disabled, onEdit, onResumo, onInvalid }, ref) {
  const contexto = `${companyId}:${competencia}`;
  const atual = useRef(contexto); atual.current = contexto;
  const geracao = useRef(0), operacao = useRef(false), pedido = useRef(null), primeiroCampo = useRef(null);
  const [dados, setDados] = useState(null), [linhas, setLinhas] = useState([]), [sujo, setSujo] = useState(false);
  const [erro, setErro] = useState(''), [busy, setBusy] = useState(false), [substituir, setSubstituir] = useState(false);
  const callbacks = useRef({ onEdit, onResumo, onInvalid }); callbacks.current = { onEdit, onResumo, onInvalid };
  function aplicar(c) { setDados(c); setLinhas(campos(c)); setSujo(false); pedido.current = null; }
  async function ler() {
    const r = await api.getComposicaoRbt12(companyId, competencia);
    if (r?.ok !== true || r.composicao?.portalClientId !== companyId || r.composicao?.competencia !== competencia
      || !Array.isArray(r.composicao.meses) || !r.composicao.manifesto) throw Error('Não foi possível consultar o RBT12. Os valores foram preservados.');
    return r.composicao;
  }
  async function consultar() {
    if (operacao.current) return;
    operacao.current = true;
    const seq = ++geracao.current;
    setBusy(true); setErro(''); setSubstituir(false);
    try {
      const c = await ler();
      if (atual.current === contexto && seq === geracao.current) aplicar(c);
    } catch (e) { if (atual.current === contexto && seq === geracao.current) setErro(e.message); }
    finally { if (atual.current === contexto && seq === geracao.current) { operacao.current = false; setBusy(false); } }
  }
  useEffect(() => {
    operacao.current = false; setDados(null); setLinhas([]); setSujo(false); void consultar();
    return () => { geracao.current++; operacao.current = false; };
  }, [companyId, competencia]);
  const valores = linhas.map(l => [centavosRbt12(l.interno), centavosRbt12(l.externo)]);
  const soma = valores.flat().reduce((s, n) => s + (n ?? 0), 0);
  const total = linhas.length && valores.every(v => v.every(n => n !== null)) && !linhas.some(l => l.conflito) && Number.isSafeInteger(soma) ? soma / 100 : null;
  useEffect(() => { callbacks.current.onResumo?.({ total, editada: sujo, carregando: busy }); }, [total, busy, sujo]);
  useImperativeHandle(ref, () => ({
    async salvar() {
      if (operacao.current || !dados || salvarDisabled) throw Error('Aguarde a consulta da composição RBT12.');
      if (!sujo) return dados.manifesto;
      const serie = [];
      for (const l of linhas) {
        if (l.documental) continue;
        if (!l.interno.trim() && !l.externo.trim()) continue;
        const interno = centavosRbt12(l.interno), externo = centavosRbt12(l.externo);
        if (interno === null || externo === null) {
          setErro(`Confira os dois mercados de ${l.pa}; vazio não equivale a zero.`);
          callbacks.current.onInvalid?.();
          setTimeout(() => primeiroCampo.current?.querySelector(`[data-pa="${l.pa}"] input`)?.focus(), 0);
          throw Error(`RBT12: confira os valores de ${l.pa}.`);
        }
        serie.push({ pa: l.pa, valorInternoCentavos: interno, valorExternoCentavos: externo });
      }
      const assinatura = JSON.stringify([dados.manifesto, serie]);
      if (pedido.current?.assinatura !== assinatura) pedido.current = { assinatura, chave: crypto.randomUUID() };
      operacao.current = true; setBusy(true); setErro('');
      const seq = ++geracao.current;
      try {
        const r = await api.salvarComposicaoRbt12(companyId, competencia, { serie, revisaoEsperada: dados.revisaoManual || 0,
          manifestoEsperado: dados.manifesto, chaveIdempotencia: pedido.current.chave });
        if (atual.current !== contexto || seq !== geracao.current) throw Error('O contexto da apuração mudou.');
        if (r?.ok !== true || r.manual?.portalClientId !== companyId || r.manual?.competencia !== competencia) throw Error(r?.message || 'Gravação do RBT12 não confirmada.');
        const c = await ler();
        if (atual.current !== contexto || seq !== geracao.current) throw Error('O contexto da apuração mudou.');
        if (c.revisaoManual !== r.manual.revisao) throw Error('A composição mudou após salvar. Consulte novamente.');
        aplicar(c);
        return c.manifesto;
      } catch (e) { if (atual.current === contexto && seq === geracao.current) setErro(e.message); throw e; }
      finally { if (atual.current === contexto && seq === geracao.current) { operacao.current = false; setBusy(false); } }
    },
  }));
  const mudar = (index, campo, valor) => {
    setLinhas(prev => prev.map((l, i) => i === index ? { ...l, [campo]: valor } : l));
    setSujo(true); setSubstituir(false); callbacks.current.onEdit?.();
  };
  return <div ref={primeiroCampo} aria-busy={busy}>
    <Button variant="secondary" disabled={disabled || busy} onClick={() => sujo ? setSubstituir(true) : consultar()}>Consultar RBT12</Button>
    {substituir && <div role="group" aria-label="Substituir rascunho RBT12"><p>Substituir os valores editados do RBT12 pela composição salva? A FS12 será preservada.</p>
      <Button variant="secondary" onClick={() => setSubstituir(false)}>Manter valores</Button><Button onClick={consultar}>Substituir RBT12</Button></div>}
    {busy && <p role="status">Carregando RBT12…</p>}{erro && <p role="alert">{erro}</p>}
    {dados?.politica?.fase === 'PRIMEIRO_PERIODO' ? <p>A base usa a receita das atividades desta competência.</p> : dados && <>
      <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label="Preenchimento mensal RBT12"><table className="ap-ind-table"><thead><tr><th>Mês</th><th>Interno</th><th>Externo</th><th>Origem</th></tr></thead><tbody>
        {linhas.map((l, i) => <tr key={l.pa} data-pa={l.pa}><th scope="row">{l.pa}</th>{['interno', 'externo'].map(campo => <td key={campo}><input aria-label={`RBT12 ${l.pa} ${campo}`} inputMode="decimal" value={l[campo]}
          disabled={disabled || busy || l.documental} onChange={e => mudar(i, campo, e.target.value)} /></td>)}<td>{l.conflito ? 'Fontes em conflito' : l.documental ? 'Documento' : l.origem === 'MANUAL_APURACAO' ? 'Manual' : 'Não informado'}</td></tr>)}
      </tbody></table></div><p>Total da janela: {moedaApuracao(total)}</p>
    </>}
  </div>;
});

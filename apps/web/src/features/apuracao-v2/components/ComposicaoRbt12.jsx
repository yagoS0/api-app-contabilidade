import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { Modal } from '../../../components/ui/Modal';
import { Button } from '../../../components/ui/Button';
import { PANEL } from '../../notas/components/notasStyles.shared';
import './composicaoRbt12.css';

const moeda = v => v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const field = { background: PANEL.field, border: `1px solid ${PANEL.border}`, borderRadius: 6, color: PANEL.text, padding: '8px 12px', width: '100%', boxSizing: 'border-box' };
const situacoes = { MANUAL: 'Informada manualmente', DECLARADA: 'Receita declarada', LACUNA: 'Lacuna', CONFLITO: 'Versões em conflito', ANTERIOR_ABERTURA: 'Anterior à abertura' };
const motivos = { MANUAL_DIVERGE_DOCUMENTO: 'Preenchimento manual diverge do documento', VIGENCIA_INCONCLUSIVA: 'Vigência a conferir', VALORES_DIVERGENTES: 'Valores declarados divergentes' };
const versoes = { VIGENTE: 'Vigente', SUBSTITUIDA: 'Substituída', INCONCLUSIVA: 'Vigência a conferir' };
const erros = { PDF_AUSENTE: 'PDF ausente', VINCULO_DOCUMENTAL_INVALIDO: 'Vínculo documental a conferir', LIMITE_ARQUIVOS: 'Limite de arquivos atingido',
  IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA: 'Empresa, competência ou declaração do documento não comprovada',
  PDF_MUITO_GRANDE: 'Documento excede o limite de leitura', RECEITAS_NAO_LEGIVEIS: 'Receitas não legíveis', PDF_INDISPONIVEL_OU_ILEGIVEL: 'PDF indisponível ou ilegível' };

function ConferenciaMes({ mes, manifesto, salvar, ocupado, salvando }) {
  const [fonte, setFonte] = useState('');
  const [referencia, setReferencia] = useState('');
  const [motivo, setMotivo] = useState('');
  const [confirmado, setConfirmado] = useState(false);
  const [erro, setErro] = useState('');
  const pedido = useRef(null);
  async function confirmar(event) {
    event.preventDefault();
    const candidato = mes.candidatos[Number(fonte)];
    if (ocupado || fonte === '' || !candidato || !confirmado) return;
    const payload = { mesHistorico: mes.pa, fonteId: candidato.fonteId, fonteCompetencia: candidato.fonteCompetencia,
      referencia, motivo, confirmado, manifesto, revisaoEsperada: mes.decisao?.revisao || 0 };
    const conteudo = JSON.stringify(payload);
    if (pedido.current?.conteudo !== conteudo) pedido.current = { conteudo, chave: crypto.randomUUID() };
    setErro('');
    try { await salvar({ ...payload, chaveIdempotencia: pedido.current.chave }); }
    catch (e) { setErro(e.message || 'Não foi possível registrar. Consulte o histórico antes de repetir.'); }
  }
  return <details className="composicao-rbt12__conferencia"><summary>Conferir divergência de {mes.pa}</summary>
    <form onSubmit={confirmar}>
      <p>A seleção vale para esta competência consumidora. Preserva os documentos originais e exige nova conferência se as fontes mudarem. Não calcula, transmite ou retifica na Receita.</p>
      <fieldset disabled={ocupado}>
        <legend>Fonte documental de {mes.pa}</legend>
        <label>Fonte e valores (interno / externo)
          <select style={field} value={fonte} onChange={e => { setFonte(e.target.value); setConfirmado(false); }} required>
            <option value="">Selecione após conferir</option>
            {mes.candidatos.map((c, i) => <option key={`${c.fonteCompetencia}:${c.fonteId}`} value={i}>
              PA {c.fonteCompetencia} · declaração {c.numeroDeclaracao} · {moeda(c.valorInterno)} / {moeda(c.valorExterno)} · versão {c.fonteId}
            </option>)}
          </select>
        </label>
        <label>Referência documental<input style={field} value={referencia} onChange={e => setReferencia(e.target.value)} required minLength={3} maxLength={500} /></label>
        <label>Motivo da decisão ou substituição<textarea style={field} value={motivo} onChange={e => setMotivo(e.target.value)} required minLength={3} maxLength={500} /></label>
        <label className="composicao-rbt12__aceite"><input type="checkbox" checked={confirmado} onChange={e => setConfirmado(e.target.checked)} /> Conferi a fonte e os dois valores selecionados.</label>
        {erro && <p role="alert">{erro}</p>}
        <Button type="submit" size="sm" disabled={ocupado || fonte === '' || !confirmado || referencia.trim().length < 3 || motivo.trim().length < 3}>
          {salvando ? 'Registrando decisão…' : 'Registrar decisão documental'}
        </Button>
      </fieldset>
    </form>
  </details>;
}

export function ComposicaoRbt12({ api, companyId, competencia, baseConsumida, expandida = false, onChanged }) {
  const [historicoAberto, setHistoricoAberto] = useState(false);
  const contexto = `${companyId}:${competencia}`;
  const atual = useRef(contexto);
  atual.current = contexto;
  const sequencia = useRef(0);
  const gravando = useRef(false);
  const avisoRef = useRef(null);
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [estado, setEstado] = useState({ contexto, carregando: false, dados: null, erro: '' });
  useEffect(() => {
    if (!salvando && aviso?.contexto === contexto) avisoRef.current?.focus();
  }, [salvando, aviso, contexto]);
  useEffect(() => () => { sequencia.current += 1; }, [contexto]);
  const visivel = estado.contexto === contexto ? estado : { carregando: false, dados: null, erro: '' };
  async function consultar() {
    const pedido = ++sequencia.current;
    setEstado(anterior => ({ contexto, carregando: true, dados: anterior.contexto === contexto ? anterior.dados : null, erro: '' }));
    try {
      const r = await api.getComposicaoRbt12(companyId, competencia);
      if (!r?.ok || r.composicao?.portalClientId !== companyId || r.composicao?.competencia !== competencia || !Array.isArray(r.composicao?.meses) || !Array.isArray(r.composicao?.fontes)) throw Error('Resposta indisponível');
      if (atual.current === contexto && pedido === sequencia.current) setEstado({ contexto, carregando: false, dados: r.composicao, erro: '' });
    } catch {
      if (atual.current === contexto && pedido === sequencia.current) setEstado(anterior => ({ contexto, carregando: false,
        dados: anterior.contexto === contexto ? anterior.dados : null,
        erro: 'Não foi possível consultar as fontes locais. Confira seu acesso e tente novamente.' }));
    }
  }
  const dados = visivel.dados;
  async function salvar(payload) {
    if (gravando.current) throw Error('Aguarde o registro em andamento.');
    gravando.current = true; setSalvando(true); setAviso(null);
    try {
      const r = await api.confirmarDecisaoRbt12(companyId, competencia, payload);
      if (!r?.ok || r.decisao?.portalClientId !== companyId || r.decisao?.competencia !== competencia
        || r.decisao?.mesHistorico !== payload.mesHistorico || r.decisao?.revisao !== payload.revisaoEsperada + 1) {
        throw Error(r?.message || 'Resultado não confirmado. Consulte o histórico antes de repetir.');
      }
      if (atual.current !== contexto) return;
      setAviso({ contexto, texto: 'Decisão registrada. O cálculo salvo permanece no histórico; sua reutilização exige conferir a base atual.' });
      await consultar();
      if (atual.current === contexto) {
        try { await onChanged?.(); } catch { setAviso({ contexto, texto: 'Decisão registrada. Não foi possível atualizar o resumo da apuração; recarregue para conferir.' }); }
      }
    } finally { gravando.current = false; setSalvando(false); }
  }
  return <>
    <Button variant="secondary" size="sm" onClick={() => setHistoricoAberto(true)}>Composição da RBT12</Button>
    {historicoAberto && <ComposicaoConsumida rbt12={baseConsumida?.rbt12} linhas={baseConsumida?.detalhePorMes} aoFechar={() => setHistoricoAberto(false)} />}
    <details className="composicao-rbt12" key={contexto} open={expandida || undefined}>
    <summary>Fontes e divergências da RBT12</summary>
    <div className="composicao-rbt12__conteudo">
      <Button variant="secondary" size="sm" onClick={consultar} disabled={visivel.carregando || salvando}>
        {visivel.carregando ? 'Lendo fontes locais…' : dados ? 'Atualizar fontes locais' : 'Consultar fontes locais'}
      </Button>
      {visivel.carregando && <p role="status">Recuperando texto e PDFs já armazenados.</p>}
      {visivel.erro && <p role="alert">{visivel.erro}</p>}
      {aviso?.contexto === contexto && <p role="status" tabIndex={-1} ref={avisoRef}>{aviso.texto}</p>}

      {dados && <>
        <p>{dados.mesesDeclarados}/{dados.mesesExigidos ?? dados.meses.length} meses com receita declarada · Total declarado: {moeda(dados.totalDeclarado)}</p>
        <p>{dados.limite}</p>
        <p>— indica informação desconhecida; não equivale a valor zero.</p>
        {dados.abertura && <p>Abertura cadastrada: {dados.abertura}</p>}
        {dados.limitado && <p role="alert">Leitura limitada. O conjunto consultado está incompleto.</p>}
        <div className="composicao-rbt12__tabela" tabIndex={0} role="region" aria-label="Receitas mensais do RBT12">
          <table><caption>Janela do RBT12 para {competencia}</caption><thead><tr>
            <th scope="col">Competência</th><th scope="col">Declarada · interno / externo</th><th scope="col">Notas disponíveis</th><th scope="col">Situação e fonte</th>
          </tr></thead><tbody>{dados.meses.map(m => {
            const fonte = dados.fontes.find(f => f.id === m.fonteId);
            return <tr key={m.pa}><th scope="row">{m.pa}</th>
              <td>{m.declarada ? `${moeda(m.declarada.valorInterno)} / ${moeda(m.declarada.valorExterno)}` : '—'}</td>
              <td>{moeda(m.documental)} · {m.quantidadeNotas} nota(s)</td>
              <td>{m.motivos?.length ? m.motivos.map(c => motivos[c] || c).join(' · ') : situacoes[m.situacao] || m.situacao}{m.divergencia && ' · Divergência com notas'}
                {m.anteriorAbertura && m.situacao !== 'ANTERIOR_ABERTURA' && ' · Anterior à abertura cadastrada'}
                {m.manual && <span className="composicao-rbt12__fonte">Manual · revisão {m.manual.revisao} · {m.manual.autorId} · {m.manual.registradoEm}</span>}
                {fonte && <span className="composicao-rbt12__fonte">Declaração {fonte.numeroDeclaracao} · PA {fonte.competencia}</span>}
              </td></tr>;
          })}</tbody></table>
        </div>
        {dados.meses.filter(m => m.candidatos?.length > 1 || m.decisao).map(m => <section key={m.pa} aria-label={`Conferência de ${m.pa}`}>
          <details><summary>Fontes e decisões de {m.pa}</summary>
            <ul>{m.candidatos?.map(c => <li key={`${c.fonteCompetencia}:${c.fonteId}`}>
              PA {c.fonteCompetencia} · declaração {c.numeroDeclaracao} · interno {moeda(c.valorInterno)} · externo {moeda(c.valorExterno)}
              <span className="composicao-rbt12__fonte">Versão {c.fonteId}</span>
            </li>)}</ul>
            {m.decisao && <p>{m.decisao.situacao === 'VIGENTE' ? 'Decisão vigente' : 'Decisão obsoleta — confira novamente as fontes'} · revisão {m.decisao.revisao}</p>}
            {m.historicoDecisoes?.length > 0 && <ol>{m.historicoDecisoes.map(d => <li key={d.revisao}>
              Revisão {d.revisao} · {d.confirmadoEm} · autor {d.autorId} · declaração {d.numeroDeclaracao} · interno {moeda(d.valorInterno)} · externo {moeda(d.valorExterno)}
              <p>Referência: {d.referencia} · Motivo: {d.motivo}</p>
            </li>)}</ol>}
          </details>
          {m.podeConferir && typeof api.confirmarDecisaoRbt12 === 'function' && <ConferenciaMes
            key={`${contexto}:${m.pa}:${dados.manifestoFontes}:${m.decisao?.revisao || 0}`} mes={m} manifesto={dados.manifestoFontes} salvar={salvar} salvando={salvando} ocupado={salvando || visivel.carregando || !!visivel.erro} />}
        </section>)}
        <details><summary>Fontes e versões consultadas ({dados.fontes.length})</summary>
          {dados.fontes.length === 0 ? <p>Nenhuma declaração vinculada localizada.</p> : <ul>{dados.fontes.map(f => <li key={`${f.competencia}:${f.id}`}>
            PA {f.competencia} · declaração {f.numeroDeclaracao} · {versoes[f.situacao] || f.situacao}
            {f.meio && ` · ${f.meio === 'PDF_LOCAL' ? 'PDF armazenado' : 'Texto salvo'}`}
            {f.erro && ` · ${erros[f.erro] || 'Leitura a conferir'}`}<span className="composicao-rbt12__fonte">Versão {f.id}</span>
          </li>)}</ul>}
        </details>
      </>}
    </div>
  </details></>;
}

export function ComposicaoConsumida({ linhas = [], rbt12, aoFechar }) {
  const origem = useRef(document.activeElement);
  useEffect(() => {
    const pai = origem.current?.closest('[role="dialog"]');
    if (!pai) return undefined;
    pai.inert = true;
    pai.setAttribute('aria-hidden', 'true');
    const teclado = e => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); aoFechar(); }
      if (e.key === 'Tab') {
        e.stopImmediatePropagation();
        const dialogo = document.querySelector('[aria-label="Composição da RBT12"][role="dialog"]');
        const itens = [...dialogo.querySelectorAll('button:not([disabled]), [tabindex="0"]')];
        e.preventDefault();
        const indice = itens.indexOf(document.activeElement);
        itens[(indice + (e.shiftKey ? -1 : 1) + itens.length) % itens.length]?.focus();
      }
    };
    window.addEventListener('keydown', teclado, true);
    return () => { pai.inert = false; pai.removeAttribute('aria-hidden'); window.removeEventListener('keydown', teclado, true); origem.current?.focus(); };
  }, [aoFechar]);
  const meses = [...(Array.isArray(linhas) ? linhas : [])].sort((a, b) => String(a.pa).localeCompare(String(b.pa)));
  const centavos = valor => (typeof valor === 'number' || typeof valor === 'string') && String(valor).trim() !== '' && Number.isFinite(Number(valor))
    ? Math.round(Number(valor) * 100) : null;
  const valores = meses.map(m => {
    const interno = centavos(m.valorInterno), externo = centavos(m.valorExterno);
    return interno === null || externo === null ? null : interno + externo;
  });
  const total = valores.length && valores.every(v => v !== null) ? valores.reduce((s, v) => s + v, 0) : null;
  const dinheiro = v => v === null ? 'A conferir' : moeda(v / 100);
  const tabela = <table className="ap-ind-table" style={{ width: '100%' }}><thead><tr><th scope="col">Competência</th><th scope="col" style={{ textAlign: 'right' }}>Valor</th></tr></thead>
    <tbody>{meses.map((m, i) => <tr key={m.pa}><th scope="row">{/^\d{4}-\d{2}$/.test(m.pa) ? m.pa.slice(5) + '/' + m.pa.slice(0, 4) : m.pa}</th><td style={{ textAlign: 'right' }}>{dinheiro(valores[i])}</td></tr>)}
    {!meses.length && <tr><td colSpan={2}>Composição não disponível</td></tr>}</tbody>
    <tfoot><tr><th scope="row">Total RBT12</th><td style={{ textAlign: 'right' }}>{dinheiro(total === null ? null : centavos(rbt12))}</td></tr>{total !== null && centavos(rbt12) !== null && total !== centavos(rbt12) && <tr><th scope="row">Soma mensal</th><td style={{ textAlign: 'right' }}>{dinheiro(total)}</td></tr>}</tfoot>
  </table>;
  return createPortal(<Modal titulo="Composição da RBT12" aoFechar={aoFechar}>{tabela}</Modal>, document.body);
}

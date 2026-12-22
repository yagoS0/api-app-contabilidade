import { useEffect, useRef, useState } from 'react';
import { Aviso } from '../../../components/ui/Aviso';
import { Button } from '../../../components/ui/Button';
import { PreparacaoBasesSimplesPanel } from './PreparacaoBasesSimplesPanel';
import { Fs12FontesPanel } from './Fs12FontesPanel';
import { referenciasFolha, respostaFs12Valida, valorFolhaInformado, serieDoRascunhoFs12, confirmacaoFs12Valida, rascunhoDaConfirmacaoFs12, formatarCentavosFs12 } from '../lib/fs12Formulario';

const dinheiro = centavos => formatarCentavosFs12(centavos) ?? 'Indisponível';
const mesLegivel = mes => `${mes.slice(5)}/${mes.slice(0, 4)}`;
const nomeComponente = tipo => ({ REMUNERACOES: 'Remunerações', PRO_LABORE: 'Pró-labore', CPP_DAS: 'CPP dentro do DAS', CPP_FORA_DAS: 'CPP fora do DAS', FGTS: 'FGTS' }[tipo] || 'Componente da folha');

// A confirmação manual é isolada por empresa/PA e não alimenta o cálculo. A avaliação B1 só vem do servidor.
export function Fs12DeclaratoriaPanel(props) {
  return <PainelFs12 key={`${props.portalClientId}:${props.competencia}`} {...props} />;
}
function PainelFs12({ api, portalClientId, competencia, temFatorR, referencia, recuperado, razao, onConfirmed, onBusyChange, onResumo, individual = false, disabled = false, calculoDisponivel = false }) {
  const [leitura, setLeitura] = useState({ carregando: true });
  const [tentativa, setTentativa] = useState(0);
  const [rascunho, setRascunho] = useState({});
  const [confirmando, setConfirmando] = useState(false);
  const [conferido, setConferido] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState('');
  const [motivo, setMotivo] = useState('');
  const [substituirRascunho, setSubstituirRascunho] = useState(false);
  const rascunhoLido = useRef({});
  const [fontes, setFontes] = useState(null);
  const [fontesPendentes, setFontesPendentes] = useState(false);
  const [fontesPreparadas, setFontesPreparadas] = useState(null);
  const ativa = useRef(true);
  const contexto = useRef({ api });
  if (contexto.current.api !== api) contexto.current = { api };
  useEffect(() => { onBusyChange?.(gravando); return () => onBusyChange?.(false); }, [gravando, onBusyChange]);
  const salvando = useRef(false);
  const comando = useRef(null);
  const focoConfirmacao = useRef(null);
  const focoAcao = useRef(null);
  const botaoConfirmar = useRef(null);
  const retornarAosValores = useRef(false);
  useEffect(() => { ativa.current = true; return () => { ativa.current = false; }; }, []);
  useEffect(() => {
    if (confirmando) focoConfirmacao.current?.focus();
    else if (retornarAosValores.current) {
      retornarAosValores.current = false;
      botaoConfirmar.current?.focus();
    }
  }, [confirmando]);
  useEffect(() => {
    let vigente = true;
    const origem = contexto.current;
    setLeitura(p => individual ? { ...p, carregando: true, erro: false } : { carregando: true });
    (async () => {
      try {
        if (!api.getFs12Confirmacoes && !api.getFs12Fechamento) throw new Error('Consulta indisponível');
        const out = await (api.getFs12Confirmacoes || api.getFs12Fechamento)(portalClientId, competencia);
        if (!respostaFs12Valida(out, portalClientId, competencia)) throw new Error('Resposta incompatível');
        if (api.getFs12Confirmacoes) {
          const f = out.fs12;
          if (!/^[a-f0-9]{64}$/.test(f.contextoRevisao) || !Array.isArray(f.historico)
            || f.historico.some(r => !confirmacaoFs12Valida(r, portalClientId, competencia) || r.companyId !== f.politica.empresaId)
            || (f.confirmacao && (!confirmacaoFs12Valida(f.confirmacao, portalClientId, competencia) || f.confirmacao.companyId !== f.politica.empresaId))
            || f.revisaoVigente !== (f.confirmacao?.revisao || 0)) throw new Error('Histórico incompatível');
        }
        if (vigente && contexto.current === origem) {
          const c = out.fs12.confirmacao;
          rascunhoLido.current = c ? rascunhoDaConfirmacaoFs12(c) : {};
          setRascunho(rascunhoLido.current);
          if (individual) { setConferido(false); setMotivo(''); }
          setFontes(null); setFontesPendentes(false); setFontesPreparadas(null);
          setLeitura({ dados: out.fs12 }); setErro(''); setConfirmando(false); comando.current = null;
        }
      } catch {
        if (vigente && contexto.current === origem) setLeitura(p => individual ? { ...p, carregando: false, erro: true } : { erro: true });
      }
    })();
    return () => { vigente = false; };
  }, [api, portalClientId, competencia, tentativa, individual]);
  function recarregar() {
    if (individual && (disabled || gravando || leitura.carregando)) return;
    if (individual && (JSON.stringify(rascunho) !== JSON.stringify(rascunhoLido.current) || motivo.trim())) {
      setSubstituirRascunho(true);
      return;
    }
    setTentativa(t => t + 1);
  }
  const consultaBloqueada = individual && (leitura.carregando || leitura.erro || substituirRascunho);
  const politica = leitura.dados?.politica;
  const meses = politica?.janela?.competencias || [];
  const { serie, informados, completa, totalCentavos } = serieDoRascunhoFs12(meses, rascunho);
  const confirmacao = leitura.dados?.confirmacao;
  const mesesDocumentais = leitura.dados?.documental?.meses || [];
  const folhaDocumental = mes => {
    const evidencia = mesesDocumentais.find(m => m.mes === mes && m.situacao === 'DISPONIVEL');
    return evidencia ? { ...evidencia.fontes[0], valorCentavos: evidencia.valorCentavos } : null;
  };
  const inalterada = confirmacao && leitura.dados.fontesVigentes !== false && confirmacao.contextoRevisao === leitura.dados.contextoRevisao
    && JSON.stringify(serie) === JSON.stringify(confirmacao.serie);
  const estado = inalterada ? 'Confirmada' : confirmacao ? 'Alterada' : completa ? 'Pronta para confirmar'
    : Object.values(rascunho).some(v => v.trim() !== '') ? 'Em preenchimento' : 'Não informada';
  const confirmadaVigente = Boolean(inalterada && !consultaBloqueada && !fontesPendentes && !fontesPreparadas);
  useEffect(() => { onResumo?.({ total: completa ? totalCentavos / 100 : null, estado, ...(individual ? { confirmada: confirmadaVigente } : {}) }); }, [onResumo, completa, totalCentavos, estado, confirmadaVigente, individual]);
  const podeConfirmar = !disabled && !consultaBloqueada && !fontesPendentes && !fontesPreparadas && completa && !inalterada && !!leitura.dados?.contextoRevisao && !!api.confirmarFs12Fechamento;
  async function salvar() {
    if (!podeConfirmar || !conferido || salvando.current || (confirmacao && !motivo.trim())) return;
    const origem = contexto.current;
    let confirmada = null;
    salvando.current = true; setGravando(true); setErro('');
    try {
      const payload = { serie, revisaoEsperada: leitura.dados.revisaoVigente,
        contextoRevisao: leitura.dados.contextoRevisao, motivo: confirmacao ? motivo.trim() : null,
        ...(fontes ? { fontes } : {}) };
      const assinatura = JSON.stringify(payload);
      if (comando.current?.assinatura !== assinatura) comando.current = { assinatura, chave: crypto.randomUUID() };
      const out = await api.confirmarFs12Fechamento(portalClientId, competencia,
        { ...payload, chaveIdempotencia: comando.current.chave });
      if (!ativa.current || contexto.current !== origem) return;
      if (out?.ok !== true || out.autorizaEfeitoFiscal !== false
        || !confirmacaoFs12Valida(out.confirmacao, portalClientId, competencia)
        || out.confirmacao.companyId !== politica.empresaId
        || out.confirmacao.revisao !== payload.revisaoEsperada + 1
        || out.confirmacao.contextoRevisao !== payload.contextoRevisao
        || JSON.stringify(out.confirmacao.serie) !== JSON.stringify(serie))
        throw new Error(out?.message || 'Confirmação indisponível. Confira o histórico antes de tentar novamente.');
      setLeitura(p => ({ dados: { ...p.dados, confirmacao: out.confirmacao,
        revisaoVigente: out.confirmacao.revisao, historico: [out.confirmacao, ...(p.dados.historico || [])] } }));
      rascunhoLido.current = rascunho;
      setConfirmando(false); setConferido(false); setMotivo(''); comando.current = null;
      focoAcao.current?.focus();
      confirmada = out.confirmacao;
    } catch {
      if (ativa.current && contexto.current === origem) setErro('Confirmação indisponível ou em conflito. O rascunho foi preservado. Recarregue o histórico para conferir a revisão antes de tentar novamente.');
    } finally {
      salvando.current = false;
      if (ativa.current) setGravando(false);
    }
    if (confirmada && ativa.current && contexto.current === origem) onConfirmed?.(confirmada);
  }
  const futuro = competencia >= '2027-01';
  return <section className="fechamento-secao fs12-declaratoria" aria-label="FS12 declaratória">
    {!individual && <h3>FS12 declaratória</h3>}
    {individual && <Button type="button" variant="secondary" disabled={disabled || gravando || leitura.carregando || substituirRascunho} onClick={recarregar}>Consultar FS12</Button>}
    {individual && substituirRascunho && <div role="group" aria-label="Substituir rascunho FS12">
      <p>Consultar novamente substituirá as edições manuais pela confirmação salva, se a consulta for concluída. Deseja continuar?</p>
      <div className="fs12-acoes" style={{ display: 'flex', flexWrap: 'wrap' }}>
        <Button type="button" variant="secondary" onClick={() => setSubstituirRascunho(false)}>Manter rascunho FS12</Button>
        <Button type="button" onClick={() => { setSubstituirRascunho(false); setTentativa(t => t + 1); }}>Substituir rascunho FS12</Button>
      </div>
    </div>}
    {!individual && <p>{futuro ? 'A política técnica de 2027 depende de homologação específica.'
      : 'Nos PAs 11/2026 e 12/2026, o PGDAS-D exige a folha para todas as atividades do Simples Nacional, inclusive sem receita.'}</p>}
    {!individual && <p><strong>Fator R:</strong> {temFatorR == null ? 'enquadramento não informado neste contexto.' : temFatorR ? 'há atividade sujeita nas atividades selecionadas.' : 'nenhuma atividade selecionada está marcada como sujeita.'} Informar FS12 não muda o enquadramento.</p>}
    {leitura.carregando && <p role="status">Consultando competências da folha…</p>}
    {leitura.erro && <Aviso tom="atencao" titulo="FS12 indisponível">
      <p role="alert">Não foi possível conferir o contexto. Nenhum valor foi considerado zero. Tente novamente.</p>
      <Button variant="secondary" onClick={recarregar}>Tentar novamente</Button>
    </Aviso>}
    {!meses.length && <PreparacaoBasesSimplesPanel preparacao={leitura.dados?.preparacao} portalClientId={portalClientId} competencia={competencia}
      disabled={gravando || confirmando || consultaBloqueada} onReload={recarregar} />}
    {politica && !meses.length && !leitura.dados?.preparacao?.itens?.length && <Aviso compacto tom="atencao" titulo="Competências a verificar">
      {futuro ? 'Aguarde a homologação da política de 2027; não reutilize a janela de 2026.'
        : politica.situacao === 'FORA_DO_ESCOPO' ? 'O regime comprovado do período está fora do PGDAS-D. Confira o contexto da apuração.'
          : 'Confira a abertura e o histórico do regime no cadastro. Sem vigência mensal inequívoca, não é possível determinar os meses da folha.'}
    </Aviso>}
    {meses.length > 0 && <>
    {!individual && <Aviso compacto tom="atencao" titulo={calculoDisponivel ? "Declaração manual da folha" : "Declaração manual — novo cálculo indisponível"}>
      Informe e confira a folha dos meses indicados. A confirmação registra a declaração manual do contador, sem validação da Receita Federal ou do Departamento Pessoal.
      Somente valores confirmados são gravados. O rascunho é descartado ao fechar ou trocar a competência. Confirmar não calcula nem transmite.
      {recuperado && ' O cálculo recuperado e suas ações continuam usando exclusivamente os dados anteriores, sem incorporar este rascunho.'}
    </Aviso>}
      {individual && !calculoDisponivel && <p role="status">Novo cálculo indisponível.</p>}
      {api.confirmarFs12Fechamento && leitura.dados?.documentosParaConferencia && <Fs12FontesPanel key={`${portalClientId}:${competencia}:${tentativa}`}
        api={api} portalClientId={portalClientId} competencia={competencia} dados={leitura.dados}
        disabled={disabled || gravando || confirmando || consultaBloqueada} onPrepared={preparo => {
          setFontesPreparadas(preparo); setConferido(false);
        }} onDirty={() => { setFontesPreparadas(null); if (fontes) { setFontesPendentes(true); setConferido(false); } }} />}
      {fontesPreparadas && <div role="group" aria-label="Aplicar prévia de fontes FS12">
        <p>A prévia está pronta. Aplicá-la substituirá os valores do rascunho; a confirmação da folha e os dados do cálculo salvo permanecem separados.</p>
        <div className="fs12-acoes">
          <Button type="button" variant="secondary" disabled={disabled || gravando || consultaBloqueada} onClick={() => setFontesPreparadas(null)}>Manter valores atuais</Button>
          <Button type="button" disabled={disabled || gravando || consultaBloqueada} onClick={() => {
            setFontes(fontesPreparadas.fontes); setFontesPendentes(false);
            setRascunho(Object.fromEntries(fontesPreparadas.serie.map(m => [m.mes, (m.valorCentavos / 100).toFixed(2).replace('.', ',')])));
            setFontesPreparadas(null); setConferido(false);
          }}>Aplicar prévia ao rascunho</Button>
        </div>
      </div>}
      {fontesPendentes && <p role="status">A seleção das fontes mudou. Prepare novamente os valores antes de confirmar.</p>}
      {meses.some(mes => folhaDocumental(mes)) && <Button type="button" variant="secondary"
        disabled={disabled || gravando || confirmando || consultaBloqueada}
        onClick={() => {
          setFontes(null); setFontesPendentes(false); setFontesPreparadas(null);
          setRascunho(atual => Object.fromEntries(meses.map(mes => [mes, atual[mes]?.trim() ? atual[mes]
            : folhaDocumental(mes) ? (folhaDocumental(mes).valorCentavos / 100).toFixed(2).replace('.', ',') : ''])));
          setConferido(false);
        }}>Aproveitar folha documental nos campos vazios</Button>}
      {(leitura.dados?.documental?.erro || leitura.dados?.documental?.evidencias?.some(e => e.erro)) && <p role="status">Evidência documental indisponível. Os valores manuais foram preservados.</p>}
      {leitura.dados?.documental?.composicao && <details className="fs12-historico">
        <summary>Composição documental e recolhimentos</summary>
        <p>A folha declarada é um agregado: encargos identificados não são somados novamente. Valores apurados não comprovam pagamento e nenhuma evidência confirma a folha automaticamente.</p>
        {(leitura.dados.documental.limitacoes || []).map(texto => <p key={texto}>{texto}</p>)}
        <ul>{leitura.dados.documental.composicao.map(m => <li key={m.mes}>
          {mesLegivel(m.mes)}: {m.situacao === 'CONFLITO' ? 'divergência entre evidências; confira antes de aproveitar os valores.'
            : m.origem === 'FS12_DOCUMENTAL_AGREGADA' ? `Agregado declarado: ${dinheiro(m.valorCentavos)}. Recolhimentos individuais não certificados.`
              : m.situacao === 'DISPONIVEL' ? `Componentes com cobertura comprovada: ${dinheiro(m.valorCentavos)}. Ainda não confirmados pelo contador.`
              : 'Composição mensal incompleta; ausência de prova não significa valor zero.'}
          {(m.componentes || []).filter(c => c.situacao === 'PAGO_COMPROVADO').map(c => <span key={`${c.tipo}:${c.evidenciaId}`}> {nomeComponente(c.tipo)}: {dinheiro(c.valorCentavos)} com evidência de pagamento; sem acréscimo automático.</span>)}
        </li>)}</ul>
        {!!leitura.dados.documental.tributosDeclarados?.length && <ul>{leitura.dados.documental.tributosDeclarados.map((t, i) => <li key={`${t.fonteId}:${i}`}>
          Declaração {t.numeroDeclaracao} · {mesLegivel(t.competencia)}: valor atribuído à CPP {dinheiro(t.cppApuradaCentavos)}, identificação ainda inconclusiva; CPP paga —. Repartição ainda exige conferência e conciliação.
        </li>)}</ul>}
        {!!leitura.dados.documental.pendenciasRecolhimentos?.length && <p>Há recolhimentos sem comprovação integral ou sem vínculo com a composição da CPP. Confira as guias e seus comprovantes; não os acrescente automaticamente à folha documental.</p>}
        {leitura.dados.documental.recolhimentosLimitados && <p>Consulta de recolhimentos incompleta. A cobertura mensal não foi certificada.</p>}
        {!!leitura.dados.documental.contabilidade?.candidatos?.length && <details>
          <summary>Lançamentos contábeis para conferência</summary>
          <p>Os valores das linhas não identificam, por si, bruto, retenções ou líquido da folha. Baixa contábil não certifica recolhimento fiscal. Confira a declaração e a cobertura mensal antes de informar valores.</p>
          <ul>{leitura.dados.documental.contabilidade.candidatos.map(c => <li key={c.lancamentoId}>
            {mesLegivel(c.competencia)} · {c.subtipo === 'PROLABORE' ? 'Pró-labore' : 'Folha'} · registro contábil {c.dataRegistro || 'sem data'} · {c.status}.
            <ul>{(c.linhas || []).map((l, i) => <li key={l.id || i}>{l.lado === 'D' ? 'Débito' : 'Crédito'} · conta {l.conta}: {dinheiro(l.valorCentavos)}</li>)}</ul>
            <p>Bruto: {dinheiro(c.brutoCentavos)} · retido: {dinheiro(c.retidoCentavos)} · líquido: {dinheiro(c.liquidoCentavos)}. Pagamento fiscal: não comprovado. Declaração e cobertura mensal: não vinculadas.</p>
            {!!c.baixas?.length && <ul>{c.baixas.map(b => <li key={b.id}>
              {b.tipo === 'ESTORNO' || b.estornoDeEntryId ? 'Estorno vinculado' : 'Baixa vinculada'} · registro {b.dataRegistro || 'sem data'} · {b.status}.
              {(b.linhas || []).map((l, i) => <span key={i}> {l.lado === 'D' ? 'Débito' : 'Crédito'}: {dinheiro(l.valorCentavos)}.</span>)}
            </li>)}</ul>}
          </li>)}</ul>
        </details>}
        {leitura.dados.documental.contabilidade?.limitado && <p role="status">Leitura contábil incompleta ou indisponível. Confira os lançamentos; ausência de retorno não significa folha zero.</p>}
        {!!leitura.dados.documental.pendenciasRecolhimentos?.length && <ul>{leitura.dados.documental.pendenciasRecolhimentos.map((p, i) => <li key={`${p.guiaId || 'leitura'}:${i}`}>
          {p.tipo || 'Recolhimentos'}{p.competenciaGuia ? ` · competência ${mesLegivel(p.competenciaGuia)}` : ''} · pagamento {p.dataPagamento || 'sem data efetiva comprovada'}.
          {p.motivo === 'CPP_COMPOSICAO_E_VINCULO_NECESSARIOS' ? ' CPP desconhecida: falta composição conferida e vínculo com a declaração vigente.'
            : p.motivo === 'DATA_EFETIVA_RECOLHIMENTO_NAO_COMPROVADA' ? ' Confira a data no comprovante.'
              : ' Recolhimento integral não comprovado ou leitura indisponível.'}
        </li>)}</ul>}
      </details>}
      <p hidden={individual} role="status" tabIndex={-1} ref={focoAcao}><strong>{estado}</strong> · {informados} de {meses.length} meses preenchidos</p>
      {!individual && completa && <p><strong>{inalterada ? 'Total confirmado' : 'Total informado — ainda não confirmado'}:</strong> {dinheiro(totalCentavos)}</p>}
      {!completa && informados === meses.length && <p role="alert">O total ultrapassa o limite permitido. Revise os valores antes de confirmar.</p>}
      {!individual && confirmacao && <p>Última confirmação: revisão {confirmacao.revisao} · autor {confirmacao.autorNome || confirmacao.autorId} · {new Date(confirmacao.confirmadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} (Brasília).</p>}
      <div className={individual ? "fs12-tabela" : "fs12-grade"} role={individual ? "table" : undefined} aria-label={individual ? "Valores FS12" : undefined}>
        {individual && <div role="row" className="fs12-linha"><span role="columnheader">Competência</span><span role="columnheader">Valor</span></div>}
        {[...meses].sort().map(mes => {
          const valor = rascunho[mes] ?? '';
          const informado = valorFolhaInformado(valor);
          const invalido = valor.trim() !== '' && informado === null;
          const anterior = referenciasFolha(referencia, mes);
          const documental = folhaDocumental(mes);
          const id = `fs12-${mes}`;
          return <div className={individual ? "fs12-mes fs12-linha" : "fs12-mes"} role={individual ? "row" : undefined} key={mes}>
            <label role={individual ? "rowheader" : undefined} htmlFor={id}>{individual ? mesLegivel(mes) : `Folha ${mesLegivel(mes)}`}</label>
            <div role={individual ? "cell" : undefined}>
            <input aria-label={`Folha ${mesLegivel(mes)}`} id={id} type="text" inputMode="decimal" value={valor} placeholder="Não informado"
              aria-invalid={invalido} aria-describedby={`${id}-estado`}
              disabled={disabled || gravando || confirmando || consultaBloqueada} onChange={e => { setRascunho(p => ({ ...p, [mes]: e.target.value })); setFontes(null); setFontesPendentes(false); setFontesPreparadas(null); setConferido(false); }} />
            <span hidden={individual && !invalido} id={`${id}-estado`} className="fs12-situacao">{invalido ? 'Informe valor não negativo com até 2 casas.'
              : informado === null ? 'Ausente · informe a folha do mês.'
                : inalterada ? 'Valor confirmado pelo contador.' : informado === 0 ? 'Zero explícito · não conferido.' : 'Digitado neste rascunho · não conferido.'}</span>
            {mesesDocumentais.some(m => m.mes === mes && m.situacao === 'CONFLITO') && <span className="fs12-pendencia">Documentos PGDAS com valores divergentes · confira as declarações antes de informar a folha.</span>}
            {anterior.situacao === 'DUPLICADA' && <span className="fs12-pendencia">Referências duplicadas · confira a origem.</span>}
            {documental && <span className="fs12-situacao">Documento PGDAS {mesLegivel(documental.competencia)} · declaração {documental.numeroDeclaracao}: {dinheiro(documental.valorCentavos)}. Evidência documental, não confirmada pelo contador.</span>}
            {anterior.situacao === 'INVALIDA' && <span className="fs12-pendencia">Referência histórica inválida · confira a origem.</span>}
            {anterior.valor !== null && (!individual || (informado !== null && informado !== anterior.valor)) && <span className="fs12-situacao">{recuperado ? 'No cálculo recuperado' : 'Memória anterior'}: {dinheiro(anterior.valor)} · referência sem comprovação mensal.
              {informado !== null && informado !== anterior.valor && ' Diverge do rascunho.'}</span>}
            </div>
          </div>;
        })}
        {individual && <div role="row" className="fs12-linha fs12-total"><strong role="rowheader">Total FS12</strong><strong role="cell">{completa ? dinheiro(totalCentavos) : "Não informado"}</strong></div>}
      </div>
      {erro && <Aviso tom="atencao" titulo="Confirmação indisponível">
        <p role="alert">{erro}</p>
        <Button type="button" variant="secondary" disabled={disabled || gravando || (individual && leitura.carregando)} onClick={recarregar}>{individual ? 'Recarregar histórico FS12' : 'Recarregar histórico e descartar rascunho'}</Button>
      </Aviso>}
      {api.confirmarFs12Fechamento && !confirmando && <Button type="button" ref={botaoConfirmar} disabled={!podeConfirmar || gravando}
        onClick={() => { setConferido(false); setConfirmando(true); }}>Confirmar valores da folha</Button>}
      {confirmando && <div className="fs12-confirmacao" aria-busy={gravando}>
        <h4 tabIndex={-1} ref={focoConfirmacao}>Conferir folha de {razao || portalClientId} · {mesLegivel(competencia)}</h4>
        <p>{meses.length} meses · {dinheiro(totalCentavos)}. Declaração manual; não libera cálculo nem transmissão.</p>
        {confirmacao && <label>Motivo da substituição
          <textarea maxLength={1000} value={motivo} disabled={disabled || gravando} onChange={e => setMotivo(e.target.value)} />
        </label>}
        <label className="fs12-conferencia"><input type="checkbox" checked={conferido} disabled={disabled || gravando} onChange={e => setConferido(e.target.checked)} /> Conferi os meses e valores desta apuração.</label>
        <div className="fs12-acoes">
          <Button type="button" variant="secondary" disabled={disabled || gravando} onClick={() => { retornarAosValores.current = true; setConfirmando(false); setConferido(false); }}>Voltar aos valores</Button>
          <Button type="button" disabled={disabled || gravando || !conferido || (confirmacao && !motivo.trim())} onClick={salvar}>{gravando ? 'Gravando confirmação…' : 'Confirmar declaração manual'}</Button>
        </div>
      </div>}
    </>}
    {!individual && !!leitura.dados?.historico?.length && <details className="fs12-historico">
      <summary>Histórico de confirmações ({leitura.dados.historico.length})</summary>
      {leitura.dados.historico.map((r, i) => <details key={r.id}>
        <summary>{i ? 'Revisão anterior' : 'Última revisão confirmada'} · {r.revisao}</summary>
        <p>Autor {r.autorNome || r.autorId} · {new Date(r.confirmadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} (Brasília) · declaração manual.</p>
        {!!r.motivo && <p>Motivo: {r.motivo}</p>}
        {r.conferenciaFontes && <details><summary>Fontes da conferência humana documental</summary>
          <p>Referência: {r.conferenciaFontes.selecao?.referencia}</p>
          <ul>{r.conferenciaFontes.documentos?.map(d => <li key={d.id}>{d.nome || d.id} · versão {d.versao} · meses {d.meses?.join(', ')}</li>)}</ul>
          <p>Os valores vieram das fontes selecionadas no servidor. A conferência não representa confirmação fiscal externa.</p>
        </details>}
        {i > 0 && <p>Substituída pela revisão {leitura.dados.historico[i - 1].revisao}.</p>}
        <ul>{r.serie.map(m => <li key={m.mes}>{mesLegivel(m.mes)}: {dinheiro(m.valorCentavos)}</li>)}</ul>
        <p>Total confirmado: {dinheiro(r.totalCentavos)}</p>
      </details>)}
    </details>}

  </section>;
}

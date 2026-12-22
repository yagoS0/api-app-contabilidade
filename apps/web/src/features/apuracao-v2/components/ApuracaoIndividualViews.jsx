import { entregaPgdasDoFechamento } from '../../apuracao/lib/entregaPgdas';
import { useState } from 'react';
import { ComposicaoConsumida } from './ComposicaoRbt12';
import { transmissaoPendente } from '../../apuracao/components/FluxoPgdasPanel';
import { Button } from '../../../components/ui/Button';
import { Modal } from '../../../components/ui/Modal';
import { tabelaDoAnexo } from '../lib/anexoDaEmpresa';
import { VIGENCIA_ATUAL } from '../../planejamento/lib/tabelasFiscais';
import './apuracao-individual.css';

export const valorConhecido = v => (typeof v === 'number' || typeof v === 'string') && String(v).trim() !== '' && Number.isFinite(Number(v));
export const moedaApuracao = v => valorConhecido(v) ? Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : 'A conferir';
export const percentualApuracao = v => valorConhecido(v) ? `${(Number(v) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%` : 'A conferir';

// Only the domain's contextual Fator R decision resolves III/V. No ratio or tax
// bracket is calculated in this view, including for newly incorporated companies.
export function anexosComprovados(atividades = [], referencia) {
  return [...new Set(atividades.map(a => a.sujeitoFatorR
    ? referencia?.anexoDecidido : a.anexoImplicito).filter(a => ['I', 'II', 'III', 'IV', 'V'].includes(a)))];
}

export function versaoLocalDivergente(dados) {
  const t = dados?.fluxoPgdas?.transmissao;
  return dados?.divergenciaVersoes?.divergente === true || Boolean(t?.numeroDeclaracao && dados?.snapshot?.numeroDeclaracao && t.numeroDeclaracao !== dados.snapshot.numeroDeclaracao);
}

export function ResumoIndividual({ dados, competencia, das, loading, erro, desatualizado, onEtapa, local, localBloqueado = false }) {
  const filial = local?.grupo === true && local.papel === 'FILIAL';
  const receitaLocal = local ? receitasDoFormulario(local.formulario) : null;
  const entrega = entregaPgdasDoFechamento(dados);
  const divergente = versaoLocalDivergente(dados);
  const calculo = !desatualizado && !divergente ? dados?.calculoRecuperavel : null;
  const estado = dados?.estado;
  const incerto = transmissaoPendente(dados);
  const detalheEntrega = incerto && entrega.provada && !entrega.detalhe.includes('nem autoriza retransmissão')
    ? `${entrega.detalhe} Há uma tentativa local com resultado incerto. A declaração localizada não comprova o resultado dessa tentativa nem autoriza retransmissão.` : entrega.detalhe;
  const transmitida = !incerto && dados?.fluxoPgdas?.transmissao?.confirmada === true
    && dados?.fluxoPgdas?.transmissao?.declaracaoAnterior !== true;
  const somenteTransmitida = estado === 'transmitida' || transmitida;
  const formularioTransmitido = !divergente && !desatualizado && !loading && !erro && estado === 'transmitida'
    && dados?.formularioTransmitido?.competencia === competencia
    && dados.formularioTransmitido.portalClientId === dados.portalClientId
    && dados.formularioTransmitido.revisao === dados.snapshot?.idempotencyKey
    && dados.formularioTransmitido.numeroDeclaracao === dados.snapshot?.numeroDeclaracao
    ? dados.formularioTransmitido : null;
  const receitas = divergente ? { interno: null, externo: null } : somenteTransmitida ? receitasDoFormulario(formularioTransmitido?.formulario)
    : calculo?.calculoId ? receitasDoFormulario(calculo.formulario) : desatualizado
      ? { interno: null, externo: null } : dados?.faturamento;
  const bloqueado = localBloqueado || divergente || loading || !!erro || !dados || incerto || estado === 'transmitida' || transmitida;
  return <section className="ap-ind-card" aria-label="Resumo e ações da competência" aria-busy={loading}>
    <div className="ap-ind-contexto">Competência <strong>{competencia}</strong>{loading && ' · Carregando…'}</div>
    <dl className="ap-ind-resumo">
      <div><dt>Receita interna</dt><dd>{moedaApuracao(receitaLocal ? receitaLocal.interno : receitas?.interno)}</dd></div>
      <div><dt>Receita externa</dt><dd>{moedaApuracao(receitaLocal ? receitaLocal.externo : receitas?.externo)}</dd></div>
      <div><dt>Receita acumulada RBT12</dt><dd>{moedaApuracao(divergente || desatualizado ? null : somenteTransmitida ? formularioTransmitido?.rbt12 : calculo ? calculo.rbt12 : dados?.rbt12)}</dd></div>
    </dl>
    {somenteTransmitida && !formularioTransmitido && <p role="status">Formulário transmitido indisponível: identidade ou revisão não comprovada.</p>}
    {local?.grupo && <p>Receitas do estabelecimento · {local.cnpj}{!filial && " · RBT12 e DAS consolidados da pessoa jurídica"}</p>}
    <div className="ap-ind-etapas">
      {[
        ['calcular', 'Calcular', bloqueado, calculo ? 'Cálculo salvo' : 'Preparar dados'],
        ['revisar', 'Revisar / Fechar', filial || bloqueado || !calculo?.calculoId || desatualizado, estado === 'fechada' || somenteTransmitida ? 'Apuração confirmada' : 'Conferir cálculo'],
        ['transmitir', 'Transmitir', filial || bloqueado || !calculo?.calculoId || estado !== 'fechada' || desatualizado, incerto ? 'Transmissão aguardando confirmação.' : transmitida ? 'Transmitida' : 'Entrega à Receita'],
      ].map(([id, label, disabled, situacao], i) => <div className="ap-ind-etapa" key={id}>
        <span aria-hidden="true">{i + 1}</span><div><Button variant="secondary" disabled={disabled} onClick={() => onEtapa(id)}>{label}</Button><small>{id === 'transmitir' && dados ? <><span aria-hidden="true">ⓘ </span>{entrega.rotulo}<br />{<span role={incerto && entrega.provada ? 'alert' : undefined}>{detalheEntrega}</span>}{incerto && <><br />Transmissão aguardando confirmação.</>}</> : situacao}</small></div>
      </div>)}
    </div>
    {!filial && <div className="ap-ind-das"><span>{divergente ? 'DAS local histórico · conferir versão oficial' : desatualizado ? 'DAS salvo · revisar base' : das.label}</span><strong>{divergente ? '—' : moedaApuracao(das.valor)}</strong></div>}
  </section>;
}

export function AnexosIndividual({ atividades = [], referencia, rbt12, folha12m, competencia, baseEnquadramento }) {
  const [aberto, setAberto] = useState(null);
  const anexos = anexosComprovados(atividades, referencia);
  const resolver = a => a.sujeitoFatorR ? referencia?.anexoDecidido : a.anexoImplicito;
  const pendentes = atividades.filter(a => !anexos.includes(resolver(a)));
  const linhas = [...anexos.map(anexo => ({ anexo, itens: atividades.filter(a => resolver(a) === anexo) })),
    ...(pendentes.length || !atividades.length ? [{ anexo: null, itens: pendentes }] : [])];
  const linhaFator = linhas.find(l => l.itens.some(a => a.sujeitoFatorR));
  const baseValida = competencia?.startsWith('2026-') && baseEnquadramento?.competencia === competencia
    && baseEnquadramento?.politica?.competencia === competencia && valorConhecido(baseEnquadramento.valor) && Number(baseEnquadramento.valor) >= 0;
  const tabela = aberto ? tabelaDoAnexo(aberto, baseValida ? baseEnquadramento.valor : null) : null;
  const faixaAtual = baseValida && Number(baseEnquadramento.valor) === 0 ? 1 : tabela?.faixaDaEmpresa;
  return <section className="ap-ind-card ap-ind-quadro" aria-label="Anexos e Fator R">
    <h3>Anexos e Fator R</h3>
    {linhas.map(linha => {
      const interno = linha.itens.length ? totalAtividades(linha.itens, 'valorInterno') : null;
      const externo = linha.itens.length ? totalAtividades(linha.itens, 'valorExterno') : null;
      return <dl className="ap-ind-anexos-grade" key={linha.anexo || 'pendente'}>
        <div><dt>Resultado</dt><dd>{linha.anexo ? <Button variant="secondary" onClick={() => setAberto(linha.anexo)}>Anexo {linha.anexo}</Button>
          : <span role="status">{linha.itens.some(a => a.sujeitoFatorR) ? 'Anexo III / V a conferir — Fator R não comprovado.' : 'Anexo a conferir.'}</span>}</dd></div>
        <div><dt>Receita do anexo</dt><dd>{moedaApuracao(interno == null || externo == null ? null : interno + externo)}</dd></div>
        {linha === linhaFator && <>
          <div><dt>FS12</dt><dd>{moedaApuracao(folha12m)}</dd></div>
          <div><dt>RBT12</dt><dd>{moedaApuracao(rbt12)}</dd></div>
          <div><dt>Fator R</dt><dd>{percentualApuracao(referencia?.fatorR)}</dd></div>
        </>}
      </dl>;
    })}
    {tabela && <Modal titulo={`Anexo ${aberto} · ${competencia}`} tamanho="lg" className="ap-ind-modal" aoFechar={() => setAberto(null)}>
      <p>Tabela de referência {VIGENCIA_ATUAL}. {faixaAtual ? `Base vigente de enquadramento: ${moedaApuracao(baseEnquadramento.valor)} · mercados interno e externo.` : 'Faixa aplicável não fornecida pelo domínio; nenhuma linha foi presumida.'}</p>
      {faixaAtual && baseEnquadramento.fundamento && <small>{baseEnquadramento.fundamento}</small>}
      <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label={`Tabela do Anexo ${aberto}`}><table className="ap-ind-table"><thead><tr><th>Faixa</th><th>Receita bruta em 12 meses</th><th>Alíquota nominal</th><th>Parcela a deduzir</th></tr></thead><tbody>
        {tabela.faixas.map(f => <tr key={f.faixa} className={faixaAtual === f.faixa ? 'ap-ind-faixa-atual' : undefined}><td>{f.faixa}ª{faixaAtual === f.faixa && <span className="ap-ind-current-label">Atual</span>}</td><td>{moedaApuracao(f.de)} a {moedaApuracao(f.ate)}</td><td>{percentualApuracao(f.aliquota)}</td><td>{moedaApuracao(f.pd)}</td></tr>)}
      </tbody></table></div>
      {competencia.slice(0, 4) !== '2026' && <p role="status">Esta referência não comprova a regra aplicável à competência selecionada.</p>}
      {tabela.cppForaDoDas && <p>A CPP deste anexo é recolhida fora do DAS.</p>}
      {!!tabela.foraDoDasNaSextaFaixa.length && <p>Na 6ª faixa: {tabela.foraDoDasNaSextaFaixa.join(' e ').toUpperCase()} fora do DAS.</p>}
    </Modal>}
  </section>;
}

function totalAtividades(atividades, campo) {
  return atividades.length && atividades.every(a => valorConhecido(a[campo]))
    ? atividades.reduce((s, a) => s + Number(a[campo]), 0) : null;
}

function receitasDoFormulario(formulario) {
  if (!formulario) return { interno: null, externo: null };
  return {
    interno: formulario?.semMovimento === true ? 0 : totalAtividades(formulario?.atividades || [], 'valorInterno'),
    externo: formulario?.semMovimento === true ? 0 : totalAtividades(formulario?.atividades || [], 'valorExterno'),
  };
}

export function RevisaoIndividual({ resultado, formulario, dados, transmitir = false }) {
  const [base, setBase] = useState(null);
  const recuperado = dados?.calculoRecuperavel;
  const mesmaRevisao = typeof resultado?.calculoId === 'string' && resultado.calculoId.trim() !== ''
    && resultado.calculoId === recuperado?.calculoId
    && ['ORIGINAL', 'RETIFICACAO'].includes(resultado.intencao)
    && resultado.intencao === recuperado.intencao;
  const baseConsumida = resultado?.rbt12Base ?? (mesmaRevisao ? dados?.rbt12Consumido : null);
  const totalConsumido = resultado?.rbt12Base != null
    ? resultado.rbt12Base.rbt12 ?? resultado.rbt12
    : mesmaRevisao ? baseConsumida?.rbt12 ?? recuperado.rbt12 : null;

  const atividades = formulario?.atividades || [];
  const folha = formulario?.folhaMensal12 || [];
  const { interno, externo } = receitasDoFormulario(formulario);
  const fs12 = folha.length && folha.every(f => valorConhecido(f.valor)) ? folha.reduce((s, f) => s + Number(f.valor), 0) : null;
  const anexos = anexosComprovados(atividades, dados?.referenciaFatorR);
  const nominal = atividade => {
    const anexo = atividade.sujeitoFatorR ? dados?.referenciaFatorR?.anexoDecidido : atividade.anexoImplicito;
    const prova = dados?.aliquotasNominais;
    const valor = resultado?.calculoId && prova?.calculoId === resultado.calculoId && prova?.competencia === dados?.competencia ? prova.valores?.[anexo] : null;
    return valorConhecido(valor) ? percentualApuracao(valor) : '—';
  };
  const receitaTotal = interno == null || externo == null ? null : interno + externo;
  const efetivo = receitaTotal > 0 && valorConhecido(resultado?.dasValor) && Number(resultado.dasValor) >= 0 ? Number(resultado.dasValor) / receitaTotal : null;
  if (transmitir) return <div className="ap-ind-revisao"><dl className="ap-ind-resumo">
    <div><dt>Receita total</dt><dd>{moedaApuracao(receitaTotal)}</dd></div>
    <div><dt>DAS calculado</dt><dd>{moedaApuracao(resultado?.dasValor)}</dd></div>
    <div><dt>Anexos</dt><dd>{anexos.length ? anexos.join(' · ') : '—'}</dd></div>
  </dl></div>;
  return <div className="ap-ind-revisao">
    {base === 'rbt12' && <ComposicaoConsumida linhas={baseConsumida?.detalhePorMes} rbt12={totalConsumido} aoFechar={() => setBase(null)} />}
    {formulario?.grupoEstabelecimentos && <section aria-label="Estabelecimentos do cálculo salvo">
      <h3>Estabelecimentos do cálculo salvo</h3>
      <p>Competência {formulario.grupoEstabelecimentos.competencia} · revisão {formulario.grupoEstabelecimentos.revisao}</p>
      <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label="Distribuição salva"><table className="ap-ind-table"><thead><tr><th>Estabelecimento</th><th>Interno</th><th>Externo</th></tr></thead><tbody>
        {(formulario.grupoEstabelecimentos.estabelecimentos || []).map(e => {
          const total = formulario.totaisEstabelecimentos?.find(t => t.cnpj === e.cnpj);
          return <tr key={e.cnpj}><th>{e.cnpj} · {e.portalClientId === formulario.grupoEstabelecimentos.matrizPortalClientId ? 'Matriz' : 'Filial'}</th><td>{moedaApuracao(total?.valorInterno)}</td><td>{moedaApuracao(total?.valorExterno)}</td></tr>;
        })}
      </tbody><tfoot><tr><th>Consolidado salvo</th><td>{moedaApuracao(formulario.totaisConsolidados?.valorInterno)}</td><td>{moedaApuracao(formulario.totaisConsolidados?.valorExterno)}</td></tr></tfoot></table></div>
    </section>}
    <section><dl className="ap-ind-resumo">
      <div><dt>Receita interna</dt><dd>{moedaApuracao(interno)}</dd></div><div><dt>Receita externa</dt><dd>{moedaApuracao(externo)}</dd></div>
      <div><dt>Receita total</dt><dd>{moedaApuracao(interno == null || externo == null ? null : interno + externo)}</dd></div>
    </dl></section>
    {!transmitir && <section>
      <div className="ap-ind-bases">{[['rbt12', 'RBT12', resultado?.rbt12], ['fs12', 'FS12', fs12]].map(([id, label, total]) => <Button key={id} variant="secondary" aria-expanded={base === id} onClick={() => setBase(base === id ? null : id)}>{id === 'rbt12' ? 'Composição da RBT12' : label + ' · ' + moedaApuracao(total)}</Button>)}</div>
      {base === 'fs12' && <Modal titulo="FS12" tamanho="sm" aoFechar={() => setBase(null)}><SerieSalva titulo="FS12 do cálculo salvo" linhas={[...folha].sort((a, b) => String(a.pa).localeCompare(String(b.pa))).map(f => ({ mes: f.pa, valor: f.valor }))} /><p>Total da FS12: <strong>{moedaApuracao(fs12)}</strong></p></Modal>}
      {atividades.some(a => a.sujeitoFatorR) && <p>Fator R: {percentualApuracao(dados?.referenciaFatorR?.fatorR)}</p>}
    </section>}
    <section><h3>Classificações e anexos</h3>{transmitir ? <p>{anexos.length ? anexos.map(a => `Anexo ${a}`).join(' · ') : 'Enquadramento a conferir'}</p> : <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label="Classificações salvas"><table className="ap-ind-table"><thead><tr><th>Classificação / tratamentos</th><th>Anexo</th><th>Alíquota nominal</th><th>Interno</th><th>Externo</th></tr></thead><tbody>{atividades.map((a, i) => <tr key={i}>
      <td>{a.descricao || `Atividade ${a.idAtividade}`}{a.cnpjEstabelecimento && <small>{a.cnpjEstabelecimento}</small>}{a.uf && <small>{a.uf} · {a.codigoMunicipio || ''}</small>}<TratamentosDaAtividade atividade={a} /></td>
      <td>{a.sujeitoFatorR ? dados?.referenciaFatorR?.anexoDecidido || 'III / V a conferir' : a.anexoImplicito || 'A conferir'}</td><td>{nominal(a)}</td><td>{moedaApuracao(a.valorInterno)}</td><td>{moedaApuracao(a.valorExterno)}</td>
    </tr>)}</tbody></table></div>}</section>
    <section><div className="ap-ind-das"><span>DAS calculado</span><strong>{moedaApuracao(resultado?.dasValor)}</strong></div>
      <p>Percentual efetivo sobre a receita: {efetivo == null ? '—' : percentualApuracao(efetivo)}</p>
      <h3>Repartição dos tributos</h3>{resultado?.tributos?.length ? <dl className="ap-ind-tributos">{resultado.tributos.map((t, i) => <div key={`${t.codigo}:${i}`}><dt>{t.nome}</dt><dd>{moedaApuracao(t.valor)}</dd></div>)}</dl> : <p role="status">Repartição não fornecida pelo contrato do cálculo recuperado. Consulte o extrato validado; nenhum valor foi estimado.</p>}
    </section>
  </div>;
}

export function TratamentosDaAtividade({ atividade }) {
  const rotulos = { qualificacoesTributarias: 'Qualificações', isencoes: 'Isenções', reducoes: 'Reduções', exigibilidadesSuspensas: 'Exigibilidades suspensas', referenciasTributarias: 'Referências locais' };
  const descrever = valor => valor == null ? 'Não informado' : typeof valor === 'object'
    ? Object.entries(valor).map(([campo, conteudo]) => `${campo}: ${descrever(conteudo)}`).join(' · ')
    : String(valor);
  return <>{Object.entries(rotulos).filter(([k]) => Array.isArray(atividade[k]) && atividade[k].length).map(([k, label]) =>
    <small key={k}>{label}: {atividade[k].map(descrever).join(' ; ')}</small>)}
    {atividade.codigoOutroMunicipio !== undefined && <small>Município de destino do ISS: {atividade.codigoOutroMunicipio}</small>}
    {atividade.outraUf && <small>UF de destino: {atividade.outraUf}</small>}
  </>;
}

function SerieSalva({ titulo, linhas, mercados = false }) {
  return <div className="ap-ind-scroll" tabIndex={0} role="region" aria-label={titulo}>{!linhas.length ? <p>Composição mensal não disponível no cálculo salvo.</p> : <table className="ap-ind-table"><caption>{titulo}</caption><thead><tr><th>Competência</th>{mercados ? <><th>Interno</th><th>Externo</th></> : <th>Valor</th>}</tr></thead><tbody>{linhas.map((m, i) => <tr key={`${m.mes}:${i}`}><th>{m.mes}</th>{mercados ? <><td>{moedaApuracao(m.interno)}</td><td>{moedaApuracao(m.externo)}</td></> : <td>{moedaApuracao(m.valor)}</td>}</tr>)}</tbody></table>}</div>;
}

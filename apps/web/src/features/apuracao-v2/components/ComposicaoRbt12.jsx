import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import './composicaoRbt12.css';

const moeda = v => v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const situacoes = { MANUAL: 'Informada manualmente', DECLARADA: 'Receita declarada', LACUNA: 'Lacuna', CONFLITO: 'Versões em conflito', ANTERIOR_ABERTURA: 'Anterior à abertura' };
const motivos = { MANUAL_DIVERGE_DOCUMENTO: 'Preenchimento manual diverge do documento', VIGENCIA_INCONCLUSIVA: 'Vigência a conferir', VALORES_DIVERGENTES: 'Valores declarados divergentes' };
const versoes = { VIGENTE: 'Vigente', SUBSTITUIDA: 'Substituída', INCONCLUSIVA: 'Vigência a conferir' };
const erros = { PDF_AUSENTE: 'PDF ausente', VINCULO_DOCUMENTAL_INVALIDO: 'Vínculo documental a conferir', LIMITE_ARQUIVOS: 'Limite de arquivos atingido',
  IDENTIDADE_DOCUMENTAL_NAO_COMPROVADA: 'Empresa, competência ou declaração do documento não comprovada',
  PDF_MUITO_GRANDE: 'Documento excede o limite de leitura', RECEITAS_NAO_LEGIVEIS: 'Receitas não legíveis', PDF_INDISPONIVEL_OU_ILEGIVEL: 'PDF indisponível ou ilegível' };

export function ComposicaoRbt12({ api, companyId, competencia, baseConsumida, expandida = false }) {
  const contexto = `${companyId}:${competencia}`;
  const atual = useRef(contexto);
  atual.current = contexto;
  const sequencia = useRef(0);
  const [estado, setEstado] = useState({ contexto, carregando: false, dados: null, erro: '' });
  useEffect(() => () => { sequencia.current += 1; }, [contexto]);
  const visivel = estado.contexto === contexto ? estado : { carregando: false, dados: null, erro: '' };
  async function consultar() {
    const pedido = ++sequencia.current;
    setEstado({ contexto, carregando: true, dados: null, erro: '' });
    try {
      const r = await api.getComposicaoRbt12(companyId, competencia);
      if (!r?.ok || r.composicao?.portalClientId !== companyId || r.composicao?.competencia !== competencia || !Array.isArray(r.composicao?.meses) || !Array.isArray(r.composicao?.fontes)) throw Error('Resposta indisponível');
      if (atual.current === contexto && pedido === sequencia.current) setEstado({ contexto, carregando: false, dados: r.composicao, erro: '' });
    } catch {
      if (atual.current === contexto && pedido === sequencia.current) setEstado({ contexto, carregando: false, dados: null,
        erro: 'Não foi possível consultar as fontes locais. Confira seu acesso e tente novamente.' });
    }
  }
  const dados = visivel.dados;
  return <details className="composicao-rbt12" key={contexto} open={expandida || undefined}>
    <summary>Composição histórica do RBT12</summary>
    <div className="composicao-rbt12__conteudo">
      <Button variant="secondary" size="sm" onClick={consultar} disabled={visivel.carregando}>
        {visivel.carregando ? 'Lendo fontes locais…' : dados ? 'Atualizar fontes locais' : 'Consultar fontes locais'}
      </Button>
      {visivel.carregando && <p role="status">Recuperando texto e PDFs já armazenados.</p>}
      {visivel.erro && <p role="alert">{visivel.erro}</p>}
      {baseConsumida && <details><summary>Base consumida no cálculo salvo · {moeda(baseConsumida.rbt12)}</summary>
        <p>Foto do cálculo salvo; consultar fontes atuais não altera esses valores.</p>
        <ul>{baseConsumida.detalhePorMes?.map(m => <li key={m.pa}>{m.pa} · interno {moeda(m.valorInterno)} · externo {moeda(m.valorExterno)}</li>)}</ul>
      </details>}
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
        <details><summary>Fontes e versões consultadas ({dados.fontes.length})</summary>
          {dados.fontes.length === 0 ? <p>Nenhuma declaração vinculada localizada.</p> : <ul>{dados.fontes.map(f => <li key={`${f.competencia}:${f.id}`}>
            PA {f.competencia} · declaração {f.numeroDeclaracao} · {versoes[f.situacao] || f.situacao}
            {f.meio && ` · ${f.meio === 'PDF_LOCAL' ? 'PDF armazenado' : 'Texto salvo'}`}
            {f.erro && ` · ${erros[f.erro] || 'Leitura a conferir'}`}<span className="composicao-rbt12__fonte">Versão {f.id}</span>
          </li>)}</ul>}
        </details>
      </>}
    </div>
  </details>;
}

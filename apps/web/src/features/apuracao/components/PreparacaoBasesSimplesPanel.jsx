import { Button } from '../../../components/ui/Button';
import { InternalLink } from '../../../components/ui/InternalLink';
import { companyTabPath } from '../../companies/detail/lib/rotasDaEmpresa';

const destinos = { CADASTRO_EMPRESA: 'edit', CADASTRO_FISCAL: 'cadastroFiscal', FONTES_RECEITA: 'automacao', APURACAO: 'cadastroFiscal' };

// Apresenta decisões recebidas do domínio. Não deduz vigência, Fator R ou aptidão.
// Outra aba conserva seleção, competência e rascunhos do contexto de origem.
export function PreparacaoBasesSimplesPanel({ preparacao, portalClientId, competencia, onReload, disabled = false }) {
  if (preparacao?.versao !== 1 || !Array.isArray(preparacao.itens) || !preparacao.itens.length) return null;
  const acoes = [...new Map(preparacao.itens.filter(i => destinos[i.acao?.destino]).map(i => [i.acao.destino, i.acao])).values()];
  return <section aria-label="Preparação das bases do Simples Nacional">
    {preparacao.itens.map(item => <p key={item.codigo}>{item.mensagem}</p>)}
    {!!acoes.length && <>
      <div className="operacoes-acoes">{acoes.map(acao => <InternalLink key={acao.destino} className="btn btn-secondary btn-sm"
        href={`${companyTabPath(portalClientId, destinos[acao.destino])}?competencia=${encodeURIComponent(competencia)}&origem=operacoes`} target="_blank" rel="noopener noreferrer">
        {acao.rotulo} (nova aba)
      </InternalLink>)}</div>
      <p>Após conferir {competencia}, retorne a esta aba e atualize a preparação. Abrir o cadastro não confirma a base nem libera cálculo.</p>
    </>}
    {onReload && <Button variant="secondary" size="sm" disabled={disabled} onClick={onReload}>Atualizar preparação</Button>}
  </section>;
}

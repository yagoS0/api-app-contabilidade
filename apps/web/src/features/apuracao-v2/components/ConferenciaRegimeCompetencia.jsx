import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import { Modal } from '../../../components/ui/Modal';
import { InternalLink } from '../../../components/ui/InternalLink';
import { companyTabPath } from '../../companies/detail/lib/rotasDaEmpresa';
import './conferencia-regime-competencia.css';

const regimes = { SIMPLES: 'Simples Nacional', PRESUMIDO: 'Lucro Presumido', REAL: 'Lucro Real', MEI: 'MEI' };
const data = value => value ? String(value).slice(0, 10).split('-').reverse().join('/') : 'Sem término informado';
const nome = c => c.razao || c.razaoSocial || c.cnpj || c.companyId;

function Conferencia({ api, companies, competencia }) {
  const [checked, setChecked] = useState({}), [results, setResults] = useState({}), [busy, setBusy] = useState(false);
  const active = useRef(true), lock = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const chosen = companies.filter(c => checked[c.companyId]);
  async function consultar() {
    if (lock.current || !chosen.length) return;
    lock.current = true; setBusy(true); setResults({});
    try {
      // Uma empresa por vez, sem operações fiscais, preservando falhas individuais.
      for (const company of chosen) {
        if (!active.current) break;
        let result;
        try {
          const value = await api.getRegimeCompetenciaEvidence(company.companyId, competencia);
          if (value?.ok !== true || value.companyId !== company.companyId || value.competencia !== competencia
            || value.somenteLeitura !== true || !Array.isArray(value.vigencias) || !Array.isArray(value.documentos) || !Array.isArray(value.lacunas)) {
            throw Error('Resposta de conferência inválida.');
          }
          result = { value };
        } catch (e) { result = { error: e.message || 'Não foi possível ler esta empresa.' }; }
        if (active.current) setResults(old => ({ ...old, [company.companyId]: result }));
      }
    } finally { lock.current = false; if (active.current) setBusy(false); }
  }
  return <section className="conferencia-regime" aria-busy={busy}>
    <p>Competência {competencia}. Consulta de registros internos, sem gravação ou consulta à Receita. Selecionar não comprova elegibilidade.</p>
    <div className="conferencia-regime-acoes">
      <Button variant="secondary" disabled={busy} onClick={() => setChecked(Object.fromEntries(companies.map(c => [c.companyId, true])))}>Selecionar todas ({companies.length})</Button>
      <Button variant="secondary" disabled={busy || !chosen.length} onClick={() => setChecked({})}>Limpar seleção</Button>
      <Button disabled={busy || !chosen.length || !api.getRegimeCompetenciaEvidence} onClick={consultar}>Consultar evidências ({chosen.length})</Button>
    </div>
    {!api.getRegimeCompetenciaEvidence && <p role="alert">Conferência indisponível neste ambiente.</p>}
    {busy && <p role="status">Lendo evidências internas… {Object.keys(results).length}/{chosen.length}</p>}
    {!companies.length && <p>Nenhuma empresa neste conjunto.</p>}
    {companies.map(company => {
      const result = results[company.companyId], value = result?.value;
      const href = tab => `${companyTabPath(company.companyId, tab)}?competencia=${encodeURIComponent(competencia)}`;
      return <article key={company.companyId} className="conferencia-regime-empresa">
        <label><input type="checkbox" disabled={busy} checked={!!checked[company.companyId]} onChange={e => setChecked(old => ({ ...old, [company.companyId]: e.target.checked }))} />{nome(company)}</label>
        {result?.error && <p role="alert">{result.error}</p>}
        {value && <>
          <p>{regimes[value.regime] || 'Regime a conferir'} · {competencia}</p>
          {value.lacunas.map(text => <p key={text}>{text}</p>)}
          <details><summary>Fontes, vigências e cobertura</summary>
            <p>Cadastro atual: {value.cadastro?.regimeAtual || 'Não informado'} · opção SN: {value.cadastro?.dataOpcaoSN ? data(value.cadastro.dataOpcaoSN) : 'Não informada'}. O cadastro atual não substitui o histórico.</p>
            {!value.vigencias.length && <p>Nenhuma vigência cadastrada.</p>}
            {value.vigencias.map(v => <div key={v.id}><strong>{v.regime}</strong> · {data(v.inicio)} a {data(v.fim)}<p>Fonte: Cadastro · registro {v.id} · revisão {v.revisao || 'Não informada'}</p>{v.observacao && <p>{v.observacao}</p>}</div>)}
            {!value.documentos.length && <p>Nenhum registro PGDAS encontrado nesta leitura.</p>}
            {value.documentos.map(d => <div key={`${d.competencia}:${d.id}`}>
              <strong>PGDAS {d.competencia}</strong> · {d.atual ? 'Registro atual' : 'Versão histórica'}
              <p>{d.verificacao === 'VERIFICADO' ? `Identidade e PA verificados · cobertura ${d.cobertura}` : d.verificacao === 'INDISPONIVEL' ? 'Leitura indisponível' : 'Conteúdo ainda não verificado'}{d.motivo ? ` · ${d.motivo}` : ''}</p>
              <p>Declaração {d.numeroDeclaracao || 'Não identificada'} · referência {d.id} · {d.meio || 'Sem leitura do conteúdo'}</p>
              {d.revisao && <p>Revisão da fonte: {d.revisao}</p>}
              <InternalLink href={`${companyTabPath(company.companyId, 'cadastroFiscal')}?competencia=${encodeURIComponent(d.competencia)}`}>Abrir período {d.competencia}</InternalLink>
            </div>)}
            <p>PGDAS comprova somente o período identificado; não estabelece continuidade do regime. Texto verificado não comprova disponibilidade do PDF.</p>
          </details>
          <div className="conferencia-regime-acoes"><InternalLink href={href('cadastro')}>Conferir vigências no cadastro</InternalLink><InternalLink href={href('perfilFiscal')}>Abrir perfil fiscal</InternalLink></div>
        </>}
      </article>;
    })}
  </section>;
}

export function ConferenciaRegimeCompetencia({ api, companies, competencia, disabled = false, embedded = false, open: controlledOpen, onOpenChange, triggerRef, registerDetailClose }) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange || setLocalOpen;
  const heading = useRef(null);
  const identity = JSON.stringify([competencia, companies.map(c => c.companyId)]);
  const previousIdentity = useRef(identity);
  useEffect(() => {
    if (previousIdentity.current !== identity) setOpen(false);
    previousIdentity.current = identity;
  }, [identity, setOpen]);
  useEffect(() => {
    if (!open || !embedded) return undefined;
    heading.current?.focus();
    return registerDetailClose?.(() => setOpen(false));
  }, [open, embedded, registerDetailClose, setOpen]);
  if (!/^2026-(0[1-9]|1[0-2])$/.test(competencia || '')) return null;
  if (open && embedded) return <section aria-label={`Vigências do regime · ${competencia}`}>
    <h3 ref={heading} tabIndex={-1}>Vigências do regime · {competencia}</h3>
    <Conferencia key={identity} api={api} companies={companies} competencia={competencia} />
    <Button variant="secondary" onClick={() => setOpen(false)}>Voltar à conferência de cálculos</Button>
  </section>;
  return <><Button ref={triggerRef} variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>Conferir vigências</Button>
    {open && <Modal titulo={`Vigências do regime · ${competencia}`} tamanho="lg" aoFechar={() => setOpen(false)}>
      <Conferencia key={identity} api={api} companies={companies} competencia={competencia} />
    </Modal>}
  </>;
}

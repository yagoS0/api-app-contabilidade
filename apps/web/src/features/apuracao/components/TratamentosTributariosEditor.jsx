import { Button } from '../../../components/ui/Button';
import { CAMPOS_TRATAMENTO, QUALIFICACOES, MOTIVOS_SUSPENSAO, UFS, validarTratamentosFormulario } from '../lib/tratamentosTributariosFormulario';

const nomes = { qualificacoesTributarias: 'Qualificação', isencoes: 'Isenção', reducoes: 'Redução', exigibilidadesSuspensas: 'Suspensão' };
export function TratamentosTributariosEditor({ atividade, opcoes, competencia, onChange, disabled = false, parcela = 1 }) {
  const erro = validarTratamentosFormulario(atividade, opcoes, competencia);
  const alterar = patch => onChange({ ...atividade, ...patch });
  const destino = (campo, valor) => { const novo = { ...atividade }; if (valor === '') delete novo[campo]; else novo[campo] = valor; onChange(novo); };
  const atualizar = (campo, codigo, patch) => alterar({ [campo]: (atividade[campo] || []).map(i => (i.codigoTributo ?? i.codTributo) === codigo ? { ...i, ...patch } : i) });
  const remover = (campo, codigo) => alterar({ [campo]: (atividade[campo] || []).filter(i => (i.codigoTributo ?? i.codTributo) !== codigo), referenciasTributarias: (atividade.referenciasTributarias || []).filter(r => r.codigoTributo !== codigo || r.tipo !== campo) });
  const referencia = (campo, codigo, valor) => alterar({ referenciasTributarias: [...(atividade.referenciasTributarias || []).filter(r => r.codigoTributo !== codigo || r.tipo !== campo), ...(valor ? [{ codigoTributo: codigo, tipo: campo, referencia: valor }] : [])] });
  const disponivel = opcoes?.vigente && opcoes.competencia === competencia;
  return <fieldset className="ap-ind-tratamentos" disabled={disabled || !disponivel}>
    <legend>Tratamentos da parcela {parcela}</legend>
    {erro && <p role="status">{erro}</p>}
    {disponivel && <>
      <div className="ap-ind-tratamentos-grid">
        {opcoes.destino?.codigoOutroMunicipio !== 'PROIBIDO' && <label>Município de destino do ISS<input inputMode="numeric" value={atividade.codigoOutroMunicipio ?? ''} onChange={e => destino('codigoOutroMunicipio', e.target.value)} /></label>}
        <label>Outra UF<select value={atividade.outraUf || ''} onChange={e => destino('outraUf', e.target.value)}><option value="">Não informada</option>{UFS.map(uf => <option key={uf}>{uf}</option>)}</select></label>
      </div>
      {opcoes.tributos.map(t => {
        const codigo = t.codigoTributo;
        const ativos = CAMPOS_TRATAMENTO.filter(campo => atividade[campo]?.some(i => (i.codigoTributo ?? i.codTributo) === codigo));
        return <details key={codigo}><summary>{t.nome}{ativos.length ? ` · ${ativos.map(c => nomes[c]).join(' / ')}` : ' · Sem tratamento especial'}</summary>
          {CAMPOS_TRATAMENTO.map(campo => {
            const item = atividade[campo]?.find(i => (i.codigoTributo ?? i.codTributo) === codigo);
            const permitido = campo === 'qualificacoesTributarias' ? t.qualificacoes.length : campo === 'exigibilidadesSuspensas' ? t.motivosSuspensao.length : t.identificadoresBeneficio.length;
            if (!item && !permitido) return null;
            const conflito = ativos.some(c => c !== campo && !(['isencoes', 'reducoes'].includes(c) && ['isencoes', 'reducoes'].includes(campo)));
            const label = `${nomes[campo]} de ${t.nome}`;
            return <section key={campo} aria-label={label}>
              {!item ? <Button variant="secondary" disabled={conflito} onClick={() => alterar({ [campo]: [...(atividade[campo] || []), campo === 'qualificacoesTributarias' ? { codigoTributo: codigo, id: '' } : campo === 'exigibilidadesSuspensas' ? { codTributo: codigo, numeroProcesso: '', uf: '', vara: '', motivo: '', existeDeposito: '' } : { codTributo: codigo, identificador: '', valor: '', ...(campo === 'reducoes' ? { percentualReducao: '' } : {}) }] })}>Adicionar {label.toLowerCase()}</Button> : <>
                <div className="ap-ind-section-head"><strong>{label}</strong><Button variant="secondary" onClick={() => remover(campo, codigo)}>Remover {label.toLowerCase()}</Button></div>
                <div className="ap-ind-tratamentos-grid">
                  {campo === 'qualificacoesTributarias' && <label>Qualificação<select value={item.id} onChange={e => atualizar(campo, codigo, { id: e.target.value === '' ? '' : Number(e.target.value) })}><option value="">Selecione</option>{t.qualificacoes.map(id => <option key={id} value={id}>{QUALIFICACOES[id] || id}</option>)}</select></label>}
                  {['isencoes', 'reducoes'].includes(campo) && <>
                    <label>Identificador<select value={item.identificador} onChange={e => atualizar(campo, codigo, { identificador: e.target.value === '' ? '' : Number(e.target.value) })}><option value="">Selecione</option>{t.identificadoresBeneficio.map(id => <option key={id} value={id}>{id === 1 ? 'Normal' : 'Cesta básica'}</option>)}</select></label>
                    <label>Base do benefício (R$)<input type="number" min="0" step="0.01" value={item.valor ?? ''} onChange={e => atualizar(campo, codigo, { valor: e.target.value })} /></label>
                    {campo === 'reducoes' && <label>Redução (%)<input type="number" min="0" max="100" step="any" value={item.percentualReducao ?? ''} onChange={e => atualizar(campo, codigo, { percentualReducao: e.target.value })} /></label>}
                  </>}
                  {campo === 'exigibilidadesSuspensas' && <>
                    <label>Número do processo<input inputMode="numeric" value={item.numeroProcesso ?? ''} onChange={e => atualizar(campo, codigo, { numeroProcesso: e.target.value })} /></label>
                    <label>UF do processo<select value={item.uf} onChange={e => atualizar(campo, codigo, { uf: e.target.value })}><option value="">Selecione</option>{UFS.map(uf => <option key={uf}>{uf}</option>)}</select></label>
                    <label>Vara<input value={item.vara ?? ''} onChange={e => atualizar(campo, codigo, { vara: e.target.value })} /></label>
                    <label>Depósito<select value={String(item.existeDeposito)} onChange={e => atualizar(campo, codigo, { existeDeposito: e.target.value === '' ? '' : e.target.value === 'true' })}><option value="">Selecione</option><option value="true">Sim</option><option value="false">Não</option></select></label>
                    <label>Motivo<select value={item.motivo} onChange={e => atualizar(campo, codigo, { motivo: e.target.value === '' ? '' : Number(e.target.value) })}><option value="">Selecione</option>{t.motivosSuspensao.map(id => <option key={id} value={id}>{MOTIVOS_SUSPENSAO[id] || id}</option>)}</select></label>
                    <label>Município do processo (opcional)<input inputMode="numeric" value={item.codMunicipio ?? ''} onChange={e => { const itens = (atividade[campo] || []).map(i => { if (i.codTributo !== codigo) return i; const novo = { ...i }; if (e.target.value) novo.codMunicipio = e.target.value; else delete novo.codMunicipio; return novo; }); alterar({ [campo]: itens }); }} /></label>
                  </>}
                  <label className="ap-ind-tratamento-referencia">Fundamento local (opcional)<textarea maxLength={2000} value={atividade.referenciasTributarias?.find(r => r.codigoTributo === codigo && r.tipo === campo)?.referencia || ''} onChange={e => referencia(campo, codigo, e.target.value)} /></label>
                </div>
              </>}
            </section>;
          })}
        </details>;
      })}
    </>}
  </fieldset>;
}

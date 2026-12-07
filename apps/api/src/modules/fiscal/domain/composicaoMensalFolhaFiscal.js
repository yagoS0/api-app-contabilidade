// Fiscal compõe fatos de Folha/Documentos/Guias; não confirma nem presume recolhimento.
const TIPOS = ['REMUNERACOES', 'PRO_LABORE', 'CPP_DAS', 'CPP_FORA_DAS', 'FGTS'];
const inteiro = v => Number.isSafeInteger(v) && v >= 0;
const texto = v => typeof v === 'string' && v.trim().length > 0;
const dataCivil = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0,10) === v;
export function comporMesesFolhaFiscal({ empresaId, meses, documental = [], componentes = [], cobertura = [] }) {
  return meses.map(mes => {
    const agregado = documental.find(d => d.mes === mes);
    const fatos = componentes.filter(c => c.empresaId === empresaId && c.mes === mes && TIPOS.includes(c.tipo));
    const grupos = new Map();
    for (const c of fatos) {
      const chave = `${c.tipo}:${c.evidenciaId || ''}`;
      if (!grupos.has(chave)) grupos.set(chave, []);
      grupos.get(chave).push(c);
    }
    const impedimentos = [];
    const unicos = [];
    for (const grupo of grupos.values()) {
      const c = grupo[0];
      if (!texto(c.evidenciaId) || !texto(c.versao) || !inteiro(c.valorCentavos) || grupo.some(v => v.versao !== c.versao || v.valorCentavos !== c.valorCentavos)) {
        impedimentos.push(`${c.tipo}:EVIDENCIA_INCONCLUSIVA`); continue;
      }
      if (c.situacao !== 'PAGO_COMPROVADO' || !dataCivil(c.dataPagamento)
        || (['REMUNERACOES','PRO_LABORE'].includes(c.tipo) && !c.declaracaoFolhaId)) {
        impedimentos.push(`${c.tipo}:RECOLHIMENTO_NAO_COMPROVADO`); continue;
      }
      // Décimo terceiro segue incidência previdenciária identificada; demais fatos, mês do pagamento.
      const mesFiscal = c.decimoTerceiro && ['REMUNERACOES','PRO_LABORE'].includes(c.tipo) ? c.competenciaIncidencia : c.dataPagamento.slice(0, 7);
      if (mesFiscal !== mes) { impedimentos.push(`${c.tipo}:PERIODO_INCOMPATIVEL`); continue; }
      unicos.push(c);
    }
    if (agregado?.situacao === 'DISPONIVEL' && inteiro(agregado.valorCentavos)) {
      // Uma parcela comprovada superior ao agregado é incompatível, não um acréscimo.
      if (unicos.reduce((s,c)=>s+c.valorCentavos,0) > agregado.valorCentavos) impedimentos.push('COMPONENTES_SUPERAM_FS12_DOCUMENTAL');
      return {
      mes, situacao: impedimentos.length ? 'CONFLITO' : 'DISPONIVEL', valorCentavos: impedimentos.length ? null : agregado.valorCentavos,
      valorDeclaradoCentavos: agregado.valorCentavos, origem: 'FS12_DOCUMENTAL_AGREGADA',
      confirmada: false, fontes: agregado.fontes, componentes: fatos,
      encargosNaoSomados: fatos.filter(c => ['CPP_DAS','CPP_FORA_DAS','FGTS'].includes(c.tipo)).map(c => c.evidenciaId),
      impedimentos: [...new Set(impedimentos)], limite: 'Agregado declarado já inclui encargos. Não comprova individualmente seus recolhimentos.' };
    }
    if (agregado && ['CONFLITO','INVALIDA'].includes(agregado.situacao)) impedimentos.push('FS12_DOCUMENTAL_CONFLITANTE');
    for (const tipo of TIPOS) {
      const prova = cobertura.find(c => c.empresaId === empresaId && c.mes === mes && c.tipo === tipo
        && c.completa === true && texto(c.evidenciaId) && texto(c.versao));
      if (!prova) impedimentos.push(`${tipo}:COBERTURA_NAO_COMPROVADA`);
      // Uma lista vazia não é zero. O domínio produtor precisa comprovar o total, inclusive zero.
      else if (!inteiro(prova.totalCentavos) || prova.totalCentavos !== unicos.filter(c=>c.tipo===tipo).reduce((s,c)=>s+c.valorCentavos,0)) impedimentos.push(`${tipo}:TOTAL_DIVERGENTE`);
    }
    const total = unicos.reduce((s,c)=>s+c.valorCentavos,0);
    if (!inteiro(total)) impedimentos.push('TOTAL_FORA_DO_LIMITE');
    return { mes, situacao: impedimentos.length ? 'PENDENTE' : 'DISPONIVEL', valorCentavos: impedimentos.length ? null : total,
      origem: 'COMPONENTES_COMPROVADOS', confirmada: false, componentes: fatos, impedimentos: [...new Set(impedimentos)] };
  });
}

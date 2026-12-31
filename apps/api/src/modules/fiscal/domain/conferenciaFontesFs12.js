import { erroFs12 } from './serieManualFs12.js';
import { comporMesesFolhaFiscal } from './composicaoMensalFolhaFiscal.js';

const tipos = ['REMUNERACOES', 'PRO_LABORE', 'CPP_DAS', 'CPP_FORA_DAS', 'FGTS'];
const falha = mensagem => { throw erroFs12('FS12_FONTES_NAO_COMPROVADAS', mensagem, 409); };
const inteiro = n => Number.isSafeInteger(n) && n >= 0;
const texto = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 1000;
const dataCivil = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

// O contador declara relações, nunca valores. Os valores vêm das fontes relidas.
// Não infere natureza pela conta, pelo texto livre ou pela situação da baixa.
export function conferirFontesFs12({ portalClientId, meses, selecao, fontes }) {
  if (!selecao || selecao.versao !== 1 || selecao.confirmado !== true || !texto(selecao.referencia)
    || !Array.isArray(selecao.itens) || !Array.isArray(selecao.cobertura)
    || selecao.itens.length > 200 || selecao.cobertura.length > 65
    || fontes?.portalClientId !== portalClientId || fontes.limitado) falha('Confira a seleção e a leitura completa das fontes.');
  const documentos = fontes.documentos || [];
  const documento = (id, mes, finalidade) => {
    const encontrados = documentos.filter(d => d.id === id);
    if (encontrados.length !== 1) falha('Documento ausente ou ambíguo.');
    const d = encontrados[0];
    if (d.portalClientId !== portalClientId || d.disponivel !== true || d.identidadeConferida !== true
      || !d.meses?.includes(mes) || !/^[a-f0-9]{64}$/.test(d.conteudoHash || '') || !texto(d.versao)) falha(`Confira o documento de ${finalidade} da competência.`);
    return d;
  };
  const usados = new Set(), componentes = [];
  for (const item of selecao.itens) {
    if (!meses.includes(item.mes) || !tipos.includes(item.tipo) || item.relacaoConferida !== true) falha('Confira mês, natureza e vínculo das fontes.');
    if (['REMUNERACOES', 'PRO_LABORE'].includes(item.tipo)) {
      const referencias = item.referencias;
      if (!Array.isArray(referencias) || referencias.length < 2 || referencias.length > 30
        || referencias.some(r => !texto(r.lancamentoId) || !texto(r.linhaId) || !['BRUTO', 'LIQUIDO', 'RETENCAO'].includes(r.papel))
        || referencias.filter(r => r.papel === 'BRUTO').length !== 1 || referencias.filter(r => r.papel === 'LIQUIDO').length !== 1
        || (!referencias.some(r => r.papel === 'RETENCAO') && item.semRetencaoComprovada !== true)) falha('Selecione bruto, líquido e retenções sem duplicação.');
      const fatos = referencias.map(r => {
        const candidatos = (fontes.contabilidade?.candidatos || []).filter(c => c.lancamentoId === r.lancamentoId), c = candidatos[0];
        if (candidatos.length !== 1 || c.empresaId !== portalClientId || c.estornoDeEntryId
          || c.baixas?.some(b => b.estornoDeEntryId || b.tipo === 'ESTORNO')
          || !['CONFIRMADO', 'EXPORTADO'].includes(c.status) || !texto(c.versao)) falha('Lançamento ausente, alterado, estornado ou não confirmado.');
        const chave = `contabil:${c.lancamentoId}:${r.linhaId}`;
        if (usados.has(chave)) falha('A mesma linha não pode compor a folha duas vezes.');
        usados.add(chave);
        const linhas = c.linhas.filter(l => l.id === r.linhaId);
        if (linhas.length !== 1 || !inteiro(linhas[0].valorCentavos)) falha('Valor da linha contábil indisponível.');
        return { ...r, valorCentavos: linhas[0].valorCentavos, versao: c.versao, competencia: c.competencia };
      });
      const b = fatos.find(f => f.papel === 'BRUTO'), c = { competencia: b.competencia };
      const bruto = b.valorCentavos, liquido = fatos.find(f => f.papel === 'LIQUIDO').valorCentavos;
      if (fatos.some(f => f.competencia !== c.competencia) || bruto !== liquido + fatos.filter(f => f.papel === 'RETENCAO').reduce((s, f) => s + f.valorCentavos, 0)) falha('Competências, bruto, retenções e líquido não conciliam.');
      const chave = `contabil:${b.lancamentoId}:${b.linhaId}`;
      const declaracao = documento(item.declaracaoId, c.competencia, 'declaração da folha');
      const pagamento = documento(item.pagamentoId, item.mes, 'pagamento');
      if (!dataCivil(item.dataPagamento) || item.dataPagamento.slice(0, 7) !== item.mes
        || item.pagamentoConferido !== true || item.declaracaoConferida !== true
        || item.decimoTerceiro === true) falha('Confira o pagamento efetivo, a remuneração declarada e sua incidência nos documentos selecionados.');
      componentes.push({ empresaId: portalClientId, mes: item.mes, tipo: item.tipo, valorCentavos: bruto,
        situacao: 'PAGO_COMPROVADO', evidenciaId: chave, versao: JSON.stringify(fatos), declaracaoFolhaId: declaracao.id,
        pagamentoId: pagamento.id, dataPagamento: item.dataPagamento });
    } else {
      let candidatos = (fontes.recolhimentos?.componentes || []).filter(c => c.guiaId === item.guiaId && c.tipo === item.tipo && c.mes === item.mes);
      if (item.tipo === 'CPP_DAS') {
        const pagos = (fontes.recolhimentos?.pendencias || []).filter(p => p.guiaId === item.guiaId && p.mes === item.mes
          && p.tipo === 'SIMPLES' && p.motivo === 'CPP_COMPOSICAO_E_VINCULO_NECESSARIOS');
        const declarados = (fontes.tributosDeclarados || []).filter(t => t.fonteId === item.fonteId);
        const pago = pagos[0], declarado = declarados[0];
        if (pagos.length !== 1 || declarados.length !== 1 || item.ordemConferida !== true || item.vinculoConferido !== true
          || pago.competenciaGuia !== declarado.competencia || !inteiro(declarado.cppApuradaCentavos)
          || !inteiro(declarado.totalApuradoCentavos) || declarado.totalApuradoCentavos !== pago.principalCentavos)
          falha('CPP do DAS: confira a ordem da repartição, a declaração vigente, a guia e o recolhimento integral.');
        candidatos = [{ empresaId: portalClientId, mes: item.mes, tipo: 'CPP_DAS', guiaId: pago.guiaId,
          valorCentavos: declarado.cppApuradaCentavos, situacao: 'PAGO_COMPROVADO', evidenciaId: pago.comprovanteId,
          versao: pago.versao, dataPagamento: pago.dataPagamento, fonteId: declarado.fonteId,
          numeroDeclaracao: declarado.numeroDeclaracao, origem: 'CONFERENCIA_HUMANA_DOCUMENTAL' }];
      }
      if (candidatos.length !== 1 || candidatos[0].situacao !== 'PAGO_COMPROVADO') falha('Encargo ainda sem composição e recolhimento comprovados.');
      const c = candidatos[0], chave = `guia:${c.guiaId}`;
      if (item.pagamentoId !== `comprovante:${c.guiaId}`) falha('Vincule o comprovante da própria guia.');
      documento(item.pagamentoId, item.mes, 'recolhimento');
      if (usados.has(chave)) falha('A mesma guia não pode compor encargos duas vezes.');
      usados.add(chave); componentes.push(c);
    }
  }
  const cobertura = [], coberturas = new Set();
  for (const item of selecao.cobertura) {
    const chave = `${item.mes}:${item.tipo}`;
    if (!meses.includes(item.mes) || !tipos.includes(item.tipo) || item.completa !== true || coberturas.has(chave)) falha('Confira a cobertura mensal de cada natureza.');
    coberturas.add(chave);
    const d = documento(item.documentoId, item.mes, 'cobertura mensal');
    const total = componentes.filter(c => c.mes === item.mes && c.tipo === item.tipo).reduce((s, c) => s + c.valorCentavos, 0);
    if (!inteiro(total) || item.conferenciaDocumental !== true || !texto(item.referencia)
      || (total === 0 && item.zeroComprovado !== true) || (total > 0 && item.zeroComprovado === true)) falha('Confira explicitamente a cobertura no documento; ausência de componentes não comprova zero.');
    cobertura.push({ empresaId: portalClientId, mes: item.mes, tipo: item.tipo, completa: true,
      totalCentavos: total, evidenciaId: d.id, versao: d.versao, origem: 'CONFERENCIA_HUMANA_DOCUMENTAL', referencia: item.referencia });
  }
  const composicao = comporMesesFolhaFiscal({ empresaId: portalClientId, meses,
    documental: fontes.documental || [], componentes, cobertura });
  return { composicao, componentes, cobertura, serie: composicao.map(m => ({ mes: m.mes, valorCentavos: m.valorCentavos })),
    completa: composicao.every(m => m.situacao === 'DISPONIVEL'), confirmada: false };
}

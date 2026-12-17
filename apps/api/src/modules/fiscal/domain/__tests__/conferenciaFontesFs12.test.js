import { conferirFontesFs12 } from '../conferenciaFontesFs12.js';

function fixture() {
  const tipos = ['REMUNERACOES', 'PRO_LABORE', 'CPP_DAS', 'CPP_FORA_DAS', 'FGTS'];
  const mes = '2026-10', portalClientId = 'empresa-sintetica';
  const documento = id => ({ id, portalClientId, disponivel: true, identidadeConferida: true,
    meses: [mes], conteudoHash: 'a'.repeat(64), versao: 'documento-1', datas: ['2026-10-30'], valoresCentavos: [730000, 652000],
    cobertura: tipos.map(tipo => ({ mes, tipo, totalCentavos: tipo === 'PRO_LABORE' ? 730000 : 0 })) });
  return { portalClientId, meses: [mes], selecao: { versao: 1, confirmado: true, referencia: 'Páginas conferidas pelo contador sintético',
    itens: [{ mes, tipo: 'PRO_LABORE', referencias: [{ lancamentoId: 'folha-1', linhaId: 'bruto', papel: 'BRUTO' }, { lancamentoId: 'liquido-1', linhaId: 'liquido', papel: 'LIQUIDO' }, { lancamentoId: 'retido-1', linhaId: 'retido', papel: 'RETENCAO' }], declaracaoId: 'declaracao', pagamentoId: 'pagamento', dataPagamento: '2026-10-30', pagamentoConferido: true, declaracaoConferida: true, relacaoConferida: true }],
    cobertura: tipos.map(tipo => ({ mes, tipo, completa: true, conferenciaDocumental: true, referencia: 'Página sintética 2', zeroComprovado: tipo !== 'PRO_LABORE', documentoId: 'cobertura' })) },
    fontes: { portalClientId, documentos: ['declaracao', 'pagamento', 'cobertura'].map(documento), recolhimentos: { componentes: [] },
      contabilidade: { candidatos: [{ empresaId: portalClientId, lancamentoId: 'folha-1', competencia: mes, versao: 'registro-1',
        status: 'CONFIRMADO', baixas: [], linhas: [{ id: 'bruto', valorCentavos: 730000 }] },
        { empresaId: portalClientId, lancamentoId: 'liquido-1', competencia: mes, versao: 'registro-2', status: 'CONFIRMADO', linhas: [{ id: 'liquido', valorCentavos: 652000 }] },
        { empresaId: portalClientId, lancamentoId: 'retido-1', competencia: mes, versao: 'registro-3', status: 'CONFIRMADO', linhas: [{ id: 'retido', valorCentavos: 78000 }] }] } } };
}
test('seleciona valores contábeis relidos sem redigitar nem somar bruto, líquido e retenções', () => {
  const f = fixture(), original = JSON.stringify(f.fontes), r = conferirFontesFs12(f);
  expect(r.completa).toBe(true); expect(r.confirmada).toBe(false);
  expect(r.serie).toEqual([{ mes: '2026-10', valorCentavos: 730000 }]);
  expect(r.componentes[0]).toMatchObject({ tipo: 'PRO_LABORE', valorCentavos: 730000, declaracaoFolhaId: 'declaracao', pagamentoId: 'pagamento' });
  expect(JSON.stringify(f.fontes)).toBe(original);
});
test.each(['identidade', 'disponibilidade', 'data', 'valor', 'retencao', 'estorno', 'empresa', 'confirmacao', 'duplicidade'])('recusa fonte sem %s comprovada', caso => {
  const f = fixture(), item = f.selecao.itens[0], candidato = f.fontes.contabilidade.candidatos[0];
  if (caso === 'identidade') f.fontes.documentos[0].identidadeConferida = false;
  if (caso === 'disponibilidade') f.fontes.documentos[1].disponivel = false;
  if (caso === 'data') item.dataPagamento = '2026-11-01';
  if (caso === 'valor') f.fontes.contabilidade.candidatos[1].linhas[0].valorCentavos++;
  if (caso === 'retencao') item.referencias = item.referencias.filter(r => r.papel !== 'RETENCAO');
  if (caso === 'estorno') candidato.baixas = [{ tipo: 'ESTORNO' }];
  if (caso === 'empresa') candidato.empresaId = 'outra';
  if (caso === 'confirmacao') item.relacaoConferida = false;
  if (caso === 'duplicidade') f.selecao.itens.push({ ...item, tipo: 'REMUNERACOES' });
  expect(() => conferirFontesFs12(f)).toThrow();
});
test('sem cobertura não produz zero; cobertura de zero exige conferência expressa', () => {
  const f = fixture(); f.selecao.cobertura = [];
  expect(conferirFontesFs12(f)).toMatchObject({ completa: false, serie: [{ valorCentavos: null }] });
  const g = fixture(); g.selecao.cobertura[0].zeroComprovado = false;
  expect(() => conferirFontesFs12(g)).toThrow();
});
test('CPP apurada ou pendência com referência não substitui componente comprovado', () => {
  const f = fixture(); f.selecao.itens.push({ mes: '2026-10', tipo: 'CPP_DAS', guiaId: 'das', relacaoConferida: true });
  f.fontes.recolhimentos.pendencias = [{ guiaId: 'das', cppApuradaCentavos: 500, ordemVerificada: false }];
  expect(() => conferirFontesFs12(f)).toThrow('CPP do DAS');
});
test('CPP do DAS exige conferência humana da composição e guia integral com comprovante efetivamente lido', () => {
  const f = fixture();
  f.fontes.documentos.push({ ...f.fontes.documentos[0], id: 'comprovante:das' });
  f.fontes.tributosDeclarados = [{ fonteId: 'extrato', competencia: '2026-09', numeroDeclaracao: 'declaracao-sintetica', totalApuradoCentavos: 19000, cppApuradaCentavos: 7000, ordemVerificada: false }];
  f.fontes.recolhimentos.pendencias = [{ guiaId: 'das', mes: '2026-10', competenciaGuia: '2026-09', tipo: 'SIMPLES',
    motivo: 'CPP_COMPOSICAO_E_VINCULO_NECESSARIOS', principalCentavos: 19000, comprovanteId: 'arquivo-das', versao: 'pago-1', dataPagamento: '2026-10-20' }];
  f.selecao.itens.push({ mes: '2026-10', tipo: 'CPP_DAS', guiaId: 'das', fonteId: 'extrato', pagamentoId: 'comprovante:das',
    ordemConferida: true, vinculoConferido: true, relacaoConferida: true });
  f.selecao.cobertura.find(c => c.tipo === 'CPP_DAS').zeroComprovado = false;
  expect(conferirFontesFs12(f).serie[0].valorCentavos).toBe(737000);
  expect(f.fontes.tributosDeclarados[0].ordemVerificada).toBe(false);
  f.fontes.recolhimentos.pendencias[0].principalCentavos--;
  expect(() => conferirFontesFs12(f)).toThrow('recolhimento integral');
});
test('agregado documental não recebe encargos nem remunerações novamente', () => {
  const f = fixture(); f.fontes.documental = [{ mes: '2026-10', situacao: 'DISPONIVEL', valorCentavos: 810000, fontes: ['extrato'] }];
  expect(conferirFontesFs12(f).serie).toEqual([{ mes: '2026-10', valorCentavos: 810000 }]);
  f.fontes.documental[0].valorCentavos = 100;
  expect(conferirFontesFs12(f)).toMatchObject({ completa: false, serie: [{ valorCentavos: null }] });
});

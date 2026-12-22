import { compararVersoesPgdas, identificarDeclaracaoNoIndice, validarExtratoDocumentalPgdas, validarDasDocumentalPgdas, projetarEstadoDocumentalPgdas } from '../evidenciaDocumentalPgdas.js';
const disponibilidade = { declaracao: { ok: true }, recibo: { ok: true } };
const ctx = { competencia: '2026-10', contribuinteCnpj: '12345678000199' };
const envelope = dados => ({ status: 200, dados: JSON.stringify(dados) });
test('índice sem ecos aceita identidade da requisição, sem atribuir cálculo', () => {
  expect(identificarDeclaracaoNoIndice(envelope([{ numeroDeclaracao: '1' }]), ctx)).toEqual({ confirmada: true, numeroDeclaracao: '1' });
});
test('índice oficial anual seleciona competência exata', () => {
  expect(identificarDeclaracaoNoIndice(envelope({ periodos: [{ periodoApuracao: '202610', operacoes: [{ indiceDeclaracao: { numeroDeclaracao: '2' } }] }] }), ctx).numeroDeclaracao).toBe('2');
});
test.each([{ cnpj: '99999999000199' }, { pa: '202611' }])('eco divergente não comprova declaração %j', echo => {
  expect(() => identificarDeclaracaoNoIndice(envelope([{ numeroDeclaracao: '1', ...echo }]), ctx)).toThrow();
});
test('múltiplas revisões não escolhem silenciosamente', () => {
  expect(() => identificarDeclaracaoNoIndice(envelope([{ numeroDeclaracao: '1' }, { numeroDeclaracao: '2' }]), ctx)).toThrow();
});
test('ausência oficial explícita não vira confirmação', () => {
  expect(identificarDeclaracaoNoIndice({ status: 200, dados: '', mensagens: [{ codigo: '[EntradaIncorreta-PGDASD-MSG_ISN_005]' }] }, ctx)).toBeNull();
});
test('envelope sem identidade documental ou erro não confirma', () => {
  expect(() => identificarDeclaracaoNoIndice(envelope({}), ctx)).toThrow();
  expect(() => identificarDeclaracaoNoIndice({ ...envelope([{ numeroDeclaracao: '1' }]), status: 500 }, ctx)).toThrow();
});
test('extrato de declaração diferente não pode ser salvo', () => {
  expect(() => validarExtratoDocumentalPgdas({ numeroDeclaracao: '2' }, { numeroDeclaracao: '1' })).toThrow();
});
test('DAS incompleto não recebe valor ou vencimento presumidos', () => {
  expect(() => validarDasDocumentalPgdas(envelope({}), { pdfBuffer: Buffer.from('%PDF'), numeroDocumento: 'das', parsed: { valor: null } }, {})).toThrow();
});
test('marca manual não comprova transmissão; zero exige extrato completo', () => {
  const out = projetarEstadoDocumentalPgdas({ entregaExterna: { transmitidaEm: new Date() }, circular: { dasTotal: 0 } });
  expect(out.transmissao.confirmada).toBe(false);
  expect(out.documentos.guia.estado).toBe('PENDENTE');
});
test('extrato zerado, pagamento e tentativa incerta permanecem independentes', () => {
  const out = projetarEstadoDocumentalPgdas({ disponibilidade, circular: { pgdasNumeroDeclaracao: '1', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r', dasTotal: 0 }, snapshot: { estado: 'erro_transmissao' } });
  expect(out.documentos.guia.estado).toBe('NAO_DEVIDO');
  expect(out.transmissao.tentativaLocalIncerta).toBe(true);
  expect(out.pagamento.estado).toBe('NAO_CONFIRMADO');
});

test('snapshot histórico sem evidência não confirma origem ou transmissão atual', () => {
  const out = projetarEstadoDocumentalPgdas({ snapshot: { estado: 'transmitida', numeroDeclaracao: 'antiga' } });
  expect(out.transmissao.confirmada).toBe(false); expect(out.transmissao.numeroHistorico).toBe('antiga'); expect(out.origem).toBeNull();
});
test('índice novo não reutiliza PDF de declaração anterior', () => {
  const out = projetarEstadoDocumentalPgdas({ consulta: { numeroDeclaracao: 'nova' }, circular: { pgdasNumeroDeclaracao: 'antiga' }, guide: { pdfBytes: Buffer.from('%PDF') } });
  expect(out.documentos.guia.ok).toBe(false); expect(out.documentos.extrato.ok).toBe(false);
});
test('DAS de número ou empresa diferente permanece pendente', () => {
  const out = projetarEstadoDocumentalPgdas({ company: { id: 'p1' }, circular: { dasNumeroDocumento: 'novo' }, guide: { portalClientId: 'p2', sourceFileId: 'serpro:velho', pdfBytes: Buffer.from('%PDF') } });
  expect(out.documentos.guia.ok).toBe(false);
});

test('pagamento de guia antiga não confirma guia retificada', () => {
  const out = projetarEstadoDocumentalPgdas({ consulta: { numeroDeclaracao: 'nova' }, circular: { pgdasNumeroDeclaracao: 'antiga' }, guide: { pdfBytes: Buffer.from('%PDF'), paymentStatus: 'PAID', paymentStatusSource: 'SERPRO' } });
  expect(out.documentos.guia.estado).toBe('PENDENTE'); expect(out.pagamento.estado).toBe('NAO_CONFIRMADO'); expect(out.pagamento.origem).toBeNull();
});
test.each(['', ' ', -1, Infinity, NaN, false, null])('valor inválido estrito não vira zero: %p', valor => {
  expect(() => validarDasDocumentalPgdas({ dados: { detalhamentoDas: { numeroDocumento: '123', dataVencimento: '20261120' } } }, { pdfBuffer: Buffer.from('%PDF-1.4'), numeroDocumento: '123', parsed: { valor, vencimento: '2026-11-20T00:00:00.000Z' } }, {})).toThrow();
});

test('zero comprovado novo prevalece sobre PDF antigo pago', () => {
  const out = projetarEstadoDocumentalPgdas({ disponibilidade, consulta: { numeroDeclaracao: 'nova' }, circular: { pgdasNumeroDeclaracao: 'nova', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r', dasTotal: 0, dasNumeroDocumento: null }, guide: { id: 'velha', pdfBytes: Buffer.from('%PDF'), paymentStatus: 'PAID' } });
  expect(out.documentos.guia.estado).toBe('NAO_DEVIDO'); expect(out.documentos.guia.guideId).toBeNull(); expect(out.pagamento.estado).toBe('NAO_CONFIRMADO');
});
test('sem número DAS, apenas vínculo documental explícito permite PDF corrente', () => {
  const state = { consulta: { numeroDeclaracao: 'nova' }, circular: { pgdasNumeroDeclaracao: 'nova', dasTotal: 100 }, guide: { id: 'g', pdfBytes: Buffer.from('%PDF'), paymentStatus: 'PAID' } };
  expect(projetarEstadoDocumentalPgdas(state).documentos.guia.estado).toBe('PENDENTE');
  state.guide.extracted = { pgdasNumeroDeclaracao: 'antiga' };
  expect(projetarEstadoDocumentalPgdas(state).pagamento.estado).toBe('NAO_CONFIRMADO');
  state.guide.extracted.pgdasNumeroDeclaracao = 'nova';
  expect(projetarEstadoDocumentalPgdas(state).documentos.guia.estado).toBe('PENDENTE');
  state.company = { id:'p1' };
  Object.assign(state.circular, { portalClientId:'p1', competencia:'2026-10' });
  Object.assign(state.guide, { portalClientId:'p1', competencia:'2026-10', hash:'hash-validado' });
  state.disponibilidade = { guia: { ok:true, guiaId:'g', hash:'hash-validado', portalClientId:'p1', competencia:'2026-10', numeroDeclaracao:'nova' } };
  expect(projetarEstadoDocumentalPgdas(state).documentos.guia.estado).toBe('PENDENTE');
  Object.assign(state.consulta, {portalClientId:'p1',competencia:'2026-10'});
  expect(projetarEstadoDocumentalPgdas(state).documentos.guia.estado).toBe('DISPONIVEL');
});

describe('F01 — existência não atribui autoria', () => {
  const causal = () => ({
    company: { id: 'p1', cnpj: '12345678000199' },
    circular: { competencia: '2026-10', pgdasNumeroDeclaracao: '1' },
    snapshot: { portalClientId: 'p1', competencia: '2026-10', estado: 'transmitida', numeroDeclaracao: '1', idempotencyKey: 'calculo-1',
      simulacaoSerpro: {
        _portalCalculo: { portalClientId: 'p1', contribuinteCnpj: '12345678000199', competencia: '2026-10', calculoId: 'calculo-1' },
        _portalTransmissao: { resultado: 'TRANSMITIDA', evidencia: { origem: 'ALTAN', contribuinteCnpj: '12345678000199', competencia: '2026-10', numeroDeclaracao: '1' } },
      } },
  });
  test.each([
    { circular: { pgdasNumeroDeclaracao: '1' } },
    { circular: { pgdasNumeroDeclaracao: '1', pgdasDeclaracaoFileId: 'd', pgdasReciboFileId: 'r' } },
    { consulta: { numeroDeclaracao: '1' } },
    { consulta: { numeroDeclaracao: '1' }, entregaExterna: { transmitidaEm: '2026-11-01' } },
  ])('número documental sem prova causal conserva origem desconhecida: %j', dados => {
    const r = projetarEstadoDocumentalPgdas(dados);
    expect(r.origem).toBe('DESCONHECIDA');
    expect(r.transmissao).toMatchObject({ confirmada: true, origem: 'DESCONHECIDA', numeroDeclaracao: '1', declaradaExternaManualmente: Boolean(dados.entregaExterna) });
  });
  test('prova correlacionada identifica Altan', () => {
    expect(projetarEstadoDocumentalPgdas(causal()).origem).toBe('ALTAN');
    const dados=causal();delete dados.circular;
    expect(projetarEstadoDocumentalPgdas(dados).transmissao).toMatchObject({confirmada:true,origem:'ALTAN',revisaoAtualConfirmada:true});
  });
  test('reabertura persistida permite retomar sem perder a declaração anterior', () => {
    const dados = causal();
    dados.snapshot.estado = 'aberta';
    dados.snapshot.idempotencyKey = 'reaberta:revisao-nova';
    delete dados.circular;
    const r = projetarEstadoDocumentalPgdas(dados);
    expect(r.transmissao).toMatchObject({ confirmada: true, origem: 'DESCONHECIDA', origemAnterior: 'ALTAN', numeroDeclaracao: '1',
      numeroHistorico: '1', declaracaoAnterior: true, revisaoAtualConfirmada: false, reaberturaReferencia: 'reaberta:revisao-nova' });
    expect(dados.snapshot.simulacaoSerpro._portalCalculo.calculoId).toBe('calculo-1');
    for (const estado of ['transmitida', 'transmitindo', 'erro_transmissao']) {
      expect(projetarEstadoDocumentalPgdas({ ...dados, snapshot: { ...dados.snapshot, estado } }).transmissao.reaberturaReferencia).toBeNull();
    }
    expect(projetarEstadoDocumentalPgdas({ ...dados, company: { ...dados.company, id: 'outra' } }).transmissao.reaberturaReferencia).toBeNull();
  });
  test.each(['empresa', 'cnpj', 'cnpjCalculo', 'pa', 'calculo', 'numero', 'resultado'])('correlação divergente %s não atribui autoria', campo => {
    const dados = causal();
    if (campo === 'empresa') dados.snapshot.portalClientId = 'outra';
    if (campo === 'cnpj') dados.company.cnpj = '99999999000199';
    if (campo === 'cnpjCalculo') dados.snapshot.simulacaoSerpro._portalCalculo.contribuinteCnpj = '99999999000199';
    if (campo === 'pa') dados.snapshot.simulacaoSerpro._portalCalculo.competencia = '2026-09';
    if (campo === 'calculo') dados.snapshot.idempotencyKey = 'anterior';
    if (campo === 'numero') dados.snapshot.numeroDeclaracao = 'anterior';
    if (campo === 'resultado') dados.snapshot.simulacaoSerpro._portalTransmissao.resultado = 'RESULTADO_INCERTO';
    expect(projetarEstadoDocumentalPgdas(dados).origem).toBe('DESCONHECIDA');
    delete dados.circular;
    expect(projetarEstadoDocumentalPgdas(dados).transmissao).toMatchObject({confirmada:false,origem:null,numeroHistorico:dados.snapshot.numeroDeclaracao});
  });
  test('declaração localizada não resolve tentativa incerta', () => {
    const r = projetarEstadoDocumentalPgdas({ consulta: { numeroDeclaracao: '1' }, snapshot: { estado: 'erro_transmissao' } });
    expect(r.transmissao).toMatchObject({ confirmada: true, origem: 'DESCONHECIDA', tentativaLocalIncerta: true });
  });
  test('reabertura conserva documento sem atribuir a declaração à revisão nova', () => {
    const dados = causal(); dados.snapshot.estado = 'aberta'; dados.snapshot.idempotencyKey = 'reaberta:nova';
    expect(projetarEstadoDocumentalPgdas(dados)).toMatchObject({ numeroDeclaracao: '1', origem: 'DESCONHECIDA' });
  });
  test('transmitindo não perde incerteza quando o índice já localiza declaração', () => {
    expect(projetarEstadoDocumentalPgdas({ consulta: { numeroDeclaracao: '1' }, snapshot: { estado: 'transmitindo' } }).transmissao)
      .toMatchObject({ confirmada: true, origem: 'DESCONHECIDA', tentativaLocalIncerta: true });
  });
});

describe('comparação segura de versões persistidas', () => {
  const contexto = { portalClientId: 'p1', competencia: '2026-10' };
  const local = { ...contexto, estado: 'transmitida', numeroDeclaracao: '999', receitaInterna: 100, receitaExterna: 0, dasRetornadoSerpro: 6 };
  const oficial = { ...contexto, pgdasNumeroDeclaracao: '001', receitaBruta: 200, dasTotal: 12 };
  test('número menor também diverge sem presumir ordem ou modificar histórico', () => {
    const antes = JSON.stringify(local);
    expect(compararVersoesPgdas({ ...contexto, snapshot: local, circular: oficial })).toMatchObject({ divergente: true, identidadeDivergente: true, ordemComprovada: false, numeroLocal: '999', numeroOficial: '001', camposDivergentes: ['receita', 'das'] });
    expect(JSON.stringify(local)).toBe(antes);
  });
  test.each([{ portalClientId: 'p2' }, { competencia: '2026-11' }])('outra identidade não compara %j', diferente => {
    expect(compararVersoesPgdas({ ...contexto, snapshot: local, circular: { ...oficial, ...diferente } }).divergente).toBe(false);
  });
  test('mesma declaração com valores diferentes exige conferência; ausente não vira zero', () => {
    const circular = { ...oficial, pgdasNumeroDeclaracao: '999', receitaBruta: null, dasTotal: 0 };
    expect(compararVersoesPgdas({ ...contexto, snapshot: local, circular })).toMatchObject({ divergente: true, identidadeDivergente: false, camposDivergentes: ['das'], valoresOficiais: { receita: null, das: 0 } });
  });
  test.each(['aberta', 'erro_transmissao', 'transmitindo'])('não compara cálculo atual com valores da declaração anterior em %s', estado => {
    expect(compararVersoesPgdas({ ...contexto, snapshot: { ...local, estado }, circular: { ...oficial, pgdasNumeroDeclaracao: '999' } }).divergente).toBe(false);
  });
});

describe('lote17 — formatos preservados sem usar ecos como prova documental', () => {
  const contexto = { cnpj: '12345678000199', competencia: '2026-10', numeroDeclaracao: '123' };
  const documento = { numeroDocumento: 'DAS-1', cnpj: contexto.cnpj, periodoApuracao: '202610', numeroDeclaracao: '123', dataVencimento: '20261120', valorTotal: 100 };
  const mapped = { pdfBuffer: Buffer.from('%PDF-1.4'), numeroDocumento: 'DAS-1', parsed: { valor: 100, vencimento: '2026-11-20T00:00:00.000Z' } };
  test.each(['contratante','autorPedidoDados','contribuinte','pedidoDados'])('eco exclusivo em %s não comprova documento', key => {
    expect(() => validarDasDocumentalPgdas({ [key]: documento }, mapped, contexto)).toThrow(expect.objectContaining({ code: 'PGDAS_DAS_INCOMPLETO' }));
  });
  test.each([
    [{ cnpj: '99999999000199' }, 'PGDAS_IDENTIDADE_DIVERGENTE'],
    [{ numeroDeclaracao: 'outra' }, 'PGDAS_DECLARACAO_DIVERGENTE'],
  ])('identidade conflitante em nó aninhado válido é recusada: %j', (divergencia, code) => {
    expect(() => validarDasDocumentalPgdas({ dados: { documentos: [documento, { ...documento, ...divergencia }] } }, mapped, contexto))
      .toThrow(expect.objectContaining({ code }));
  });
  test('numero genérico apenas no envelope não supre número documental', () => {
    expect(() => validarDasDocumentalPgdas({ numero: 'DAS-1', dados: { dataVencimento: '20261120' } }, mapped, contexto))
      .toThrow(expect.objectContaining({ code: 'PGDAS_DAS_INCOMPLETO' }));
  });
  test.each(['dados','Dados'])('alias numero dentro de %s mantém formato legítimo', key => {
    const { numeroDocumento, ...resto } = documento;
    expect(() => validarDasDocumentalPgdas({ [key]: JSON.stringify({ ...resto, numero: numeroDocumento }) }, mapped, contexto)).not.toThrow();
  });
});

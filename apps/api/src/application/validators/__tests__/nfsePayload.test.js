// O VALIDADOR NÃO PODE ENGOLIR UM ZERO LEGÍTIMO.
//
// ⚠ POR QUE ESTE TESTE EXISTE
// `parseNumber(totTrib.pTotTribSN || body.pTotTribSN)` usava `||`. Em JavaScript `0 || undefined`
// é `undefined`, então um `pTotTribSN` informado como **0,00** chegava ao serviço como AUSENTE — e
// `buildDpsXml` recusava a emissão com `MISSING_P_TOT_TRIB_SN`, isto é, "você não informou" para
// quem tinha informado. O `??` só cai para a segunda fonte quando a primeira é nula/ausente, que é
// o que a expressão sempre quis dizer.
//
// O outro campo novo é o `cLocPrestacao`: antes não existia, e `buildDpsXml` cravava
// `cLocPrestacao = cLocEmi` com um comentário "por enquanto assume igual". É o campo que decide
// para QUAL MUNICÍPIO o ISSQN é devido.

import { validateNfsePayload } from "../nfsePayload.js";
import { regimeDaCompetencia } from '../../nfse/regimeDaCompetencia.js';
import { resolverContextoFiscalDaNota } from '../../nfse/resolverContextoFiscalDaNota.js';
import { pAliqDaDps } from '../../nfse/pAliqDaDps.js';
import { resolverTpRetIssqn } from '../../nfse/dpsCodigos.js';

const BASE = {
  companyId: "portal-1",
  tomador: {
    cnpjCpf: "12219079724",
    nome: "yago silva",
    endereco: { cMun: "3304557", cep: "20000000", logradouro: "RUA X", numero: "1", bairro: "CENTRO" },
  },
  servico: { descricao: "serviços contabeis", valorServicos: 100, aliquota: 5 },
  competencia: "2026-01-23",
};

describe('competência preservada até o histórico', () => {
  it.each(['2026-02-30', '2026-02-30T00:00:00Z', '2026-13', 'amanhã', ''])('recusa data inválida %s antes de convertê-la', competencia => {
    expect(validateNfsePayload({ ...BASE, competencia })).toMatchObject({ ok: false, error: 'competencia_invalida' });
  });
  it('mês não vira dia 1 e não mascara uma mudança dentro do mês', () => {
    const r = validateNfsePayload({ ...BASE, competencia: '2026-01' });
    expect(r.data.competencia).toBe('2026-01');
    expect(regimeDaCompetencia({ competencia: r.data.competencia, historico: [
      { regime: 'SIMPLES', vigenciaInicio: '2025-01-01', vigenciaFim: '2026-01-15' },
      { regime: 'LUCRO_REAL', vigenciaInicio: '2026-01-16', vigenciaFim: null },
    ] }).codigo).toBe('NFSE_REGIME_HISTORICO_AMBIGUO');
  });
  it('aceita data válida e timestamp ISO usado pelas integrações', () => {
    expect(validateNfsePayload({ ...BASE, competencia: '2026-01-23T00:00:00Z' }).data.competencia).toEqual(new Date('2026-01-23T00:00:00Z'));
  });
  it('preserva o dia civil da competência quando o fuso atravessa o mês em UTC', () => {
    expect(validateNfsePayload({ ...BASE, competencia: '2026-01-31T23:00:00-03:00' }).data.competencia).toEqual(new Date('2026-01-31T00:00:00Z'));
  });
});

const nota = { ...BASE, competencia: '2027-01-01', codigoServicoNacional: '171201' };
function contexto(data, regime = 'SIMPLES') {
  return resolverContextoFiscalDaNota({ pedido: data, servico: data.servico, competencia: data.competencia,
    codigoServico: '171201', regime, instanteEmissao: new Date('2027-01-02T12:00:00Z'),
    company: { codigoMunicipioIbge: '3304557', regimeHistorico: [
      { regime, vigenciaInicio: '2026-01-01', vigenciaFim: '2026-12-31' },
      { regime, vigenciaInicio: '2027-01-01', apuracaoIbsCbs: regime === 'SIMPLES' ? 'NO_DAS' : null },
    ] },
    perfil: { id: 'p1', ativo: true, codigoServicoNacional: '171201', tribISSQN: '1', regApTribSN: '1',
      categoriaObrigacaoIbscbs: 'SERVICO_ISS' }, ibscbsLigado: false });
}

function conferirVeto(body) {
  const r = validateNfsePayload({ ...body, conflitoDispensaSimples: false });
  expect(r).toMatchObject({ ok: true, data: { conflitoDispensaSimples: true } });
  const revalidada = validateNfsePayload(JSON.parse(JSON.stringify(r.data)));
  expect(revalidada).toMatchObject({ ok: true, data: { conflitoDispensaSimples: true } });
  for (const dados of [r.data, revalidada.data]) {
    expect(contexto(dados)).toMatchObject({ ok: false, codigo: 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE' });
  }
}
test.each(['IBSCBS', 'ibsCbs', 'ibscbsCst', 'cIndOp', 'cClassTrib', 'apuracaoIbsCbs', 'vIBS', 'pCBS'])('não descarta %s na normalização', campo => {
  conferirVeto({ ...nota, [campo]: '1' });
  conferirVeto({ ...nota, servico: { ...nota.servico, [campo]: '1' } });
});
describe('aliases da dispensa transitória NO_DAS', () => {
  const retencao = tpRetISSQN => ({ valores: { trib: { tribMun: { tpRetISSQN } } } });
  test.each([
    ['ISS não retido', { issRetido: false }, retencao('2')],
    ['ISS retido', { issRetido: true }, retencao(1)],
    ['ISS do intermediário', { issRetido: true }, retencao('3')],
    ['município na raiz', { cLocPrestacao: '3304557' }, { cLocPrestacao: '3550308' }],
    ['município no serviço', { cLocPrestacao: '3304557', codigoMunicipioPrestacao: '3550308' }],
    ['valor', { valor: 0 }],
    ['vServ', { vServ: 200 }],
    ['doc', {}, { tomador: { ...nota.tomador, doc: '12ABC34501DE35' } }],
    ['documento', {}, { tomador: { ...nota.tomador, documento: '12ABC34501DE35' } }],
    ['pTotTribSN', {}, { totTrib: { pTotTribSN: 6 }, pTotTribSN: 8 }],
    ['pTotTribSN zero', {}, { totTrib: { pTotTribSN: 0 }, pTotTribSN: 6 }],
    ['pTotTribSN vazio suprime zero', {}, { totTrib: { pTotTribSN: '' }, pTotTribSN: 0 }],
    ['alíquota vazia suprime pAliq', { aliquota: '', pAliq: 5 }],
    ['pAliq vazio suprime pIss', { aliquota: null, pAliq: '', pIss: 0 }],
    ['pAliq vazio entre alíquotas divergentes', { aliquota: 5, pAliq: '', pIss: 2 }],
    ['descrição vazia entre valores divergentes', { descricaoServico: '', xDescServ: 'Outro serviço' }],
    ['pAliq', { issRetido: true, aliquota: 2, pAliq: 5 }],
    ['pIss', { issRetido: true, pIss: 0 }],
    ['xDescServ', { xDescServ: 'Outro serviço' }],
    ['descricaoServico', { descricaoServico: 'Outro serviço' }],
    ['razaoSocial', {}, { tomador: { ...nota.tomador, razaoSocial: 'Outra empresa' } }],
    ['name', {}, { tomador: { ...nota.tomador, name: 'Outro nome' } }],
  ])('preserva o veto por divergência em %s', (_, servico, corpo = {}) => {
    const pedido = { ...nota, ...corpo, servico: { ...nota.servico, ...servico } };
    conferirVeto(pedido);
    expect(contexto(pedido).codigo).toBe('NFSE_CONTRATO_SIMPLES_2027_PENDENTE');
    expect(contexto(validateNfsePayload({ ...pedido, competencia: BASE.competencia }).data).ok).toBe(true);
    expect(contexto(validateNfsePayload(pedido).data, 'LUCRO_REAL').codigo).toBe('NFSE_IBSCBS_OBRIGATORIO_DESLIGADO');
  });

  test.each([false, true])('alíquotas vazias não divergem e a DPS confere a obrigação com issRetido=%s', issRetido => {
    const { data } = validateNfsePayload({ ...nota,
      servico: { ...nota.servico, issRetido, aliquota: '', pAliq: '', pIss: null } });
    expect(data.servico.aliquota).toBeNull();
    expect(data.conflitoDispensaSimples).toBeUndefined();
    expect(contexto(data).ok).toBe(true);
    const { tpRetISSQN } = resolverTpRetIssqn(data.servico.issRetido);
    expect(pAliqDaDps({ opSimpNac: '3', regApTribSN: '1', tpRetISSQN, aliquota: data.servico.aliquota }))
      .toMatchObject(issRetido ? { ok: false, codigo: 'NFSE_PALIQ_OBRIGATORIA_AUSENTE' } : { ok: true, informar: false });
  });

  test('pTotTribSN vazio nas duas fontes permanece ausente', () => {
    const { data } = validateNfsePayload({ ...nota, totTrib: { pTotTribSN: '' }, pTotTribSN: '' });
    expect(data.totTrib.pTotTribSN).toBeNull();
    expect(data.conflitoDispensaSimples).toBeUndefined();
  });

  test.each([
    [{ aliquota: 5, pAliq: '' }, {}],
    [{ aliquota: null, pAliq: 5, pIss: '' }, {}],
    [{ aliquota: 5, pAliq: '', pIss: '5,00' }, {}],
    [{}, { totTrib: { pTotTribSN: 0 }, pTotTribSN: '' }],
  ])('ignora vazio após percentual escolhido por ?? em %j e %j', (servico, corpo) => {
    const pedido = { ...nota, ...corpo, servico: { ...nota.servico, ...servico } };
    const r = validateNfsePayload(pedido);
    expect(r.data.servico.aliquota).toBe(5);
    if (corpo.totTrib) expect(r.data.totTrib.pTotTribSN).toBe(0);
    expect(r.data.conflitoDispensaSimples).toBeUndefined();
    expect(contexto(r.data).ok).toBe(true);
  });

  test('ignora strings vazias quando o validador usa o próximo alias por ||', () => {
    const pedido = { ...nota,
      tomador: { ...nota.tomador, nome: '', razaoSocial: nota.tomador.nome, cnpjCpf: '', doc: nota.tomador.cnpjCpf },
      servico: { ...nota.servico, descricao: '', descricaoServico: nota.servico.descricao,
        valorServicos: '', valor: 100, cLocPrestacao: '', codigoMunicipioPrestacao: '3304557' } };
    const r = validateNfsePayload(pedido);
    expect(r.data.conflitoDispensaSimples).toBeUndefined();
    expect(contexto(r.data).ok).toBe(true);
  });

  test.each([['sim', 2], [false, '1']])('aceita representações equivalentes com issRetido=%s', (issRetido, tipo) => {
    const r = validateNfsePayload({ ...nota, ...retencao(tipo),
      tomador: { nome: 'Empresa', razaoSocial: ' Empresa ', name: 'Empresa',
        cnpjCpf: '12.abc.345/01de-35', documento: '12ABC34501DE35', doc: '12abc34501de35' },
      cLocPrestacao: 3304557, totTrib: { pTotTribSN: 0 }, pTotTribSN: '0,00',
      servico: { ...nota.servico, issRetido, pAliq: '5,00', pIss: '5.0', valor: '100,00', vServ: '100.0',
        cLocPrestacao: '3304557', codigoMunicipioPrestacao: '3304557',
        descricaoServico: nota.servico.descricao, xDescServ: ' serviços contabeis ' } });
    expect(r.data.conflitoDispensaSimples).toBeUndefined();
    expect(contexto(validateNfsePayload(JSON.parse(JSON.stringify(r.data))).data).ok).toBe(true);
  });
});

test('regApIBSCBSSN continua recusado já na entrada', () => {
  expect(validateNfsePayload({ ...nota, regApIBSCBSSN: '1' }).error).toBe('nfse_recurso_nao_suportado');
  expect(validateNfsePayload({ ...nota, servico: { ...nota.servico, regApIBSCBSSN: '1' } }).error).toBe('nfse_recurso_nao_suportado');
});
test.each([{ dCompet: '2027-02-01' }, { cTribNac: '171901' }, { regApTribSN: '2' },
  { tribISSQN: '3' }, { trib: { IBSCBS: {} } }])('preserva conflito no serviço %#', patch => {
  conferirVeto({ ...nota, servico: { ...nota.servico, ...patch } });
});
test.each([
  { prest: { regTrib: { cAtvSN: '1' } } },
  { serv: { cServ: { cTribNac: '070201' } } },
  { infDPS: { dCompet: '2027-03-01' } },
  { itens: [{ servico: { codigoServicoNacional: '070201' } }] },
  { itens: [{ infDPS: { competencia: '2027-02-01' } }] },
  { serv: { cServ: { cTribNac: ['171201'] } } },
  { infDPS: { dCompet: { toString: null } } },
  { valores: { trib: { totTrib: { gTribSN: {} } } } },
  { serv: { cServ: { vReceitaBrutaSN: 0 } } },
  { servico: { ...nota.servico, cServ: { gPgtoVinc: {} } } },
  { prest: { regTrib: { regApIBSCBSSN: '1' } } },
  { serv: { cServ: { gIBSCBSAjuste: {} } } },
  { valores: { trib: { totTrib: { vAjusteBC: 0 } } } },
  { servico: { ...nota.servico, cServ: { finNFSe: '1' } } },
  { serv: { cServ: { IBS_CBS: {} } } },
  { servico: { ...nota.servico, cServ: { CST: '000' } } },
  { valores: { trib: { tribFed: { piscofins: { CST: '07', vCBS: 0 } } } } },
  { itens: [{ serv: { cServ: { detalhes: [{ cClassTrib: '000001' }] } } }] },
])('preserva veto da dispensa em grupos aninhados %#', patch => {
  conferirVeto({ ...nota, ...patch });
});
test('aceita CST de PIS/COFINS e finalidade regular em grupos aninhados', () => {
  const r = validateNfsePayload({ ...nota, serv: { cServ: { finNFSe: '0' } },
    valores: { trib: { tribFed: { piscofins: { CST: '07' } } } } });
  expect(r.data.conflitoDispensaSimples).toBeUndefined();
  expect(contexto(validateNfsePayload(JSON.parse(JSON.stringify(r.data))).data).ok).toBe(true);
});
test('preserva destaque de totais, aceita aliases equivalentes e distingue CST federal', () => {
  conferirVeto({ ...nota, totTrib: { IBSCBS: {} } });
  const r = validateNfsePayload({ ...nota, tribFed: { piscofins: { CST: '07' } },
    itens: [{ infDPS: { dCompet: '2027-01-01T00:00:00Z', serv: { cServ: { cTribNac: '17.12.01' } } } }],
    servico: { ...nota.servico, cTribNac: '171201', dCompet: nota.competencia } });
  expect(r.data.conflitoDispensaSimples).toBeUndefined();
  expect(contexto(r.data).ok).toBe(true);
});
test('veto da dispensa não muda 2026 nem a obrigação de outro regime em 2027', () => {
  expect(contexto(validateNfsePayload({ ...BASE, IBSCBS: {} }).data).ok).toBe(true);
  const dados = validateNfsePayload({ ...nota, IBSCBS: {} }).data;
  expect(contexto(dados, 'LUCRO_REAL').codigo).toBe('NFSE_IBSCBS_OBRIGATORIO_DESLIGADO');
});

describe('documentos alfanuméricos na emissão', () => {
  it('não converte pedido de nota de ajuste ou pagamento vinculado em nota regular', () => {
    expect(validateNfsePayload({ ...BASE, finNFSe: '1' }).error).toBe('nfse_recurso_nao_suportado');
    expect(validateNfsePayload({ ...BASE, gPgtoVinc: {} }).error).toBe('nfse_recurso_nao_suportado');
    expect(validateNfsePayload({ ...BASE, finNFSe: '0' }).ok).toBe(true);
  });
  it('preserva o CNPJ do tomador e exige DV correto no novo formato', () => {
    const r = validateNfsePayload({ ...BASE, tomador: { ...BASE.tomador, cnpjCpf: '12.abc.345/01de-35' } });
    expect(r.ok).toBe(true);
    expect(r.data.tomador.doc).toBe('12ABC34501DE35');
    expect(validateNfsePayload({ ...BASE, tomador: { ...BASE.tomador, cnpjCpf: '12ABC34501DE34' } }).ok).toBe(false);
  });
});

describe("pTotTribSN", () => {
  it("⚠ ZERO informado sobrevive à validação (o `||` o transformava em ausente)", () => {
    const r = validateNfsePayload({ ...BASE, totTrib: { pTotTribSN: 0 } });
    expect(r.ok).toBe(true);
    expect(r.data.totTrib.pTotTribSN).toBe(0);
    expect(r.data.totTrib.pTotTribSN).not.toBeNull();
  });

  it("valor normal passa; ausência continua sendo ausência (null)", () => {
    expect(validateNfsePayload({ ...BASE, totTrib: { pTotTribSN: 6.5 } }).data.totTrib.pTotTribSN).toBe(6.5);
    expect(validateNfsePayload(BASE).data.totTrib.pTotTribSN).toBeNull();
  });

  it("recusa fora de 0–100 — é PERCENTUAL, não valor em reais", () => {
    // O erro que isto pega é o valor do serviço digitado no campo da alíquota efetiva.
    expect(validateNfsePayload({ ...BASE, totTrib: { pTotTribSN: 1500 } })).toEqual({
      ok: false,
      error: "p_tot_trib_sn_invalido",
    });
    expect(validateNfsePayload({ ...BASE, totTrib: { pTotTribSN: -1 } }).ok).toBe(false);
  });

  it("aceita os percentuais do NÃO optante (Lei 12.741/2012)", () => {
    const r = validateNfsePayload({
      ...BASE,
      totTrib: { pTotTribFed: 11.33, pTotTribEst: 0, pTotTribMun: 5 },
    });
    expect(r.ok).toBe(true);
    expect(r.data.totTrib).toMatchObject({ pTotTribFed: 11.33, pTotTribEst: 0, pTotTribMun: 5 });
  });

  it("recusa percentual do não optante fora da faixa, nomeando o campo", () => {
    expect(validateNfsePayload({ ...BASE, totTrib: { pTotTribFed: 101 } }).error).toBe(
      "pTotTribFed_invalido"
    );
  });
});

describe("cLocPrestacao — local da prestação", () => {
  it("ausente é null: o serviço aplica a regra geral EXPLICITAMENTE", () => {
    expect(validateNfsePayload(BASE).data.servico.cLocPrestacao).toBeNull();
  });

  it("7 dígitos passam", () => {
    const r = validateNfsePayload({
      ...BASE,
      servico: { ...BASE.servico, cLocPrestacao: "3106200" },
    });
    expect(r.data.servico.cLocPrestacao).toBe("3106200");
  });

  it("⚠ código incompleto RECUSA — antes o padStart o completaria com zeros", () => {
    // `"3304"` viraria `"0003304"`, um município plausível e errado.
    expect(validateNfsePayload({ ...BASE, servico: { ...BASE.servico, cLocPrestacao: "3304" } })).toEqual({
      ok: false,
      error: "servico_local_prestacao_invalido",
    });
  });
});

// ── O CÓDIGO DE SERVIÇO DA NOTA (`cTribNac`) ───────────────────────────────────────────────────
//
// ⚠ AQUI SÓ SE CONFERE A FORMA. A pergunta "este código vale para ESTA empresa?" depende do
// CADASTRO, que o validador não lê — quem responde é `escolherCodigoServicoNacional`, no pré-voo
// de `NfseService.issue` (testes em `nfse/__tests__/codigoServicoDaNota.test.js` e a prova sobre o
// XML em `emissaoDps.test.js`).
describe("servico.codigoServicoNacional", () => {
  it("ausente é null — 'ninguém escolheu', e o cadastro continua mandando", () => {
    expect(validateNfsePayload(BASE).data.servico.codigoServicoNacional).toBeNull();
  });

  it("6 dígitos passam e viajam normalizados", () => {
    const r = validateNfsePayload({
      ...BASE,
      servico: { ...BASE.servico, codigoServicoNacional: "31.01.04" },
    });
    expect(r.ok).toBe(true);
    expect(r.data.servico.codigoServicoNacional).toBe("310104");
  });

  it("aceita o apelido `cTribNac` (é o nome da tag no XML)", () => {
    const r = validateNfsePayload({ ...BASE, servico: { ...BASE.servico, cTribNac: "171201" } });
    expect(r.data.servico.codigoServicoNacional).toBe("171201");
  });

  it("⚠ forma errada RECUSA — não se completa com zero à esquerda", () => {
    // `\"10101\"` é o que a planilha oficial devolve quando a coluna é lida como número; virar
    // `\"010101\"` aqui seria o padStart escolhendo um serviço que ninguém digitou.
    expect(validateNfsePayload({ ...BASE, servico: { ...BASE.servico, codigoServicoNacional: "10101" } })).toEqual({
      ok: false,
      error: "servico_codigo_nacional_invalido",
    });
  });
});

// ── O DÍGITO VERIFICADOR DO CPF DO TOMADOR — pedido do dono, 18/08/2026 ────────────────────────
//
// ⚠ Antes disto, 11 dígitos QUAISQUER entravam: o projeto não tinha nenhuma validação de DV. Com o
// caminho apontado para produção, um dígito trocado emite nota contra outra pessoa.
// ⚠ **Validação LOCAL, e só** — nada é consultado (ver `utils/cpf.js`).
describe("documento do tomador", () => {
  const comDoc = (cnpjCpf) => validateNfsePayload({ ...BASE, tomador: { ...BASE.tomador, cnpjCpf } });

  it("CPF com DV válido passa", () => {
    expect(comDoc("11144477735").ok).toBe(true);
    expect(comDoc("111.444.777-35").data.tomador.doc).toBe("11144477735");
  });

  it("⚠ CPF com DV inválido recusa com código PRÓPRIO, distinto de documento ausente", () => {
    // Conserto diferente: "não preenchi o campo" × "digitei o número errado".
    expect(comDoc("11144477734")).toEqual({ ok: false, error: "tomador_cpf_digito_invalido" });
    expect(comDoc("").error).toBe("tomador_documento_invalido");
    expect(validateNfsePayload({ ...BASE, tomador: { nome: "x" } }).error).toBe("tomador_documento_invalido");
  });

  it("⚠ sequência repetida recusa — é o preenchimento para o formulário deixar seguir", () => {
    expect(comDoc("11111111111").error).toBe("tomador_cpf_digito_invalido");
  });

  it("⚠ O CNPJ SEGUE COMO ESTAVA — nenhuma validação de DV foi acrescentada a ele", () => {
    // Validar o DV do CNPJ não foi pedido; inventá-lo passaria a recusar tomador legítimo com
    // cadastro velho, sem que ninguém tivesse decidido isso.
    expect(comDoc("11222333000181").ok).toBe(true);
    expect(comDoc("00000000000000").ok).toBe(true);
  });

  it("comprimento fora de 11/14 continua sendo 'documento inválido'", () => {
    expect(comDoc("1114447773").error).toBe("tomador_documento_invalido");
  });
});

import { comControleEmissao } from '../../whatsapp/ControleEmissaoWhatsapp.js';
// O XML DA DPS TEM DE DIZER A VERDADE SOBRE A EMPRESA — E RECUSAR QUANDO NÃO SOUBER.
//
// Exercita `NfseService.issue` de ponta a ponta (com o mundo externo simulado) e olha o XML que
// SAIRIA. Os quatro defeitos medidos no `buildDpsXml` estão travados aqui:
//
//   1. `cLocEmi` saía `"0000000"` — os campos `codigoMunicipioIbge`/`codigoMunicipio` não existiam
//      no model `Company`, a cadeia caía num env não definido e o `padStart` fabricava os zeros;
//   2. `opSimpNac="3"` cravado — toda empresa declarada Simples ME/EPP, inclusive as do Presumido;
//   3. `tpRetISSQN` cravado em `1` — a retenção era calculada em três variáveis MORTAS;
//   4. o certificado era um PFX GLOBAL, sem conferir de quem era.
//
// ⚠ NADA AQUI EMITE COISA ALGUMA. `axios` é simulado; nenhuma chamada sai da máquina.

jest.mock("../../../config.js", () => ({
  NFSE_BASE_URL: "https://sefin.producaorestrita.nfse.gov.br/SefinNacional",
  NFSE_ENV: "homolog",
  NFSE_PATH: "/nfse",
  NFSE_CONSULT_PATH: "/nfse/consulta",
  NFSE_DPS_PATH: "/dps",
  NFSE_NFSE_PATH: "/nfse",
  NFSE_EVENT_FIELD: "pedidoRegistroEventoXmlGZipB64",
  NFSE_EVENT_FORMAT: "gzipB64",
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("axios", () => ({
  __esModule: true,
  default: { create: jest.fn() },
}));

// Assinatura real exigiria uma chave privada de verdade versionada — o que não se faz. O que este
// teste precisa ver é o XML MONTADO; a assinatura em si é do `xml-crypto`.
jest.mock("xml-crypto", () => ({
  SignedXml: class {
    addReference() {}
    computeSignature(xml) {
      this._xml = xml;
    }
    getSignedXml() {
      return this._xml;
    }
  },
}));

jest.mock("../nfseCertificado.js", () => ({
  resolverCertificadosDaEmpresa: jest.fn(),
}));

jest.mock("../../../infrastructure/db/prisma.js", () => {
  const serviceInvoice = {
    create: jest.fn(async ({ data }) => ({ id: "inv-1", ...data })),
    update: jest.fn(async ({ data }) => ({ id: "inv-1", ...data })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    findUnique: jest.fn(async () => null),
  };
  const tx = {
    serviceInvoice,
    $queryRaw: jest.fn(async () => [{ rpsNumero: "42" }]),
  };
  return {
    __tx: tx,
    prisma: {
      companyMonthlyCircular: { findFirst: jest.fn(async () => null) },
      apuracao: { findUnique: jest.fn(async () => null) },
    apuracaoSnapshot: { findUnique: jest.fn(async () => null) },
      company: { findUnique: jest.fn() },
      portalClient: { findUnique: jest.fn(async () => ({ id: "portal-1" })) },
      // ⚠ A SÉRIE PASSOU A SER LIDA DA ÚLTIMA NOTA (dono, 16/08/2026) — ver `nfseUltimaNota.js`.
      // Sem este mock a emissão RECUSA com `NFSE_LEITURA_ULTIMA_NOTA_FALHOU`, que é o comportamento
      // certo (leitura que não volta nunca vira palpite) e derrubaria esta suíte inteira. Vazio =
      // empresa sem nota = primeira emissão, que é o cenário destes testes.
      portalInvoice: { findMany: jest.fn(async () => []) },
      cadastroFiscal: { findUnique: jest.fn(async () => null) },
      serviceInvoice,
      $transaction: jest.fn(async (cb) => cb(tx)),
    },
  };
});

import { gunzipSync, gzipSync } from "node:zlib";
import axios from "axios";
import { prisma, __tx } from "../../../infrastructure/db/prisma.js";
import { resolverCertificadosDaEmpresa } from "../nfseCertificado.js";
import { NfseService } from "../NfseService.js";
import { fingerprintConfirmacaoEmissao } from '../fingerprintConfirmacaoEmissao.js';
import { prepararDadosFiscaisDoCliente } from '../preparacaoFiscalDoCliente.js';
import { NfseRepository } from '../../../infrastructure/db/NfseRepository.js';
import { criarOuReconhecerLote, processarLoteEmissao, DESFECHO_LINHA } from '../lote/emissaoLote.js';

const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

const CERT_DA_EMPRESA = {
  assinatura: {
    pfxBuffer: Buffer.from("pfx"),
    password: "s",
    certPem: "PEM",
    keyPem: "KEY",
    certBase64: "B64",
  },
  transporte: { pfxBuffer: Buffer.from("pfx"), password: "s" },
  origem: "company_a1",
};

const EMPRESA_BASE = {
  id: "company-1",
  cnpj: "39254243000191",
  inscricaoMunicipal: "12345",
  codigoServicoNacional: "171201",
  codigoServicoMunicipal: "001",
  rpsSerie: "1",
  rpsNumero: "41",
  codigoMunicipioIbge: "3304557",
  regimeTributario: "SIMPLES_NACIONAL",
};

const PAYLOAD_BASE = {
  companyId: "company-1",
  tomador: {
    doc: "12219079724",
    nome: "yago silva",
    email: "y@example.com",
    endereco: { cMun: "3304557", CEP: "20000000", xLgr: "RUA X", nro: "1", xBairro: "CENTRO" },
  },
  servico: { descricao: "serviços contabeis", valorServicos: 100, aliquota: 5, issRetido: false },
  totTrib: { pTotTribSN: 6 },
  competencia: new Date("2026-01-23T00:00:00Z"),
};

let postMock;

function respostaAutorizada(body, numero = '18', chave = '3'.repeat(50)) {
  const enviado = gunzipSync(Buffer.from(body.dpsXmlGZipB64, 'base64')).toString('utf8');
  const dps = enviado.slice(enviado.indexOf('<DPS'));
  const xml = `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><nNFSe>${numero}</nNFSe><cStat>100</cStat>${dps}</infNFSe></NFSe>`;
  return { data: { chaveAcesso: chave, nfseXmlGZipB64: gzipSync(xml).toString('base64') } };
}

test('número autorizado vem do XML gzip quando o JSON não informa numeroNfse', async () => {
  montarCenario({ respostaProvedor: body => respostaAutorizada(body, '11') });
  const result = await NfseService.issue({ data: PAYLOAD_BASE, log });
  expect(result.nfse.numeroNfse).toBe('11');
  expect(prisma.serviceInvoice.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({numeroNfse:'11'}) }));
});

test('percentual ausente é recusado antes da reserva e da rede', async () => {
  montarCenario();
  const result = await NfseService.issue({data:{...PAYLOAD_BASE,totTrib:{}},log});
  expect(result.codigo).toBe('MISSING_P_TOT_TRIB_SN');
  expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  expect(postMock).not.toHaveBeenCalled();
});

function montarCenario({ empresa = {}, cadastroFiscal = null, respostaProvedor } = {}) {
  prisma.serviceInvoice.updateMany.mockReset().mockResolvedValue({ count: 1 });
  // O cenário declara uma vigência explícita; cadastro atual sozinho não autoriza emissão.
  prisma.company.findUnique.mockResolvedValue({ ...EMPRESA_BASE,
    regimeHistorico: [{ id: 'rh-teste', regime: cadastroFiscal?.regime || ('regimeTributario' in empresa ? empresa.regimeTributario : EMPRESA_BASE.regimeTributario), vigenciaInicio: new Date('2020-01-01'), vigenciaFim: null }], ...empresa });
  prisma.cadastroFiscal.findUnique.mockResolvedValue(cadastroFiscal);
  postMock = jest.fn(async (_url, body) =>
    respostaProvedor === undefined
      ? respostaAutorizada(body)
      : respostaProvedor(body)
  );
  axios.create.mockReturnValue({
    defaults: { baseURL: "https://sefin.producaorestrita.nfse.gov.br/SefinNacional" },
    post: postMock,
  });
}

/** XML que teria ido para o sistema nacional. */
function xmlEnviado() {
  const body = postMock.mock.calls[0][1];
  return gunzipSync(Buffer.from(body.dpsXmlGZipB64, "base64")).toString("utf-8");
}

test.each([new Date('2025-12-31T00:00:00.000Z'), '2025-12-31T00:00:00.000Z', '2025-12-31', '2025-12'])
('emissão direta conserva competência e regime histórico: %s', async competencia => {
  montarCenario({ empresa: { regimeTributario: 'LUCRO_PRESUMIDO', regimeHistorico: [
    { id: 'anterior', regime: 'SIMPLES', vigenciaInicio: '2025-01-01', vigenciaFim: '2025-12-31' },
    { id: 'atual', regime: 'LUCRO_PRESUMIDO', vigenciaInicio: '2026-01-01', vigenciaFim: null },
  ] } });
  const pedido = Object.freeze({ ...PAYLOAD_BASE, competencia });
  const result = await NfseService.issue({ data: pedido, log });
  expect(pedido.competencia).toBe(competencia);
  expect(result.status).toBe('issued');
  const dia = competencia === '2025-12' ? '2025-12-01' : '2025-12-31';
  expect(xmlEnviado()).toContain(`<dCompet>${dia}</dCompet>`);
  expect(xmlEnviado()).toContain('<opSimpNac>3</opSimpNac>');
  expect(prisma.serviceInvoice.create).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ competencia: new Date(`${dia}T00:00:00.000Z`) }),
  }));
});

test('competência mensal com mudança de regime no mês recusa antes de reservar e enviar', async () => {
  montarCenario({ empresa: { regimeHistorico: [
    { id: 'anterior', regime: 'SIMPLES', vigenciaInicio: '2025-01-01', vigenciaFim: '2025-12-15' },
    { id: 'novo', regime: 'LUCRO_PRESUMIDO', vigenciaInicio: '2025-12-16', vigenciaFim: null },
  ] } });
  const result = await NfseService.issue({ data: { ...PAYLOAD_BASE, competencia: '2025-12' }, log });
  expect(result.codigo).toBe('NFSE_REGIME_HISTORICO_AMBIGUO');
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  expect(postMock).not.toHaveBeenCalled();
});

async function conferirLote(dia) {
  let lote;
  let linha;
  const bancoLote = {
    loteEmissaoNfse: {
      findFirst: jest.fn(async () => lote || null),
      create: jest.fn(async ({ data }) => {
        lote = { id: 'lote-1', companyId: data.companyId, linhaIndeterminada: null };
        linha = { id: 'linha-1', loteId: lote.id, desfecho: DESFECHO_LINHA.NAO_TENTADA,
          ...data.linhas.create[0], dados: JSON.parse(JSON.stringify(data.linhas.create[0].dados)) };
        return { ...lote };
      }),
      findUnique: jest.fn(async () => ({ ...lote })),
      update: jest.fn(async ({ data }) => Object.assign(lote, data)),
    },
    loteEmissaoNfseLinha: {
      findMany: jest.fn(async ({ where }) => {
        const aceita = !where.desfecho || (where.desfecho.in
          ? where.desfecho.in.includes(linha.desfecho) : where.desfecho === linha.desfecho);
        return aceita ? [{ ...linha }] : [];
      }),
      updateMany: jest.fn(async ({ where, data }) => {
        if (where.id !== linha.id || !where.desfecho.in.includes(linha.desfecho)) return { count: 0 };
        Object.assign(linha, data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }) => Object.assign(linha, data)),
    },
  };
  await criarOuReconhecerLote({ prisma: bancoLote, companyId: PAYLOAD_BASE.companyId,
    linhasProntas: [{ numero: 2, dados: { ...PAYLOAD_BASE, competencia: new Date(dia) } }] });
  expect(linha.dados.competencia).toBe(dia + 'T00:00:00.000Z');
  const executar = () => processarLoteEmissao({ prisma: bancoLote, loteId: lote.id,
    companyId: PAYLOAD_BASE.companyId, emitir: NfseService.issue, log });
  const resultado = await executar();
  expect(resultado.emitidas).toBe(1);
  expect(resultado.recusadas).toBe(0);
  expect(linha.desfecho).toBe(DESFECHO_LINHA.EMITIDA);
  expect(xmlEnviado()).toContain('<dCompet>' + dia + '</dCompet>');
  expect(prisma.serviceInvoice.create).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ competencia: new Date(dia) }),
  }));
  await executar();
  expect(postMock).toHaveBeenCalledTimes(1);
}

test('lote persistido em JSON passa pelo serviço real e conserva o dia no XML, sem reemitir', async () => {
  montarCenario();
  await conferirLote('2026-01-23');
});

describe('transição NO_DAS no contrato nacional 1.01', () => {
  const config = jest.requireMock('../../../config.js');
  const data = { ...PAYLOAD_BASE, competencia: '2027-01-01', dhEmi: '2027-01-10T12:00:00-03:00' };
  const periodo = { regime: 'SIMPLES', vigenciaInicio: '2027-01-01', apuracaoIbsCbs: 'NO_DAS' };
  const perfil = { id: 'p1', ativo: true, codigoServicoNacional: '171201', categoriaObrigacaoIbscbs: 'SERVICO_ISS',
    tribISSQN: '1', regApTribSN: '1' };
  let resolver;
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-01T03:00:00Z'));
    montarCenario({ empresa: { regimeHistorico: [periodo] } });
    config.INTEGRACAO_PERFIL_EMISSAO_NFSE = true;
    resolver = jest.spyOn(require('../perfilEmissao/resolverPerfilDeEmissao.js'), 'resolverPerfilDeEmissao')
      .mockResolvedValue({ temPerfil: true, perfisAtivos: 1, perfil });
  });
  afterEach(() => {
    resolver.mockRestore();
    config.INTEGRACAO_PERFIL_EMISSAO_NFSE = false;
    jest.useRealTimers();
  });
  test('lote no primeiro segundo de janeiro em Brasília', async () => {
    await conferirLote('2027-01-01');
    expect(xmlEnviado()).toContain('<dhEmi>2027-01-01T00:00:00-03:00</dhEmi>');
  });
  test('configuração de produção simulada exige o caminho SefinNacional', async () => {
    const { NFSE_BASE_URL, NFSE_ENV } = config;
    try {
      config.NFSE_ENV = 'producao';
      config.NFSE_BASE_URL = 'https://sefin.nfse.gov.br/outro';
      expect((await NfseService.issue({ data, log })).codigo).toBe('NFSE_INVALID_BASE_URL');
      expect(prisma.$transaction).not.toHaveBeenCalled();
      config.NFSE_BASE_URL = 'https://sefin.nfse.gov.br/SefinNacional';
      expect((await NfseService.issue({ data, log })).status).toBe('issued');
      expect(xmlEnviado()).toContain('<tpAmb>1</tpAmb>');
      expect(postMock).toHaveBeenCalledTimes(1);
    } finally { Object.assign(config, { NFSE_BASE_URL, NFSE_ENV }); }
  });
  test('código fiscal em erro do POST não libera a numeração', async () => {
    postMock.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'NFSE_IBSCBS_OPCAO_PENDENTE' }));
    const r = await NfseService.issue({ data, log });
    expect(r).toMatchObject({ camada: 'TRANSPORTE', antesDoPost: false, indeterminado: true, numeroReutilizavel: false });
    expect(postMock).toHaveBeenCalledTimes(1);
  });
  test('no último segundo de fevereiro preserva ISS retido e tomador PJ', async () => {
    jest.setSystemTime(new Date('2027-03-01T02:59:59Z'));
    const r = await NfseService.issue({ data: { ...data, competencia: '2027-02-28',
      tomador: { ...data.tomador, doc: '11222333000181' }, servico: { ...data.servico, issRetido: true, cLocPrestacao: '3550308' } }, log });
    expect(r.status).toBe('issued');
    const xml = xmlEnviado();
    expect(xml).toContain('<dhEmi>2027-02-28T23:59:59-03:00</dhEmi>');
    expect(xml).toContain('<tpRetISSQN>2</tpRetISSQN>');
    expect(xml).toContain('<pAliq>5.00</pAliq>');
    expect(xml).toContain('<cLocPrestacao>3550308</cLocPrestacao>');
    expect(xml).not.toMatch(/IBSCBS|cAtvSN|gTribSN/);
  });
  test.each(['2027-01-01T02:59:59Z', '2027-03-01T03:00:00Z'])('ignora dhEmi do pedido fora da janela %s', async instante => {
    jest.setSystemTime(new Date(instante));
    expect(await NfseService.issue({ data, log })).toMatchObject({ codigo: 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE', camada: 'NOSSA' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  });
  test('virada na autorização final impede o POST', async () => {
    const r = await NfseService.issue({ data, log, autorizarEnvioFinal: async () => jest.setSystemTime(new Date('2027-03-01T03:00:00Z')) });
    expect(r).toMatchObject({ codigo: 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE', camada: 'NOSSA', antesDoPost: true, indeterminado: false });
    expect(postMock).not.toHaveBeenCalled();
  });
  test.each([true, false])('mudança de dia após o XML recusa localmente (fevereiro regular: %s)', async regular => {
    jest.setSystemTime(new Date('2027-02-01T02:59:59Z'));
    if (regular) montarCenario({ empresa: { regimeHistorico: [
      { ...periodo, vigenciaFim: '2027-01-31' },
      { ...periodo, vigenciaInicio: '2027-02-01', apuracaoIbsCbs: 'REGULAR', comprovanteOpcaoIbsCbs: 'teste' },
    ] } });
    const r = await NfseService.issue({ data, log,
      autorizarEnvioFinal: async () => jest.setSystemTime(new Date('2027-02-01T03:00:00Z')) });
    expect(r).toMatchObject({ codigo: 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE', camada: 'NOSSA',
      antesDoPost: true, indeterminado: false, numeroReutilizavel: true, status: 'falha_envio',
      message: expect.stringContaining('não foi enviada'), correcao: expect.stringContaining('NO_DAS') });
    expect(r.nfse.falha).toMatchObject({ camada: 'NOSSA', mensagem: r.message, correcao: r.correcao, numeroReutilizavel: true });
    expect(prisma.serviceInvoice.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ falhaCamada: 'NOSSA', falhaMensagem: r.message, falhaCorrecao: r.correcao }),
    }));
    expect(postMock).not.toHaveBeenCalled();
  });
  test('vigência expirada durante a autorização final impede o POST mesmo em fevereiro', async () => {
    montarCenario({ empresa: { regimeHistorico: [{ ...periodo, vigenciaFim: '2027-01-31' }] } });
    const r = await NfseService.issue({ data, log, autorizarEnvioFinal: async () => jest.setSystemTime(new Date('2027-02-01T03:00:00Z')) });
    expect(r).toMatchObject({ codigo: 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE', camada: 'NOSSA', antesDoPost: true });
    expect(postMock).not.toHaveBeenCalled();
  });
  test('opção ausente é local e não reserva', async () => {
    montarCenario({ empresa: { regimeHistorico: [{ ...periodo, apuracaoIbsCbs: null }] } });
    expect(await NfseService.issue({ data, log })).toMatchObject({ camada: 'NOSSA', codigo: 'NFSE_IBSCBS_OPCAO_PENDENTE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  });
  test('mudança de perfil depois da reserva impede envio', async () => {
    const r = await NfseService.issue({ data, log, antesDeEnviar: async () => {
      resolver.mockResolvedValue({ temPerfil: true, perfisAtivos: 1, perfil: { ...perfil, ibscbsCst: '000' } });
    } });
    expect(r).toMatchObject({ codigo: 'NFSE_RESUMO_ALTERADO', antesDoPost: true });
    expect(postMock).not.toHaveBeenCalled();
  });
});

test.each(['2026-02-30T00:00:00.000Z', '2026-01-01T24:00:00.000Z', '', null])
('competência inválida não reserva DPS nem envia: %s', async competencia => {
  montarCenario();
  const result = await NfseService.issue({ data: { ...PAYLOAD_BASE, competencia }, log });
  expect(result.codigo).toBe('NFSE_REGIME_COMPETENCIA_INVALIDA');
  expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(postMock).not.toHaveBeenCalled();
});

beforeEach(() => {
  jest.clearAllMocks();
  resolverCertificadosDaEmpresa.mockResolvedValue(CERT_DA_EMPRESA);
  prisma.serviceInvoice.create.mockImplementation(async ({ data }) => ({ id: "inv-1", ...data }));
  prisma.serviceInvoice.update.mockImplementation(async ({ data }) => ({ id: "inv-1", ...data }));
});

describe("certificado — sem o A1 da empresa NADA é enviado", () => {
  it("⚠ recusa antes de reservar número e antes de qualquer POST", async () => {
    montarCenario();
    const err = new Error("Esta empresa não tem certificado A1 próprio (E0718).");
    err.code = "NO_COMPANY_CERT";
    resolverCertificadosDaEmpresa.mockRejectedValue(err);

    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });

    expect(r.status).toBe("falha_envio");
    expect(r.camada).toBe("NOSSA");
    expect(r.codigo).toBe("NO_COMPANY_CERT");
    // ⚠ Nunca cai no certificado do escritório: não há POST nenhum.
    expect(axios.create).not.toHaveBeenCalled();
    // E não queima numeração: como não há inutilização na NFS-e, número gasto à toa é buraco.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  });

  it("com A1 da empresa, é ELE que assina e ELE que faz o mTLS", async () => {
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(resolverCertificadosDaEmpresa).toHaveBeenCalledWith("company-1");
    expect(axios.create).toHaveBeenCalledWith(
      expect.objectContaining({ httpsAgent: expect.anything() })
    );
    expect(axios.create.mock.calls[0][0].httpsAgent.options.rejectUnauthorized).toBe(true);
  });

  it("usa o PEM extraído do A1 no transporte sem reabrir PFX legado", async () => {
    montarCenario();
    resolverCertificadosDaEmpresa.mockResolvedValue({ ...CERT_DA_EMPRESA,
      transporte: { ...CERT_DA_EMPRESA.transporte, certPem: 'CERT', keyPem: 'KEY' } });
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    const options = axios.create.mock.calls[0][0].httpsAgent.options;
    expect(options).toMatchObject({ cert: 'CERT', key: 'KEY', rejectUnauthorized: true });
    expect(options).not.toHaveProperty('pfx');
  });
});

describe('resumo fiscal confirmado e prova de autorização', () => {
  async function fingerprint() {
    const company = await prisma.company.findUnique();
    return fingerprintConfirmacaoEmissao({ company, perfil: null, regime: 'SIMPLES_NACIONAL', ambiente: 'homolog' });
  }
  it('preparação e emissão usam o mesmo fingerprint, sem depender da numeração', async () => {
    montarCenario();
    prisma.portalClient.findUnique.mockResolvedValueOnce({ id: 'portal-1', companyId: 'company-1' });
    const previa = await prepararDadosFiscaisDoCliente({ portalClientId: 'portal-1', competencia: '2026-01-23', pTotTribSN: 6, servico: PAYLOAD_BASE.servico });
    expect(previa.ok).toBe(true);
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log, exigirConfirmacao: true, fingerprintConfirmado: previa.fingerprintConfirmacao });
    expect(r.status).toBe('issued');
  });
  it('resumo ausente ou alteração anterior à confirmação não reserva nem envia', async () => {
    montarCenario();
    const antigo = await fingerprint();
    const company = await prisma.company.findUnique();
    prisma.company.findUnique.mockResolvedValue({ ...company, codigoServicoMunicipal: '999' });
    for (const confirmado of [null, antigo]) await expect(NfseService.issue({ data: PAYLOAD_BASE, log, exigirConfirmacao: true, fingerprintConfirmado: confirmado })).rejects.toMatchObject({ code: 'NFSE_RESUMO_ALTERADO', antesDoPost: true });
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  });
  it('mudança durante antesDeEnviar bloqueia POST e conserva tentativa com recusa local', async () => {
    montarCenario();
    const confirmado = await fingerprint();
    const company = await prisma.company.findUnique();
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log, exigirConfirmacao: true, fingerprintConfirmado: confirmado,
      antesDeEnviar: async () => prisma.company.findUnique.mockResolvedValue({ ...company, inscricaoMunicipal: 'alterada' }) });
    expect(r).toMatchObject({ status: 'falha_envio', camada: 'NOSSA', codigo: 'NFSE_RESUMO_ALTERADO', antesDoPost: true, indeterminado: false, invoiceId: 'inv-1' });
    expect(postMock).not.toHaveBeenCalled();
  });
  it('revalidação preserva o mês inteiro se o histórico mudar depois da reserva', async () => {
    montarCenario();
    const confirmado = await fingerprint();
    const company = await prisma.company.findUnique();
    const r = await NfseService.issue({ data: { ...PAYLOAD_BASE, competencia: '2026-01' }, log,
      exigirConfirmacao: true, fingerprintConfirmado: confirmado,
      antesDeEnviar: async () => prisma.company.findUnique.mockResolvedValue({ ...company,
        regimeHistorico: [
          { id: 'rh-teste', regime: 'SIMPLES_NACIONAL', vigenciaInicio: '2020-01-01', vigenciaFim: '2026-01-15' },
          { id: 'novo', regime: 'LUCRO_PRESUMIDO', vigenciaInicio: '2026-01-16', vigenciaFim: null },
        ],
      }) });
    expect(r).toMatchObject({ status: 'falha_envio', codigo: 'NFSE_RESUMO_ALTERADO', antesDoPost: true });
    expect(postMock).not.toHaveBeenCalled();
  });
  it('perfil efetivo alterado depois do resumo é recusado antes da reserva', async () => {
    montarCenario();
    const config = require('../../../config.js');
    const perfis = require('../perfilEmissao/resolverPerfilDeEmissao.js');
    const resolver = jest.spyOn(perfis, 'resolverPerfilDeEmissao');
    config.INTEGRACAO_PERFIL_EMISSAO_NFSE = true;
    const perfil = { id: 'perfil-1', portalClientId: 'portal-1', ativo: true, codigoServicoNacional: '171201', pAliq: '5' };
    resolver.mockResolvedValue({ temPerfil: true, perfisAtivos: 1, perfil });
    try {
      prisma.portalClient.findUnique.mockResolvedValueOnce({ id: 'portal-1', companyId: 'company-1' });
      const previa = await prepararDadosFiscaisDoCliente({ portalClientId: 'portal-1', perfilId: perfil.id, competencia: '2026-01-23', pTotTribSN: 6, servico: PAYLOAD_BASE.servico });
      expect(previa.ok).toBe(true);
      resolver.mockResolvedValue({ temPerfil: true, perfisAtivos: 1, perfil: { ...perfil, pAliq: '3' } });
      await expect(NfseService.issue({ data: { ...PAYLOAD_BASE, perfilId: perfil.id }, log, exigirConfirmacao: true, fingerprintConfirmado: previa.fingerprintConfirmacao })).rejects.toMatchObject({ code: 'NFSE_RESUMO_ALTERADO' });
      expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
      expect(postMock).not.toHaveBeenCalled();
    } finally {
      config.INTEGRACAO_PERFIL_EMISSAO_NFSE = false;
      resolver.mockRestore();
    }
  });
  it('revogação durante releitura fiscal é reconferida imediatamente antes do POST sem repetir vínculo', async () => {
    montarCenario();
    const confirmado = await fingerprint();
    const company = await prisma.company.findUnique();
    let autorizado = true;
    const antesDeEnviar = jest.fn(async () => {
      prisma.company.findUnique.mockImplementation(async () => {
        autorizado = false;
        return company;
      });
    });
    const autorizarEnvioFinal = jest.fn(async () => {
      if (!autorizado) throw Object.assign(new Error('Acesso revogado durante conferência.'), { code: 'ACESSO_REVOGADO' });
    });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log, exigirConfirmacao: true,
      fingerprintConfirmado: confirmado, antesDeEnviar, autorizarEnvioFinal });
    expect(r).toMatchObject({ status: 'falha_envio', camada: 'NOSSA', codigo: 'ACESSO_REVOGADO', antesDoPost: true, indeterminado: false });
    expect(antesDeEnviar).toHaveBeenCalledTimes(1);
    expect(autorizarEnvioFinal).toHaveBeenCalledTimes(1);
    expect(postMock).not.toHaveBeenCalled();
  });
  it.each([{}, { status: 'issued', numeroNfse: '18', chaveAcesso: '3'.repeat(50) }, { nfseXmlGZipB64: 'eA==' }])('HTTP 200 sem prova %j conserva tentativa incerta, sem retry', async data => {
    montarCenario({ respostaProvedor: () => ({ data }) });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r).toMatchObject({ status: 'falha_envio', camada: 'TRANSPORTE', codigo: 'NFSE_RESPOSTA_INCONCLUSIVA', numeroReutilizavel: false, indeterminado: true, invoiceId: 'inv-1' });
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(1);
    expect(prisma.serviceInvoice.update.mock.calls.some(([arg]) => arg.data.status === 'issued')).toBe(false);
  });
  it.each(['chave', 'status', 'dps', 'namespace'])('XML autorizado incompatível (%s) não vira sucesso', async tipo => {
    montarCenario({ respostaProvedor: body => {
      const resposta = respostaAutorizada(body);
      let xml = gunzipSync(Buffer.from(resposta.data.nfseXmlGZipB64, 'base64')).toString('utf8');
      if (tipo === 'chave') resposta.data.chaveAcesso = '4'.repeat(50);
      if (tipo === 'status') xml = xml.replace('<cStat>100', '<cStat>101');
      if (tipo === 'dps') xml = xml.replace('<vServ>100.00', '<vServ>999.00');
      if (tipo === 'namespace') xml = xml.replaceAll('http://www.sped.fazenda.gov.br/nfse', 'urn:invalido');
      resposta.data.nfseXmlGZipB64 = gzipSync(xml).toString('base64');
      return resposta;
    } });
    expect(await NfseService.issue({ data: PAYLOAD_BASE, log })).toMatchObject({ indeterminado: true, numeroReutilizavel: false, status: 'falha_envio' });
    expect(postMock).toHaveBeenCalledTimes(1);
  });
});

describe("município emissor (cLocEmi)", () => {
  it("⚠ sem código IBGE, RECUSA — não emite '0000000'", async () => {
    montarCenario({ empresa: { codigoMunicipioIbge: null } });

    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });

    expect(r.status).toBe("falha_envio");
    expect(r.camada).toBe("NOSSA");
    expect(r.codigo).toBe("NFSE_MUNICIPIO_NAO_CONFIGURADO");
    expect(r.correcao).toMatch(/IBGE/);
    expect(postMock).not.toHaveBeenCalled();
  });

  it("código com menos de 7 dígitos também recusa (o padStart fabricava o resto)", async () => {
    montarCenario({ empresa: { codigoMunicipioIbge: "3304" } });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.codigo).toBe("NFSE_MUNICIPIO_NAO_CONFIGURADO");
  });

  it("com o código, ele entra no XML e no Id da DPS", async () => {
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    const xml = xmlEnviado();
    expect(xml).toContain("<cLocEmi>3304557</cLocEmi>");
    // Id = DPS + cLocEmi(7) + tpInsc(1) + inscFed(14) + serie(5) + nDPS(15)
    expect(xml).toContain('Id="DPS3304557239254243000191' + "00001" + "000000000000042" + '"');
  });
});

describe("regime tributário — opSimpNac vem do dado", () => {
  it.each([[], [
    { regime: 'SIMPLES', vigenciaInicio: '2026-01-01', vigenciaFim: null },
    { regime: 'LUCRO_REAL', vigenciaInicio: '2026-01-01', vigenciaFim: null },
  ]].map(h => [h]))('recusa ausência ou ambiguidade histórica antes de reservar número', async regimeHistorico => {
    montarCenario({ empresa: { regimeHistorico } });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.camada).toBe('NOSSA');
    expect(r.codigo).toBe(regimeHistorico.length ? 'NFSE_REGIME_HISTORICO_AMBIGUO' : 'NFSE_REGIME_SEM_VIGENCIA');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('emissão retroativa usa Simples histórico apesar do cadastro atual no Presumido', async () => {
    montarCenario({ cadastroFiscal: { regime: 'LUCRO_PRESUMIDO' }, empresa: {
      regimeTributario: 'LUCRO_PRESUMIDO', regimeHistorico: [
        { id: 'antigo', regime: 'SIMPLES', vigenciaInicio: '2025-01-01', vigenciaFim: '2026-01-31' },
        { id: 'novo', regime: 'LUCRO_PRESUMIDO', vigenciaInicio: '2026-02-01', vigenciaFim: null },
      ],
    } });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe('issued');
    expect(xmlEnviado()).toContain('<opSimpNac>3</opSimpNac>');
    expect(prisma.serviceInvoice.update.mock.calls.some(([arg]) => arg.data.configuracaoFiscal?.regimeVigente?.periodoId === 'antigo')).toBe(true);
  });
  it("Simples: opSimpNac=3, com regApTribSN e pTotTribSN", async () => {
    montarCenario({ cadastroFiscal: { regime: "SIMPLES_NACIONAL" } });
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    const xml = xmlEnviado();
    expect(xml).toContain("<opSimpNac>3</opSimpNac>");
    expect(xml).toContain("<regApTribSN>1</regApTribSN>");
    expect(xml).toContain("<pTotTribSN>6.00</pTotTribSN>");
  });

  it("⚠ Lucro Presumido: opSimpNac=1, SEM regApTribSN — antes saía 3 (declarado Simples)", async () => {
    montarCenario({ cadastroFiscal: { regime: "LUCRO_PRESUMIDO" } });
    const r = await NfseService.issue({
      data: {
        ...PAYLOAD_BASE,
        totTrib: { pTotTribFed: 11.33, pTotTribEst: 0, pTotTribMun: 5 },
      },
      log,
    });
    expect(r.status).toBe("issued");
    const xml = xmlEnviado();
    expect(xml).toContain("<opSimpNac>1</opSimpNac>");
    expect(xml).not.toContain("regApTribSN");
    // E a carga tributária é a INFORMADA, não `0.00` cravado (que afirmava carga zero).
    expect(xml).toContain("<pTotTribFed>11.33</pTotTribFed>");
    expect(xml).not.toContain("vTotTribFed");
  });

  it("o período confirmado é a autoridade — vence o regime atual", async () => {
    montarCenario({
      // ⚠ A CARGA COMPLETA ENTROU NESTA FIXTURE, e é o conserto de 18/08/2026 aparecendo: antes o
      // payload trazia SÓ `pTotTribFed` e a emissão passava, porque o portão usava `.some()`. Um
      // percentual bastava e os outros dois saíam `0.00` no XML — carga zero AFIRMADA ao tomador.
      empresa: {
        regimeTributario: "SIMPLES_NACIONAL",
        pTotTribFed: 11.33,
        pTotTribEst: 0,
        pTotTribMun: 2.5,
      },
      cadastroFiscal: { regime: "LUCRO_PRESUMIDO" },
    });
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain("<opSimpNac>1</opSimpNac>");
  });

  it("⚠ regime AUSENTE recusa — não vira 3 por omissão", async () => {
    montarCenario({ empresa: { regimeTributario: null }, cadastroFiscal: null });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.camada).toBe("NOSSA");
    expect(r.codigo).toBe("NFSE_REGIME_INDEFINIDO");
    expect(postMock).not.toHaveBeenCalled();
  });

  it("⚠ MEI recusa — o valor 2 não tem evidência no projeto", async () => {
    montarCenario({ cadastroFiscal: { regime: "MEI" } });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.codigo).toBe("NFSE_REGIME_INDEFINIDO");
  });

  it("não optante SEM a carga informada recusa em vez de declarar 0,00", async () => {
    montarCenario({ cadastroFiscal: { regime: "LUCRO_PRESUMIDO" } });
    const r = await NfseService.issue({ data: { ...PAYLOAD_BASE, totTrib: {} }, log });
    expect(r.codigo).toBe("MISSING_TOT_TRIB_NAO_SIMPLES");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// CARGA TRIBUTÁRIA APROXIMADA (Lei 12.741/2012) — o cadastro do contador, e o zero fabricado
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// Pedido do dono (18/08/2026): *"precisamos emitir para simples nacional também, as alíquotas
// efetivas do presumido não precisam ser calculadas a não ser o ISS que varia de município, mas
// deve ser configurado do lado do contador, no portal do contador."*
//
// ⚠⚠ O DEFEITO QUE ESTE BLOCO PRENDE: o portão usava `.some()` — UM percentual liberava a
// emissão — e o XML escrevia `?? 0` nos outros dois. O contador configurava só o municipal e a
// nota saía AFIRMANDO ao tomador carga federal 0,00% e estadual 0,00%. Zero fabricado por
// omissão, IMPRESSO no DANFSe por força da Lei da Transparência.
describe("carga tributária do não optante — vem do CADASTRO, e o ESTADUAL não é exigido", () => {
  const PRESUMIDO = { regime: "LUCRO_PRESUMIDO" };
  const CARGA = { pTotTribFed: 11.33, pTotTribEst: 0, pTotTribMun: 2.5 };

  it("⚠ o CADASTRO DA EMPRESA alimenta o XML — o payload não precisa trazer nada", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe("issued");
    const xml = xmlEnviado();
    // A FORMA é a da NFS-e real versionada (`docs/leiaute-nfse/nfse-nacional-substituicao.xml`):
    // `pTotTrib` filho único de `totTrib`, com os três na ordem Fed · Est · Mun.
    expect(xml).toContain(
      "<pTotTribFed>11.33</pTotTribFed>"
    );
    expect(xml).toContain("<pTotTribEst>0.00</pTotTribEst>");
    expect(xml).toContain("<pTotTribMun>2.50</pTotTribMun>");
    expect(xml).not.toContain("vTotTrib");
  });

  it("⚠⚠ SÓ O MUNICIPAL CONFIGURADO NÃO EMITE — antes saía com federal e estadual 0,00", async () => {
    montarCenario({ empresa: { pTotTribMun: 2.5 }, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.codigo).toBe("MISSING_TOT_TRIB_NAO_SIMPLES");
    expect(r.camada).toBe("NOSSA");
    // Nada saiu da máquina, e o número não foi queimado.
    expect(postMock).not.toHaveBeenCalled();
  });

  it("⚠ ZERO DECLARADO EMITE — e é o que separa 0,00 conferido de 0,00 por omissão", async () => {
    // A própria NFS-e real de referência declara `pTotTribEst 0.00` e `pTotTribMun 0.00`: serviço
    // não tem ICMS. Zero é legítimo — desde que alguém o tenha digitado.
    montarCenario({
      empresa: { pTotTribFed: 11.33, pTotTribEst: 0, pTotTribMun: 0 },
      cadastroFiscal: PRESUMIDO,
    });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe("issued");
    expect(xmlEnviado()).toContain("<pTotTribMun>0.00</pTotTribMun>");
  });

  it("o payload VENCE o cadastro, campo a campo", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    await NfseService.issue({
      data: { ...PAYLOAD_BASE, totTrib: { pTotTribFed: 9.25 } },
      log,
    });
    const xml = xmlEnviado();
    expect(xml).toContain("<pTotTribFed>9.25</pTotTribFed>");
    // ⚠ E os outros dois continuam vindo do cadastro — não viram 0,00 por o payload ser parcial.
    expect(xml).toContain("<pTotTribMun>2.50</pTotTribMun>");
  });

  it("a recusa NOMEIA quais faltam — e o ESTADUAL NÃO está entre eles (02/09/2026)", async () => {
    // ⚠⚠ ATÉ 02/09/2026 ESTE CASO EXIGIA OS TRÊS, e o que mudou foi a REGRA, não o teste:
    // decisão do dono — *"o estadual pode ser nulo, não há problema com isso, empresas de serviço
    // não têm ICMS que é estadual"*. Federal e municipal são do DADO da empresa; o estadual é da
    // natureza da operação (NFS-e = serviço = ISS, e serviço não sofre ICMS).
    montarCenario({ empresa: { pTotTribFed: 11.33 }, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.message).toContain("pTotTribMun");
    expect(r.message).not.toContain("pTotTribEst");
    expect(r.message).not.toContain("pTotTribFed (");
  });

  it("⚠⚠ ESTADUAL AUSENTE EMITE, e sai 0,00 — o caso medido em produção em 02/09/2026", async () => {
    // Produção: uma empresa do Lucro Presumido com `pTotTribFed 11.33 · pTotTribEst NULO ·
    // pTotTribMun 5.00` não conseguia emitir. A irmã de mesmo regime emitia — e a única diferença
    // entre as duas era ter `0.00` DIGITADO no estadual. Recusar por isso é exigir que alguém
    // declare um tributo que a operação não tem.
    montarCenario({
      empresa: { pTotTribFed: 11.33, pTotTribEst: null, pTotTribMun: 5 },
      cadastroFiscal: PRESUMIDO,
    });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe("issued");
    const xml = xmlEnviado();
    // ⚠ "Ausente" sai como ZERO DECLARADO, nunca como tag omitida: no XSD 1.01 os TRÊS filhos de
    // `pTotTrib` são obrigatórios (nenhum tem `minOccurs="0"`). Quem quiser não informar NADA tem
    // o irmão `indTotTrib=0` do mesmo `xs:choice`, que este gerador não monta.
    expect(xml).toContain("<pTotTribFed>11.33</pTotTribFed>");
    expect(xml).toContain("<pTotTribEst>0.00</pTotTribEst>");
    expect(xml).toContain("<pTotTribMun>5.00</pTotTribMun>");
  });

  it("⚠ o FEDERAL ausente CONTINUA recusando — ele nunca é estruturalmente zero", async () => {
    // É esta assimetria que impede o `?? 0` antigo de voltar pela porta dos fundos: lá, UM
    // percentual configurado liberava a nota e os outros dois saíam zero — inclusive o federal.
    montarCenario({ empresa: { pTotTribEst: 0, pTotTribMun: 5 }, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.codigo).toBe("MISSING_TOT_TRIB_NAO_SIMPLES");
    expect(r.message).toContain("pTotTribFed");
    expect(postMock).not.toHaveBeenCalled();
  });

  it("percentual fora de 0–100 recusa em vez de virar XML", async () => {
    montarCenario({ empresa: { ...CARGA, pTotTribFed: 1133 }, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.codigo).toBe("INVALID_TOT_TRIB_NAO_SIMPLES");
    expect(r.camada).toBe("NOSSA");
    expect(postMock).not.toHaveBeenCalled();
  });

  it("⚠ o SIMPLES não é afetado — ele declara pTotTribSN e ignora estas colunas", async () => {
    montarCenario({
      empresa: { pTotTribFed: null, pTotTribEst: null, pTotTribMun: null },
      cadastroFiscal: { regime: "SIMPLES_NACIONAL" },
    });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe("issued");
    const xml = xmlEnviado();
    expect(xml).toContain("<pTotTribSN>6.00</pTotTribSN>");
    expect(xml).not.toContain("pTotTribFed");
  });

  it("⚠ valor torto NESTAS colunas não derruba a nota do SIMPLES — ela não os usa", async () => {
    // Recusar aqui bloquearia uma emissão legítima por causa de um campo que a nota não leva.
    // Quem responde pelo Simples é `pTotTribSN`, e ele tem guarda própria.
    montarCenario({
      empresa: { pTotTribFed: 1133 },
      cadastroFiscal: { regime: "SIMPLES_NACIONAL" },
    });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe("issued");
  });
});

describe("retenção de ISSQN — chega ao XML", () => {
  it("sem retenção: tpRetISSQN=1 (o valor de hoje, inalterado)", async () => {
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain("<tpRetISSQN>1</tpRetISSQN>");
  });

  it("⚠ com retenção: tpRetISSQN=2 — antes era descartada e saía 1", async () => {
    montarCenario();
    await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, issRetido: true } },
      log,
    });
    expect(xmlEnviado()).toContain("<tpRetISSQN>2</tpRetISSQN>");
  });

  it("⚠⚠ retenção sem alíquota recusa — e desde 02/09/2026 a recusa é mais CEDO e mais precisa", async () => {
    // ⚠⚠ O CÓDIGO MUDOU, E É MELHORIA — não afrouxamento. A intenção deste caso ("retenção sem
    // alíquota NÃO vira nota") está intacta; o que mudou é QUEM recusa e ONDE:
    //
    //   antes  `NFSE_ISS_RETIDO_SEM_ALIQUOTA`, dentro de `buildDpsXml` — ou seja, DEPOIS de a
    //          numeração ter sido reservada;
    //   agora  `NFSE_PALIQ_OBRIGATORIA_AUSENTE`, no PRÉ-VOO, citando E0621/E0628 e o mínimo de
    //          1,8%, e dizendo que quem declara a alíquota é o CONTADOR, no perfil.
    //
    // ⚠ A guarda antiga NÃO foi removida: ela continua no gerador, agora lendo a alíquota EFETIVA
    // (perfil → payload). O que ela deixou de ser é a PRIMEIRA a falar.
    // ⚠ Nenhuma tela mapeia o código antigo — varrido nos dois portais, só há comentários —, e
    // recusa que a tela não conhece mostra a mensagem do servidor em vez de inventar procedimento.
    montarCenario();
    const r = await NfseService.issue({
      data: {
        ...PAYLOAD_BASE,
        servico: { ...PAYLOAD_BASE.servico, issRetido: true, aliquota: null },
      },
      log,
    });
    expect(r.codigo).toBe("NFSE_PALIQ_OBRIGATORIA_AUSENTE");
    expect(r.camada).toBe("NOSSA");
    // A prova de que foi ANTES da numeração: nenhuma linha de nota foi criada.
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
    // E a correção aponta para quem pode consertar.
    expect(r.correcao).toMatch(/contador|perfil de emissão|perfil/i);
  });
});

describe("local da prestação", () => {
  it("ausente: assume o emissor (LC 116/2003, art. 3º, caput) e REGISTRA a suposição", async () => {
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain("<cLocPrestacao>3304557</cLocPrestacao>");
    expect(log.info).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/local da prestação não informado/i)
    );
  });

  it("informado: vai o informado, e a suposição NÃO é registrada", async () => {
    montarCenario();
    await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, cLocPrestacao: "3106200" } },
      log,
    });
    expect(xmlEnviado()).toContain("<cLocPrestacao>3106200</cLocPrestacao>");
    expect(xmlEnviado()).toContain("<cLocEmi>3304557</cLocEmi>");
  });
});

describe("numeração na emissão", () => {
  it("o número usado no XML é o RESERVADO na transação, não o lido do cadastro", async () => {
    // O contador do cadastro diz 41; a reserva devolveu 42. O XML tem de trazer 42 — antes o
    // número saía de `company.rpsNumero` e o incremento vinha depois, fora de transação.
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain("<nDPS>42</nDPS>");
    expect(xmlEnviado()).toContain("<serie>00001</serie>");
  });

  it("⚠ não existe mais o `company.update` de incremento fora da transação", async () => {
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(prisma.company).not.toHaveProperty("update.mock.calls.length", expect.anything());
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  // ⚠⚠ ESTE LITERAL FICA FIXO DE PROPÓSITO — não o troque por `DPS_VERSAO`.
  //
  // Ele e o `dpsContraXsd.test.js` fazem perguntas OPOSTAS, e as duas precisam existir:
  //
  //   • o oráculo do XSD **segue** a constante (carrega `Schemas/${DPS_VERSAO}`), senão validaria o
  //     documento contra o esquema de outra versão — o falso-verde consertado em 01/09/2026;
  //   • este caso **não segue**, porque ele é o ANÚNCIO. Derivando da constante ele passaria sempre,
  //     e a versão do documento fiscal poderia mudar sem nada ficar vermelho.
  //
  // ⚠⚠ ELE MORDEU: em 01/09/2026 a constante subiu de `"1.00"` para `"1.01"` e este foi o único
  // vermelho da suíte — exatamente o papel dele. O literal foi trocado À MÃO, junto da decisão.
  // A INÉRCIA da troca está medida em `dpsContraXsd.test.js` (o mesmo XML cabe nos dois esquemas).
  it("versão do leiaute sai da constante única (hoje 1.01)", async () => {
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain('versao="1.01"');
  });

  // ── A SÉRIE AUTOMÁTICA, no caminho REAL da emissão (dono, 16/08/2026) ──────────────────────
  //
  // > *"nem sempre o usuário vai emitir pelo nosso portal"*. Aqui o teste é sobre a LIGAÇÃO: que
  // `NfseService.issue` — que não foi tocado — passa a numerar a partir da última nota que existe.
  // A regra em si está travada em `nfseNumeracao.test.js` e `nfseUltimaNota.test.js`.

  it("⚠ a série vem da ÚLTIMA NOTA, não do cadastro — inclusive de nota emitida fora do portal", async () => {
    montarCenario();
    // Uma NFS-e capturada do ADN, série 00007, nDPS 127. O cadastro diz série 1 e contador 41.
    prisma.portalInvoice.findMany.mockResolvedValueOnce([
      {
        id: "n1",
        xmlRaw: `<NFSe><infNFSe><nNFSe>900001</nNFSe><DPS><infDPS><serie>00007</serie><nDPS>127</nDPS></infDPS></DPS></infNFSe></NFSe>`,
      },
    ]);

    await NfseService.issue({ data: PAYLOAD_BASE, log });

    // A série do XML é a LIDA (00007), não a cadastrada (00001).
    expect(xmlEnviado()).toContain("<serie>00007</serie>");
    // E o piso 127 chegou ao `UPDATE … GREATEST(…) + 1` — é o que impede reusar um número já
    // emitido. (O `$queryRaw` do mock devolve sempre 42; o que se confere aqui é o PARÂMETRO.)
    const [, ...parametros] = __tx.$queryRaw.mock.calls[0];
    expect(parametros).toContain(127);
  });

  it("⚠ leitura da última nota que NÃO volta RECUSA a emissão — não chuta o próximo número", async () => {
    montarCenario();
    prisma.portalInvoice.findMany.mockRejectedValueOnce(new Error("banco fora"));

    await expect(NfseService.issue({ data: PAYLOAD_BASE, log })).rejects.toMatchObject({
      code: "NFSE_LEITURA_ULTIMA_NOTA_FALHOU",
    });
    // Nada foi enviado e nenhuma linha de nota foi criada — o número não se queima à toa.
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  });
});

describe("desfecho — o motivo é gravado, e a camada distingue os casos", () => {
  it("recusa da Receita: status rejected, código E#### na linha", async () => {
    montarCenario({
      respostaProvedor: () => {
        const err = new Error("Request failed");
        err.response = { status: 400, data: { codigo: "E0014", message: "já existe" } };
        throw err;
      },
    });

    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });

    expect(r.status).toBe("rejected");
    expect(r.camada).toBe("RECEITA");
    expect(r.codigo).toBe("E0014");
    expect(r.numeroReutilizavel).toBe(false);
    expect(prisma.serviceInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ falhaCamada: "RECEITA", falhaCodigo: "E0014" }),
      })
    );
  });

  it("⚠ timeout NÃO vira 'rejected' e NÃO libera o número", async () => {
    montarCenario({
      respostaProvedor: () => {
        const err = new Error("timeout of 15000ms exceeded");
        err.code = "ECONNABORTED";
        throw err;
      },
    });

    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });

    expect(r.status).toBe("falha_envio");
    expect(r.camada).toBe("TRANSPORTE");
    expect(r.numeroReutilizavel).toBe(false);
    expect(r.correcao).toMatch(/consulte/i);
  });
});

describe("reemissão reusa a linha e o número — não queima numeração", () => {
  it('duas leituras simultâneas da mesma rejeição resultam em somente um envio', async () => {
    montarCenario();
    const anterior = { id: 'inv-antiga', companyId: 'company-1', status: 'rejected', falhaCamada: 'RECEITA', falhaCodigo: 'E0718', rpsSerie: '00001', rpsNumero: '42', updatedAt: new Date('2026-10-13T10:00:00Z') };
    let liberar;
    const ambasLeram = new Promise(resolve => { liberar = resolve; });
    let leituras = 0;
    prisma.serviceInvoice.findUnique.mockImplementation(async () => {
      if (++leituras === 2) liberar();
      await ambasLeram;
      return { ...anterior };
    });
    let estado = { ...anterior };
    prisma.serviceInvoice.updateMany.mockImplementation(async ({ where, data }) => {
      const corresponde = Object.entries(where).every(([campo, valor]) => estado[campo] === valor);
      if (!corresponde) return { count: 0 };
      estado = { ...estado, ...data };
      return { count: 1 };
    });
    const resultados = await Promise.allSettled([1, 2].map(() => NfseService.issue({ data: PAYLOAD_BASE, log, retryInvoiceId: anterior.id })));
    expect(resultados.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(resultados.find(r => r.status === 'rejected').reason.code).toBe('NFSE_RETRY_NAO_PERMITIDO');
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: anterior.companyId, updatedAt: anterior.updatedAt, status: 'rejected' }) }));
  });

  it('versão atualizada após leitura não é enviada mesmo que o status tenha voltado a rejected', async () => {
    montarCenario();
    prisma.serviceInvoice.findUnique.mockResolvedValue({ id: 'inv-antiga', companyId: 'company-1', status: 'rejected', falhaCamada: 'RECEITA', updatedAt: new Date('2026-10-13T10:00:00Z') });
    prisma.serviceInvoice.updateMany.mockResolvedValue({ count: 0 });
    await expect(NfseService.issue({ data: PAYLOAD_BASE, log, retryInvoiceId: 'inv-antiga' })).rejects.toMatchObject({ code: 'NFSE_RETRY_NAO_PERMITIDO' });
    expect(postMock).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.update).not.toHaveBeenCalled();
  });

  it("reaproveita a ServiceInvoice anterior quando a falha LIBEROU o número", async () => {
    montarCenario();
    prisma.serviceInvoice.findUnique.mockResolvedValue({
      id: "inv-antiga",
      companyId: "company-1",
      rpsSerie: "00001",
      rpsNumero: "42",
      status: "rejected",
      falhaCamada: "RECEITA",
    });

    const r = await NfseService.issue({ data: PAYLOAD_BASE, log, retryInvoiceId: "inv-antiga" });

    expect(r.status).toBe("issued");
    // Nenhuma reserva nova: o número 42 é o mesmo.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(xmlEnviado()).toContain("<nDPS>42</nDPS>");
  });

  it("⚠ falha de TRANSPORTE bloqueia a reemissão com o mesmo número", async () => {
    montarCenario();
    prisma.serviceInvoice.findUnique.mockResolvedValue({
      id: "inv-antiga",
      companyId: "company-1",
      rpsSerie: "00001",
      rpsNumero: "42",
      status: "falha_envio",
      falhaCamada: "TRANSPORTE",
    });

    await expect(
      NfseService.issue({ data: PAYLOAD_BASE, log, retryInvoiceId: "inv-antiga" })
    ).rejects.toMatchObject({ code: "NFSE_NUMERO_EM_ESTADO_INDETERMINADO" });
  });
});

// ── O CÓDIGO DE SERVIÇO DA NOTA CHEGA AO XML — E A TRAVA VEM ANTES DELE ────────────────────────
//
// ⚠ A ESCOLHA POR EMISSÃO ERA UMA PONTE ATÉ 18/08/2026: `buildDpsXml` lia
// `company.codigoServicoNacional` e mais nada, o assistente MOSTRAVA os códigos cadastrados e
// trocar era marcação no cadastro. A ponte existia para não haver seletor que parecesse funcionar
// e emitisse outro código — erro fiscal SILENCIOSO.
//
// ⚠ O QUE ESTA SUÍTE PRENDE É A TRAVA, não a funcionalidade: **o cadastro é a autoridade, nunca o
// payload**. Cada caso mede sobre o XML que SAIRIA (ou sobre o fato de nada ter saído), nunca
// sobre a intenção do código.
describe("cTribNac — a escolha da emissão, com o cadastro mandando", () => {
  it("⚠ SEM escolha e SEM lista: o comportamento de hoje, intacto — sai o cadastro", async () => {
    // É o estado das 33 empresas medidas: `codigosServicoNacional` vazio. Nenhuma emissão
    // existente pode mudar por causa desta entrega.
    montarCenario();
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain("<cTribNac>171201</cTribNac>");
  });

  it("código DENTRO da lista: é ELE que sai no <cTribNac> (não o singular do cadastro)", async () => {
    montarCenario({
      empresa: { codigoServicoNacional: "171201", codigosServicoNacional: ["171201", "310104"] },
    });

    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, codigoServicoNacional: "310104" } },
      log,
    });

    expect(r.status).toBe("issued");
    const xml = xmlEnviado();
    expect(xml).toContain("<cTribNac>310104</cTribNac>");
    expect(xml).not.toContain("<cTribNac>171201</cTribNac>");
  });

  it("⚠ código FORA da lista: recusa nomeada, e `buildDpsXml` NÃO é alcançado", async () => {
    montarCenario({
      empresa: { codigoServicoNacional: "171201", codigosServicoNacional: ["171201", "310104"] },
    });

    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, codigoServicoNacional: "999999" } },
      log,
    });

    expect(r.status).toBe("falha_envio");
    expect(r.camada).toBe("NOSSA");
    expect(r.codigo).toBe("NFSE_CODIGO_SERVICO_FORA_DA_LISTA");
    expect(r.correcao).toMatch(/cadastr/i);
    // Nada saiu da máquina…
    expect(postMock).not.toHaveBeenCalled();
    // …e nada foi escrito: a recusa é PRÉ-VOO, antes da reserva. Como não há inutilização na
    // NFS-e, número gasto à toa é buraco permanente.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  });

  it("⚠ LISTA VAZIA não é 'pode qualquer código' — escolha diferente do cadastro recusa", async () => {
    // Sem esta linha a trava estaria desligada em toda a carteira, que é onde ela mais importa.
    montarCenario({ empresa: { codigoServicoNacional: "171201", codigosServicoNacional: [] } });

    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, codigoServicoNacional: "310104" } },
      log,
    });

    expect(r.codigo).toBe("NFSE_CODIGO_SERVICO_FORA_DA_LISTA");
    expect(postMock).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  });

  it("lista vazia + escolha IGUAL ao cadastro: passa, e é ele que sai", async () => {
    montarCenario({ empresa: { codigoServicoNacional: "171201", codigosServicoNacional: [] } });

    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, codigoServicoNacional: "171201" } },
      log,
    });

    expect(r.status).toBe("issued");
    expect(xmlEnviado()).toContain("<cTribNac>171201</cTribNac>");
  });

  it("com lista e SEM escolha, sai o singular — nunca 'o primeiro da lista'", async () => {
    montarCenario({
      empresa: { codigoServicoNacional: "310104", codigosServicoNacional: ["171201", "310104"] },
    });
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).toContain("<cTribNac>310104</cTribNac>");
  });

  it("o cTribMun NÃO muda com a escolha do nacional — são códigos de listas diferentes", async () => {
    montarCenario({
      empresa: { codigosServicoNacional: ["171201", "310104"], codigoServicoMunicipal: "001" },
    });
    await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, codigoServicoNacional: "310104" } },
      log,
    });
    expect(xmlEnviado()).toContain("<cTribMun>001</cTribMun>");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// PIS/COFINS — os dois elementos INVENTADOS, e o que sobrou sem casa
//
// ⚠⚠ Três notas fiscais REAIS foram recusadas em PRODUÇÃO em 21/08/2026 (ALTAN CONTABILIDADE,
// VAGALO VESTUARIO, ARAUJO E SILVA 2 — R$ 1,00, emissão em LOTE):
//
//     E1235 - Falha no esquema XML do DF-e.
//     The element 'piscofins' … has invalid child element 'vBcRetPisCofins' …
//
// A conformidade do XML inteiro contra o XSD oficial mora em `dpsContraXsd.test.js`. Aqui ficam
// as decisões de COMPORTAMENTO: o que sai, o que não sai, e o que RECUSA com nome próprio.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe("PIS/COFINS (tribFed/piscofins) — o grupo não afirma o que ninguém informou", () => {
  const PRESUMIDO = { regime: "LUCRO_PRESUMIDO" };
  const CARGA = { pTotTribFed: 11.33, pTotTribEst: 0, pTotTribMun: 2.5 };

  it("⚠⚠ o cenário LITERAL das três notas: Lucro Presumido, R$ 1,00 — hoje EMITE", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, servico: { ...PAYLOAD_BASE.servico, valorServicos: 1 } },
      log,
    });
    expect(r.status).toBe("issued");
    const xml = xmlEnviado();
    // Os dois nomes inventados não existem no leiaute e não voltam por caminho nenhum.
    expect(xml).not.toContain("vBcRetPisCofins");
    expect(xml).not.toContain("vRetPisCofins");
  });

  it("⚠ NÃO OPTANTE não leva <tribFed> — a NFS-e real de não optante também não leva", async () => {
    // `docs/leiaute-nfse/nfse-nacional-substituicao.xml` (`opSimpNac=1`) traz `<trib>` só com
    // `tribMun` e `totTrib`. `CST 01` + zeros AFIRMARIA que a empresa não deve PIS/COFINS.
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    const xml = xmlEnviado();
    expect(xml).not.toContain("<tribFed>");
    expect(xml).not.toContain("<piscofins>");
    expect(xml).not.toContain("<CST>");
    // E o que o não optante DEVE declarar continua saindo.
    expect(xml).toContain("<pTotTribFed>11.33</pTotTribFed>");
  });

  it("Simples também não leva — comportamento de sempre, agora pelo mesmo caminho", async () => {
    montarCenario({ cadastroFiscal: { regime: "SIMPLES_NACIONAL" } });
    await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(xmlEnviado()).not.toContain("<tribFed>");
  });

  it("informado, sai na ORDEM DO XSD — e só o que foi informado", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    await NfseService.issue({
      data: {
        ...PAYLOAD_BASE,
        servico: { ...PAYLOAD_BASE.servico, valorServicos: 1000 },
        tribFed: {
          piscofins: {
            CST: "01",
            vBCPisCofins: 1000,
            pAliqPis: 0.65,
            pAliqCofins: 3,
            vPis: 6.5,
            vCofins: 30,
            tpRetPisCofins: "2",
          },
        },
      },
      log,
    });
    const xml = xmlEnviado();
    const piscofins = xml.slice(xml.indexOf("<piscofins>"), xml.indexOf("</piscofins>"));
    const tags = [...piscofins.matchAll(/<([A-Za-z]+)>/g)].map((m) => m[1]).slice(1);
    // A ordem é a do `xs:sequence` de `TCTribOutrosPisCofins`, não a de digitação.
    expect(tags).toEqual([
      "CST",
      "vBCPisCofins",
      "pAliqPis",
      "pAliqCofins",
      "vPis",
      "vCofins",
      "tpRetPisCofins",
    ]);
    expect(piscofins).toContain("<vBCPisCofins>1000.00</vBCPisCofins>");
    expect(piscofins).toContain("<pAliqPis>0.65</pAliqPis>");
  });

  it("os seis opcionais ausentes NÃO viram 0.00", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    await NfseService.issue({
      data: { ...PAYLOAD_BASE, tribFed: { piscofins: { CST: "07" } } },
      log,
    });
    const xml = xmlEnviado();
    expect(xml).toContain("<CST>07</CST>");
    expect(xml).not.toContain("vBCPisCofins");
    expect(xml).not.toContain("tpRetPisCofins");
  });

  it("⚠⚠ RETENÇÃO DECLARADA RECUSA — nunca some em silêncio (RN E0724 exige vRetCSLL)", async () => {
    // O leiaute NÃO tem campo de base de retenção. O valor retido mora em vPis/vCofins e em
    // `tribFed/vRetCSLL` — que este gerador ainda não monta. Emitir assim declararia ao fisco e
    // ao tomador que NÃO houve retenção.
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({
      data: {
        ...PAYLOAD_BASE,
        tribFed: { piscofins: { CST: "01", vPis: 0.65, vCofins: 3, tpRetPisCofins: "1" } },
      },
      log,
    });
    expect(r.status).toBe("falha_envio");
    expect(r.camada).toBe("NOSSA");
    expect(r.codigo).toBe("NFSE_PIS_COFINS_RETENCAO_NAO_SUPORTADA");
    expect(r.correcao).toMatch(/vRetCSLL/);
    // Nada saiu da máquina e o número não foi queimado.
    expect(postMock).not.toHaveBeenCalled();
  });

  it("tpRetPisCofins aceita 0 a 9, não só 1/2 — '0' e '2' são os que não exigem vRetCSLL", async () => {
    for (const valor of ["0", "2"]) {
      montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
      const r = await NfseService.issue({
        data: { ...PAYLOAD_BASE, tribFed: { piscofins: { CST: "01", tpRetPisCofins: valor } } },
        log,
      });
      expect(r.status).toBe("issued");
      expect(xmlEnviado()).toContain(`<tpRetPisCofins>${valor}</tpRetPisCofins>`);
    }
    // E os que exigem `vRetCSLL` recusam, todos pelo mesmo motivo.
    for (const valor of ["3", "4", "5", "6", "7", "8", "9"]) {
      montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
      const r = await NfseService.issue({
        data: { ...PAYLOAD_BASE, tribFed: { piscofins: { CST: "01", tpRetPisCofins: valor } } },
        log,
      });
      expect(r.codigo).toBe("NFSE_PIS_COFINS_RETENCAO_NAO_SUPORTADA");
    }
  });

  it("valor fora do enum de tpRetPisCofins recusa em vez de virar XML", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, tribFed: { piscofins: { CST: "01", tpRetPisCofins: "12" } } },
      log,
    });
    expect(r.codigo).toBe("NFSE_PIS_COFINS_TP_RET_INVALIDO");
    expect(postMock).not.toHaveBeenCalled();
  });

  it("⚠ os nomes inventados, se enviados, são RECUSADOS NOMEANDO-OS", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, tribFed: { piscofins: { CST: "01", vBcRetPisCofins: 500 } } },
      log,
    });
    expect(r.camada).toBe("NOSSA");
    expect(r.codigo).toBe("NFSE_PIS_COFINS_CAMPO_INEXISTENTE");
    expect(r.message).toContain("vBcRetPisCofins");
    expect(postMock).not.toHaveBeenCalled();
  });

  it("grupo sem CST recusa — CST é o único filho obrigatório, e '01' não se arbitra", async () => {
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({
      data: { ...PAYLOAD_BASE, tribFed: { piscofins: { vBCPisCofins: 1 } } },
      log,
    });
    expect(r.codigo).toBe("NFSE_PIS_COFINS_SEM_CST");
  });

  it("⚠ a base agora segue a RN E0677 (<= valor do serviço), sobre o campo que EXISTE", async () => {
    // RN E0677, conferida NA CÉLULA do Anexo I (aba "RN DPS_NFS-e": CAMPO=`vBCPisCofins`,
    // CÓD. ERRO=`E0677`): "O valor da BC para Pis/Cofins deve ser menor ou igual ao valor do
    // serviço informado na DPS."
    // ⚠ A validação antiga (`INVALID_PIS_COFINS_RET_BASE`) exigia `>0 e <` sobre
    // `vBcRetPisCofins`, inexistente — a faixa era a do vRetCP/vRetIRRF (E0699/E0700), no campo
    // errado — e citava `E0680`, que não existe no Anexo I.
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const r = await NfseService.issue({
      data: {
        ...PAYLOAD_BASE,
        servico: { ...PAYLOAD_BASE.servico, valorServicos: 100 },
        tribFed: { piscofins: { CST: "01", vBCPisCofins: 100.01 } },
      },
      log,
    });
    expect(r.codigo).toBe("INVALID_PIS_COFINS_BC");

    // ⚠ IGUAL ao valor do serviço PASSA — a RN é `<=`, e o `<` estrito de antes recusaria a
    // base cheia, que é o caso normal.
    montarCenario({ empresa: CARGA, cadastroFiscal: PRESUMIDO });
    const ok = await NfseService.issue({
      data: {
        ...PAYLOAD_BASE,
        servico: { ...PAYLOAD_BASE.servico, valorServicos: 100 },
        tribFed: { piscofins: { CST: "01", vBCPisCofins: 100 } },
      },
      log,
    });
    expect(ok.status).toBe("issued");
  });
});

describe('opção de IBS/CBS vem do cadastro no mesmo emissor', () => {
 it.each(['2027-01-01', '2027-01-02', '2027-02-28', '2027-03-01', '2027-03-02'])
 ('guarda de contrato Simples2027 permanece antes dos efeitos em %s', async competencia => {
  montarCenario({ empresa: { regimeHistorico: [{ regime: 'SIMPLES', vigenciaInicio: new Date('2027-01-01'), vigenciaFim: null, apuracaoIbsCbs: 'REGULAR', comprovanteOpcaoIbsCbs: 'teste' }] } });
  const r = await NfseService.issue({ data: { ...PAYLOAD_BASE, competencia }, log });
  expect(r.codigo).toBe('NFSE_CONTRATO_SIMPLES_2027_PENDENTE');
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
  expect(postMock).not.toHaveBeenCalled();
 });
 it.each(['REGULAR', 'NO_DAS'])('mantém bloqueio também em produção sem criar nota: %s', async apuracaoIbsCbs => {
  const config = jest.requireMock('../../../config.js');
  const ambienteAnterior = config.NFSE_ENV;
  const baseAnterior = config.NFSE_BASE_URL;
  config.NFSE_BASE_URL = "https://sefin.nfse.gov.br/SefinNacional";
  config.NFSE_ENV = 'producao';
  try {
    montarCenario({ empresa: { regimeHistorico: [{ regime: 'SIMPLES', vigenciaInicio: new Date('2027-01-01'), vigenciaFim: null, apuracaoIbsCbs, comprovanteOpcaoIbsCbs: 'teste' }] } });
    const r = await NfseService.issue({ data: { ...PAYLOAD_BASE, competencia: '2027-01-01' }, log });
    expect(r.codigo).toBe('NFSE_CONTRATO_SIMPLES_2027_PENDENTE');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  } finally {
    config.NFSE_ENV = ambienteAnterior;
    config.NFSE_BASE_URL = baseAnterior;
  }
 });
 it.each(['REGULAR', 'NO_DAS'])('recusa contrato de 2027 antes da reserva: %s', apuracaoIbsCbs => {
  montarCenario({ empresa: { regimeHistorico: [{ regime: 'SIMPLES', vigenciaInicio: new Date('2027-01-01'), vigenciaFim: null, apuracaoIbsCbs, comprovanteOpcaoIbsCbs: 'teste' }] } });
  return NfseService.issue({ data: { ...PAYLOAD_BASE, competencia: '2027-01-01' }, log }).then(r => {
    expect(r.codigo).toBe('NFSE_CONTRATO_SIMPLES_2027_PENDENTE');
    expect(prisma.$transaction).not.toHaveBeenCalled(); expect(postMock).not.toHaveBeenCalled();
  });
 });
});

 describe('tentativa não reutilizável', () => {
  it.each([
    [JSON.stringify({ erros: [{ Codigo: 'E0014', Descricao: 'A numeração desta DPS já existe' }] }), 'A numeração desta DPS já existe'],
    ['Mensagem comum preservada', 'Mensagem comum preservada'],
    ['{JSON inválido', '{JSON inválido'],
  ])('serializa mensagem legada legível sem modificar o registro: %s', async (falhaMensagem, esperada) => {
    const registro = { id: 'anterior', status: 'rejected', falhaCamada: 'RECEITA', falhaCodigo: 'E0014', falhaMensagem };
    prisma.serviceInvoice.findUnique.mockResolvedValue(registro);
    expect((await NfseRepository.findById('anterior')).falha.mensagem).toBe(esperada);
    expect(registro.falhaMensagem).toBe(falhaMensagem);
  });
  it.each([['rejected', 'E0014', false], ['issued', null, false], ['pending', null, false], ['rejected', 'E0718', true]])('serializa %s/%s com reutilização %s', async (status, falhaCodigo, esperado) => {
    prisma.serviceInvoice.findUnique.mockResolvedValue({ id: 'anterior', status, falhaCamada: 'RECEITA', falhaCodigo });
    expect((await NfseRepository.findById('anterior')).falha.numeroReutilizavel).toBe(esperado);
  });
  it.each([{ status: 'issued' }, { status: 'pending' }, { status: 'cancelled' }, { status: 'rejected', falhaCodigo: 'E0014' }])('bloqueia %j antes de escrita ou HTTP', async anterior => {
    montarCenario();
    prisma.serviceInvoice.findUnique.mockResolvedValue({ id: 'inv-antiga', companyId: 'company-1', falhaCamada: 'RECEITA', ...anterior });
    await expect(NfseService.issue({ data: PAYLOAD_BASE, log, retryInvoiceId: 'inv-antiga' })).rejects.toMatchObject({ code: 'NFSE_RETRY_NAO_PERMITIDO' });
    expect(postMock).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.update).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('conciliação integrada E0014 sem duplicar operação', () => {
  const chave = '4'.repeat(50);
  const semEventos = { status: 200, data: { TipoAmbiente: 2, StatusProcessamento: 'NENHUM_DOCUMENTO_LOCALIZADO', LoteDFe: [], Erros: [] } };
  const erroDuplicada = () => Object.assign(new Error('ocupada'), { response: { status: 400, data: { erros: [{ Codigo: 'E0014', Descricao: 'Numeração ocupada' }] } } });
  function oficial(xml, outra = false) {
    const dps = xml.slice(xml.indexOf('<DPS'));
    const conteudo = outra ? dps.replace(/<vServ>[^<]+<\/vServ>/, '<vServ>999999.99</vServ>') : dps;
    return `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><nNFSe>265</nNFSe><cStat>100</cStat>${conteudo}</infNFSe></NFSe>`;
  }
  function preparar({ outra = false, colisoes = 1, falhaGet = null, timeoutSegundo = false } = {}) {
    montarCenario();
    let numero = 41;
    __tx.$queryRaw.mockImplementation(async () => [{ rpsNumero: String(++numero) }]);
    prisma.serviceInvoice.create.mockImplementation(async ({ data }) => ({ id: `inv-${data.rpsNumero}`, ...data }));
    let enviado;
    let posts = 0;
    postMock.mockImplementation(async (_url, body) => {
      enviado = gunzipSync(Buffer.from(body.dpsXmlGZipB64, 'base64')).toString('utf8');
      posts++;
      if (posts <= colisoes) throw erroDuplicada();
      if (timeoutSegundo) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
      return respostaAutorizada(body, '266', chave);
    });
    const get = jest.fn(async url => {
      if (falhaGet) throw falhaGet;
      if (url.endsWith('/Eventos')) return semEventos;
      if (url.startsWith('/dps/')) return { status: 200, data: { chaveAcesso: chave } };
      return { status: 200, data: { nfseXmlGZipB64: gzipSync(oficial(enviado, outra)).toString('base64') } };
    });
    axios.create.mockReturnValue({ defaults: { baseURL: 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional' }, post: postMock, get });
    return get;
  }
  afterEach(() => {
    __tx.$queryRaw.mockImplementation(async () => [{ rpsNumero: '42' }]);
    prisma.serviceInvoice.create.mockImplementation(async ({ data }) => ({ id: 'inv-1', ...data }));
  });
  it('controle perdido durante E0014 preserva evidência e impede nova reserva/POST', async () => {
    const get = preparar({ outra: true });
    const saved = ['create', 'findUnique', 'updateMany'].map(k => [k, prisma.serviceInvoice[k].getMockImplementation()]);
    const rows = new Map(); let vivo = true;
    prisma.serviceInvoice.create.mockImplementation(async ({ data }) => { const r = { id: `inv-${data.rpsNumero}`, updatedAt: new Date(), ...data }; rows.set(r.id, r); return { ...r }; });
    prisma.serviceInvoice.findUnique.mockImplementation(async ({ where }) => { const r = rows.get(where.id); return r ? { ...r } : null; });
    prisma.serviceInvoice.updateMany.mockImplementation(async ({ where, data }) => {
      const r = rows.get(where.id);
      if (!r || r.status !== where.status || JSON.stringify(r.configuracaoFiscal ?? {}) !== JSON.stringify(where.configuracaoFiscal.equals ?? {})) return { count: 0 };
      Object.assign(r, data); return { count: 1 };
    });
    const consulta = get.getMockImplementation();
    get.mockImplementation(async (...args) => { const r = await consulta(...args); vivo = false; return r; });
    try {
      await comControleEmissao({ acaoId: 'acao', client: { $transaction: async fn => fn({ $queryRaw: async () => { if (!vivo) throw Error('conexão encerrada'); return [{ acquired: true }]; } }) }, executar: async controleExecucao => {
        const r = await NfseService.issue({ data: PAYLOAD_BASE, log, controleExecucao });
        expect(r.status).not.toBe('issued');
      } });
      expect(postMock).toHaveBeenCalledTimes(1); expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(1);
      expect([...rows.values()][0].configuracaoFiscal.historicoDesfechos.at(-1).tardio).toBe(true);
    } finally { for (const [k, fn] of saved) prisma.serviceInvoice[k].mockImplementation(fn); }
  });
  it('MESMA recupera após1POST+3GET e não reserva novamente', async () => {
    const get = preparar();
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r).toMatchObject({ status: 'issued', recuperada: true, nfse: { numeroNfse: '265' } });
    expect(postMock).toHaveBeenCalledTimes(1); expect(get).toHaveBeenCalledTimes(3);
    expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(1);
  });
  it('OUTRA mantém tentativa rejeitada e reserva número diferente antes do segundoPOST', async () => {
    const get = preparar({ outra: true });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.status).toBe('issued'); expect(r.recuperada).toBe(false);
    expect(postMock).toHaveBeenCalledTimes(2); expect(get).toHaveBeenCalledTimes(2);
    expect(prisma.serviceInvoice.create.mock.calls.map(([arg]) => arg.data.rpsNumero)).toEqual(['42', '43']);
    expect(prisma.serviceInvoice.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'inv-42' }, data: expect.objectContaining({ status: 'rejected', falhaCodigo: 'E0014' }) }));
  });
  it('eventos existentes impedem recuperação e segundoPOST mesmo com DPS equivalente', async () => {
    const get = preparar();
    const consultar = get.getMockImplementation();
    get.mockImplementation(async url => url.endsWith('/Eventos')
      ? { status: 200, data: { TipoAmbiente: 2, StatusProcessamento: 'DOCUMENTOS_LOCALIZADOS', LoteDFe: [{ TipoDocumento: 'EVENTO', Evento: 'CANCELAMENTO' }], Erros: [] } }
      : consultar(url));
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r).toMatchObject({ codigo: 'E0014', numeroReutilizavel: false });
    expect(r.recuperada).not.toBe(true);
    expect(get).toHaveBeenCalledTimes(3); expect(postMock).toHaveBeenCalledTimes(1);
    expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(1);
    expect(prisma.serviceInvoice.update.mock.calls.some(([arg]) => arg.data.configuracaoFiscal?.conciliacoes?.some(c => c.estado === 'INCONCLUSIVA'))).toBe(true);
  });
  it.each([Object.assign(new Error('404'), { response: { status: 404 } }), Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })])('consulta inconclusiva impede segundoPOST: %s', async falhaGet => {
    preparar({ falhaGet }); const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r).toMatchObject({ codigo: 'E0014', numeroReutilizavel: false });
    expect(postMock).toHaveBeenCalledTimes(1); expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(1);
  });
  it('três colisões limitamPOST e reserva a três', async () => {
    const get = preparar({ outra: true, colisoes: 3 }); const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r.codigo).toBe('E0014'); expect(postMock).toHaveBeenCalledTimes(3); expect(get).toHaveBeenCalledTimes(6);
    expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(3);
  });
  it('XML oficial não recuperável deixa colisão inconclusiva sem segundoPOST', async () => {
    const get = preparar();
    get.mockImplementation(async url => url.startsWith('/dps/') ? { status: 200, data: { chaveAcesso: chave } } : { status: 200, data: { nfseXmlGZipB64: gzipSync('<NFSe/>').toString('base64') } });
    const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r).toMatchObject({ codigo: 'E0014', numeroReutilizavel: false });
    expect(get).toHaveBeenCalledTimes(2); expect(postMock).toHaveBeenCalledTimes(1);
    expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(1);
  });
  it('timeout do segundoPOST não inicia terceiro', async () => {
    preparar({ outra: true, timeoutSegundo: true }); const r = await NfseService.issue({ data: PAYLOAD_BASE, log });
    expect(r).toMatchObject({ camada: 'TRANSPORTE', numeroReutilizavel: false }); expect(postMock).toHaveBeenCalledTimes(2);
    expect(prisma.serviceInvoice.create).toHaveBeenCalledTimes(2);
  });
  it('2027 continua bloqueado antes de qualquerGET ouPOST', async () => {
    const get = preparar();
    prisma.company.findUnique.mockResolvedValue({ ...EMPRESA_BASE, regimeHistorico: [{ regime: 'SIMPLES', vigenciaInicio: new Date('2027-01-01'), apuracaoIbsCbs: 'REGULAR', comprovanteOpcaoIbsCbs: 'teste' }] });
    const r = await NfseService.issue({ data: { ...PAYLOAD_BASE, competencia: '2027-01-01' }, log });
    expect(r.codigo).toBe('NFSE_CONTRATO_SIMPLES_2027_PENDENTE'); expect(get).not.toHaveBeenCalled(); expect(postMock).not.toHaveBeenCalled();
  });
  async function pendente() {
    montarCenario(); await NfseService.issue({ data: PAYLOAD_BASE, log });
    const xml = xmlEnviado();
    const row = { id: 'pendente', companyId: 'company-1', status: 'rejected', falhaCodigo: 'E0014', falhaCamada: 'RECEITA', idDps: /<infDPS Id="([^"]+)"/.exec(xml)[1], xmlDps: xml, updatedAt: new Date('2026-10-13T10:00:00Z') };
    prisma.serviceInvoice.findUnique.mockResolvedValue(row);
    jest.clearAllMocks();
    const get = jest.fn(async url => url.endsWith('/Eventos') ? semEventos : url.startsWith('/dps/') ? { status: 200, data: { chaveAcesso: chave } } : { status: 200, data: { nfseXmlGZipB64: gzipSync(oficial(xml)).toString('base64') } });
    axios.create.mockReturnValue({ defaults: { baseURL: 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional' }, post: postMock, get });
    return { row, get, xml };
  }
  it.each([false, true])('pending exige capability sem POST: %s', async autorizado => {
    const { row, get } = await pendente(); row.status = 'pending';
    const args = { companyId: row.companyId, invoiceId: row.id };
    if (!autorizado) await expect(NfseService.conciliarTentativa(args)).rejects.toMatchObject({ code: 'NFSE_CONCILIACAO_NAO_PERMITIDA' });
    else await comControleEmissao({ acaoId: 'acao', client: { $transaction: async fn => fn({ $queryRaw: async () => [{ acquired: true }] }) }, executar: async supervisao => {
      Object.assign(supervisao, args);
      expect(await NfseService.conciliarTentativa({ ...args, supervisao })).toMatchObject({ estado: 'MESMA', recuperada: true });
    } });
    expect(get).toHaveBeenCalledTimes(autorizado ? 3 : 0); expect(postMock).not.toHaveBeenCalled();
  });
  it('revogação durante primeiro GET impede consultas seguintes', async () => {
    const { row, get } = await pendente(); row.status = 'pending';
    let permitido = true; const original = get.getMockImplementation();
    get.mockImplementation(async (...args) => { const r = await original(...args); permitido = false; return r; });
    await comControleEmissao({ acaoId: 'acao', client: { $transaction: async fn => fn({ $queryRaw: async () => [{ acquired: true }] }) }, executar: async supervisao => {
      Object.assign(supervisao, { invoiceId: row.id, companyId: row.companyId, conferirEscopo: async () => { if (!permitido) throw Error('revogado'); } });
      await expect(NfseService.conciliarTentativa({ companyId: row.companyId, invoiceId: row.id, supervisao })).rejects.toThrow('revogado');
    } });
    expect(get).toHaveBeenCalledTimes(1); expect(postMock).not.toHaveBeenCalled(); expect(prisma.serviceInvoice.updateMany).not.toHaveBeenCalled();
  });
  it('consulta manual verifica empresa antes da rede', async () => {
    const { get } = await pendente();
    await expect(NfseService.conciliarTentativa({ companyId: 'outra', invoiceId: 'pendente' })).rejects.toMatchObject({ code: 'NFSE_RETRY_INVOICE_NOT_FOUND' });
    expect(get).not.toHaveBeenCalled(); expect(postMock).not.toHaveBeenCalled(); expect(resolverCertificadosDaEmpresa).not.toHaveBeenCalled();
  });
  it('consulta manual MESMA usaCAS e nenhumPOST', async () => {
    const { row, get } = await pendente();
    expect(await NfseService.conciliarTentativa({ companyId: row.companyId, invoiceId: row.id })).toMatchObject({ estado: 'MESMA', recuperada: true });
    expect(get).toHaveBeenCalledTimes(3); expect(postMock).not.toHaveBeenCalled();
    expect(prisma.serviceInvoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: row.id, companyId: row.companyId, status: row.status, updatedAt: row.updatedAt, configuracaoFiscal: expect.anything() }), data: expect.objectContaining({ status: 'issued', numeroNfse: '265' }) }));
  });
  it('consulta manual OUTRA só registra evidência, sem numeração/envio', async () => {
    const { row, get, xml } = await pendente();
    get.mockImplementation(async url => url.startsWith('/dps/') ? { status: 200, data: { chaveAcesso: chave } } : { status: 200, data: { nfseXmlGZipB64: gzipSync(oficial(xml, true)).toString('base64') } });
    expect(await NfseService.conciliarTentativa({ companyId: row.companyId, invoiceId: row.id })).toMatchObject({ estado: 'OUTRA', recuperada: false });
    expect(prisma.serviceInvoice.updateMany.mock.calls[0][0].data).not.toHaveProperty('status');
    expect(postMock).not.toHaveBeenCalled(); expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('CAS perdido não sobrescreve o resultado concorrente', async () => {
    const { row } = await pendente(); prisma.serviceInvoice.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(NfseService.conciliarTentativa({ companyId: row.companyId, invoiceId: row.id })).rejects.toMatchObject({ code: 'NFSE_CONCILIACAO_ESTADO_ALTERADO' });
    expect(prisma.serviceInvoice.update).not.toHaveBeenCalled(); expect(postMock).not.toHaveBeenCalled();
  });
});

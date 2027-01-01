// REJEIÇÃO FISCAL E QUEDA DE REDE NÃO PODEM SER O MESMO REGISTRO.
//
// ⚠ POR QUE ESTE TESTE EXISTE
// Timeout, DNS, 500 do provedor e recusa da Receita viravam TODOS `status:"rejected"`, e
// `ServiceInvoice` não tinha coluna de motivo: a razão só existia no `log.error` de
// `NfseService.js:1148-1165`. Pior, as validações NOSSAS (`MISSING_P_TOT_TRIB_SN`,
// `MISSING_TOMADOR_ADDRESS`) são lançadas de dentro do mesmo `try` — uma nota que nunca saiu da
// nossa máquina ficava gravada como recusada pela Receita.
//
// ⚠ A CAMADA DO MEIO É A RAZÃO DE HAVER TRÊS E NÃO DUAS. `TRANSPORTE` significa desfecho
// DESCONHECIDO. Como **não existe inutilização na NFS-e**, pular o número é buraco permanente e
// reusar às cegas arrisca E0014: as duas saídas são ruins, e a resposta honesta é reter o número.

import {
  classificarFalha,
  extrairCodigoReceita,
  camposDeFalha,
  CAMADA,
  STATUS,
} from "../desfechoEmissao.js";

test.each(['NFSE_IBSCBS_OPCAO_PENDENTE', 'NFSE_CONTRATO_SIMPLES_2027_PENDENTE'])('exige prova local para liberar o número %s', code => {
  const local = { preVooFiscal: true };
  expect(classificarFalha({ code }, local)).toMatchObject({ camada: 'NOSSA', numeroReutilizavel: true });
  expect(classificarFalha({ code })).toMatchObject({ camada: 'TRANSPORTE', numeroReutilizavel: false });
  for (const transporte of [{ request: {} }, { isAxiosError: true }, { response: { status: 500 } }]) {
    expect(classificarFalha({ code, ...transporte }, local)).toMatchObject({ camada: 'TRANSPORTE', numeroReutilizavel: false });
  }
  expect(classificarFalha({ code, response: { status: 400, data: 'E0014' } }, local))
    .toMatchObject({ camada: 'RECEITA', codigo: 'E0014', numeroReutilizavel: false });
});

function erroDoProvedor(status, data) {
  const err = new Error("Request failed");
  err.response = { status, data };
  return err;
}

function erroNosso(code, message = "falha local") {
  const err = new Error(message);
  err.code = code;
  return err;
}

describe("camada NOSSA — nada saiu da máquina", () => {
  it.each([
    "MISSING_P_TOT_TRIB_SN",
    "MISSING_TOMADOR_ADDRESS",
    "NFSE_MUNICIPIO_NAO_CONFIGURADO",
    "NFSE_REGIME_INDEFINIDO",
    "NO_COMPANY_CERT",
    "CERT_STORAGE_UNAVAILABLE",
    "CERT_PASSWORD_DECRYPT_FAILED",
    "SERIE_FORA_DA_FAIXA",
  ])("%s é NOSSA, vira falha_envio e LIBERA o número", (code) => {
    const d = classificarFalha(erroNosso(code));
    expect(d.camada).toBe(CAMADA.NOSSA);
    expect(d.status).toBe(STATUS.FALHA_ENVIO);
    // ⚠ Não é `rejected`: a Receita não recusou nada — ela nem viu o documento.
    expect(d.status).not.toBe(STATUS.REJECTED);
    expect(d.numeroReutilizavel).toBe(true);
    expect(d.codigo).toBe(code);
    expect(d.providerData).toBeNull();
  });

  it("carrega a `correcao` que o erro trouxe (é o que separa 'deu erro' de 'faça isto')", () => {
    const err = erroNosso("NFSE_MUNICIPIO_NAO_CONFIGURADO");
    err.correcao = "Cadastre o código IBGE de 7 dígitos.";
    expect(classificarFalha(err).correcao).toMatch(/IBGE/);
  });
});

describe("camada RECEITA — o sistema nacional analisou e recusou", () => {
  it.each([false, true])('E0014 prevalece após erro corrigível, inclusive JSON serializado (%s)', serializado => {
    const resposta = { erros: [
      { Codigo: 'E0718', Descricao: 'Rejeição corrigível' },
      { Codigo: 'E0014', Descricao: 'Numeração já ocupada' },
    ] };
    const dados = serializado ? JSON.stringify(resposta) : resposta;
    expect(extrairCodigoReceita(dados)).toBe('E0014');
    expect(classificarFalha(erroDoProvedor(400, dados))).toMatchObject({
      codigo: 'E0014', numeroReutilizavel: false,
      correcao: expect.stringContaining('não confirma a emissão solicitada'),
    });
    expect(extrairCodigoReceita({ erros: [{ Codigo: 'E0718' }, { Codigo: 'E0010' }] })).toBe('E0718');
  });
  it('lê Codigo/Descricao do retorno nacional sem apresentar JSON na mensagem', () => {
    const Descricao = 'Conjunto de Série, Número, Código do Município Emissor e CNPJ/CPF informado nesta DPS já existe';
    const d = classificarFalha(erroDoProvedor(400, { erros: [{ Codigo: 'E0014', Descricao }] }));
    expect(d).toMatchObject({ codigo: 'E0014', mensagem: Descricao, numeroReutilizavel: false });
    expect(classificarFalha(erroDoProvedor(400, { Codigo: 'E0014', Descricao })).mensagem).toBe(Descricao);
  });
  it("E0014 mantém recusa fiscal, mas exige conciliação e NÃO libera número", () => {
    const d = classificarFalha(
      erroDoProvedor(400, {
        message:
          "Conjunto de Série, Número, Código do Município Emissor e CNPJ/CPF informado nesta DPS já existe",
        codigo: "E0014",
      })
    );
    expect(d.camada).toBe(CAMADA.RECEITA);
    expect(d.status).toBe(STATUS.REJECTED);
    expect(d.codigo).toBe("E0014");
    expect(d.numeroReutilizavel).toBe(false);
    expect(d.correcao).toMatch(/Consulte a DPS/);
    expect(d.correcao).toMatch(/outra operação/);
    expect(d.correcao).toMatch(/não confirma a emissão solicitada/);
  });

  it("acha o E#### em qualquer canto do payload, sem supor a forma da resposta", () => {
    // ⚠ A forma da resposta de erro do sistema nacional NÃO está documentada neste projeto —
    // nenhuma emissão jamais saiu. O que se sabe é o FORMATO do código.
    expect(extrairCodigoReceita({ erros: [{ codigo: "E0718", mensagem: "assinatura" }] })).toBe("E0718");
    expect(extrairCodigoReceita("Erro E1260: versão expirada")).toBe("E1260");
    expect(extrairCodigoReceita({ a: { b: { c: "E0010" } } })).toBe("E0010");
  });

  it("⚠ não achando o código, devolve null — NUNCA um código fabricado", () => {
    expect(extrairCodigoReceita({ message: "erro genérico" })).toBeNull();
    expect(extrairCodigoReceita(null)).toBeNull();
    expect(extrairCodigoReceita("E012")).toBeNull(); // 3 dígitos não é o formato
    const d = classificarFalha(erroDoProvedor(422, { message: "documento inválido" }));
    expect(d.camada).toBe(CAMADA.RECEITA);
    expect(d.codigo).toBeNull();
  });
});

describe("camada TRANSPORTE — desfecho DESCONHECIDO", () => {
  it.each(["ETIMEDOUT", "ECONNRESET", "ENOTFOUND", "ECONNABORTED"])(
    "%s NÃO libera o número",
    (code) => {
      const d = classificarFalha(erroNosso(code, "socket hang up"));
      expect(d.camada).toBe(CAMADA.TRANSPORTE);
      expect(d.status).toBe(STATUS.FALHA_ENVIO);
      // ⚠ A única das três em que o número fica retido.
      expect(d.numeroReutilizavel).toBe(false);
      expect(d.correcao).toMatch(/inutiliza|consulte/i);
    }
  );

  it("⚠ 5xx é TRANSPORTE, não recusa fiscal", () => {
    // Erro de servidor não é análise do documento: pode ocorrer DEPOIS de a DPS ter sido aceita e
    // antes de a resposta voltar. Tratá-lo como recusa liberaria o número de uma nota que talvez
    // exista — e, se ela existir, a reemissão bate em E0014.
    const d = classificarFalha(erroDoProvedor(502, "<html>Bad Gateway</html>"));
    expect(d.camada).toBe(CAMADA.TRANSPORTE);
    expect(d.status).not.toBe(STATUS.REJECTED);
    expect(d.numeroReutilizavel).toBe(false);
    expect(d.codigo).toBe("HTTP_502");
  });

  it("erro sem código nem resposta cai em TRANSPORTE (o balde conservador)", () => {
    // Na dúvida, RETER o número. O erro caro é liberar um número cuja nota talvez exista.
    const d = classificarFalha(new Error("algo inesperado"));
    expect(d.camada).toBe(CAMADA.TRANSPORTE);
    expect(d.numeroReutilizavel).toBe(false);
  });
});

describe("as três camadas produzem registros distinguíveis", () => {
  it("cada uma grava camada, código, mensagem, correção e data", () => {
    const campos = camposDeFalha(classificarFalha(erroDoProvedor(400, { codigo: "E0014" })));
    expect(campos).toMatchObject({ status: STATUS.REJECTED, falhaCamada: "RECEITA", falhaCodigo: "E0014" });
    expect(campos.falhaEm).toBeInstanceOf(Date);
  });

  it("⚠ o mesmo sintoma na tela deixa de ser o mesmo dado no banco", () => {
    const nosso = classificarFalha(erroNosso("MISSING_P_TOT_TRIB_SN"));
    const rede = classificarFalha(erroNosso("ETIMEDOUT"));
    const receita = classificarFalha(erroDoProvedor(400, { codigo: "E0718" }));

    const camadas = [nosso.camada, rede.camada, receita.camada];
    expect(new Set(camadas).size).toBe(3);
    // E o que se pode FAZER com o número difere entre elas — que é o ponto prático da separação.
    expect([nosso.numeroReutilizavel, rede.numeroReutilizavel, receita.numeroReutilizavel]).toEqual([
      true,
      false,
      true,
    ]);
  });
});

import { interpretarPagamentoParcela } from "../parcelaPagamento.js";
const dados = { numeroParcelamento: 123, paDasGerado: 202609, numeroParcela: 3, numeroDas: "123456",
  dataPagamento: 20260920, valorPagoArrecadacao: 100,
  pagamentoDebitos: [{ discriminacoesDebito: [{ tributo: "IRPJ", principal: 100, multa: 0, juros: 0, total: 100 }] }] };
const esperado = { numeroParcelamento: "123", anoMesParcela: "202609", numeroParcela: 3, numeroDocumento: "123456", valorMinimo: 100 };
const parse = extra => interpretarPagamentoParcela({ status: 200, dados: JSON.stringify({ ...dados, ...extra }) }, esperado);
test("pagamento pontual preserva principal sem juros e data real", () => {
  expect(parse({})).toMatchObject({ status: "CONFIRMADO", valorPago: 100, pagoEm: new Date("2026-09-20Z"), comprovante: { principal: 100, juros: 0 } });
});
test.each([{ numeroParcelamento: 222 }, { paDasGerado: 202608 }, { numeroParcela: 2 }, { numeroDas: "999" }])("identidade divergente nunca quita: %j", extra => {
  expect(parse(extra).status).toBe("DIVERGENTE");
});
test.each([{ dataPagamento: 20260230 }, { valorPagoArrecadacao: 90 }, { pagamentoDebitos: [] }, { pagamentoParcial: true }, { saldoDevedor: 1 }])("pagamento parcial/inconsistente não quita: %j", extra => {
  expect(parse(extra).status).toBe("DIVERGENTE");
});
test("ausência correlacionada é diferente de erro e pagamento", () => {
  expect(parse({ dataPagamento: null, valorPagoArrecadacao: null })).toMatchObject({ status: "NAO_LOCALIZADO" });
  expect(() => interpretarPagamentoParcela({ status: 500, dados: {} }, esperado)).toThrow();
  expect(() => interpretarPagamentoParcela({ status: 200, dados: "erro" }, esperado)).toThrow();
});
test("documento recalculado não impõe total maior ao comprovante original", () => {
  expect(interpretarPagamentoParcela({ status: 200, dados }, { ...esperado, valorMinimo: 100 }).status).toBe("CONFIRMADO");
});

test("juros pagos não completam principal parcialmente pago quando o principal documental é conhecido", () => {
  expect(interpretarPagamentoParcela({ status: 200, dados: { ...dados,
    pagamentoDebitos: [{ discriminacoesDebito: [{ tributo: "IRPJ", principal: 90, juros: 10, multa: 0, total: 100 }] }] } },
  { ...esperado, principalEsperado: 100 })).toMatchObject({ status: "DIVERGENTE", motivo: "PRINCIPAL_DIVERGENTE" });
});

const linha = { tributo: "IRPJ", principal: 100, multa: 0, juros: 0, total: 100 };
const bloco = (...linhas) => ({ discriminacoesDebito: linhas });
test.each([
  { dataPagamento: 20991231 }, { dataPagamento: "x20260920" }, { numeroDas: undefined }, { numeroDoc: "999" },
  { numeroParcela: undefined }, { numeroParcela: [3] }, { numeroParcelamento: "abc123" },
  { anoMesParcela: 202608 }, { competencia: "2026-08" }, { cnpj: "99999999000199" },
  { saldoDevedor: "0", saldoRemanescente: 20 }, { pagamentoParcial: "true" },
  { pagamentoDebitos: [bloco(linha), {}] }, { pagamentoDebitos: [bloco({ ...linha, juros: false })] },
  { pagamentoDebitos: [bloco({ ...linha, principal: [100] })] },
  { pagamentoDebitos: [bloco({ ...linha, total: 99.99 })] },
  { pagamentoDebitos: [bloco(linha, linha)], valorPagoArrecadacao: 200 },
  { pagamentoDebitos: [bloco({ ...linha, principal: 200, total: 200 })], valorPagoArrecadacao: 200 },
  { dataPagamento: null, valorPagoArrecadacao: null, saldoRemanescente: 20 },
  { dataPagamento: null, valorPagoArrecadacao: null, pagamentoParcial: true },
  { dataPagamento: null, valorPagoArrecadacao: null, numeroDas: undefined },
])("recusa retorno sem prova inequivoca %j", extra => {
  const resposta = { status: 200, dados: JSON.parse(JSON.stringify({ ...dados, ...extra })) };
  expect(interpretarPagamentoParcela(resposta, { ...esperado, cnpj: "22222222000191", principalEsperado: 100 }).status).toBe("DIVERGENTE");
});

test.each([
  { tributo: "IRPJ", codigoTributo: "1002" }, { tributo: "IRPJ", nomeTributo: "CSLL" },
  { tributo: "OUTRO" }, { tributo: null }, { tributo: "IRPJ", valorPrincipal: 99 },
])("recusa discriminacao ambigua %j", extra => {
  expect(parse({ pagamentoDebitos: [bloco({ ...linha, ...extra })] }).status).toBe("DIVERGENTE");
});
test("aceita prestacao com zero inicial e encargos pagos distintos do principal", () => {
  expect(parse({ numeroParcela: "03", valorPagoArrecadacao: 102.1,
    pagamentoDebitos: [bloco({ ...linha, codigoTributo: "1001", multa: 2, juros: 0.1, total: 102.1 })] }))
    .toMatchObject({ status: "CONFIRMADO", comprovante: { principal: 100, multa: 2, juros: 0.1, total: 102.1 } });
});
test("chave repetida no JSON nao pode apagar o saldo", () => {
  const texto = JSON.stringify(dados).replace("{", '{"saldoDevedor":1,"saldoDevedor":0,');
  expect(() => interpretarPagamentoParcela({ status: 200, dados: texto }, esperado)).toThrow();
});
test("parcial exige indicio expresso coerente com a composicao", () => {
  const base = { valorPagoArrecadacao: 30, pagamentoDebitos: [bloco({ ...linha, principal: 30, total: 30 })] };
  expect(parse(base)).not.toHaveProperty("parcialComprovado");
  expect(parse({ ...base, pagamentoParcial: true, saldoDevedor: 71 })).not.toHaveProperty("parcialComprovado");
  expect(parse({ ...base, pagamentoParcial: true, saldoDevedor: 70 })).toMatchObject({
    status: "DIVERGENTE", motivo: "PAGAMENTO_PARCIAL", valorPago: 30, parcialComprovado: true,
  });
});
test.each([{ contribuinte: { numero: "99999999000199" } }, { pedidoDados: { idSistema: "PARCMEI" } }])(
  "confere identidade do envelope inclusive na negativa %j", extra => {
    expect(interpretarPagamentoParcela({ status: 200, ...extra, dados: { ...dados, valorPagoArrecadacao: null, dataPagamento: null } },
      { ...esperado, tipo: "PARCSN", cnpj: "22222222000191" }).status).toBe("DIVERGENTE");
  });

test.each([{erro:true},{Dados:{}},{mensagens:[],Mensagens:[{texto:"Erro"}]}])("envelope conflitante %j",extra=>{
  expect(()=>interpretarPagamentoParcela({status:200,dados,...extra},esperado)).toThrow();
});
test.each([{saldoRemanescente:1},{pago:false},{valorPago:99}])("total externo divergente %j",extra=>{
  expect(interpretarPagamentoParcela({status:200,dados,...extra},esperado).status).toBe("DIVERGENTE");
});
test("PA equivalente não duplica principal",()=>{
  expect(parse({pagamentoDebitos:[202609,"2026-09"].map(paDebito=>({paDebito,...bloco({...linha,principal:50,total:50})}))}).status).toBe("DIVERGENTE");
});

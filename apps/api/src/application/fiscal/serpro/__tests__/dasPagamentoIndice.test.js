import { parseDasIndexResponse } from "../SerproPgdasDeclaracaoService.js";
test.each([[true, true], [false, false], ["true", true], ["false", false], [null, null], [undefined, null], ["indisponível", null]])("índice DAS mantém ausência distinta de falso: %s", (raw, expected) => {
  expect(parseDasIndexResponse({ dados: JSON.stringify({ indiceDas: { numeroDas: "123", dasPago: raw } }) }).dasPago).toBe(expected);
});

const alvo = { numeroDeclaracao: "B", cnpj: "22222222000191", competencia: "2026-06" };
const indiceDas = { numeroDas: "123", dasPago: true };
test.each([
  [{}, { dasPago: [true] }], [{}, { dasPago: ["false"] }],
  [{}, { numeroDocumento: "456" }], [{}, { numeroDas: ["123"] }],
  [{ numeroDeclaracao: "A" }, { numeroDeclaracao: "B" }],
  [{ cnpj: "11111111000191" }, { cnpj: alvo.cnpj }],
  [{ periodoApuracao: "202605" }, { periodoApuracao: "202606" }],
  [{ competencia: "2026-05" }, {}], [{ contribuinte: { numero: "11111111000191" } }, {}],
  [{ cnpj: "x22222222000191" }, {}], [{ numeroDeclaracao: ["B"] }, {}],
])("índice ambíguo não qualifica o pagamento %j %j", (pai, filho) => {
  const dados = { numeroDeclaracao: "B", ...pai, indiceDas: { ...indiceDas, ...filho } };
  expect(parseDasIndexResponse({ dados: JSON.stringify(dados) }, alvo)).toBeNull();
});
test("índice coerente com aliases equivalentes e declaração distinta continua válido", () => {
  const dados = [{ numeroDeclaracao: "A", indiceDas }, { ...alvo,
    indiceDas: { ...indiceDas, numeroDocumento: "123", periodoApuracao: 202606 } }];
  expect(parseDasIndexResponse({ dados: JSON.stringify(dados) }, alvo)).toMatchObject({
    numeroDocumento: "123", numeroDeclaracao: "B", dasPago: true,
  });
});

test.each([
  { status: 202 }, { mensagens: [{ codigo: "Erro-PGDASD" }] },
  { dados: '{"numeroDeclaracao":"B","indiceDas":{"numeroDas":"123","dasPago":false,"dasPago":true}}' },
  { idDeclaracao: "C" }, { dasPago: false }, { dataPagamento: "2099-09-01" },
  { dataPagamento: "2026-07-12", dataArrecadacao: "2026-07-13" },
])("índice não prevalece sobre contradição %j", patch => {
  expect(parseDasIndexResponse({ dados: JSON.stringify({ ...alvo, indiceDas }), ...patch }, alvo)).toBeNull();
});

test.each([{numeroDocumentoArrecadacao:"456"},{numeroCnpj:"11111111000191"},{pagamentoParcial:true},{saldoRemanescente:1},{mensagens:[{texto:"Erro"}]},{pago:false}])("sinal incompatível no índice %j",extra=>{
  expect(parseDasIndexResponse({dados:{numeroDeclaracao:"B",indiceDas:{...indiceDas,...extra}}},alvo)).toBeNull();
});

test.each([{contribuinte:{numero:alvo.cnpj,cnpj:"11111111000191"}},{valorPago:0},{valorPago:99},{dasPago:false,valorPago:100},
  {principal:99,multa:0,juros:0,total:100},{valorPago:100,valorPagoArrecadacao:90},{valorPrincipal:100},
  {principal:100,multa:0,juros:0,total:100,valorJuros:1}])("índice contraditório ou incompleto %j", extra=>{
  expect(parseDasIndexResponse({dados:{...alvo,indiceDas:{...indiceDas,...extra}}},{...alvo,valorGuia:100})).toBeNull();
});
test("índice com encargos coerentes confirma guia correspondente",()=>{
  expect(parseDasIndexResponse({dados:{...alvo,indiceDas:{...indiceDas,principal:95,multa:2,juros:3,total:100,valorPago:100}}},{...alvo,valorGuia:100})).toMatchObject({dasPago:true});
});

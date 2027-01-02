jest.mock("../../../../config.js", () => ({ INTEGRACAO_SERPRO_PARCELAMENTO: true }));
jest.mock("../SerproHttpClient.js", () => ({ SerproHttpClient: jest.fn() }));
jest.mock("../SerproRuntimeSettings.js", () => ({
  getResolvedSerproCredentials: async () => ({ certificate: { document: "11111111000191" } }),
}));
jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {
  parcela: { findFirst: jest.fn(), updateMany: jest.fn() },
  guide: { findUnique: jest.fn(), updateMany: jest.fn() },
  portalClient: { findUnique: jest.fn() }, $transaction: jest.fn(), $queryRaw: jest.fn(),
} }));
jest.mock("../../../guides/AvisoPagamentoService.js", () => ({}));

import { prisma } from "../../../../infrastructure/db/prisma.js";
import { SerproHttpClient } from "../SerproHttpClient.js";
import { confirmarPagamentoParcela } from "../SerproParcelaPagamentoService.js";

const cnpj = "22222222000191";
const updatedAt = new Date("2026-09-20T12:00:00Z");
const guia = { id: "g", tipo: "SIMPLES", status: "PROCESSED", competencia: "2026-09",
  numeroParcela: 3, portalClientId: "empresa", parcelamentoId: "contrato", cnpj, updatedAt,
  extracted: { numeroDas: "123456" } };
const parcela = { id: "p", guiaId: guia.id, guia, competencia: guia.competencia, numeroParcela: 3,
  portalClientId: "empresa", parcelamentoId: "contrato", anoMesParcela: "202609", valorPrevisto: 100, updatedAt,
  parcelamento: { id: "contrato", portalClientId: "empresa", updatedAt, tipo: "PARCSN", numeroParcelamento: "123" } };
beforeEach(() => {
  jest.clearAllMocks();
  prisma.parcela.findFirst.mockResolvedValue(parcela);
  prisma.guide.findUnique.mockResolvedValue(guia);
  prisma.parcela.updateMany.mockResolvedValue({ count: 1 });
  prisma.guide.updateMany.mockResolvedValue({ count: 1 });
  prisma.portalClient.findUnique.mockResolvedValue({ cnpj });
  prisma.$transaction.mockImplementation(fn => fn(prisma));
  prisma.$queryRaw.mockResolvedValue([{ id: "contrato", cnpj }]);
});

test.each([
  [true, { numeroParcelamento: 456 }, "DIVERGENTE"],
  [false, { anoMesParcela: 202608 }, "DIVERGENTE"],
  [true, {}, "CONFIRMADO"],
  [false, {}, "NAO_LOCALIZADO"],
])("da consulta à gravação, pago=%s, eco=%j, resultado=%s", async (pago, campos, status) => {
  const post = jest.fn(async (_, enviado) => {
    const pedido = JSON.parse(enviado.pedidoDados.dados);
    const dados = { numeroParcelamento: 123, paDasGerado: 202609, numeroParcela: 3, numeroDas: "123456",
      dataPagamento: pago ? 20260920 : null, valorPagoArrecadacao: pago ? 100 : null,
      pagamentoDebitos: [{ discriminacoesDebito: [{ tributo: "IRPJ", principal: 100, multa: 0, juros: 0, total: 100 }] }] };
    return { status: 200, data: { ...enviado, status: 200, dados: JSON.stringify(dados),
      pedidoDados: { ...enviado.pedidoDados, dados: JSON.stringify({ ...pedido, ...campos }) } } };
  });
  SerproHttpClient.mockImplementation(() => ({ post }));
  const retorno = await confirmarPagamentoParcela({ portalClientId: "empresa", parcelaId: "p" });
  expect(post).toHaveBeenCalledTimes(1);
  expect(retorno).toMatchObject({ status, pago: status === "CONFIRMADO" });
  const gravacoes = prisma.parcela.updateMany.mock.calls.map(([{ data }]) => data);
  expect(gravacoes[0].pagamentoConsultadoEm).toBeInstanceOf(Date);
  if (status === "DIVERGENTE") {
    expect(gravacoes.every(data => !("pagamentoStatus" in data || "valorPago" in data))).toBe(true);
  } else {
    expect(gravacoes.at(-1)).toMatchObject({ pagamentoStatus: status });
  }
  if (status === "CONFIRMADO") {
    expect(prisma.guide.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ paymentStatus: "PAID", paymentStatusSource: "SERPRO" }),
    }));
  } else expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

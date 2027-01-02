jest.mock("../../../../infrastructure/db/prisma.js", () => ({ prisma: {
  parcela: { findMany: jest.fn(), count: jest.fn() }, guide: { update: jest.fn() }, $transaction: jest.fn(),
} }));
import { prisma } from "../../../../infrastructure/db/prisma.js";
import { recalcularEstadosParcelasEmAberto } from "../ParcelamentoV2Service.js";

const escopo = { portalClientId: "empresa", competencia: "2026-09", agora: new Date("2026-10-01T12:00:00Z") };
const guia = { id: "g", portalClientId: "empresa", competencia: "2026-09", anoMesParcela: "202609",
  numeroParcela: 1, parcelamentoId: "c", parcelaEstado: "PREVISTA", baixada: false, status: "PROCESSED",
  paymentStatus: "OPEN", updatedAt: new Date("2026-09-15T12:00:00Z"), vencimento: new Date("2026-09-20T12:00:00Z") };
const parcela = { id: "p", guiaId: "g", guia, portalClientId: "empresa", competencia: "2026-09",
  anoMesParcela: "202609", numeroParcela: 1, parcelamentoId: "c", updatedAt: guia.updatedAt };
const tx = { $queryRaw: jest.fn(), guide: { updateMany: jest.fn() } };
beforeEach(() => {
  jest.clearAllMocks();
  prisma.parcela.findMany.mockResolvedValue([parcela]);
  prisma.parcela.count.mockResolvedValue(0);
  prisma.$transaction.mockImplementation(fn => fn(tx));
  tx.$queryRaw.mockResolvedValue([{ id: "p" }]);
  tx.guide.updateMany.mockResolvedValue({count: 1});
});

test("limita calendário ao mês e condiciona a atualização à autorização e ao estado original", async () => {
  const assertActive = jest.fn();
  const resultado = await recalcularEstadosParcelasEmAberto({ ...escopo, assertActive });
  expect(prisma.parcela.findMany.mock.calls[0][0].where).toMatchObject({ competencia: "2026-09", anoMesParcela: "202609" });
  expect(prisma.parcela.count.mock.calls[0][0].where).toMatchObject({ competencia: "2026-09", anoMesParcela: "202609" });
  expect(assertActive).toHaveBeenCalledWith(tx);
  expect(tx.guide.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: "g", portalClientId: "empresa",
    updatedAt: guia.updatedAt, parcelaEstado: "PREVISTA", baixada: false }, data: { parcelaEstado: "EM_ATRASO" } });
  expect(resultado.atualizadas).toBe(1);
});

test.each([{ valorPago: 1 }, { pagamentoStatus: "CONFIRMADO" }, { pagamentoErro: "PAGAMENTO_PARCIAL" },
  { guia: { ...guia, clienteConfirmouEm: guia.updatedAt } }, { guia: { ...guia, paymentConfirmedAt: guia.updatedAt } }])
("preserva indicação ou pagamento %j", async extra => {
  prisma.parcela.findMany.mockResolvedValue([{ ...parcela, ...extra }]);
  expect((await recalcularEstadosParcelasEmAberto(escopo)).atualizadas).toBe(0);
  expect(tx.guide.updateMany).not.toHaveBeenCalled();
});

test("versão substituída durante o recálculo não entra na contagem", async () => {
  tx.guide.updateMany.mockResolvedValueOnce({ count: 0 });
  expect((await recalcularEstadosParcelasEmAberto(escopo)).atualizadas).toBe(0);
});

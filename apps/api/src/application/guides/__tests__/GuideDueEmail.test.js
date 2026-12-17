import {createHash} from 'node:crypto';
import {revisaoConferenciaDas} from '../../../modules/fiscal/publicPgdas.js';
jest.mock("../../../infrastructure/db/prisma.js", () => ({ prisma: { companyMonthlyCircular:{findUnique:jest.fn(async()=>null)},apuracaoSnapshot:{findUnique:jest.fn(async()=>null)},appSetting:{findMany:jest.fn(async()=>[])},
  portalClient: { findUnique: jest.fn() }, guide: { findMany: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn() }, envioGuia: { findFirst: jest.fn() }, $transaction: jest.fn(),
} }));
jest.mock("../../../infrastructure/mail/EmailService.js", () => ({ EmailService: jest.fn() }));
jest.mock("../GuideService.js", () => ({ getGuidePdfBuffer: jest.fn(async () => Buffer.from("test-pdf")) }));
jest.mock("../GuideScheduledEmailService.js", () => ({ SEM_DESTINATARIO_DE_GUIA: { motivo: "Sem destinatário" },
  resolveCompanyNotificationEmails: jest.fn(async () => ["teste@example.com"]), validarDestinatariosAtuais: jest.fn() }));
jest.mock("../EnvioGuiaService.js", () => ({ enviosPorGuia: jest.fn(async () => new Map()), foiEnviadaComLegado: jest.fn(() => false) }));
import { prisma } from "../../../infrastructure/db/prisma.js";
import { EmailService } from "../../../infrastructure/mail/EmailService.js";
import { sendCompanyGuidesEmail, sendLatestGuidesEmailByCompany } from "../GuideCompanyEmailService.js";
import { assinaturaGuias } from "../loteVencimento.js";
const guides = ["das", "parcela"].map((id, i) => ({ id, portalClientId: "c", source: "LOCAL", tipo: "SIMPLES", competencia: i ? "2026-09" : "2026-08",
  vencimento: new Date("2026-09-20Z"), valor: 100, hash: id, paymentStatus: "OPEN", status: "PROCESSED", emailStatus: "PENDING", updatedAt: new Date("2026-09-01Z") }));
for(const guide of guides){guide.pdfBytes=Buffer.from('test-pdf');guide.hash=createHash('sha256').update(guide.pdfBytes).digest('hex');guide.extracted={conferenciaManualDas:{autorId:'contador-sintetico',conferidaEm:'2026-09-01T00:00:00Z',numeroDeclaracao:'',revisao:revisaoConferenciaDas(guide)}};}
const input = { portalClientId: "c", mesVencimento: "2026-09", selectedGuideIds: ["das", "parcela"], assinatura: assinaturaGuias(guides) };
const send = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  prisma.guide.findUnique.mockImplementation(async ({ where }) => guides.find(g => g.id === where.id));
  prisma.envioGuia.findFirst.mockResolvedValue(null);
  prisma.portalClient.findUnique.mockResolvedValue({ id: "c", razao: "Cliente" });
  let reservaEm;
  prisma.guide.findMany.mockImplementation(async (query) => query.select?.updatedAt && !query.select?.portalClientId
    ? guides.map((g) => ({ ...g, updatedAt: reservaEm })) : guides);
  prisma.guide.updateMany.mockImplementation(async (query) => {
    if (query.data.emailStatus === "SENDING") reservaEm = query.data.updatedAt;
    const ids = typeof query.where.id === "string" ? [query.where.id] : query.where.id?.in || [];
    return { count: guides.filter(g => ids.includes(g.id)).length };
  });
  prisma.$queryRaw = jest.fn(async (sql, key) => {
    if (!sql.join('').includes('INSERT INTO "AppSetting"') || !key?.startsWith('fs12_coord_v1:')) throw new Error('SQL nao suportado pela fixture');
    return [{ value: { v: 1, revision: 1 } }];
  });
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
  send.mockImplementation(async ({ beforeDispatch }) => { await beforeDispatch(); return { id: 'synthetic-accepted' }; });
  EmailService.mockImplementation(() => ({ send }));
});
test("anexa os dois PDFs em um e-mail por vencimento, preserva referência em cada nome", async () => {
  await expect(sendCompanyGuidesEmail(input)).resolves.toMatchObject({ sentNow: 2 });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ to: "teste@example.com", subject: "Guias com vencimento em 2026-09",
    attachments: [{ filename: expect.stringContaining("2026-08") }, { filename: expect.stringContaining("2026-09") }] });
  expect(send.mock.calls[0][0].html).toContain("competência/referência 2026-08");
});
test("conferência alterada impede reserva e envio", async () => {
  await expect(sendCompanyGuidesEmail({ ...input, assinatura: "antiga" })).rejects.toMatchObject({ code: "CONFERENCIA_DIVERGENTE" });
  expect(send).not.toHaveBeenCalled();
  expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});
test("reserva concorrente incompleta interrompe o envio", async () => {
  prisma.guide.updateMany.mockImplementation(async query => ({ count: query.data.emailStatus === 'SENDING' ? 1 : 2 }));
  await expect(sendCompanyGuidesEmail(input)).rejects.toMatchObject({ code: "CONFERENCIA_DIVERGENTE" });
  expect(send).not.toHaveBeenCalled();
});
test("pagamento confirmado enquanto monta os anexos impede o disparo", async () => {
  prisma.guide.findMany.mockResolvedValueOnce(guides).mockResolvedValueOnce(guides).mockResolvedValueOnce(guides.map((g) => ({ ...g, paymentStatus: "PAID" })));
  await expect(sendCompanyGuidesEmail(input)).rejects.toMatchObject({ code: "CONFERENCIA_DIVERGENTE" });
  expect(send).not.toHaveBeenCalled();
});

test("envio automático não inclui PDF não conferido e não esconde motivo", async () => {
 const bloqueada = { ...guides[0], id: "bloqueada", parcelamentoId: "p", extracted: { conferenciaDocumentoPendente: true } };
 prisma.guide.findMany.mockResolvedValue([bloqueada, guides[1]]);
 await expect(sendLatestGuidesEmailByCompany({ portalClientId: "c", to: "teste@example.com" })).resolves.toMatchObject({ sentNow: 1, bloqueadas: [{ code: "PARCELA_DOCUMENTO_PENDENTE" }] });
 expect(send).toHaveBeenCalledTimes(1);
 expect(send.mock.calls[0][0].attachments).toHaveLength(1);
 const reserva = prisma.guide.updateMany.mock.calls.find(([query]) => query.data.emailStatus === "SENDING")[0];
 expect(reserva.where.id.in).toEqual([guides[1].id]);
 expect(prisma.guide.updateMany.mock.calls.some(([query]) => query.where.id === bloqueada.id || query.where.id?.in?.includes(bloqueada.id))).toBe(false);
});
test("envio automático apenas com débito automático recusa sem reservar ou enviar", async () => {
 prisma.guide.findMany.mockResolvedValue([{ ...guides[0], parcelamentoId: "p", parcelamento: { formaPagamento: "DEBITO_AUTOMATICO" } }]);
 await expect(sendLatestGuidesEmailByCompany({ portalClientId: "c", to: "teste@example.com" })).rejects.toMatchObject({ code: "PARCELA_DEBITO_AUTOMATICO" });
 expect(send).not.toHaveBeenCalled(); expect(prisma.guide.updateMany).not.toHaveBeenCalled();
});

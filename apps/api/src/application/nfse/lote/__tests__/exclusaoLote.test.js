import { EventEmitter } from "node:events";
import pg from "pg";
import { adquirirExclusao, loteAtivo } from "../emissaoLote.js";

jest.mock("pg", () => ({ Client: jest.fn() }));

const anterior = process.env.DIRECT_URL;
beforeEach(() => { process.env.DIRECT_URL = "postgres://isolado.invalid/teste"; });
afterEach(() => {
  if (anterior === undefined) delete process.env.DIRECT_URL;
  else process.env.DIRECT_URL = anterior;
});

function sessao(ok) {
  const client = Object.assign(new EventEmitter(), {
    connect: jest.fn(), end: jest.fn(),
    query: jest.fn().mockResolvedValueOnce({ rows: [{ ok }] }).mockResolvedValue({ rowCount: 1 }),
  });
  pg.Client.mockImplementationOnce(() => client);
  return client;
}

test("sessões independentes disputam a mesma chave, polling apenas observa e perda é definitiva", async () => {
  const a = sessao(true);
  const b = sessao(false);
  const lock = await adquirirExclusao("a", pg.Client);
  expect(await adquirirExclusao("a", pg.Client)).toBeNull();
  expect(b.end).toHaveBeenCalledTimes(1);
  expect(a.end).not.toHaveBeenCalled();
  expect(a.query.mock.calls[0][0]).toContain("pg_try_advisory_lock");
  expect(a.query.mock.calls[0][1]).toEqual(b.query.mock.calls[0][1]);
  const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ ativo: true }]) };
  expect(await loteAtivo(prisma, "a")).toBe(true);
  expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual(a.query.mock.calls[0][1]);
  await lock.conferir();
  a.emit("error", new Error("fim"));
  await expect(lock.conferir()).rejects.toThrow();
  await lock.liberar();
  expect(a.end).toHaveBeenCalledTimes(1);
});

test("erro na aquisição fecha a conexão e ausência do lock impede continuar", async () => {
  const a = sessao(true);
  a.connect.mockRejectedValueOnce(new Error("falhou"));
  await expect(adquirirExclusao("a", pg.Client)).rejects.toThrow("falhou");
  expect(a.end).toHaveBeenCalledTimes(1);
  const b = sessao(true);
  const lock = await adquirirExclusao("a", pg.Client);
  b.query.mockResolvedValueOnce({ rowCount: 0 });
  await expect(lock.conferir()).rejects.toThrow();
  await expect(lock.conferir()).rejects.toThrow();
  await lock.liberar();
});

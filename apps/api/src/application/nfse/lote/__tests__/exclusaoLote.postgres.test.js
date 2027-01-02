import { randomUUID } from "node:crypto";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { adquirirExclusao, loteAtivo } from "../emissaoLote.js";

// Usa apenas o PostgreSQL descartável do catálogo. Sem tabelas, dados ou emissões.
const url = process.env.ALTAN_GOVERNANCE_TEST_DATABASE_URL;
(url ? test : test.skip)("sessões independentes observam a exclusão do mesmo lote até a liberação", async () => {
  const db = new URL(url);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(db.hostname);
  expect(db.pathname).toMatch(/^\/\w+_governance_test$/);
  expect(process.env.DATABASE_URL).toBe(url);
  expect(process.env.DIRECT_URL || url).toBe(url);
  const prisma = new PrismaClient({ datasourceUrl: url });
  const id = randomUUID();
  let primeira, segunda, outra;
  try {
    expect(await loteAtivo(prisma, id)).toBe(false);
    primeira = await adquirirExclusao(id, pg.Client);
    await primeira.conferir();
    expect(await loteAtivo(prisma, id)).toBe(true);
    segunda = await adquirirExclusao(id, pg.Client);
    expect(segunda).toBeNull();
    outra = await adquirirExclusao(randomUUID(), pg.Client);
    await outra.conferir();
    await primeira.liberar();
    primeira = null;
    segunda = await adquirirExclusao(id, pg.Client);
    await segunda.conferir();
  } finally {
    await Promise.all([primeira?.liberar(), segunda?.liberar(), outra?.liberar(), prisma.$disconnect()]);
  }
}, 25000);

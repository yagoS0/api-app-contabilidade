-- Exclusão operacional mantém documento e identidade histórica. Somente a referência
-- ativa participa da unicidade. Não executar rollback destrutivo do histórico.
BEGIN;
DROP INDEX "Guide_parcelamentoId_numeroParcela_key";
CREATE UNIQUE INDEX "Guide_parcelamentoId_numeroParcela_key"
ON "Guide" ("parcelamentoId", "numeroParcela") WHERE "status" <> 'CANCELLED';
COMMIT;

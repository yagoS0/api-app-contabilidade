# Migrations · preparar, validar e reverter

[Índice](../README.md) · [Banco](banco-de-dados.md) · [Publicação](../publicacao/README.md)

## Identificar a mudança

Compare o schema esperado, os SQLs versionados e o estado do banco de teste. Confira a versão do Prisma instalada na candidata e as variáveis de conexão do datasource, sem imprimir credenciais. Um banco temporário para comparação de schema também deve estar isolado. Não execute os comandos de banco se houver dúvida sobre o alvo.

## Preparar em desenvolvimento

1. Documente a regra afetada, compatibilidade com a versão em uso, tamanho da tabela, custo de bloqueio e como tratar registros antigos. Em nova restrição de unicidade, levante conflitos antes de aplicá-la. Não apague duplicatas automaticamente.
2. Prefira expansão compatível. Adicione a estrutura, faça a aplicação aceitar a transição e valide os registros antigos. Remoções e restrições mais rígidas exigem verificar todos os leitores e escritores ainda ativos.
3. Em `apps/api`, com dependências locais e banco descartável confirmado, um exemplo de geração para mudança de schema é:

```powershell
npm exec --offline -- prisma migrate dev --create-only --name exemplo_descritivo --schema prisma/schema.prisma
```

Substitua o nome. O comando pode preparar o ambiente de desenvolvimento e usar banco auxiliar. Pare se oferecer reset ou detectar divergência inesperada. Para SQL específico, siga a convenção da candidata. Não reescreva uma migration já aplicada.

## Revisão e ensaio

Leia o SQL em `prisma/migrations/<diretorio>/migration.sql`. Confira valores padrão, nulos, chaves estrangeiras, índices, permissões, triggers, preservação de versões e efeito em clientes antigos. Revise comandos destrutivos manualmente. A auditoria estática em `scripts/validate-migrations.js` cobre apenas padrões conhecidos.

A partir de `apps/api`, primeiro a auditoria local:

```powershell
npm run prisma:migrations:audit
```

Somente em base de teste isolada e autorizada, inspecione o estado e confira a lista de pendências antes de aplicar. O deploy abaixo aplica **todas** as migrations pendentes dessa árvore.

```powershell
npm run prisma:migrate:status
# Confirmar o destino e cada pendência antes do próximo comando.
npm run prisma:migrate:deploy
npm run prisma:generate
npm run prisma:migrate:status
```

Ensaie instalação limpa e atualização a partir da versão anterior com dados sintéticos. Compare contagens, vínculos, integridade, autorização e testes do fluxo afetado. Verifique se uma segunda inspeção mostra ausência de pendências. Não use reset, db push ou alteração manual do histórico para mascarar divergências.

## Antes de liberar

Registre o SQL revisado, a ordem entre versões, o ponto de interrupção e o responsável pela reversão. Demonstre se a API anterior funciona com o schema novo. Se não funcionar, descreva a correção progressiva ou restauração ensaiada com tratamento dos dados recebidos após o backup. Voltar o binário não desfaz o schema. Migração produtiva exige autorização específica.

# Execução local da API

Use a worktree indicada no checkpoint, com dependências existentes. Na raiz do checkout, em PowerShell, confira a identidade e localize os scripts e rotas antes de executar.

```powershell
git status --short --branch
git rev-parse HEAD
Set-Location apps/api
npm run
Select-String -Path src/server.js -Pattern 'app.use\(|createAuthRouter'
```

Exemplo de teste focal existente nesta árvore, a partir de apps/api, com ambiente isolado e integrações simuladas:

```powershell
npm test -- --runInBand --runTestsByPath src/application/auth/__tests__/emailLogin.test.js
```

Confira o nome da suíte, o número de testes e o código de saída. O script observado permite zero testes. Uma execução vazia não valida o comportamento.

Para servir rotas localmente, confira primeiro banco de teste, credenciais fictícias, porta, workers desativados e transportes simulados. A partir de apps/api use `npm run dev` apenas quando o ambiente estiver isolado. Confira a porta no log. Exercite a rota pelo cliente de teste do módulo. Encerre só o processo iniciado para esse fim.

Não use produção como alvo de teste. Registre comandos, SHA, resultados e limitações. Siga a seleção de gates do controlador. Confira recursos antes de cargas pesadas conforme seção 39.

[Índice](../README.md)

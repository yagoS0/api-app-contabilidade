# Criar ou alterar uma rota Express

## Localizar a entrada

Em apps/api/src/server.js, siga o ponto de montagem até a fábrica e os subrouters. Um caminho relativo no router recebe o prefixo do servidor uma única vez.

| Prefixo observado | Fábrica | Arquivo sob apps/api/src |
|---|---|---|
| /auth | createAuthRouter | routes/auth.js |
| /client | createClientPortalRouter | routes/client/index.js |
| /firm | createFirmPortalRouter | routes/firm/index.js |

/clients e /client são montagens diferentes. Confira a ordem das rotas estáticas e parametrizadas. Não presuma o prefixo /api.

## Sequência de implementação

1. Localize o consumidor e um endpoint vizinho do mesmo perfil. Defina método, caminho completo, entrada, resposta, autorização e efeitos. Preserve os contratos atuais.
2. Reutilize a fábrica e o middleware do grupo. Para nova fábrica, injete dependências na composição. Confira onde ensureAuthorized é aplicado e se a rota realmente passa por ele.
3. Valide os campos permitidos. Resolva o usuário pela sessão. Cruze empresa da rota, vínculo vigente, permissão da ação e proprietário real do recurso. Não aceite papel ou identidade declarados pelo navegador.
4. Chame o serviço do domínio. Aplique a regra também aos demais caminhos de escrita. Proteja gravações concorrentes e efeitos duplicados quando aplicável.
5. Preserve o tratamento de erros do módulo e a resposta mínima. Não exponha documentos de outra empresa em mensagens de erro.
6. Teste o caminho montado, inclusive o prefixo, e o cliente que consome a resposta. Verifique que recusas não geram escrita, provisão, arquivo ou chamada externa.

Exemplo de aceite para consulta de um PDF: usuário vinculado a A lê documento autorizado de A. O mesmo usuário solicita documento de B usando a rota de A e recebe a recusa prevista pelo contrato, sem bytes ou metadados de B. Repita após revogar o vínculo sem encerrar a sessão.

[Login e autorização](../seguranca/login.md) · [Executar testes](execucao.md) · [Índice](../README.md)

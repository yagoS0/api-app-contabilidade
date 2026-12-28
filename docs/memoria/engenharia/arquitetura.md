# Padrões de projeto

Mapa verificado na árvore documental em e24cd4bc. Confirme os caminhos na branch de trabalho. Use os padrões do módulo antes de introduzir outra camada.

| Local | Responsabilidade |
|---|---|
| apps/api/src/server.js | Montagem de routers, dependências e ordem dos middlewares |
| apps/api/src/routes | Adaptar HTTP, validar entrada e resolver o contexto autorizado |
| apps/api/src/application | Regras reutilizáveis pelos comandos HTTP e pelas rotinas |
| apps/api/src/infrastructure | Banco e integrações técnicas |
| apps/api/src/workers | Agendamento e execução automática |
| apps/web | Aplicação do escritório |
| apps/portal-cliente-web | Aplicação do cliente |

Exemplo de composição existente: createAuthRouter recebe dependências de server.js. Em uma correção de permissão, identifique também quem chama o serviço fora do router. Uma validação presente apenas na interface deixa os demais caminhos sem proteção.

Antes de alterar gravações, liste quem lê e quem escreve o registro. Confira empresa, competência, versão, estado e duplicidade. Para efeito externo incerto, preserve a tentativa e siga a reconciliação do módulo. Banco e provedor externo não participam necessariamente da mesma transação.

Para interface, respeite o desenho aprovado, os avisos e a leitura sem depender só de cor. Decisões materiais de produto ficam com o proprietário.

[Rotas](rotas.md) · [Índice](../README.md)

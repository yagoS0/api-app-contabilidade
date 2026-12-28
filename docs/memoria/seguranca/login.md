# Login e segurança de acesso

Mapa para revisão defensiva. A referência de negócio do Portal é a [seção 44 e complementos](../../../REGRAS_OPERACIONAIS.md). Confira o que está implementado na candidata antes de afirmar cobertura.

## Onde começar na API

- src/routes/auth.js e src/routes/emailLogin.js para entrada, resposta, cache e limites de tentativas.
- src/application/auth/ClientSessionService.js para sessão do cliente.
- src/application/auth/PasswordResetService.js e src/application/validators/passwordPolicy.js para recuperação e política de senha.
- src/routes/client/index.js e src/routes/firm/index.js para separar os contextos de uso.

## Checklist para alterações

- Reutilizar o fluxo de login existente. Verificar limites de tentativas, respostas que não revelem a existência de contas e ausência de cache de respostas sensíveis.
- Validar expiração, logout, revogação e recuperação de senha. Não registrar senha, credencial, cookie, token ou link de recuperação. Usar a política central de senha.
- Autorizar cada ação no servidor. Conferir vínculo atual com a empresa, inclusive para administrador mestre do Portal. Não somar privilégios do escritório aos do cliente.
- Para arquivos, conferir a empresa proprietária do documento. Para recorrências, revalidar a autorização antes da transmissão.
- Quando houver cookies de sessão, verificar atributos de segurança e proteção contra requisições indevidas conforme o fluxo. Conferir origens autorizadas, armazenamento e expiração conforme o mecanismo real.

| Cenário sintético | Resultado esperado |
|---|---|
| Sessão expirada ou encerrada | Acesso protegido recusado |
| Vínculo A revogado com sessão aberta | A recusada e B preservada se autorizado |
| Usuário do escritório em visita de leitura | Sem permissão de emissão por esse acesso |
| Troca de empresa | Dados e permissões da empresa anterior não persistem na nova tela |
| Recuperação de senha | Token expirado ou já utilizado recusado |

[Execução local](../engenharia/execucao.md) · [Índice](../README.md)

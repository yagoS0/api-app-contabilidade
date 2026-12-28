# Escrita seletiva da memória

Edite somente o arquivo cujo conteúdo ficou desatualizado pela tarefa. Releia sua versão atual, confirme atribuição e evite escritores simultâneos. Não gere alterações cosméticas para marcar leitura.

| Arquivo | Responsável e limite |
|---|---|
| CONTEXTO.md | Implementador responsável pelo módulo. Atualiza caminhos, responsabilidades e dependências verificadas. |
| STATUS.md do módulo | Responsável ou coordenador. Mantenha um ponteiro curto para o marco atual e pendências. |
| TESTES.md | QA no escopo atribuído ou responsável autorizado. Registre cenário, expectativa e referência à prova. |
| REGRAS.md e DECISOES.md | Coordenador após decisão do proprietário. Referencie o ID do texto oficial, a data e o motivo. |
| REGRAS_OPERACIONAIS.md | Coordenador. Uma única fonte de regras. Atualize decisão, histórico, hash e cenários no mesmo incremento. |
| Padrões técnicos | Coordenador com revisão técnica. Indique caminho e exemplo verificável. |
| Instruções universais e governança | Decisão do proprietário e fluxo separado de revisão independente. |
| docs/coordination | Coordenador. Histórico, autorizações e checkpoint da frente. |

Revisores somente leem. Se o papel não permitir editar, entregue o apontamento ao coordenador. Nenhuma pasta cria permissão extra. Não copie dados de clientes, credenciais, conversas ou relatórios extensos.

## Tamanho e validação

Procure manter contexto e estado em cerca de 500 tokens cada, testes em 800, decisões em 1.000 e mapa de regras em 1.500. São metas. Divida por assunto quando crescer, sem perder condições ou decisões históricas. Use links relativos Markdown, UTF-8 e Git. No Obsidian abra a raiz do projeto como cofre e mantenha preferências locais fora do Git.

Da raiz execute `node docs/memoria/consultar.mjs --validar`. Corrija links, IDs e arquivos ausentes. Para novo módulo, adicione a pasta com os cinco documentos e índice local, registre o módulo no índice geral e confira dependências nos dois sentidos. A validação estrutural não certifica decisões ou testes.

[Índice](../README.md)

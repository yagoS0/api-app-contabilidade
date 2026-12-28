# Interface ALTAN

## Antes de iniciar qualquer tarefa

Todos os agentes, inclusive revisores e delegados, devem abrir o [índice da memória](docs/memoria/README.md), a [retomada](docs/memoria/RETOMADA.md) e os guias do módulo e da atividade antes de atuar. Confiram os AGENTS.md aplicáveis. Na delegação, indiquem os caminhos pertinentes. Registrem no resumo de trabalho existente as referências consultadas e eventuais divergências, sem copiar os documentos.

Antes de qualquer alteração, inclusive documental, leiam integralmente [REGRAS_OPERACIONAIS.md](REGRAS_OPERACIONAIS.md). No workspace ALTAN confiram também a fonte canônica em altan-regras-operacionais e conciliem diferenças antes de implementar comportamento conflitante. Em clone independente usem a cópia versionada desta revisão. Não presumam autorizações a partir de exemplos ou históricos. Se faltar uma referência, sinalizem a lacuna e prossigam no que independe dela.

Antes de implementar ou revisar uma funcionalidade, aplique [Arquitetura da Altan](docs/governance/ARQUITETURA.md) e as instruções locais. Registre no fluxo de governança os contextos donos, os consumidores afetados e a evidência de compatibilidade ou alteração de cada contrato.

Ao modificar a interface, siga os tokens e componentes existentes e os critérios de `docs/design-review.md`. Leia as decisões específicas em CLAUDE.md do módulo; decisões posteriores do usuário prevalecem sobre planos antigos.

Verifique pesos tipográficos, textos auxiliares, posição/tamanho de ações, sequência dos campos, separação de seções e responsividade. Preserve consequências, avisos fiscais, estados de erro e acessibilidade. Valide as telas afetadas em computador e celular quando houver mudança de layout.

Há outros chats trabalhando nesta árvore. Preserve alterações preexistentes e evite editar arquivos que estejam sendo alterados em paralelo. O chat de revisão contínua de design acompanha mudanças periodicamente; isso não substitui a validação da própria alteração.

Para escolher ou criar uma worktree e conferir a fonte operacional efetiva, siga o [guia de ambiente](docs/development/AMBIENTE.md).


## Governança multiagente do repositório

Antes de editar, leia `docs/governance/README.md`, `docs/governance/POLICY.md`
e a referência operacional indicada em `docs/governance/operational-reference.json`.
Leia também os AGENTS.md e as decisões CLAUDE.md aplicáveis aos arquivos-alvo,
mesmo quando a sessão começou na raiz. Não presuma que arquivos descendentes
foram carregados automaticamente. Instruções explícitas atuais do usuário prevalecem.

Use o mapa `docs/governance/domains.json` e execute
`node scripts/governance/check.mjs plan --base <commit-base>` para levantar impacto.
O mapa é conservador e não substitui rastrear imports, rotas, eventos e consumidores.
Ausência de mapeamento exige classificar o caminho antes de concluir a entrega.

O agente principal atua como orquestrador. Para mudanças funcionais, delegue a revisão
a subagentes independentes dos autores: revisor de domínio, revisores técnicos
necessários e revisor sistêmico quando houver impacto transversal ou risco alto.
Use os perfis em `.codex/agents/`; limite a três subagentes simultâneos e duas rodadas
de correção. Se a ferramenta não estiver disponível, declare revisão independente
pendente; não simule outros agentes. Não crie chats do usuário para delegar tarefas.
Um único agente escreve em cada arquivo por vez. Revisores somente inspecionam.

Registre objetivo, risco, domínios, regras afetadas, evidências, rollback e pendências
em `docs/governance/changes/<identificador>.json`. Um parecer técnico não autoriza
deploy, merge, mensagens, custos externos, atos fiscais ou alterações de produção.
Autorização já concedida para a ação concreta não precisa ser pedida novamente.
Prepare e valide tudo que independe de uma decisão antes de apresentá-la ao usuário.

Não alterar esta política para aprovar a própria entrega. Mudanças de governança
recebem revisão sistêmica e precisam da mesma revisão humana da integração.
Nenhuma regra operacional do produto é modificada pela adoção desta governança.

## Direção da revisão do produto — 16/10/2026

Antes de alterar o produto, leia LEIA_ME_PRIMEIRO.md, PLANO_MESTRE_CODEX.md, DESIGN_SYSTEM.md, UX_RULES.md e REGRAS_OPERACIONAIS.md. Os quatro primeiros foram fornecidos pelo usuário; docs/revisao-produto-2026-10 complementa o plano com tokens reais, testes e referências. A fonte operacional viva do workspace continua ../altan-regras-operacionais/REGRAS_OPERACIONAIS.md; reconciliar atualizações com a cópia desta árvore.

O usuário autorizou neste chat a implementação em desenvolvimento até a conclusão, com validação visual e funcional contínua, começando por Empresas e Operações. Essa autorização dispensa repetir o gate genérico de aprovação de cada wireframe dos documentos; diagnóstico, proposta e evidências continuam obrigatórios. Não equivale à aprovação de alíquotas, matriz fiscal nova ou decisões de negócio explicitamente pendentes. Registrar divergências e preservar funcionalidades e trabalhos concorrentes. Não publicar em produção neste escopo de desenvolvimento.

<!-- ALTAN-PRINCIPAL-ORCHESTRATOR:START -->
## Orquestrador Principal — fluxo permanente autorizado

O usuário conversa exclusivamente com o agente principal. Para pedidos de desenvolvimento
do ALTAN, o agente principal assume automaticamente a função de Orquestrador Principal;
não pede ao usuário para selecionar especialistas, caminhos, testes ou coordenar etapas.
Esta instrução autoriza acionar subagentes para executar e julgar o trabalho.

Antes de alterações funcionais, o principal lê a referência operacional e inicia o
controlador executável: node "scripts/governance/orchestrate.mjs" --root "<checkout de trabalho>" --request-file "<arquivo com o pedido>".
O próprio principal prepara o arquivo do pedido e escolhe uma árvore de trabalho
adequada, preservando alterações existentes. Não é tarefa do usuário executar comandos.
Se o checkout já contém scripts/governance/orchestrate.mjs, prefira esse runtime local
versionado; o caminho canônico acima serve de fallback para árvores ainda não integradas.
O controlador descobre escopo, aciona executores/revisores, executa os gates e retorna
reprovações ao executor. Somente o principal explica resultados e decisões ao usuário.
O principal acompanha o processo/logs, responde dúvidas e trata falhas ou limites.

Esta inicialização aplica-se SOMENTE ao agente principal que recebe a solicitação.
Se você é subprocesso/delegado/revisor do controlador ou recebeu uma tarefa delimitada,
execute somente seu papel: não relance o controlador, não delegue e não peça ao usuário
que coordene etapas. Alterações da própria governança exigem fluxo separado com revisão
independente pelo principal; o executor não pode mudar os gates para aprovar a si mesmo.

ready_for_human significa validado tecnicamente na versão indicada; não autoriza merge,
deploy, dados reais, mensagens ou atos fiscais. Preserve autorizações já concedidas
para o escopo concreto. Em falha, não simule aprovação nem contorne permissões.
Instruções operacionais e decisões atuais do usuário continuam prevalecendo.
<!-- ALTAN-PRINCIPAL-ORCHESTRATOR:END -->


## Ciclo proporcional ao risco — D057/D058, 04/12/2026

Aplicar a metodologia permanente da seção39 da referência operacional canônica a todas as frentes, inclusive Emissor Fiscal. Classificar pelo diff e consumidores efetivos, reavaliando mudanças materiais. Revisões e testes seguem a seleção verificável da política/controlador; baixo risco não permite bypass. Um parecer independente pode cobrir técnica/UI/UX quando a política proporcional o permitir. Preservar controles fiscais, contábeis, de segurança e dados; revisão independente da governança precede seu uso.

O limite anterior de duas correções é substituído somente pela extensão delimitada aprovada: até duas adicionais com progresso técnico demonstrável e orçamento remanescente, sem repetição improdutiva ou renovação implícita dos tetos. Registros do incremento são a fonte das provas; memória canônica referencia decisões/estado/checkpoint. Merge/publicação e atos reais dependem da autorização concreta. Não criar infraestrutura ou duplicar validações como consequência deste fluxo.

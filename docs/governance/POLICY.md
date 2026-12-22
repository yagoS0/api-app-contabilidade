# Política de risco e aprovação

## Consolidação independente aprovada em 22/12/2026 — adoção condicionada

A decisão do proprietário no anexo d0fc64a9-413d-4cbf-8763-839962668364 autoriza consolidar a entrega complexa da Apuração em seis pareceres especializados: fiscal/contábil, backend/arquitetura, segurança/isolamento, banco/concorrência, interface/experiência e integração/publicação. Preservar as 72 obrigações nominais, 16 contratos e 24 unidades de origem. Segurança registra verificações complementares por contrato, sem substituir obrigações anteriores. Cada obrigação identifica responsável, aceite, evidência e resultado; parcial nunca aprova a entrega. Interfaces e experiência permanecem distinguíveis no parecer combinado. Dependências contratuais transitivas continuam obrigatórias; integração só conclui após as especialidades e suas provas válidas.

Adoção depende de testes e revisão independente favorável do runtime. O piloto consolidado cobre o domínio fiscal completo com resultados autenticados antes da adoção em massa; a autorização de implementação não substitui essa prova. Históricos e rejeições permanecem íntegros; troca de candidato exige vínculo de correção pertinente para achados rejeitados. Insuficiência de evidência original permite correção exclusivamente evidencial por teste pertinente alterado, resultado nominal autenticado e revisão independente, sem mudança produtiva artificial. Isso permite nova revisão, não aprovação administrativa.

Esta composição não altera a seleção proporcional D057/D058 em outras entregas. O catálogo consolidado é explícito; seis pareceres não se tornam exigência universal. Não há novo controlador ou infraestrutura. Produto effb3579 permanece congelado e suas evidências válidas são reutilizáveis; PR337 pausado. Limites próprios50/remotos35 na fase63 acumulados, sem renovar consumo ou criar chamada por obrigação. Esta decisão substitui apenas a composição incompatível anterior e a proposta pendente47/38/66. Merge, produção e atos reais continuam dependentes de autorização concreta.

Reconciliação: a referência viva é C:/Users/yagoa/Documents/ChatGPT/ALTAN/altan-regras-operacionais/REGRAS_OPERACIONAIS.md, seção39. O snapshot histórico desta árvore recebe o complemento aprovado; demais divergências de produto não são implementadas nem reabertas neste incremento de governança.

### Complemento aprovado D052 — gates remotos verificáveis

Testes focais locais proporcionais ao diff; regressões amplas na CI existente e
reutilização de evidências equivalentes. O controlador pausa antes dos gates locais
no modo remoto e retoma somente as revisões após verificar a fonte GitHub autenticada
e o contrato descrito no README. O catálogo obrigatório não é reduzido. Pending/todo
continuam distintos de passes; regressão falha não pode ser substituída por teste focal.
Governança/workflow alterados exigem revisão externa independente antes de servirem
de âncora confiável. Não editar journal para converter evidência em aprovação.
O registro de entrega distingue SHA/árvore realmente testados de metadados posteriores.
Mudanças funcionais invalidam a reutilização. Nenhuma autorização de merge, deploy,
acesso produtivo, atos fiscais ou retomada das automações decorre deste complemento.

Esta política governa o desenvolvimento; não altera regras fiscais ou contábeis.
A autorização do usuário para implementar esta governança cobre arquivos, testes e
documentação locais. Publicação, atos externos e mudanças de negócio pendentes são
ações distintas. Decisões anteriores só valem para o escopo em que foram concedidas.

| Risco mínimo | Exemplos | Revisão e decisão |
| --- | --- | --- |
| low | Texto sem regra/comportamento | Revisão do escopo; testes quando pertinentes |
| medium | Interface ou serviço local compatível | Revisor de domínio/técnico independente; UI/UX se tela |
| high | Contabilidade, fiscal, autenticação, dados, contratos compartilhados, CI/governança | Revisores dos afetados + sistêmico; aprovação humana na integração |
| critical | Destruição de dados, mudança de permissões sensíveis, ato fiscal, envio/cobrança real | Preparar plano/testes/rollback; decisão humana explícita para a ação real |

O mapa conserva o piso quando falta prova do impacto efetivo. D057 permite a prova
restrita de apresentação descrita abaixo; classificação não concede aprovação.
O risco deve ser elevado quando conteúdo ou consumidores exigirem. Até uma alteração em docs
pode ser critical se redefinir autorização de produção. Caminho desconhecido bloqueia
o gate de impacto até mapear sua responsabilidade; não inserir regra universal para
silenciar o bloqueio. Mudanças AGENTS/CLAUDE são de governança mesmo em subpastas.

Fluxo: inventário → mapa de impacto → plano → implementação pequena → testes →
revisões independentes → correções → revisão sistêmica → entrega revisável → decisão
humana aplicável. Apenas etapas realmente concluídas podem ser marcadas concluídas.
Um domínio afetado entrega parecer antes da integração; não é necessário pedir
permissão humana para cada inspeção ou correção reversível já autorizada.

Não há votação: defeito crítico/alto fundamentado impede aprovação técnica; divergência
recebe cenário reproduzível. Após duas correções, até duas adicionais exigem progresso
demonstrável conforme D057; repetição improdutiva gera checkpoint. Escopo adicional volta ao mapa. Um único escritor por
arquivo; revisores não corrigem sua própria revisão. Parecer identifica base e diff;
alteração posterior exige renovar a revisão afetada. Não inventar revisores, identidades,
testes ou aprovações. Sem subagentes disponíveis, registrar a revisão como pendente.

AGENTS.md e perfis são instruções, não fronteiras de segurança. Os agentes herdam
permissões da sessão. O gate confere estrutura e declaração de impacto; não autentica
pareceres, não comprova testes declarados e não impede administrador de alterar CI.
Proteção de branch, revisão humana nativa e proteção dos próprios workflows precisam
ser ativadas no GitHub. Não armazenar booleano `humanApproved` como substituto disso.

Antes de merge/publicação: conferir diff final e SHA revisado, checks obrigatórios,
decisão humana aplicável, plano de implantação e reversão. Testes usam mocks e banco
descartável. Jamais disparar worker, consulta paga, envio ou transmissão real como teste.
Não remover validações existentes para passar gates. Falha anterior deve ser isolada
com evidência e reportada; não transformar teste falho em aprovação.


## Decisão de adoção permanente — 16/10/2026

O usuário autorizou tornar o Orquestrador Principal a única interlocução e acionar
automaticamente executores e revisores. O Principal faz a coordenação; não transfere
ao usuário a escolha de especialistas, descoberta dos módulos ou execução dos gates.
O runtime implementa essa sequência e persiste evidências; instruções isoladas não
comprovam execução. Mudanças do próprio runtime recebem revisão independente.
Planejador/revisor não executam atos operacionais. Testes são executados pelo controlador
com catálogo carregado antes do executor. Não aceitar texto de agente como prova de teste.

## Integração autorizada — 16/10/2026

O usuário autorizou concluir a integração desta governança e avançar as proteções
do GitHub. O Principal prepara a branch e o PR, verifica CI e preserva proteções
existentes. Essa autorização não homologa V01–V08 nem publica a entrega funcional
em desenvolvimento. Não usar bypass para resolver falta de revisão humana exigida.

### Aprovação humana no projeto individual

Em 16/10/2026, após esclarecer que o repositório tem somente um colaborador,
o usuário escolheu aprovar pelo Orquestrador no chat. GitHub exigirá PR e checks,
sem aprovação de uma segunda conta. O Principal registra a autorização humana
aplicável e não confunde parecer de IA com essa autorização. Não usar bypass de
checks. GitHub não verifica consentimento dado em chat: essa parte é responsabilidade
do Principal e do proprietário. Autorização de integração desta governança já concedida.
## D057/D058 — metodologia permanente proporcional ao impacto
Aplicável a todas as frentes, inclusive Emissor Fiscal. Fluxo: incremento e aceite →
implementação → testes focais → revisão proporcional → PR/CI → integração/publicação
autorizadas → homologação focal. Preservar integridade fiscal, contábil, segurança,
dados, independência de revisão, fonte confiável e identidade SHA/árvore.

| Risco | Revisões e validações |
| --- | --- |
| Baixo: apresentação sem alteração de lógica/contratos | Um parecer independente combinado técnico/UI/UX cobrindo todos os consumidores; build afetado e validação real de clique, teclado, desktop/celular |
| Médio: comportamento local compatível | Um parecer independente combinado com todos os domínios afetados; testes comportamentais e catálogo das áreas afetadas |
| Alto: regras, contratos, permissão, dados relevantes, governança | Pareceres especializados afetados e sistêmico; catálogo e integrações pertinentes |
| Crítico: custódia, migração produtiva, transmissão/irreversível | Controles do alto, plano/validação isolada/reversão e autorização específica da operação |

O runtime inicial comprova baixo apenas para deltas CSS em arquivos existentes,
restritos às declarações de layout aceitas e breakpoints de blocos exclusivamente
de layout. Seletores, regras, fontes externas, ocultação explícita e código permanecem
inalterados; arquivos novos/deletados, escapes ou sintaxe não comprovável conservam
o piso. Isso não prova usabilidade: geometria pode encobrir controles. O parecer exige
evidência visual real da candidata, com pointer/keyboard/desktop/mobile/consumers;
sem ela é inconclusivo. Não usar texto do executor como prova nem reescrever o diff
para escapar dos controles. Outros casos visuais/textuais conservam piso até prova
compatível implementada/revisada, não recebem dispensa manual.

Classificação e seleção são recompostas após implementação e no CI/verificador pelos
blobs exatos base/HEAD. Mudança material de escopo ou consumidores exige reavaliação;
fora da allowlist interrompe, sem autorização implícita. Catálogo e assertivas não
são reduzidos: apenas regressões API/web/portal deixam de aplicar-se ao layout
comprovado, mantendo governance-engine e build da aplicação alterada. Checks
protegidos adicionais conservam seus contextos e declaração explícita de aplicabilidade.

Duas correções ordinárias; terceira/quarta somente se fonte mudou, escopo/risco/
consumidores e testes permanecem iguais, e o conjunto identificado de falhas/achados
diminuiu estritamente sem novos problemas. Remover/mudar teste não demonstra progresso.
Teto total40chamadas e timeout existentes preservados. No fluxo remoto o Principal
aplica o mesmo limite no registro único entre candidatas/CI; reiniciar sessão não
renova orçamento. Sem progresso, parar com checkpoint; pedir decisão humana somente
quando faltar autorização, decisão de negócio ou houver mudança material de risco.

Um registro de incremento referencia journal/provas/revisões/autorização/publicação/
homologação/ressalvas; memória canônica conserva estado e ponteiro, sem transcrição.
Reuso exige equivalência comprovada; não atribuir teste antigo ao novo SHA. Aprovação
consolidada vale somente para versão/escopo/condições autorizados. Nada autoriza
merge/deploy, ativação de rotinas ou atos fiscais por parecer técnico.

## Transição excepcional do PR 335 em 15/12/2026

Somente 61152d3a47022aad185407573f300410bdad0271 sobre 181ce1e95f0c362cc19f3a95ddb95b5694a980fb, CI 49635143306 tentativa 1. Cessa por perda de identidade ou validade da CI, publicação ou revogação. Sem efeito nas regras de produto e na política permanente. Orçamentos separados de quatro chamadas próprias e 27+17 remotas, sem renovação. Decisão do proprietário em 41daac61-ffc9-4887-bcc0-aabab83950d2.

Exigir revisão independente favorável do commit separado e dos recortes antes de usar transition335.mjs. Coordenador confere o SHA aprovado, árvore limpa, memória canônica, saldo e última âncora em custódia externa. Executar da raiz do candidato com Node e caminho absoluto da entrada versionada, SHA aprovado e âncora externa (initial exclusivamente no primeiro início). Não aceitar âncora extraída apenas do próprio journal. Registrar as âncoras emitidas fora da árvore. Se houver perda de custódia, divergência, trava ou dúvida sobre despacho interrompido, suspender e reconciliar antes de prosseguir. Nenhum editor manual do journal. Chave local Ed25519 protegida por DPAPI do coordenador. O modelo assume integridade da conta e do host, sem acesso de escrita pelos revisores. Sem importar resultados legados.

Mantêm-se verificação oficial de CI e governança do produto, perfis, seleção, limite de tempo, adaptador independente em leitura e finalização nativos. Uma chamada por parecer com segmentos obrigatórios por domínio. Doze pareceres de domínio, cinco transversais com doze segmentos cada, sistêmico por último. A presença de campos não comprova mérito. Coordenador confere suficiência das referências, contradições e impedimentos antes de liberar. A reserva assinada anterior ao despacho conta conservadoramente. Retomada reautentica a CI e exige recibo assinado, resposta CLI, logs e identidade íntegros. Cada parecer depende dos resultados anteriores apresentados no prompt. Mudança invalida a cadeia afetada. Reuso identificado por restored.json, sem nova chamada. O registro de adaptação do orquestrador não substitui o contador de despachos. Inconclusão ou interrupção interrompe a sequência, exige diagnóstico e saldo antes de retomar. Reprovação material bloqueia o candidato. Não autoriza integração nem publicação.

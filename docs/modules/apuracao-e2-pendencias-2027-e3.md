# Apuração E2 — dependências de 2027, E1 e E3

Estado deste registro: planejamento histórico e consolidação nominal de evidências em02/12/2026, ao final. A consolidação substitui o estado genérico de pendência somente nos recortes comprovados; não certifica a matriz inteira por aprovação dos gates. Autoridade: seção38 da referência operacional e autorização E2 de25/11/2026. Impacto operacional: nenhum; preserva bloqueios e explicita critérios pendentes. Não amplia escopo tributário nem autoriza produção.

## 2027

O seletor E2 está restrito a novembro/dezembro2026. A política B1 também conserva HOMOLOGACAO_2027_PENDENTE. A existência de série histórica válida, volume de custódia ou chave configurada não homologa uma competência futura.

| Dependência | Critério para incremento próprio | Evidência necessária |
| --- | --- | --- |
| Fonte oficial vigente | Conferir manual/versão, vigência e mudanças de exigência, janela e casos de abertura | Fonte oficial arquivada com data/hash e decisão delimitada, sem inferência pela continuidade de2026 |
| Contratos de simulação/entrega/consulta | Verificar serviço/versão/campos, remessa explícita, warnings e efeitos de cada operação | Matriz de contrato por cenário e homologação autorizada; consulta não presume prova causal |
| Política e revisão | Evoluir política versionada sem reinterpretar revisões/comandos históricos | Casos fronteira dezembro2026/janeiro2027, empresa nova, dados ausentes/zero e regime por vigência |
| Transporte e recuperação | Autorizar apenas combinações implementadas mantendo vínculo, guarda e custódia | T1/T2/T3a/T3b, concorrência, falhas, reinício e testes de não regressão nas competências2026 |
| Integração Operações | Reutilizar projeções e fluxo individual/lote, com motivo específico para não elegíveis | Navegador/API/banco, reload, isolamento, revisão obsoleta e permissões |
| Ativação concreta | Separar aprovação técnica de implantação e atos fiscais | SHA/CI, configuração de custódia/backup/chaves/volume, autorização concreta correspondente |

Não remover uma comparação de data ou ligar uma flag para apresentar2027 como homologado.

## Pendências E1 e responsabilidade E2

| Pendência | Etapa responsável | Critério e evidência para encerramento |
| --- | --- | --- |
| Cálculo em lote persistido | E2 Operações | Percurso API/PG real, empresas com sucesso/falha isolados, recarga completa e requestId/resultado persistido |
| Fator R e faturamento zero diretamente em Operações | E2 Fiscal/Operações | Formulário integrado; zero explícito distinto de ausente; revisão FS12; cálculo/apuração/transmissão pela mesma fonte |
| Simples com apuração externa | E2 Fiscal/Documentos | Evidência documental, origem externa explícita versus desconhecida, sem atribuição de autoria ou envio duplicado |
| Navegador/API/banco e reinício | E2 integrada | Login real sintético, infraestrutura real, fronteira fiscal simulada identificada, reload/restart e evidência por cenário |
| PostgreSQL antes ignorado | E2 dados e consumidores | Lista nominal das suítes realmente executadas e logs, sem transformar skip em aprovação |
| Provedor fiscal real | Homologação específica após autorização concreta | Cenários e permissões definidos, evidência real do provedor; simulação local não encerra esta linha |
| Permissões produtivas | Homologação específica após autorização concreta | Perfis/empresas/ações efetivos no ambiente autorizado; fixture de ACL local não encerra esta linha |

Estado histórico da tabela: pendentes até anexar prova correspondente. A consolidação de02/12 abaixo identifica os recortes agora comprovados e os limites restantes. Este documento não desloca entregas E2 para E3 por conveniência.

## E3 — efeitos completos de retificação

A E2 integra intenção, revisão, custódia, confirmação e pendências da retificação. A validação integral dos efeitos financeiros/contábeis permanece delimitada na E3 solicitada, preservando R25/R26 e histórico.

Critérios: declaração positiva e zerada; aumento e redução do tributo; DAS anterior pago; mês contábil fechado; retificações sucessivas; histórico de declarações/documentos/provisões/pagamentos; reconciliação da diferença sem duplicar cobrança, guia ou lançamento. Falha documental ou contábil deve conservar confirmação fiscal e produzir pendência própria vinculada à declaração. Não reabrir mês fechado, estornar pagamento ou apagar evidência por inferência.

Antes da implementação E3, conferir contratos vigentes, fontes de pagamento, provisões e políticas de fechamento; registrar decisões pendentes sem inventá-las. A evidência exigida inclui banco real sintético, concorrência/idempotência, regressão de Guias/Contabilidade e revisão independente. Nenhuma autorização real de retificação, cobrança ou publicação decorre deste plano.

## Incorporação completa — rodada 0 de 25/11/2026

Base de trabalho `fc48a3b5183976a7a8420ad422405622ca78e395`, descendente da E1 `3bb3f0bba27678268fc42a8be00637ab21b97d9a`. Foram incorporados os 103 caminhos não protegidos do inventário `.altan-governance/integration-overlay-expanded.json`, SHA256 `a42b33c16ecf7911d5225c499ceb3faf119479ea81e4300ee3cfe98a730c10ed`. Os 26 manifests e as 106 fontes tiveram seus hashes conferidos; os três destinos protegidos já estavam idênticos e não foram editados. Este complemento documental é posterior à aplicação do inventário e deve integrar a revisão final. Após a conferência dos hashes, foram removidas somente linhas vazias excedentes no fim de `PgdasSimulacaoService.js`, `FechamentoService.js`, `publicFs12.js` e `routes/firm/apuracaoV2.js`, apontadas por `git diff --check`; a nova execução terminou com exit 0. Esses quatro arquivos e este documento têm hashes finais diferentes dos candidatos, sem alteração funcional adicional pelo executor.

Fiscal é dono dos comandos, revisão FS12, interpretação e promoção da resposta; infraestrutura implementa reserva, cifra, stage e persistência. Operações coordena as ações e consome as mesmas operações da Apuração. Rotas autenticam o ator e delimitam empresa/competência. Guias e Contabilidade continuam consumidores distintos da confirmação fiscal; falhas posteriores não devem apagá-la. O schema acrescenta quatro modelos e relações, sem substituir modelos históricos. Preservam-se R01/R02/R04–R06/R19–R22/R25/R26, os limites de 2027 e a separação entre confirmação da folha, cálculo, conferência e transmissão. Compatibilidade efetiva depende das provas abaixo e das regressões dos consumidores.

O executor desta rodada está limitado a leitura e edição. Não executou testes, builds, imports da aplicação, Prisma, banco, navegador ou processos de fundo. A incorporação não é aprovação técnica. O registro `apuracao-e2-persistencia.json` descreve historicamente a preparação da fundação; seus comandos, limitações de escopo e resultados não são resultados desta rodada completa.

### Matriz nominal de aceite

Cada ID abaixo identifica um caso preparado em `apps/api/scripts/fs12-operations-e2e/cases.json`, com preparação própria para novembro e dezembro. A existência do caso não comprova execução. Estado de **todas** as linhas nesta rodada: **prova renovada pendente**. O Principal deve anexar resultado, fingerprint da fonte, competência e caminho de evidência por linha após a janela complementar, conservando falhas anteriores.

| ID | Caso identificado | Prova necessária para encerramento |
| --- | --- | --- |
| T156.1 | Histórico completo | Série confirmada, revisão e envelope correlacionados no fluxo real local |
| T156.2 | Histórico parcial | Lacunas recusadas sem zero inferido; complemento explícito persistido |
| T156.3 | Histórico ausente | Ausência visível e bloqueio até evidência completa |
| T156.4 | Empresa recém-constituída | Janela de abertura válida sem RBT anterior inventado; empresa antiga com regime tardio recusada |
| T156.5 | Sem folha | Declaração explícita e autoria, distinta de ausência de informação |
| T156.6 | Valores zero | Zeros na série, envelope, B32/B33 e recarga; `accept-calculation-http.mjs` prepara aceite HTTP/PG específico, ainda não executado nesta rodada |
| T156.7 | Sujeita ao Fator R | Folha e revisão vinculadas; percurso diretamente em Operações |
| T156.8 | Não sujeita ao Fator R | Série declaratória avaliada sem dispensa presumida |
| T157.1 | Divergência local/fiscal | Conflito e evidências preservados; fixtures MSG029/030 não comprovam MSG035/071 |
| T157.2 | Folha alterada após cálculo | Nova confirmação invalida autorização anterior sem despacho |
| T157.3 | Receita alterada após cálculo | Alteração real local impede uso do cálculo antigo |
| T157.4 | Revisão alterada antes de transmitir | Revalidação concorrente antes do marcador impede saída incompatível |
| T158.1 | Retorno tardio | Custódia na revisão de origem e recusa de promoção incompatível |
| T158.2 | Transmissão interrompida | Reinício real da API, recarga e conciliação sem retransmissão desconhecida |
| T159.1 | Processamento simultâneo | Dois processos independentes, mesma identidade e uma reserva/despacho |
| T159.2 | Lote com falhas parciais | Sucesso, rejeição e incerteza isolados e persistidos após recarga |
| T160 | Retificação FS12 | Intenção, reabertura motivada, revisão e custódia preservadas; E3 permanece aberta |
| T161 | Integração e regressão | Navegador/API/PG reais sintéticos, desktop/celular, ACL, rollback, reload/restart e catálogo integral original |
| T162 | Pendências E1 | Evidência por pendência da tabela acima; homologação real e permissões produtivas continuam separadas |

Ensaios complementares preparados: `apps/api/scripts/fs12-runtime/runtime.postgres.test.mjs` (T3b, rollback, revisão e processos), `apps/api/scripts/fs12-runtime/intent.postgres.test.mjs` (recuperação versus encerramento explícito), `apps/api/scripts/fs12-runtime-barrier/barrier.postgres.test.mjs` (barreira entre processos), `apps/api/scripts/fs12-stage-recovery/stage.postgres.test.mjs` (stage, rollback SQL e importação em outro processo). São provas de componentes quando executadas nesses limites; não substituem API completa/navegador. `PROCESS_RESTART_ONLY` no Windows não prova pane de SO/energia. A fronteira fiscal local é simulada; selfcheck do processo auxiliar não atesta sozinho o preload da API. Exigir bloqueio comprovado antes do certificado sintético e preservar a distinção entre resposta observada e prova causal. O procedimento manual autorizado/auditado para resultado inconclusivo precisa de evidência própria, sem transformar ausência em índice em liberação.

### Evidências históricas preservadas e passagem ao Principal

Os registros ignorados abaixo pertencem à tentativa anterior, não aprovam esta fonte e não devem ser somados como gate integral:

- `.altan-governance/e2-validation/summary-current.json`: estado `SUPPLEMENTARY_IN_PROGRESS_NOT_APPROVED`, fingerprint anterior `9f5483d69d65f8435168e8346490f03682b1732528919c3ade4cfbedae33920a`.
- `.altan-governance/e2-validation/postgres-fiscal-results.json`, `api-changed-focal.json`, `web-changed-focal.json` e `foundation-ddl.log`, no mesmo diretório: resultados anteriores com falhas, exigindo renovação após as correções preparadas.
- `.altan-governance/e2-validation/consumers-postgres.json`, `unit-process.log`, `postgres-runtime.log` e `postgres-transport-coordination.log`, no mesmo diretório: resultados parciais anteriores, sem aprovação transferida.
- `.altan-governance/e2e-evidence/e2-20261125-256d2053/transport-selfcheck.json`: selfcheck histórico, não prova do processo API desta rodada.
- `.altan-governance/runs/2026-11-25T13-51-45-207Z-dc81e8d8/`: tentativa interrompida antes dos gates originais; nenhum gate dispensado.

O Principal executa as provas complementares e o catálogo original nos limites originais, em PG16 loopback54661 próprio, sem reset de evidência anterior; os bancos com guards específicos continuam separados. Revisões independentes de domínio/técnicas e sistêmica, PR/SHA/CI e atualização desta matriz continuam pendentes. Não declarar `ready_for_human` por incorporação ou parecer estático.

Rollback: antes de aplicar migração, retirar somente o delta coordenado de código; após persistência, conservar tabelas aditivas, triggers imutáveis, stage cifrado, chaves históricas, reservas e vínculos. Não apagar evidências, editar checksums ou repetir efeito desconhecido para recuperar o serviço. Nenhuma migração foi executada por este delegado.

## Consolidação nominal — 02/12/2026, candidata a8a0257

Somente leitura das provas existentes e atualização deste documento; nenhum teste, gate, serviço ou ato fiscal executado nesta consolidação. Fonte API aprovada `fb7091167d32486852bafbaea6fab1d898e8d509`; `a8a025730db06994db3d60958a47c41e7947e7a9` acrescenta apenas o checkpoint F07. API original:34 lotes/840 entradas,820 suítes e13.991 testes PASS;20 suítes/170 testes ignorados,zero falhas. Demais gates da candidata8372428 reutilizados conforme F07: delta restrito a dois testes API e checkpoint. Não converter skips em PASS nem soma de ensaios focais em gate integral. Evidências sintéticas não homologam valores tributários ou provedor real.

### Índice de provas reutilizadas

Os caminhos abaixo são relativos à raiz desta árvore; os artefatos ignorados precisam permanecer disponíveis para revisão, não são publicados automaticamente pelo commit documental.

| Referência | Caminho e conteúdo conferido |
| --- | --- |
| A | `.altan-governance/test-batches/api-mK722g/manifest.json` e `batch-N.json`; resultados do gate final, fonte fb70911. Estado/limites em `.altan-governance/e2-validation/candidate-fb70911-api-20261202/state.json` |
| P | `.altan-governance/e2-validation/final-focal/`; resultados PostgreSQL históricos nominais `pg-1.json` a `pg-15.json`, com substituição delimitada da falha de colisão `pg-2.json` por `pg-2-fresh.json` (19 PASS); `node-all.log` (207 PASS, zero skip), `node-plan.json`; consumidores e F04/F05. Preservar falha original e limites de cada suíte |
| B | `.altan-governance/e2e-evidence/e2-20261125-256d2053/browser-batch-v2-299381a5-2ce4-4a6d-b79e-5200ce6a1bca/report.json`: `PASS_BATCH_UI_RELOAD_PARTIAL_RESULTS`; T156.7/T156.2/T159.2, PA11 |
| R | Mesmo diretório da campanha: `operations-batch-v2-readback-c51f4630-c885-4b82-9578-e7bf8ec3fd85.json`, `operations-batch-v2-readback-354164e6-7cf2-42f8-9e69-b2cf3489ae5f.json`, `operations-batch-reconciliation-reconcile-e4f78407-9939-4f0b-9b5d-56b177f3a5cc.json` e `operations-batch-reconciliation-after-restart-98ef84ea-6748-4c83-98d0-4ae0c88c59db.json`: leitura durável/reconciliação/reinício sem redespacho |
| F | Campanha: `browser-factor-r-readonly-5c868ac8-9b7f-4c3e-b511-ee70685b5e9a/report.json`, PASS de confirmação fiscal F01 após recarga, exatamente uma transmissão sintética. Report de transmissão anterior FAIL preservado: esperava task done, recebeu partial por pendências documentais/contábeis; não repetir intenção |
| Z | Campanha: `accept-calculation-http-2026-12-1372ffeb-511b-4e52-831f-5f509a343354.json`, PASS HTTP/API/PG de T156.6 PA12, revisão/envelope/vínculo/replay. PA11: `browser-read-ea3cff63-4329-454e-9601-e8de8bfbb330/report.json`, `PASS_EXPLICIT_RECALCULATION_UI`; somente recálculo explícito, sem confirmar FS12/salvar/transmitir. Falha HTTP PA11 original preservada |
| T | Campanha: `retification-pa12-b60ffff6-9610-4df8-a55c-9e17cde0ab90.json`, `PASS_SYNTHETIC_RECTIFICATION`, fases reabrir/confirmar/calcular/conferência/salvar/retificar; T156.6 PA12, alteração de folha de um centavo, receita/DAS sintéticos zero. Não homologa efeitos E3 |
| H | Campanha: `browser-confirmed-history-324ad9ac-c491-415a-af0d-5041597001e4/report.json`, `PASS_CONFIRMED_HISTORY_UI_READ`, desktop/mobile/recarga; histórico já confirmado, sem novo ato fiscal. `P/history-api.json`, `history-consultas-pg.json`, `history-custody-pg-explicit-env.json` complementam contratos e persistência |
| D | `P/f04-web.json` e `f04-adapter-async.json`:23 casos distintos; `P/f04-visual/report.json`:desktop/mobile com API em memória. `P/f05-adn-pg-ready.json`:7 PASS; campanha `f05-adn-ui-1796156009302/report.json`:PASS_F05_ADN_INTEGRATION, API/PG reais e ADN simulado, recarga/erro503/STAFF403 |

A reutilização é delimitada por contrato: os testes de domínio, seleção, B31/B32 e runtime mantiveram suas fontes; a adição de histórico confirmado em `aplicacaoRespostaFs12.js` alterou projeção, não T1/T2/T3, e tem provas posteriores H. Os incrementos F04/F05 têm D. A matriz não afirma que todo artefato histórico contém fingerprint completo nem transfere prova para caminhos alterados sem correspondência. A aprovação dos gates e equivalência já revisadas permanecem no checkpoint F07.

### Matriz T156–T162 e limites de encerramento

`PASS de componente` significa exatamente o contrato exercitado, sem elevar essa prova a percurso completo de navegador ou homologação externa. `PARCIAL` identifica a parte faltante; não prova defeito funcional por ausência de ensaio.

| ID | Prova nominal e resultado reutilizável | Estado e limite concreto |
| --- | --- | --- |
| T156.1 | B/F: série completa da fixture T156.7, revisão1 e12 valores no envelope; R mantém vínculo/snapshot após reinício. A/batch-28, `selecionarSerieDeclaratoriaFs12.test.js`, série confirmada/zero/revisão obsoleta PASS | PASS no recorte de série completa da campanha Fator R PA11; não há campanha separada T156.1 de todos os cenários/PA |
| T156.2 | P/pg-9, `fs12B31.postgres.test.js`: série vazia/faltante/duplicada/extra recusada sem escrita PASS. B/R: fixture T156.2 recebe MSG_ISN_029 e retorna REVIEW por resposta causal sem redespacho | PARCIAL: recusa/completude/reconciliação comprovadas; complemento explícito de histórico parcial até sucesso final não está demonstrado por esse lote |
| T156.3 | A/batch-5, `consultarFs12.test.js`: falha/contexto trocado/ausência não viram zero PASS; A/batch-12, `OperationsCalculationService.test.js`: FS12 pendente impede coleta/reserva PASS; P/pg-8, `fs12B32.postgres.test.js`: confirmação ausente tem erro preciso PASS | PASS de guardas e HTTP/PG; percurso nominal T156.3 de informação posterior até liberação não foi identificado |
| T156.4 | P/pg-9: `opening-month series is one month...` PASS HTTP/PG; A/batch-14 `fs12B33Contrato.test.js`: aberturas novembro/dezembro e15/11 sem meses fictícios PASS; A/batch-28 seleção de zero no PA de abertura PASS | PARCIAL integrado: janela/guardas comprovadas; cálculo/transmissão de empresa nova via navegador e contraste empresa antiga/regime tardio na campanha não comprovados |
| T156.5 | P/pg-9: zero explícito, autoria servidor, revisão/replay/histórico PASS; A/batch-8 `serieManualFs12.test.js`: valores ausentes recusados e zero explícito preservado PASS | PARCIAL: zero não comprova sozinho a declaração semântica de ausência de folha; falta vínculo nominal do percurso “sem folha” com confirmação de autoria e remessa correspondente |
| T156.6 | Z: zero PA12 HTTP/API/PG PASS e PA11 recálculo explícito UI PASS; P/pg-9 autoria/revisão zero e P/pg-3 envelope congelado/B32 PASS | PASS nos recortes nomeados; PA11 HTTP antigo FAIL não é apagado. Não afirmar um único percurso completo zero→FS12→transmissão pela central em ambos PAs |
| T156.7 | B/F/R: cálculo persistido, revisão FS12, conferência/salvamento e uma transmissão sintética PA11, confirmação após recarga e sem chamada nova | PASS integrado delimitado F01. Documentos/contabilização pendentes não anulam confirmação; não é homologação do tributo real nem prova mobile da transmissão |
| T156.8 | A/batch-5 `consultarFs12.test.js`: Fator R/sem movimento não dispensam FS12; A/batch-14 `fs12B3Contratos.test.js`: false/true em11/12 PASS. P/pg-6 `prepararCalculoPgdas.postgres.test.js`: série sem Fator R/zero/vínculo PASS com payload sintético | PASS de obrigação/contratos. D usa fixture T156.8 somente para ADN: não comprova cálculo/transmissão FS12 desse cenário |
| T157.1 | A/batch-28: revisão obsoleta não substitui série confirmada PASS; P/node-all.log testes5/6: divergência T3a/T3b não sobrescreve evidência PASS; B/R: recusa causal MSG029 preservada | PARCIAL: divergência local/revisão/custódia comprovadas; MSG035/071 e divergência fiscal de série não têm prova nominal equivalente a MSG029/030 |
| T157.2 | P/pg-3: confirmação concorrente não muda revisão consumida PASS; P/pg-6: mudança durante preparo bloqueia antes de simular PASS; A/batch-12: revisão depois da prévia impede coleta/simulação PASS | PASS de guardas PostgreSQL/domínio; não ampliar para percurso visual não registrado |
| T157.3 | A/batch-12 `OperationsCalculationService.postgres.test.js`: alteração de receita invalida confirmação, recálculo e nova conferência sem transmissão PASS; P/node-all.log teste142: mudança de receita/preparo não promove revisão antiga PASS | PASS PostgreSQL/contrato; mantém requisito de dados completos, não autoriza novo despacho implícito |
| T157.4 | P/node-all.log teste104: dois processos B31 Serializable/T2 ReadCommitted esperam/lêem nova revisão; teste141: B31 nova entre reserva/T2 invalida anterior PASS | PASS de barreira entre processos no componente real, sem alegar campanha completa de UI concorrente |
| T158.1 | P/pg-6: resposta tardia após revisão nova não grava snapshot/vínculo PASS; P/node-all.log teste134: nova B31 impede promoção e preserva custódia T3a PASS | PASS de persistência/guardas. Não é autorização para descartar retorno fiscal ou retransmitir |
| T158.2 | R: resultado desconhecido permanece após dois reinícios/recarga, reconciliação não envia; P/node-all.log113/133/137: processo encerrado, stage recuperado/importado por novo processo, replay sem HTTP PASS | PASS no recorte de reinício de processo e recuperação sintética. Não comprova pane de SO/energia; `pa11-restart-readonly-verify-20c09788-5078-44e7-8c2b-4dda5cd5215f.json` declara ausência de baseline PG pré-stop. Encerramento manual de resultado inconclusivo exige prova própria e não pode ser inferido daqui |
| T159.1 | P/node-all.log104/109/133/136: processos independentes na coordenação/importação/promoção/encerramento explícito; P/pg-3: duas conexões não duplicam vínculo PASS; A/batch-13 `fs12ComandoCustodia.postgres.test.js`: cadeia/replay/imutabilidade/rollback/isolamento PASS | PASS de componentes concorrentes. Não confundir dois processos de importação sem HTTP com duas sessões de navegador disputando transmissão |
| T159.2 | B/R: T156.7 CALCULATED, T156.2 REVIEW, T159.2 UNCERTAIN, um SIMULAR/despacho por empresa, persistência após reload/restart, sem reenvio | PASS integrado do lote sintético PA11. Não repetir requests antigos ou arquivos once; não homologa provedor real |
| T160 | T: intenção explícita, reabertura motivada/revisão/cálculo/conferência/custódia e retificação uma vez; P/pg-3 histórico/envelope imutável PASS | PASS sintético delimitado PA12. Receita/DAS zero e folha+1centavo não cobrem efeitos financeiros/contábeis E3, DAS pago, mês fechado ou sucessivas retificações |
| T161 | A API integral PASS; verdes F07 reutilizados; B/F/H/D navegação/recarga local e ACL; P207 Node e PostgreSQL nominal abaixo, rollback/reinício | PARCIAL da matriz completa: há provas integradas relevantes e gates encerrados, mas não um percurso completo para cada cenário acima; fronteiras fiscais simuladas e20 suítes ignoradas no perfil API. Não declarar cobertura opcional integral |
| T162 | Consolidação das pendências E1 abaixo e referências B/F/Z/H/D/P/A | PARCIAL: lote/FatorR/provas locais avançaram; Simples externo e recortes nominais restantes não são encerrados por contagem global de testes |

### Pendências E1 reconciliadas

| Pendência | Situação na candidata e prova | Continuidade delimitada |
| --- | --- | --- |
| Cálculo em lote persistido | Encerrado no recorte sintético PA11 por B/R, com sucesso/rejeição/incerteza, banco real e recarga | Não repeti-lo para atualizar descrição de PR |
| Fator R diretamente em Operações | Encerrado no recorte F01/B/F; folha/revisão e transmissão sintética confirmadas | Homologação numérica/provedor real separada |
| Zero/sem folha diretamente em Operações | Zero tem Z e contratos API/PG; “sem folha” não é sinônimo de valor zero | Preservar limite T156.5 e não anunciar jornada completa de zero/sem folha como homologada |
| Simples com apuração externa | P/pg-4 prova documento causal durável/isolamento; A/batch-12 testa conclusão externa de **Presumido**, não Simples; H mostra histórico da própria transmissão confirmada | Falta prova nominal Simples externo→Operações→recarga→ações disponíveis, com origem externa sem autoria fictícia ou redespacho. Permanece E2 |
| Navegador/API/banco e reinício | B/F/H/D/R e P provam recortes locais; fixtures identificadas e fronteira fiscal simulada | Não estender às linhas sem campanha; reinício de processo não é falha de energia |
| PostgreSQL antes ignorado | P/pg-1:16; pg-2-fresh:19; pg-3:11; pg-4:6; pg-5:4; pg-6:6; pg-7:2; pg-8:7; pg-9:14; pg-10:12; pg-11:10; pg-12:8; pg-13:8; pg-14:8; pg-15:1, todos PASS nos resultados nominais. A/batch-12 CalculationService10, batch-13 custódia2 também PASS no gate final | São provas separadas reutilizadas, não cobertura opcional ativada no gate final. Preservar falha original pg-2 e não somar reexecuções como casos novos |
| Provedor fiscal real/permissões produtivas | Não comprovados pelas fixtures locais | Homologação específica autorizada; não é aprovação implícita por merge/CI |

### Decisão de integração sustentada por esta matriz

Os gates locais aprovados sustentam a preparação dos PRs e não precisam ser repetidos por esta alteração documental. A disponibilização pode ser planejada apenas com os recortes comprovados e guardas preservadas; esta matriz não concede autorização de publicação nem declara encerramento integral da E2. Antes de afirmar atendimento completo da seção38, resolver os vínculos nominais faltantes de histórico parcial/complemento, abertura, sem folha, divergência fiscal e Simples externo, além do procedimento operacional de inconclusivo quando alegado. Ausência de prova não autoriza nova funcionalidade por inferência: o Principal decide o menor complemento de evidência necessário, sem repetir a regressão inteira por rotina.

E3,2027,provedor real e permissões produtivas continuam separados conforme autoridade original. Não iniciar novas funcionalidades/layout nesta consolidação. Impacto operacional nulo; rollback documental consiste em retirar somente esta consolidação, preservando todos os relatórios e falhas históricas. Revisão independente desta matriz cabe ao Principal antes de inclusão na candidata de integração.

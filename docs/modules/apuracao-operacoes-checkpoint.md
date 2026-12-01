# Checkpoint — Apuração em Operações

Atualizado em 25/11/2026. Entrega incremental, sem aprovação integral da E2 ou de produção.

## Incremento concluído

- Operações mantém o imposto do cálculo transmitido quando há prova causal autenticada, B32/B33 e snapshot correspondente. Histórico somente de leitura não autoriza novo despacho.
- Confirmação fiscal permanece visível com pendência documental. Registro externo fica desabilitado quando a própria transmissão já está confirmada.
- Modal reconhece a resposta causal E2 aninhada, preserva retorno legado até PA10/2026 e recusa confirmação incompleta/2027.
- Impacto: cumprimento de R01/R02/R19/R22 e seção38; nenhuma nova regra operacional. Proteções fiscais, pagamento e contabilidade preservadas.

## Validação reutilizável

Evidências locais em `.altan-governance/e2-validation/final-focal/`:

- `history-api.json`: 35 aprovados, 2 condicionais ignorados; esses dois foram executados em `history-consultas-pg.json` (23 aprovados na suíte completa).
- `history-web.json`: 69 aprovados; `transmission-ui-contract.json`: 14 aprovados.
- `history-custody.json`: 21 aprovados e 2 recusados por configuração de ambiente; `history-custody-pg-explicit-env.json`: os 2 aprovados com URLs explícitas iguais, sem alterar testes.
- Navegador/API/PG reais, provedor fiscal simulado: `e2e-evidence/e2-20261125-256d2053/browser-confirmed-history-324ad9ac-c491-415a-af0d-5041597001e4/report.json` aprovado em desktop/mobile antes/depois de recarga.
- Revisões delimitadas existentes: `review-confirmed-history-static.json` e `review-transmission-ui-contract-static.json`; não repetir sem mudança relevante.

## Cálculo em lote — validação funcional concluída em 25/11/2026

Implementação existente validada sem nova alteração produtiva: Calcular abre a prévia individual; Calcular selecionadas e Confirmar cálculo processam cada empresa com identidade própria. Sucesso parcial não é perdido quando outra empresa falha. Não há mudança de regra operacional; R01/R02/R19/R20/R22 e seção38 preservadas.

Campanha sintética `e2-20261125-256d2053`, PA11/2026, casos T156.7/T156.2/T159.2. A preparação anterior foi concluída: prova de zero despachos nas tentativas antigas, histórico PA10 pela API com `somenteDocumentos:true`, correção somente da classificação sintética para o CNAE existente. Requests antigos REVIEW e FS12 revisão1 preservados. Não repetir esses pedidos nem apagar os arquivos `.once.json`.

Resultado: T156.7 CALCULATED com snapshot/vínculo FS12; T156.2 recusa MSG_ISN_029 recuperada para REVIEW pela evidência causal; T159.2 permanece UNCERTAIN/DESCONHECIDA, bloqueada para repetição. Exatamente um comando SIMULAR e um despacho por empresa, sem transmissão real. Recarga da interface e dois reinícios da API preservaram os resultados; reconciliação não gerou chamadas adicionais ao provedor.

Evidências no diretório da campanha:
- `browser-batch-v2-299381a5-2ce4-4a6d-b79e-5200ce6a1bca/report.json`: PASS, lote e recarga por navegador/API/PG reais.
- `operations-batch-v2-readback-c51f4630-c885-4b82-9578-e7bf8ec3fd85.json` e `operations-batch-v2-readback-354164e6-7cf2-42f8-9e69-b2cf3489ae5f.json`: PASS, custódia/envelope/FS12/snapshot e preservação após reinício. A ordem de referência está no campo previousEvidence do segundo relatório.
- `operations-batch-reconciliation-reconcile-e4f78407-9939-4f0b-9b5d-56b177f3a5cc.json` e `operations-batch-reconciliation-after-restart-98ef84ea-6748-4c83-98d0-4ae0c88c59db.json`: PASS, recusa causal e desconhecido preservados sem reenvio.
- `.altan-governance/e2-validation/final-focal/batch-api.json`: 47 testes aprovados (CalculationService/Recovery).
- `.altan-governance/e2-validation/final-focal/batch-web.json`: 32 testes aprovados (Batch/Recovery/Selection). Nenhuma suíte integral executada.

Falhas de preparo preservadas: primeira inicialização da API não ficou pronta; segunda inicialização aprovada. Uma chamada do verificador foi recusada antes de ação por caminho ausente; corrigido o nome do artefato. Nenhuma delas repetiu cálculo fiscal. Provedor simulado: valores não homologam tributação nem comprovam prontidão produtiva.

## F01 — conferência visual e transmissão Fator R, 25/11/2026

Validação delimitada pelo Coordenador Geral sobre 80e859f, sem alteração funcional. T156.7/PA11: cálculo persistido aberto na central, revisão visual, Salvar (fechar), confirmação explícita da competência e uma transmissão ao provedor simulado. FS12 revisão1 e seus 12 valores conferidos no envelope; comando TRANSMITIR ligado ao cálculo original, resposta200 e vínculo causal persistidos. Nenhuma repetição do lote ou dos 79 testes.

Evidências na mesma campanha:
- `browser-factor-r-transmission-800295dd-0f12-40c2-864d-60ea73af035f/`: capturas da revisão, confirmação e resultado. Report FAIL preservado: roteiro esperava task done, mas recebeu partial após confirmação fiscal. Não executar transmit.mjs novamente; arquivos factor-r-ui-*.once.json preservados.
- `browser-factor-r-readonly-5c868ac8-9b7f-4c3e-b511-ee70685b5e9a/report.json`: PASS, leitura PG/API e navegador, confirmação após recarga, exatamente uma transmissão e nenhuma chamada ao provedor durante recarga. Verificador exige task partial, confirmada true e pendências DOCUMENTOS/CONTABILIZACAO, com guia/extrato skipped porque a resposta simulada não foi configurada. Evidência anterior somente leitura também preservada.
- Comando fiscal `ba2aa030-537b-4d64-84e2-40407787149e`; tarefa `4c5d8274-d861-455b-9611-aba43cd2c30c`. Cenários REVIEW/UNCERTAIN anteriores não foram repetidos. PG57514 intocado.

Limites: conferência visual e salvamento explícitos comprovados; conferência ADN não executada, snapshot.conferenciaStatus permanece nulo. Não certificar conferência ADN nem homologação tributária/produção. Não há achado que justifique alteração funcional neste ensaio. Necessidade de conferir ADN pela central deve voltar ao coordenador para delimitação antes de implementar. Documentos/contabilização reais e mobile não validados por F01.

Impacto operacional: nenhum; apenas checkpoint e artefatos locais. CI de 80e859f informada pelo coordenador: governança falhou por change record ausente, item C04 sob responsabilidade dele; sem alteração de gates. Descrições PR318/319 ainda mencionam lote pendente e precisam atualização pelo responsável; nenhum comentário publicado neste incremento.

## F03 — escopo ADN delimitado (somente leitura), 25/11/2026

Base e117715. Requisito necessário: conferência explícita do contador e estados fiéis (R02/R19/R22, seções34/38); cálculo não confirma conferência nem transmite. Conferência do contador, comparação de notas ADN e conferência de transmissão SERPRO são ações distintas. O roadmap histórico `docs/robustez-nfse-adn.md` prevê comparação de chaves antes do fechamento; sua marcação antiga de fases pendentes não substitui a implementação atual nem as decisões posteriores. Não foi validada legislação externa neste passo.

Achado F01: `conferenciaStatus=null`, `conferidaEm=null` e `conferenciaResultado=null` significam ausência de conferência ADN registrada. Salvar confirmou o cálculo local; a resposta causal confirmou transmissão. Nenhum dos dois preenche esses campos. `FechamentoService.js:1014/1040` bloqueia fechamento quando divergente, não exige ok universal; PA11 exige estado fechada para transmitir (`:1154`). Não classificar o null isolado como falha de transmissão ou homologação ADN.

Reuso concreto: `POST /firm/companies/:id/fechamento/:competencia/conferencia`, `apuracaoV2.js:758`, ACCOUNTANT, backgroundRoute; chama `ConferenciaAdnService.conferirCompetencia`. GET fechamento já entrega snapshot (`FechamentoService.js:559`). Central: `OperationsFiscalWorkspace.jsx`; adapter real ainda não expõe essa rota. Não usar conferirApuracao nem conferirTransmissaoFechamento como substitutos: são contratos diferentes.

Menor incremento proposto ao principal/controlador: adicionar adapter explícito para a rota existente e seção “Conferência de notas ADN” na central, exibindo não realizada/ok/divergente/não conferível, instante, faltantes e motivo; botão sob permissão, trava durante execução, confirmação explicando consulta e possíveis atualizações de cancelamentos comprovados. Abrir/recarregar não consulta ADN. Após ação, reler snapshot/aptidão, informar persistido false como não salvo e descartar retorno de outra empresa/PA. Não calcular, fechar, transmitir ou marcar etapa Confirmada automaticamente. Preservar o estado fiscal confirmado e bloqueios existentes.

Risco concreto do reuso: o serviço não é apenas leitura; cancelamentos comprovados atualizam notas e registram pendência, dentro de transação serializável/CAS, respeitando mês contábil fechado. Cancelamento pode tornar cálculo antigo obsoleto; a UI deve orientar revisar, sem recalcular. Scan atual aceita apenas company_a1, mesmo havendo política de representação em seção35: ampliar procuração não faz parte deste incremento; expor NO_COMPANY_CERT como não conferível, nunca sucesso. Sem comparação pode permanecer receita faltante/cancelada não identificada; isso justifica visibilidade e ação, não autoriza inventar bloqueio universal.

Hipótese não aprovada: tornar ADN ok obrigatório para toda transmissão, inclusive empresas não conferíveis, ou equiparar revisão visual a ADN. Não há bloqueio de decisão de negócio para expor o fluxo existente; mudar essa política exigiria decisão própria. Uma divergência conhecida continua bloqueio real de fechamento. Revalidação de divergência surgida depois do fechamento precisa teste focal antes de afirmar cobertura; não foi diagnosticada nem corrigida neste passo.

Aceite mínimo futuro: adapter/identidade; zero consulta ao abrir; clique único; retorno tardio; null/ok/divergente/não conferível/erro com estado persistido após recarga; cancelamento invalida contexto sem despacho automático; mês fechado preservado. Reutilizar suítes `conferenciaAdn.test.js`, `conferenciaAdn.postgres.test.js` e `adnContratosRota.test.js` (inspecionadas, não executadas nesta etapa), acrescentando apenas testes da integração visual e contratos tocados. Ensaio local novo e isolado; não reutilizar T156.7 para nova transmissão.

Entrega F03: diagnóstico delimitado/escopo, nenhum progresso funcional novo, teste ou chamada externa. Lote, transmissão F01 e 79 testes não repetidos; duas buscas locais ajustadas por glob/caminho inexistente, sem repetir investigação geral. Sem intervenção humana necessária para esse escopo; principal encaminha implementação/controlador. C04 permanece conhecido (change record ausente), sem mudança de gates. Tokens indisponíveis; nenhuma métrica estimada. Sessão pode continuar objetivamente. Nenhum impacto operacional, push, merge ou deploy.

## Próximo incremento

Coordenador: avaliar evidências F01 e delimitar conferência ADN pela central, caso exigida; separar recuperação documental/contábil do resultado fiscal confirmado. Não repetir lote ou transmissão de T156.7. E3, 2027, provedor real e permissões produtivas permanecem fora desta entrega. PR319 depende da base PR318; sem merge/deploy. Código funcional mantido em ef2724e e na base 424d0588; este incremento encerra a validação integrada e atualiza somente este checkpoint.

## Estado de execução e limites

- Controlador `runs/2026-11-25T15-16-43-581Z-4fa57639` interrompido pelo Principal enquanto aguardava complementares, conforme nova orientação incremental. Nenhum gate integral foi iniciado/aprovado neste run; journal e evidências preservados.
- Servidores sintéticos encerrados; PG54661 e bancos preservados. Nunca usar PG57514, reservado ao chat Comunicação.
- Três revisores/executores nativos atingiram limite de uso; não contabilizar suas tarefas incompletas como aprovadas.
- Regressões integrais ficam para integração. Homologação com provedor real, permissões produtivas, E3 e 2027 continuam pendentes. Nenhum merge, deploy ou ato fiscal real autorizado.
- Método atual: diagnóstico reaproveitado, escopo limitado, testes focais e revisão proporcional. Relato curto com funcionalidade, arquivos, testes, pendências, próximo incremento e PR/commit.

## F04 — integração delimitada ADN em Operações, 25/11/2026 (implementação; validação pendente)

Sobre F03/3b035fe, adapter `conferirNotasAdnFechamento` reutiliza o POST existente e o acompanhamento de tarefas, sem novos parâmetros ou backend. OperationsFiscalWorkspace exibe resultado salvo, data em Brasília, faltantes quando comparáveis, motivo e erros; exige permissão e confirmação nominal da consulta e dos possíveis cancelamentos comprovados. Não consulta ao abrir/recarregar. Trava de clique único e contexto por empresa/PA/API; após resposta ou erro relê snapshot e aptidão. `persistido:false` não anuncia resultado salvo. Cancelamentos orientam revisão; confirmação fiscal e pendências continuam separadas. Não fecha, calcula, transmite, confirma contador nem cria exigência universal de ADN positivo.

Contratos/donos: Fiscal conserva rota ACCOUNTANT, comparação/cancelamentos, transação e proteção do mês fechado; Operações consome snapshot/aptidão; Web adiciona adapter/apresentação, sem escrita direta ou ampliação de procuração/company_a1. Aplicam-se R01/R02/R06/R19/R20/R22/R26 e seção38. Domínios atribuídos pelo controlador: documentation, operations, portal e web; nenhum arquivo do portal cliente alterado. Rollback: retirar somente adapter/seção/testes deste incremento; nenhum dado ou schema foi modificado.

Evidência efetiva do executor: hash operacional conferido (99a27e4a2191f8243cffa662e18074ea92216bb4cad4ec0b08caa42d650cb745); `git diff --check` aprovado. Criados testes focais de adapter, estados persistidos, ausência de consulta na abertura/cancelamento, permissão, clique único, persistido false, resposta vazia, erro/mês fechado, troca empresa/PA e cancelamento com aptidão obsoleta sem despacho. São testes com dublês sintéticos, ainda NÃO executados: `npm test --workspace=@contabilidade/web -- --runInBand --runTestsByPath src/api/real/__tests__/conferenciaAdnContrato.test.js src/features/operacoes/__tests__/OperationsFiscalWorkspace.test.jsx` foi bloqueado antes do Jest por `EPERM: lstat C:\Users\yagoa` no Node. `node scripts/governance/check.mjs plan --base 3b035fe` encontrou o mesmo bloqueio. Nenhuma permissão/gate alterado para contornar.

Próximo passo do controlador/principal: executar os testes focais no ambiente autorizado, validar navegador desktop/celular e obter revisões independentes de domínio/técnicas/UI/UX/sistêmica conforme risco. Proteção PostgreSQL, cancelamento real do serviço e autenticação da rota não são comprovados pelos dublês da UI; reutilizar evidências anteriores válidas ou executar somente a prova focal necessária em banco descartável autorizado. Nenhuma aprovação de revisor, homologação real ou conclusão E2 alegada. Não repetidos lote, 79 testes ou transmissão F01/T156.7. PG57514, bancos/evidências, .once.json, run interrompido e coordenação preservados; C04 fica com o principal. Sem commit, push, merge, deploy, migração ou ato externo.

### F04 — validação focal concluída em 01/12/2026

Reutilizado `final-focal/f04-web.json`: 22 testes PASS (adapter e OperationsFiscalWorkspace), sem alteração do código produtivo após essa prova. Acrescentado teste do adapter respond-async: 202 → tarefa running → done, mesma tarefa e um único POST com chave de idempotência. `final-focal/f04-adapter-async.json`: 2 PASS, sendo 1 caso anterior reexecutado e 1 novo; total distinto F04 = 23, não 24. Nenhum teste do lote/79/F01/T156.7 repetido.

Prova visual isolada `final-focal/f04-visual/report.json`: PASS em 1440x1000 e 390x844, componente real e estilos App/Operações com API em memória. Capturas confirm/result inspecionadas: confirmação e consequências legíveis, controles visíveis, sem overflow horizontal; abertura zero chamadas e confirmação uma chamada da fixture. Não é prova de backend/PG, shell completo, provedor ou autenticação reais. Falha visual inicial preservada em report-initial-timeout.json: middleware da fixture retornava404. Corrigido somente servidor de ensaio. Runtime antigo ausente/EPERM no Node do sistema resolvido usando Node e Playwright do bundle atual com permissões normais, sem alteração de segurança; nenhum dado fiscal acessado.

Parecer estático independente sem achado impeditivo informado pelo coordenador; não convertido em aprovação de testes ou visual. Gate integral do run2026-11-25T20-29-50-977Z-d7b47d0e permanece NÃO APROVADO: API sem URLPG descartável (24 suítes/1600 PASS; uma suíte não iniciou); Web interrompida pelo principal. Não reexecutados gates nem modificado runtime/governança. C04 change record/descrições PR permanece com principal. E2/produção não certificadas.

Entrega funcional F04: integração explícita ADN na central com estados/erros e confirmação, validada proporcionalmente no frontend. Sem nova correção funcional nesta validação. Cinco arquivos F04 delimitados: realApi.js, OperationsFiscalWorkspace.jsx, seus dois arquivos de testes e este checkpoint. Servidor de fixture encerrado, PG57514 intocado. Commit somente local, sem push/merge/deploy. Próxima ação: principal regularizar C04 e decidir integração/prova focal de backend conforme evidências disponíveis. Nenhuma intervenção humana adicional requerida; tokens indisponíveis. Sessão pode continuar objetivamente.

## F05 — integração ADN API/PostgreSQL concluída, 01/12/2026

Base funcional F04/0f2c13c, sem mudança produtiva. Prova integrada do componente real OperationsFiscalWorkspace + adapter real + API e PostgreSQL16 locais + provedor ADN simulado. Montagem isolada do componente, não navegação pelo shell inteiro. Fixture nova T156.8/PA12, snapshot aberto sintético sem prova de cálculo e conjunto de notas explicitamente vazio; não alterou nem repetiu lote, F01/T156.7 ou requests incertos.

Provas novas:
- `e2-validation/final-focal/f05-adn-pg-ready.json`: 7 PASS da suíte existente conferenciaAdn.postgres.test.js — duas conexões/retorno tardio, SQL/JSON null, cancelamento e pendência sem duplicação, rollback após erro, mês fechado preservando lançamentos e ausência de snapshot sem fabricação. PostgreSQL real; certificado/cliente/parser isolados por mocks nessa suíte.
- `e2e-evidence/e2-20261125-256d2053/f05-adn-ui-1796156009302/report.json`: PASS_F05_ADN_INTEGRATION. Ação explícita pela central retorna e persiste ok; recarga conserva snapshot inteiro sem consulta ADN; novo pedido explícito com provedor503 persiste nao_conferivel, limpa conferidaEm e preserva evidência anterior ok; UI exibe erro. STAFF recebe403 pela rota real, sem chamada ao provedor. Dois POSTs da UI, nenhum comando fiscal FS12. Provedor registrou 1 leitura de sucesso e 4 tentativas de leitura na falha (retry interno existente), não quatro intenções UI nem transmissão.

Falhas/preparo preservados: banco54661 estava desligado; pg_ctl inicial falhou no formato dos argumentos; PostgreSQL iniciou e recuperou WAL automaticamente. Primeira suíte falhou por indisponibilidade, registrada em f05-adn-pg-unavailable.json; repetição delimitada somente após ready. Fixture inicialmente sem idempotencyKey sofreu rollback, log f05-setup-error.log. Primeiro ensaio UI `f05-adn-ui-1796155934767` foi corretamente recusado por CERT_CNPJ_MISMATCH, sem consulta externa; certificado sintético corrigido para CNPJ da própria fixture (f05-certificate-correction.json), sem alterar guarda. Artefatos once preservados; não reaplicar setup nem repetir pedidos como retomada automática.

Cobertura reutilizável para candidata: F04 23 testes frontend e desktop/mobile; F01 confirmação fiscal/FS12 e recarga sem duplicação; lote/79 e provas de custódia/reinício do checkpoint. F05 acrescenta integração ADN e atomicidade PostgreSQL; não reexecuta essas provas anteriores, estática ou gates integrais. Não certifica exatidão fiscal, ADN real, procuração, cancelamento ponta a ponta pelo XML real ou produção. E3/2027 seguem separados. Nenhum defeito funcional novo constatado neste escopo.

Próximo: principal consolidar candidata E2 e C04 (change record, descrições/dependências PR317/318/319), concentrando gates integrais na revisão final. Gate API anterior sem URLPG e Web interrompido continuam não aprovados; PASS focal não os substitui. Atualização apenas deste checkpoint e artefatos locais ignorados, sem alteração de governança/coordenação. Servidores próprios encerrados, PG54661/bancos preservados e PG57514 intocado. Sem push/merge/deploy/ato fiscal real; nenhuma intervenção humana nova necessária. Tokens indisponíveis; incremento3/5 permanece uma única entrega F05.

## F02 — rodada única de integração da candidata 8372428, 01/12/2026

Candidata testada: 83724288943e11e65f800d1ca7579148e5bd517b, sem alteração durante gates. Evidências completas em `.altan-governance/e2-validation/candidate-8372428-20261201/` (state.json e stdout/stderr por gate). Banco novo exclusivo `altan_e2_candidate_20261201_governance_test`, loopback54661, 216 migrações aplicadas; DATABASE_URL/ALTAN_GOVERNANCE_TEST_DATABASE_URL/TEST_CICLO_PG_URL/TEST_OPERATIONS_PG_URL apontaram para ele antes da execução. Bancos anteriores e PG57514 preservados. Ambiente sem credenciais produtivas, testes com mocks; nenhum controlador de IA relançado.

Resultados do catálogo vigente, uma execução por gate, limites originais:
- check.mjs check --base424d0588: PASS estrutural C04, não certifica aprovação humana/testes.
- governance-engine: PASS,88 testes incluindo run-jest-batches.test.mjs,31,94s.
- API: FAIL,294,17s, sem timeout global. 840 suítes descobertas; fail-fast no lote1 com24 suítes PASS/1FAIL,1157 testes PASS/2FAIL. Manifest `test-batches/api-bImZDT`, batch-1.json/stderr.log. Restantes não executadas; não somar parciais como integral.
- Web: PASS,607 suítes/7215 testes,828,96s, manifest `web-7D7SML`.
- Portal: PASS,102 suítes/1610 testes,210,69s, manifest `portal-cliente-web-0GvMx3`.
- Web build e Portal build: PASS,27,98s/5,67s; aviso não bloqueante de tamanho de chunks Web preservado.

Não houve dispensa por equivalência CI: política não forneceu autorização suficiente para substituir protocolo local, então seis gates aplicáveis foram executados. data-postgres não foi selecionado pelo mapa deste diff (sem domínio data); provas F05 continuam registradas separadamente. Nenhum gate/timeout/assertion alterado.

Achado focal API (sem correção ou repetição): em `OperationsCalculationService.postgres.test.js:83`, caso cache RBT anterior=false excedeu5000ms (5007ms). Caso seguinte “base RBT sem extrato completo...” falhou P2002 em `:29`, que usa CNPJ constante12345678000199 em toda fixture. O caso cache=true anterior passou2628ms; casos posteriores E1/HTTP também passaram. Banco foi criado vazio nesta rodada, sem seed/reuso anterior. A fixture usa UUID para entidades mas CNPJ fixo, cleanup assíncrono no finally(:34); Jest não cancela a promise ao estourar timeout. Sequência e código são compatíveis com sobreposição de fixture ainda pendente após timeout, não prova de contaminação antiga. Não foi reproduzida colisão determinística em execução sem timeout; causa da lentidão permanece inconclusiva. Consulta diagnóstica inicial usou nome SQL de tabela inexistente e não alterou dados.

Menor correção proposta ao principal: limitar ao teste PostgreSQL a identidade fiscal única por fixture, propagada coerentemente ao Company/PortalClient e dublês de coleta; revisar término/cleanup de trabalho pendente para não interferir no caso seguinte. Isso trata isolamento, não comprova solução do timeout original. Antes de nova integral, validar os casos afetados em banco novo e identificar a fase lenta por evidência focal; não aumentar5000ms, não reduzir assertions nem alterar regra produtiva sem achado próprio. Nenhum desses ajustes foi implementado nesta rodada.

Consolidação por referência, sem investigação nova: `apuracao-e2-pendencias-2027-e3.md` mantém matriz nominal T156–T162; este checkpoint registra provas aceitas de lote/falhas parciais, F01 FatorR/FS12, F04 frontend e F05 ADN/atomicidade. Reutilizar os artefatos correspondentes enquanto a fonte pertinente permanecer equivalente. Não converter linhas nominais ainda sem evidência explícita em PASS por sucesso de suítes: zero/sem folha/abertura e demais casos T156/T157/T158/T159/T160 precisam do vínculo específico de evidência na consolidação pelo principal. Simples externo, recuperação inconclusiva, matriz completa e demais pendências não são declarados encerrados aqui. E3/2027/provedor real/permissões produtivas permanecem fora desta rodada.

Estado final: candidata NÃO APROVADA por API; gates restantes PASS preservados. Condição para recomendar push como candidata validada: resolver o achado focal, obter aprovação técnica aplicável e API integral PASS da revisão correspondente; conferir equivalência dos gates já verdes e registro/PRs317/318/319 pelo principal. Qualquer push requer nova autorização expressa; publicação de rascunho bloqueado só se autorizada como tal, sem alegar aprovação. Commit posterior é exclusivamente este checkpoint, não muda a candidata testada nem C04. Nenhuma bateria ativa ao encerrar; bancos/logs preservados. Sem push/merge/deploy, alteração funcional ou E3. Tokens indisponíveis; nenhuma intervenção humana operacional exigida para comandos, principal recebe a decisão técnica.

### F02 — correção focal de isolamento preparada para revisão, 01/12/2026

Alterado somente `OperationsCalculationService.postgres.test.js`: CNPJ sintético por fixture (prefixo99, componente aleatório e dígitos verificadores), compartilhado coerentemente por Company, PortalClient e dublês de coleta/recoleta. Retirado CNPJ constante e divergência entre identidades dos dois cadastros. Nenhuma assertion, timeout, gate, regra ou código produtivo alterado; cleanup e guardas existentes preservados. Impacto operacional nulo.

Banco novo `altan_e2_fixture_20261201_governance_test` em54661,216 migrações, sem reutilizar banco da falha; log fixture-migrations.log. `e2-validation/final-focal/fixture-isolation.json`:10/10 PASS na suíte afetada, fonte final sem instrumentação. Cache=true1202ms; cache=false641ms; RBT incompleto176ms; maior caso3874ms, abaixo do limite original5000ms.

Investigação focal adicional, justificada pela causa ainda desconhecida: instrumentação temporária somente no teste, com marks após seed/prévia/execução/readback-auditoria/confirmação/replay/liberação. `fixture-phase-profile.json` e `.log`:3 casos PASS,7 não selecionados, sem ampliar limites. Sem cache: seed8ms,prévia30ms,execução460ms,readback/auditoria49ms,confirmação85ms,replay11ms,liberação/recusa122ms,total medido765ms. Com cache: execução560ms,total1291ms; RBT incompleto257ms. Não reproduziu timeout; execução foi maior fase nesta amostra, não prova causa dos5007ms anteriores. Sem conclusão de desempenho sob carga. Tempo de seed da fixture externa/cleanup não está incluído nos marks internos; durações Jest são independentes.

Instrumentação removida e fonte final conferida por hash igual ao backup pré-perfil. Cópias ignoradas fixture-fixed-before-profile.js/fixture-profile-source.js preservam auditoria. As3 repetições focais não contam como novos casos; nenhuma nova integral iniciada. Falha API anterior permanece válida, não convertida em PASS por este resultado. Gates verdes de8372428 permanecem reutilizáveis por ausência de delta produtivo/Web/Portal/governança; novo diff restringe-se a teste API e checkpoint.

Encaminhamento: revisão independente do diff antes de autorizar nova API integral, conforme principal. Não alegar que identidade única resolve a lentidão; resolve a colisão compartilhada da fixture. Sem alteração produtiva necessária encontrada nesta amostra. Nenhum push/merge/deploy, PG57514 intocado, bancos/evidências preservados. Tokens indisponíveis; nenhuma intervenção humana operacional necessária.

### F02 — repetição API autorizada sobre f8efc8f, 01/12/2026

Revisão independente comunicada pelo principal aprovou delimitadamente a correção da fixture; timeout histórico segue inconclusivo. Executado somente api-regression do catálogo, candidata f8efc8f030f72f2d2d79ff8885e2a4828c7c78b2, sem delta durante execução, limites originais 1200000ms externo. Banco novo exclusivo altan_e2_api_f8efc8f_governance_test em127.0.0.1:54661, migrações aplicadas, quatro variáveis PG configuradas para ele; nenhum teste anterior ativo. PG57514 e bancos anteriores preservados.

Resultado FAIL, exit1 em355301ms, sem timeout global (20:49:11Z–20:55:06Z). Manifest test-batches/api-noOZKk; fail-fast no bloco12, 300/840 suítes alcançadas:297 PASS,1 FAIL,2 ignoradas;6176 testes PASS,1 FAIL,35 ignorados. Restantes não executados; isso não equivale a API integral aprovada. A suíte OperationsCalculationService.postgres.test.js não foi alcançada nesta ordenação; permanecem válidas suas provas focais10PASS e perfil3PASS, sem alegar aprovação integral dela nesta rodada.

Bloqueio concreto fora da correção: CicloAcompanhamentoGuiasService.postgres.test.js:9 exige TEST_CICLO_PG_URL literalmente igual a postgresql://altan_test@127.0.0.1:54661/altan_rotinas_governance_test e NODE_ENV=test. O banco descartável novo foi recusado antes da criação de PrismaClient, com mensagem Somente o banco descartável autorizado. Não é evidência de regressão funcional de Apuração. Não acessar/recriar o banco nominal automaticamente, não flexibilizar a guarda nem remover a variável para pular a prova. Próximo encaminhamento ao principal: compatibilizar ambiente descartável exclusivo com a restrição nominal, verificando propriedade/disponibilidade antes de qualquer uso, e autorizar a validação necessária. Não houve repetição ou correção automática após FAIL.

Evidências: .altan-governance/e2-validation/candidate-f8efc8f-api-20261201/state.json e api.stdout.log/api.stderr.log; test-batches/api-noOZKk/batch-12.json e stderr correspondente; migrações em e2-validation/final-focal/api-f8efc8f-migrations.log. Manifest final failed mantém o último bloco como running; resultado JSON do bloco e exit1 do driver comprovam término, ausência de processos próprios conferida. Gates verdes de8372428 preservados por equivalência: delta até f8efc8f somente teste API/checkpoint. Nenhuma prova F01/F04/F05/lote repetida. Candidata continua NÃO APROVADA, C04/integração com principal. Apenas checkpoint atualizado, sem impacto operacional, sem novo commit nesta falha e sem push/merge/deploy. Janela liberada; tokens indisponíveis.

### F02 — preparação de ambiente e limite de retomada, 01/12/2026

Checkpoint da falha commitado isoladamente em4cff8afcece97af0b3748d7d8b4bdf8ef7543588. Nenhum teste novo. Inventário estático das840 entradas do manifest api-noOZKk encontrou57 arquivos com referências PG/guardas (inclui mocks), preservado em e2-validation/final-focal/pg-catalog-guards.json. Readiness em pg-environment-readiness.json: banco próprio da tentativa responde em127.0.0.1:54661, PostgreSQL160015,216 migrações; isto comprova conexão/schema, não compatibilidade de todas as guardas.

Perfil anterior: NODE_ENV=test e DATABASE_URL/ALTAN_GOVERNANCE_TEST_DATABASE_URL/TEST_CICLO_PG_URL/TEST_OPERATIONS_PG_URL apontando para o banco novo. ALTAN_TESTE_POSTGRES, ALTAN_ADN_TESTE_POSTGRES16 e ALTAN_P0_DATABASE_URL estavam ausentes: registrar suas seleções condicionais como não cobertas, nunca como PASS. Para as guardas nominais ativas desse perfil, as quatro URLs precisariam apontar para altan_rotinas_governance_test em54661 (usuário sintético altan_test), não apenas TEST_CICLO: fs12ComandoCustodia.postgres.test.js:19–25 exige a mesma URL em DATABASE_URL e ALTAN_GOVERNANCE_TEST_DATABASE_URL. OperationsGuideResend:14 também exige URL literal de rotinas. Ambos bancos nominais rotinas/piloto já existem no cluster; somente pg_database foi consultado, sem conectar/alterar dados deles.

Bloqueio da cobertura PG completa: ativar ALTAN_TESTE_POSTGRES=1 exige simultaneamente pathname piloto em fs12DoCalculo:41–45 (e B3/B31/B32/PGDAS/documentos) e pathname rotinas em fs12ComandoCustodia:19–25, sobre as mesmas variáveis. Separar TEST_CICLO não resolve; outros ensaios exigem igualdade com DATABASE_URL. Novo cluster/porta não resolve nomes contraditórios e ainda viola porta54661 fixa da custódia. Nenhum cluster novo criado sem utilidade técnica; nenhum banco existente resetado/reutilizado e PG57514 intocado. Ambiente está saudável, mas não há configuração única pronta para todas as guardas sem decisão adicional do principal. Não alterar/relaxar proteção, desativar ensaios ou modificar runner neste escopo. Principal precisa definir tratamento separado da incompatibilidade de contratos dos ensaios antes de cobertura integral PG; não declarar resolução só por ajustar a URL do primeiro erro.

Retomada: runner vigente não suporta resume/filtro/manifest anterior. run-jest-batches.mjs:119 cria evidência nova,145 redescobre catálogo,153 inicia offsets emzero,205 recusa argumentos. Logo não há retomada admissível do gate que preserve297PASS sem reexecução; uma seleção Jest complementar não certificaria o gate. Não implementado contorno. OperationsCalculationService.postgres.test.js está na posição693/bloco28 do discovery da rodada falha; não há resultado dela nos12 JSONs produzidos. Mantidas apenas provas focais10PASS e perfil3PASS já registradas. Próximo: decisão do principal sobre incompatibilidade/ambiente antes de nova execução; nenhuma integral iniciada, sem alteração produtiva ou impacto operacional, push/merge/deploy. Demais gates por equivalência preservados.

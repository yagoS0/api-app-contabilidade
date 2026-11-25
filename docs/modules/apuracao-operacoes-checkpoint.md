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

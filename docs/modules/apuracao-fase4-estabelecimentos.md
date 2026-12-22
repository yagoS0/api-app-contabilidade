# Fase 4 · Estabelecimentos independentes e obrigação consolidada

13/12/2026 · Diagnóstico de `6614142` · Decisão de produto em [§43.2](../../REGRAS_OPERACIONAIS.md#432-autonomia-dos-estabelecimentos-e-consolidação-fiscal--decisão-de-13122026). Proposta técnica sujeita a aprovação. Nenhuma mudança de esquema, cadastro, tela ou comportamento neste incremento.

## Decisão para o proprietário

**Manter o parecer C para AppSetting como registro fiscal definitivo.** Reutilizar a identidade de cada estabelecimento e seus dados locais. Representar a apuração da pessoa jurídica em escopo separado, com referências às revisões individuais. A matriz é simultaneamente estabelecimento com valores próprios e responsável pelo despacho da pessoa jurídica. Manter duas memórias resolve a ambiguidade sem criar outro motor.

Antes do desenho físico, identificar qual cadastro comprova a organização contábil titular e sua delegação por período. Se dois escritórios atendem a mesma pessoa jurídica, isolar carteiras e históricos, mas não autorizar duas entregas originais para a mesma obrigação. A definição de quem pode efetuar o despacho concorrente e a transferência de responsabilidade entre escritórios precisa de decisão expressa. Até haver titularidade comprovada, impedir o despacho ambíguo. Não revelar a existência ou os valores de outra carteira.

## Leitura da arquitetura

Caminhos da API relativos a `apps/api`. As referências de linha correspondem à base examinada.

| Área e dono | Evidência no modelo ou serviço | Reuso e lacuna |
|---|---|---|
| Identidade e Cadastro | `prisma/schema.prisma` Company (116), PortalClient (949), CompanyFirmAccess (2387) | Manter IDs e vínculos. Company.clientId aponta ao cliente. CompanyFirmAccess.companyId referencia PortalClient.id e a concessão é por usuário. Nenhum desses campos, isoladamente, prova a organização contábil. A unicidade textual global de CNPJ existente requer inventário prévio. |
| Cadastro de consumo | ApuracaoConsumoContribuinte e ApuracaoConsumoEstabelecimento (6073 e 6132) | A associação por raiz e portal auxilia a conferência. Não prova mandato, papel de matriz ou vigência no Simples. Não importar automaticamente. |
| Notas e Contabilidade | PortalInvoice (2461), AccountingEntry (2790) | Conservar emissor, destinatário, papel, origem e estabelecimento nas leituras e lançamentos. Uma nota recebida não vira receita da matriz. A projeção consolidada não cria lançamento duplicado. |
| Apuração | CompanyMonthlyCircular (3057), Apuracao (3768) e ApuracaoSnapshot (4151) | O par portal e competência representa o corte local. Reservá-lo para o estabelecimento. Usar o mesmo espaço para o total consolidado confundiria a matriz com a pessoa jurídica. Classificar o legado antes de atribuir escopo. |
| Composição | AppSetting (2229), `src/modules/fiscal/application/grupoEstabelecimentosPgdas.js` | A chave corrente usa raiz e competência. O histórico usa matriz, período e revisão. A primeira pode colidir entre escritórios e a segunda fragmenta o histórico quando muda a matriz. Preservar transação serializável, autor, revisão esperada, manifesto e verificações dos membros anteriores. |
| Bases e cálculo | `src/composition/composicaoRbt12.js`, `fontesConferenciaFs12.js`, ApuracaoFs12Revisao (6411), `FechamentoService.js` e `PgdasSimulacaoService.js` | Reusar regras, fontes e montagem. A soma das parcelas do PA não comprova a composição mensal das bases da pessoa jurídica. A memória local tem de permanecer consultável após consolidar. |
| Comando e documentos | Fs12Comando (6481), `src/application/fiscal/serpro/PgdasHistoricoService.js`, Guide (2086) | Aproveitar idempotência, identidade documental, evidência de autoria e armazenamento. Uma revisão fiscal deve apontar aos documentos correspondentes, preservando substituições, retificações e pagamento. Não copiar uma guia para cada portal. |

## Proposta de persistência lógica

Os itens a seguir descrevem responsabilidades e invariantes. Não constituem uma lista de tabelas a criar.

1. **Carteira e mandato.** Identidade autoriza no servidor a organização, pessoa jurídica, estabelecimento, competência, ação e usuário. Toda referência entre escopos deve comprovar o mesmo titular e o mesmo contribuinte por vínculos verificáveis. Revalidar a permissão atual na leitura, escrita, repetição e despacho. O autor original continua registrado.
2. **Estabelecimento e vínculo societário.** Cadastro preserva IDs estáveis. Reconhecer a inscrição completa normalizada no escopo organizacional correto, com histórico de vínculo, fonte e papel por intervalo. Prevenir sobreposição de vínculos contraditórios. Exigir uma matriz responsável comprovada por competência para a entrega. Nunca inferi-la pela ordenação ou pelo sufixo. Resolver troca de matriz sem renumerar declarações antigas. Não fundir inscrições, remover unicidade existente ou criar restrição global nova por consequência.
3. **Fatos do mês e revisão individual.** Apuração referencia estabelecimento, período, revisão anterior, origens, política vigente, memória, atividades, parcelas em centavos, tratamentos e referências. Manter separados vigência, movimento comprovado, suficiência e acesso. Zero exige registro explícito. Na RBT12 vale o zero manual com autoria e revisão, sem documento, conforme §43.1. Preservar configurações da pessoa jurídica por referência à sua versão, sem duplicá-las como opções locais.
4. **Composição consolidada.** Identidade estável por titular, pessoa jurídica, competência e revisão. Um participante por estabelecimento, inclusive ativo sem movimento, apontando à revisão individual exata. Registrar vigências, matriz responsável, eventual exclusão justificada e manifesto dos insumos. Mudança de estabelecimento ou base material invalida a confirmação afetada e mantém versões anteriores. Nunca gravar o faturamento total no registro da matriz como se fosse receita própria.
5. **Séries e cálculo.** O motor existente recebe receitas por pessoa jurídica, mês e mercado e uma única série de folha por pessoa jurídica e mês, sem repetir FS12 entre mercados. Determinar participantes de cada mês da janela histórica, não replicar a composição atual no passado. Identificar a cobertura de cada fonte. Um total oficial da pessoa jurídica e as parcelas que o explicam não se somam. Conciliar divergências, manter a RBT12 manual permitida e sua autoria. Incluir a folha elegível sem repetir parcelas ou encargos já cobertos. Aplicar início de atividade, vigência, proporcionalização e Fator R ao escopo da pessoa jurídica. Usar o mesmo conjunto de entradas e versão de política no individual e no lote.
6. **Obrigação, comandos e versões.** A matriz autorizada conduz a única obrigação fiscal do período. O servidor resolve a identidade do declarante, mesmo se houver uma só linha visível. Reservar o comando contra a obrigação e intenção, com revisão esperada, chave de idempotência, hash e prova de autorização. Uma tentativa incerta exige reconciliação antes de novo despacho. A retificadora referencia a declaração anterior. Preservar declarações externas e suas evidências, sem atribuir-lhes autoria local.
7. **Documentos, guias e auditoria.** Identificar documento por obrigação, versão, espécie e identidade oficial. Repetição de captura não cria novo DAS. Uma reemissão válida conserva a cadeia de substituição e só a obrigação vigente entra no total, sem apagar pagamentos ou restringir artificialmente o histórico a um único PDF. Filiais autorizadas recebem referência, não cópias com novos valores. Segregar documentos próprios. Registrar ator, momento, contexto, motivo, versão, origem, vínculos e resultado também na recuperação.

**Integridade e concorrência.** Na persistência aprovada, exigir referências a membros, autores e versões, unicidade no escopo e uma revisão corrente. Gravar participantes, vínculos e histórico atomicamente, sob comparação de revisão e manifesto. Reservar o despacho em transação curta, sem chamada externa dentro dela. Revalidar autorização e insumos na fronteira fiscal. Confirmar resultado por evidência vinculada. Auditar mudança de matriz e impedir alterações concorrentes que invalidem comando em curso. Não liberar nova tentativa apenas por timeout.

**Desempenho e restauração.** Projetar leituras agrupadas por organização, período e conjunto autorizado. Indexação e normalização física dependem de aprovação. Medir custo por participante, revisão e documento. O histórico cresce com meses, revisões e participantes. Testar carga com várias raízes. Para restaurar, validar referências e hashes entre banco e arquivos, reconstruir a versão vigente, conferir pagamentos e manter despachos suspensos até reconciliar tentativas incertas.

**Transição futura.** Primeiro inventariar, em ambiente autorizado, inscrições com formatos equivalentes, vínculos conflitantes, responsáveis e período coberto por cada snapshot. Diferenciar valores da matriz de totais consolidados por prova, nunca por suposição. Preservar origem e impedir conversão automática dos ambíguos. Após aprovação específica, ensaiar em cópia isolada, comparar leituras e totais por versão, validar restauração e planejar reversão sem segunda fonte de escrita ou reenvio. Não foi executada transição.

## Operações e visões gerais

Em `apps/web/src/features/operacoes/OperationsApproval.jsx`, a linha já deriva da empresa e do CNPJ. `OperationsFiscalWorkspace.jsx` consulta a aptidão por empresa e competência. `planejamento/components/AnaliseEmpresa.jsx` mostra a visão da empresa. Na API, `OperationsConsultas.js` projeta receita e imposto da tentativa ou snapshot. Uma soma de linhas locais e consolidadas duplicaria indicadores.

Proposta visual para validação do proprietário: manter as linhas e os cartões. Identificar o papel junto à inscrição. Exibir receita, notas, classificação, andamento e pendências locais. No campo da obrigação centralizada, indicar “Consolidado na matriz” com referência autorizada. Apresentar total fiscal uma única vez e distinguir a receita própria da matriz. Ausência de valor usa traço. Valor comprovadamente zero preserva zero. Não revelar valores, números ou identidade de membro restrito. Não há nova tela, controle ou desenho implantado.

| Situação | Leitura operacional autorizada | Consequência fiscal |
|---|---|---|
| Ativo com movimento | Dados próprios e revisão local | Segregar receitas e tratamentos na consolidação |
| Ativo sem movimento | Manter linha, vínculo, histórico e zero confirmado | Incluir estabelecimento sem inventar atividade ou declaração separada |
| Inativo | Mostrar situação e histórico próprios | Avaliar vigência e obrigação do mês, sem exclusão automática |
| Encerrado | Conservar histórico conforme acesso | Aplicar data efetiva, preservando períodos anteriores |
| Dados insuficientes | Exibir pendência no escopo permitido | Bloquear apenas confirmação ou envio afetado se comprometer o total |
| Sem autorização | Omitir dados e ações restritos, preservar demais linhas | Não remover membro anterior para contornar autorização. Proteger prova, fechamento e envio dependentes |

A guarda `src/composition/grupoEstabelecimentosPgdas.js` (51–54) exige participação mesmo na preparação da linha. `OperationsConsultas.js` (75–80) deixa a recusa interromper a listagem. A solução proposta separa acesso à linha local, participação no PA e permissão sobre a composição. Um 403 da composição não deve cancelar linhas independentes nem ser transformado em autorização para ler o agregado. Tratar explicitamente a conexão incompleta em `OperationsService.test.js:100` antes da leitura do snapshot. Preservar a recusa da prova inválida.

## Critérios sintéticos e evidências

Cenário padrão de novembro de 2026. Organização A com matriz M, filial F e filial Z vigente sem movimento. Organização B isolada. Usar transporte sintético e registrar por competência os IDs, revisões, totais, chamadas e resultados. “Parcial” significa que faltam provas de uma ou mais camadas.

| Caso | Dados e ação | Critério de aprovação | Diagnóstico em 6614142 |
|---|---|---|---|
| P013 | M 600 e F 400, editar apenas F e recuperar ambas | O total inicial 1.000 não substitui os 600 de M. Nova revisão de F não altera M | Parcial. Montagem não mutou as entradas. Independência persistida pendente |
| P014 | M atividade 14 e F atividade 2 com qualificação de COFINS | Preservar atividade, mercado e tratamento só em F | Comprovado na montagem |
| P015 | Z ativa com zero explícito, depois com valor desconhecido | Z permanece no pedido sem atividades no primeiro caso. Desconhecido não vira zero | Comprovado no pedido. Linha acessível ainda não homologada |
| P016 | Alternar vigência, inatividade, encerramento e ausência de dados entre meses | Cada PA conserva participantes, papel e histórico corretos | Pendente da modelagem temporal |
| P017 | Doze meses elegíveis, por mês receitas M 600 e F 400 e folha M 180 e F 120, sem sobreposição. Repetir com fonte consolidada que cubra as mesmas parcelas | RBT12 efetiva 12.000, FS12 3.600, razão 0,30. Fonte repetida não dobra base. Alterar só F invalida prova afetada | Valores esperados para validação futura, sem prova de composição histórica entre portais |
| P018 | Acessar como F, Z e filial que só enxerga a si | Nenhuma declaração, transmissão ou retificação independente, inclusive por chamada direta | Parcial. Guarda do grupo confirmado recusou F e Z. Acesso único e fronteira de despacho a comprovar |
| P019 | Repetir captura e comando do mesmo DAS por M e F, depois reemitir e retificar. Disputar simultaneamente a mesma obrigação em dois escritórios | Uma única reserva válida sem exposição entre carteiras. Uma obrigação contada, versões preservadas, pagamento independente, sem despacho duplicado | Parcial. Histórico e recuperação testados. Unicidade fiscal entre carteiras pendente |
| P020 | Duplicar formato, variar escritório, revogar acesso a F durante revisão | Sem vazamento, confirmação parcial ou substituição de histórico | Parcial. Testes de escopo e revogação existentes. Titularidade estrutural pendente |
| P021 | Trocar matriz após entrega e recuperar a versão antiga | Autor, matriz anterior, documentos e bases da revisão original recuperáveis | Parcial. Provas documentais existentes, troca temporal pendente |
| P022 | Repetir entradas elegíveis no individual e no lote e tentar atalho sem composição | Mesmos valores e pedido para casos aceitos. Bloqueio antes do despacho sem pré-requisitos | Recorte sintético de equivalência e bloqueios aprovado, sem paridade universal |
| P023 | Listar M, F, Z, N acessível fora do grupo do mês e empresa independente | Exibir linhas autorizadas sem 403 global. Não expor o grupo a N | Falha reproduzida na guarda de N. Propagação na lista identificada por leitura |
| P024 | Informar 999,99 para parcelas de 1.000 e tentar fechar após alteração de revisão | Recusar diferença de um centavo e revisão vencida sem eliminar dados próprios | Divergência recusada, concorrência da nova persistência pendente |

O recorte local de 15 suítes existentes teve 169 testes aprovados e três condicionais de banco ignorados. Cenário adicional em memória com funções reais de montagem e autorização, sem transmissão. Não houve validação de banco nesta etapa. O resultado não substitui os gates nem corrige os bloqueios da Fase 3.

## Prioridade e aprovação

**Bloqueadores de produção** incluem titularidade e mandato, integridade e histórico das revisões, isolamento entre organizações, preservação da memória local, composição histórica de bases, controle de versão e unicidade de obrigação, acesso único de filial, falha da lista, recusa segura da prova automática, indicadores sem duplicação e testes de concorrência, restauração e autorização. Exigir validação do ciclo completo e governança remota antes da liberação.

**Melhorias posteriores** incluem filtros de carteira por papel, comparação entre estabelecimentos, atalhos de navegação, relatórios adicionais e otimização de consultas já corretas medida sob carga. Nenhuma delas substitui os controles de isolamento ou o desempenho mínimo necessário para listar.

**Fontes de referência.** [LC 123/2006, art. 21, § 1º](https://planalto.gov.br/ccivil_03/leis/lcp/lcp123.htm) para recolhimento por intermédio da matriz. [Manual PGDAS-D, itens do extrato por estabelecimento e resumo geral](https://www8.receita.fazenda.gov.br/SimplesNacional/Arquivos/manual/MANUAL_PGDAS-D_2018_V4.pdf#page=52) para a distinção entre parcelas e consolidado. O desenho de titularidade, aprovação e persistência é proposta interna da ALTAN.

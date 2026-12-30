# Operações — rotina e tabela de empresas

**Referências:** [rotina original](../../assets/originais/operacoes-rotina-base.png), [tabela completa](../../assets/originais/operacoes-tabela-base.webp).
**Decisões D01–D08.** Layout base conhecido; revisão final do Codex não recuperada.

## Rotina mensal

Apuração: três quadros Calculado, Confirmado, Transmitido. Guias: Disponível, Enviado, Pago. Contabilização: barras de Receitas, Provisões, Folha, Despesas e Pagamentos. Preservar indicadores clicáveis que filtram a tabela; ao clicar indicar filtro ativo sem criar nova central de prioridades. Certificados, Procurações, Situação fiscal permanecem. Quantidades são do painel multiempresa; denominadores não devem ser inventados. “A verificar” de prints anteriores não é padrão vigente: informar — quando o dado não puder ser obtido. Recolhimento da rotina é proposta de refinamento, não evidência confirmada.

## Tabela

Colunas (ordem): seleção, Empresa/CNPJ, Tipo tributário, Status, Apuração, Guias, Contabilizada, Avisos, Mensagens. Preservar busca, filtros, ordenação, ações existentes, desativadas e grupo Concluídas. A tabela é central de controle, os detalhes ficam no clique.

| Caso | Apuração | Guias | Contabilizada |
|---|---|---|---|
| Cálculo concluído com divergência | Calculado ⚠ | — | Aberta |
| Cálculo inicial falhou | — ⚠ | — | Aberta |
| Confirmada sem entrega | Confirmado | — | Aberta |
| Transmitida e DAS emitido | Transmitido | DAS disponível | Aberta |
| Presumido / múltiplas guias | — | 16 guias | Aberta |
| Simples sem guia confirmada | Transmitido | Sem guias | Aberta |
| Finalizada | Transmitido | DAS pago | Fechada |

Dados sintéticos. Aviso explica o problema e dirige à etapa/ação correspondente. Não usar status genéricos, Não aplicável, A calcular/Aguardando cálculo como quarto status. Se o dado é conhecido, a ação Calcular pode estar no clique, não virar status. Sem barras, contadores ou frações na coluna Contabilizada.

## Guias

A seção agrega obrigações de várias origens; DAS mensal SN é a única diretamente ligada à apuração descrita. INSS, parcelamentos e outras não dependem desse fluxo. Uma guia: nome + etapa (DAS disponível, enviado, pago); várias: apenas número clicável. Ao clicar, abrir todas as guias com nome/tipo, vencimento, valor e situação e ações previstas pertinentes. Formato drawer é proposta, não obrigatório. Preservar o componente adequado existente. Não listar todas na linha nem usar três contadores por empresa.

Configuração acessível mesmo quando — / Sem guias: Rotina normal, Sem guias nesta competência, Empresa zerada (recorrente até alteração). “Sem guias” apenas quando ausência confirmada. Não omitir INSS, parcelamento ou guias existentes; não fechar contabilização automaticamente.

Jornada: selecionar competência → clicar indicador ou pesquisar empresa → abrir status/contador → detalhar ações → retornar sem perder seleção/filtros. Filtros de guias por tipo/estado foram sugeridos, não homologados.

# Decisões de UX registradas

Hierarquia de evidência: correção explícita do usuário > instrução consolidada coerente com ela > proposta do assistente > imagem gerada. A classificação abaixo diz respeito à decisão de design, não à implementação.

## Definidas explicitamente pelo usuário

| ID | Decisão vigente | Evidência textual da conversa (resumo) |
|---|---|---|
| D01 | Manter a identidade visual existente; refinar sem apagar colunas. | “nao pode tirar as colunas apenas ajustar o design” |
| D02 | Indicadores da rotina já filtram empresas. Preservar quadros de Apuração e Guias; não trocar por barras. | “quando clicamos ele ja filtra a tabela, por que mudar os quadro da rotina para barra?” |
| D03 | Apuração tem três estados, não quatro: Calculado, Confirmado, Transmitido. Mostrar a etapa comprovada, e ícone de aviso se houver problema. | “apenas os 3 status como da rotina”; “preciso saber em que etapa parou” |
| D04 | Não exibir A verificar, Impedido, Falhou, Recalcular como status; ausência de informação = —. | “a verificar noa deve exisitir, caso nao consiga trazer os dados nao trraga nada, coloque um traço” |
| D05 | Na tabela, múltiplas guias são resumidas pela quantidade clicável; uma guia pode mostrar o nome. Não listar tudo, nem três contadores por empresa. | “colocar apenas o numero de guias, e ao clicar abre todas elas” + comando consolidado posterior |
| D06 | Guias têm origens diversas; apenas DAS mensal do Simples vem diretamente da rotina de apuração descrita. | “as unicas que vem da rotina seriam as DAS simples nacional” |
| D07 | Contabilização na tabela sem barra. | “a contabilizaçãoda tabela sem a barrinha” |
| D08 | Distinguir empresa zerada recorrente de empresa sem guias em uma competência; disponibilizar acesso. | “empresa que são zeradas, nao tem guais de impostos, a algumas nao tem guias apenas naquele mes, precisamos colocar acesso a isso no design tambem” |
| D09 | Visão Geral é individual: apresentar etapas e não contagem de empresas, com Avisos, situação da procuração e certificado, vencimentos e situação fiscal. | Correções sobre dados internos, quantidade e informações fiscais. |
| D10 | Clicar em Calcular abre modal; informação sempre editável manualmente, consultas quando disponíveis (faturamento, RBT12, FS12 etc.). | Definição do usuário após print de Apuração. |
| D11 | Classificação abre seleção de atividades/anexos e opções PGDAS-D; usa por padrão a última apuração transmitida. | Solicitações explícitas de classificação, Fator R, substituição. |
| D12 | Confirmado abre modal de conferência de FS12, cálculo/impostos, classificação e percentual sobre receita. | Última correção sobre os modais. |
| D13 | Transmitir abre apenas para transmitir; quando transmitido, abrir extrato e recibo e opção de retificar. | Última correção sobre os modais. |
| D14 | A lançar reúne notas recebidas e extratos importados. | Contexto explícito do usuário. |
| D15 | Simplificar a exibição de retenção, que se torna um obstáculo à emissão. | Usuário apontou a retenção como impeditivo; o formato exato ainda é proposta. |

## Detalhes consolidados, preservar como especificação encaminhada (não como implementação homologada)

- Contabilização da tabela: Aberta / Fechada, clicáveis. Sem porcentagem, fração ou barra (as barras da rotina geral permanecem).
- Guias: Disponível / Enviado / Pago. Com uma guia: nome + etapa; muitas: “8 guias”. “Sem guias” somente após confirmação; — se desconhecido. Configuração acessível inclusive sem documento. Não ocultar INSS, parcelamentos ou outras guias existentes; não encerrar contabilização automaticamente.
- Avisos associados à etapa indicam o erro concreto e abrem ações de resolução. Não apresentar cálculo concluído quando a primeira tentativa falhou: — + aviso. Se existe cálculo válido, Calculado + aviso. Não usar a ausência de dados como conclusão.
- Visão Geral: três etapas de Apuração; três de Guias; grupos de Contabilização (Receitas, Provisões, Folha, Despesas, Pagamentos). Sem barras/contadores de empresas na rotina individual. Anotações e Avisos lado a lado; Pedidos e fechamento mensal mantidos. Informação desconhecida —; ausência comprovada é diferente.
- Modal de cálculo: consultas independentes; não sobrescrever valores manuais sem confirmação; zero explícito ≠ vazio; classificação herdada sem valores do mês anterior; preservar edição salva no mês atual. Múltiplas classificações e tratamentos, campos condicionais. Definir anexo III/V de atividade sujeita ao Fator R conforme competência, não fixar histórico.
- Modal de conferência: leitura do resultado, edição volta ao cálculo, confirmar não transmite. Modal de transmissão simples, sem duplicar memória. Após entrega, extrato/recibo; DAS se disponível (proposta complementar); recuperar documento ausente sem desmentir entrega comprovada. Retificar aproveita o mesmo fluxo e não perde o histórico; regras operacionais vigentes devem ser verificadas antes de qualquer implementação real.
- O comando amplo de apuração já havia sido enviado; o complemento de Confirmar/Transmitir só seria enviado após término. Não há retorno/captura do agente nesta conversa.

## Propostas não aprovadas em render final

- Recolhimento da rotina, drawer de guias, detalhamento contextual e filtros: experimentar/validar com a prévia existente, não assumir implementação.
- A lançar: hierarquia dos botões, nomes alternativos (“Vincular”, “Extratos sem nota vinculada”), painel lateral para contas. Não remover funcionalidades nem transformar decisões de outras telas em status desta fila.
- Retenções: expansão condicional Sim/Não, tributos selecionáveis, valor líquido e perfil fiscal. É uma proposta de UX; incidência real não pode ser presumida nem determinada pelos exemplos.
- Estilos dos três modais da apuração e sua responsividade ainda aguardam a prévia do agente.
- Imagens geradas com status genéricos, colunas omitidas, barras na rotina individual ou alteração da tela errada são referências históricas superadas, não modelo final.

# Padrões visuais e critérios de fidelidade

## Fonte visual

Capturas-base do usuário são a referência material. As imagens geradas são somente histórico de exploração. Não há tokens CSS, fontes instaladas ou componentes exatos do agente original neste workspace. Não converter cores aproximadas do navegador de acervo em design tokens de produção. Preservar a amostra original lado a lado.

## Componentes e linguagem

| Componente | Padrão vigente |
|---|---|
| Superfícies | Azul-marinho escuro, cartões ligeiramente mais claros, contornos finos e discretos, cantos moderados; seção de retenções tem base clara. |
| Tipografia | Sem serifa compacta; hierarquia título, rótulo, valor; texto de apoio só quando útil. Fonte exata não verificada. |
| Navegação | Menu e cabeçalho existentes, empresa/CNPJ/regime/status, seletor de competência e tarefas. Não inventar navegação. |
| Cartões da rotina geral | Quadros de Apuração e Guias com números/barras; barras horizontais por grupo de Contabilização. Indicadores são filtros. |
| Tabela | Cabeçalho e linhas densas, separadores sutis, identificação da empresa e CNPJ em duas linhas, todas as colunas. Empresa desativada discreta e concluídas em seção própria. |
| Apuração | Texto da etapa já alcançada; ícone de aviso complementar e acionável; — quando não há informação. |
| Guias | Nome e etapa ou número clicável, sem crescimento da altura da linha. |
| Contabilização | Botão Aberta/Fechada sem barra na tabela. |
| Avisos/Msg | Ícone/contador simples, destaque apenas quando demanda atenção. |
| Modais | Mesma linguagem do produto; propósito único, preenchimento direto, sem wizard. |
| Acessibilidade | Não depender apenas da cor: texto e símbolo, foco teclado visível, contraste e legibilidade; auditoria real pendente. |

## Critérios para aceitar a prévia final (não executados no produto)

- Comparar desktop com as imagens base, respeitar geometria do layout, hierarquia, cores, tipografia, bordas, menus, espaçamento e design de botões; aplicar apenas alterações expressamente definidas.
- Não trocar quadros por barras na rotina geral, não remover colunas, não acrescentar cartões/estados para “enfeitar”. Não usar barras na contabilização da tabela ou na rotina individual.
- A tabela permanece compacta com 1, 8 ou 20 guias; clique abre detalhes sem perder contexto. Mesmo sem guia, acessar configuração mensal/recorrente. Separar ausência confirmada de desconhecida.
- Simples: a etapa na tabela é Calculado, Confirmado ou Transmitido; ausência de avanço/informação = —; problemas por aviso. Lucro Presumido fora daquele fluxo de SN = —. Não afirmar apuração ou pagamentos sem prova.
- Visão individual: todos os grupos da rotina, avisos, anotações, pedidos, vencimentos e situação fiscal; sem números de empresas, sem contagem ou barra de apuração.
- A lançar: manter seleção, coluna, ações, origem Nota/Extrato, vínculos e classificação. Refinamento visual pendente de aprovação.
- Retenções: só campos relevantes para a operação, não presumir 0 de dado desconhecido; sem obrigar intervenção manual quando perfil fiscal resolve.
- Apuração: Calcular é editável; Confirmar confere; Transmitir entrega; após entrega mostrar documentos e retificação. Classificação da última transmitida sem copiar valores; não criar status.
- Desktop 1440×900, mobile 390×844 são parâmetros de comparação do acervo, **não breakpoints aprovados do produto**. No produto, verificar navegação real, leitura, rolagem, interação e ausência de corte. Não inventar rearranjo mobile como padrão aprovado.
- Validar os estados avaliados na mesma revisão do protótipo original. Registrar diferenças justificadas e colher aceite explícito.

# Apuração do Simples Nacional — tela e modais

**Referência:** [print original](../../assets/originais/apuracao-base.webp). D10–D13. O primeiro comando amplo foi enviado ao agente; a conversa encerrou com a intenção de aguardar seu retorno antes do complemento. Não há fonte original nem capturas finais destes modais.

## Página principal

Preservar cabeçalho, empresa, CNPJ, regime, competência, tarefas, receita interna/externa, RBT12, DAS calculado, memória, documentos fiscais, anexo/faixa/Fator R. Manter Buscar extrato, Atualizar na Receita, Recuperar DAS e extrato, Histórico PGDAS-D, Relatório de faturamento, Registrar apuração realizada fora da Altan. Preservar etapas visuais Calcular, Revisar/Fechar (Confirmar), Transmitir; estados comprovados Calculado, Confirmado, Transmitido. Erro específico por aviso; — sem informação. Não confundir DAS simulado com guia efetivamente disponível ou entrega.

## Calcular

Abre modal de preenchimento: faturamento interno/externo, RBT12, FS12 (quando exigida na competência), consulta independente por campo/bloco quando disponível, composição mensal e classificação. Todos os dados de entrada editáveis manualmente; consultas não são condição obrigatória. Não sobrescrever edição manual sem confirmação. Dados ausentes permanecem em branco; zero pode ser explicitamente informado. Preservar rascunho e dados em caso de falha de consulta. Fator R calculado quando aplicável. Validar dados obrigatórios e segregação. Rodapé Cancelar / Calcular apuração; Recalcular se cálculo existente. Calcular não confirma/transmite.

## Classificação das receitas

Ao abrir competência nova: preencher estrutura das classificações da última apuração válida transmitida anterior, inclusive externa se disponível; sem copiar os valores do mês anterior; indicar discretamente competência da origem. Preservar classificação já salva na competência atual. Sem histórico, editar manualmente. Uma classificação compatível: pode preencher automaticamente o valor atual; múltiplas: distribuir/sugerir, editar e excluir. Tabela compacta Classificação, Anexo, Receita, Ações. Validar total classificado em relação ao faturamento atual, por mercado e estabelecimento se necessário; apresentar diferença apenas se houver. Não inventar dados nem duplicar receita.

Menu Adicionar/Editar classificação, conforme atividades do PGDAS-D:
- Revenda mercadorias (I), industrialização (II), locação bens móveis, serviços não sujeitos ao Fator R (III), serviços sujeitos ao Fator R (III ou V), atividades IV; demais categorias oficiais de construção, transporte, comunicação, incidências específicas, não reduzir à mera lista de anexos.
- Mercado interno/externo.
- Para comércio/indústria: sem/com ST, monofásico, antecipação com encerramento, qualificações por ICMS/PIS/COFINS quando aplicáveis, combinações simultâneas e múltiplas segregações.
- Para serviços: com/sem Fator R conforme atividade, Anexo IV e tratamentos específicos; ISS sem retenção próprio/ou outro município, com retenção ou substituição; UF/município quando necessário.
- Tratamentos especiais (imunidade, isenção, redução, exigibilidade suspensa, lançamento de ofício, benefícios, demais opções oficiais) somente quando aplicáveis. Filiais: segregar por estabelecimento quando existente.
- Recuperar condição sujeita a Fator R e recalcular anexo III/V da competência, não fixá-lo pelo histórico.
- Referência citada na conversa: Manual PGDAS-D, https://www8.receita.fazenda.gov.br/simplesnacional/arquivos/manual/Manual_PGDAS-D_2018_v4.pdf . Este acervo registra o link, não reproduz nem revalida as regras/versionamento fiscal. Conferir a versão efetiva e mapeamento SERPRO antes da implementação real.

## Confirmar

Modal de leitura/conferência, finalidade distinta de Calcular: receita interna/externa, RBT12, FS12 (com composição mensal), Fator R quando aplicável, classificação/anexos/faixas/alíquotas, imposto por classificação, composição dos tributos aplicáveis, valor total do DAS e **porcentagem dos impostos sobre a receita**. Destaques compactos, sem gráfico. Editar cálculo volta ao primeiro modal, preservando preenchimento. Cancelar / Confirmar apuração. Confirmar não transmite. Mudanças que afetem o cálculo exigem nova confirmação antes de transmitir.

## Transmitir e retificar

Antes da entrega: modal curto, empresa e competência, declaração Original/Retificadora, resumo do valor calculado e faturamento quando útil, Cancelar / Transmitir. Não repetir cálculo inteiro. Evitar envio duplicado e consultar resultado quando não comprovado antes de tentar novamente; manter última etapa comprovada + aviso.

Após entrega: clicar Transmitido abre extrato da apuração, recibo de entrega e opção Retificar. Número do recibo, data e tipo, DAS quando obtido (complemento proposto), visualizar/baixar documentos, recuperar se ausentes. Não invalidar entrega comprovada por documento indisponível. Retificar reaproveita Calcular → Confirmar → Transmitir, com dados da declaração anterior editáveis; preservar documentos/histórico e distinguir retificadora. Regras operacionais de DAS/transmissão existentes devem ser consultadas pelo coordenador; esta é uma referência visual, não permissão para quebrá-las.

## Jornadas e cenários a demonstrar quando chegar a prévia original

Empresa com classificação anterior → consultar/preencher faturamento/RBT12/FS12 → conferir classificação herdada ou editar → calcular → conferir percentual e tributos → confirmar → transmitir → abrir documentos → retificar se cabível.
Cenários: I normal, I ICMS-ST, monofásico combinado, II, III sem Fator R, III/V com Fator R, IV, ISS retido/outro município, múltiplas classificações, exportação, sem movimento, sem histórico, externa, filiais, consulta indisponível, alteração Fator R, transmissão desconhecida. Simulação exclusivamente com dados sintéticos; sem prometer validade fiscal.

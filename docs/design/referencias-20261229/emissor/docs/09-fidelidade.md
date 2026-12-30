# Componentes e critérios de fidelidade visual
Referência: V4 prioritária; V1–V3 para elementos históricos ainda não confirmados; C0 diagnóstico separado.

## Catálogo observado
| Componente | Evidência / limite |
|---|---|
| Cartão de seção | V4: branco, borda fina cinza, cantos arredondados, cabeçalho com divisor |
| Fundo e tipografia | V4: cinza claro, texto escuro, labels pequenos, títulos de seção em negrito moderado |
| Inputs e select | V4: contorno discreto, altura coerente, campos lado a lado quando cabem, estado empresa cinza; data com ícone |
| Obrigatoriedade | V4: asterisco em campos obrigatórios, legenda no topo |
| Tomador compacto | V4: identificação em negrito, metadados menores e ações textuais |
| Opções condicionais | V4: checkboxes com rótulos diretos e botão de complementos com sinal + |
| Textarea | V4: descrição em área multi-linha |
| Resumo lateral e CTA roxo | V1: valor líquido destacado, ações Voltar / Salvar rascunho / Revisar e emitir; recuperar a versão final antes de reproduzir |
| Acordeões repetidos | V3 explicitamente rejeitada; não herdar como solução final |
| Retenções e campos fiscais | V1/V2/V3 ilustrativos; não copiar editabilidade ou cálculos como regra final |

## Conferência do executor
- Preservar ordem, hierarquia, alinhamento, densidade e textos evidenciados em V4; não modernizar/redesenhar automaticamente.
- Não usar imagens recortadas para derivar medidas de viewport. Fontes exatas, tokens CSS, ícones, breakpoints, espaçamentos numéricos e paleta hexadecimal dependem dos originais; não foram inventados.
- Comparar em mesma dimensão, conteúdo sintético e estado; registrar captura de tela completa, formulário preenchido/vazio, modal/erro, ações e resumo. Comportamento responsivo deve ser capturado desktop/mobile real, não inferido.
- Verificar legibilidade, navegação por teclado, rótulos e estados não dependentes unicamente de cor; requisito de validação, não alegação de implementação existente.
- Não declarar fidelidade de telas ausentes. Confirmar a versão original com agente e usuário.

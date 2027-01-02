# Contabilidade e Circular · cenários

| Caso sintético | Resultado esperado |
|---|---|
| Competência encerrada | Preservar lançamentos e apresentar aviso ao salvar guia válida |
| DARF chega após provisão declaratória | Não duplicar o principal |
| LP67-01 a 05 | Repetir a captura sem duplicar. Reconciliar inclusão, ajuste e remoção parcial ou total com a Circular, inclusive apenas IRRF, previdenciário ou sem movimento |
| LP67-06 e 07 | Preservar pagamento integral, parcial e baixa. Avisar divergência. Fechado não altera lançamentos. Após reabertura conferir novamente autorização, regime e empresa |
| LP67-08 e 09 | Recusar identidades divergentes, consulta incompleta e versão regressiva sem escritas parciais |
| LP67-10 a 12 | Cancelar apenas o documento, preservar histórico e recuperar uma única vez. Serializar concorrência e reverter a transação se a Circular falhar |
| LP70-01 a 06 | Alterar conta, valor, histórico, origem, vínculo ou confirmação. Retificar, repetir e remover. Preservar a partida, avisar e reconciliar o outro tributo |
| LP70-07 e 08 | Em mês fechado conferir principal vigente e divergência sem alterar partidas. Recusar projeção com PDF adulterado |
| LP70-09 a 11 | Preservar avulsa coexistente e atualizar automática comprovada. Preservar legado sem referência. Na ordem incerta manter principal e recusar reprocessamento |

Em `apps/api/src/application/fiscal/lp/__tests__`, executar `lp57.postgres.test.js` e `lancamentosProtegidos70.postgres.test.js` no PostgreSQL sintético do piloto e `provaLp57.test.js` para a identidade. Complementar com `accounting/__tests__/guiasPendentesContabilizacao.test.js`. Resultados do incremento no registro da Oficial020.

Verificar em `circularPagamentoEfetivo.test.js` o isolamento anual e a ausência de conteúdo documental no campo extraído. Em `renderCircularTab.test.jsx`, conferir os valores vigentes, a preservação de pagamentos e os avisos. Em `guiaAvisoFechamento017.test.jsx`, exigir retorno de falha e aviso quando a ordem é incerta, inclusive na consulta individual.

Exemplos para orientar a seleção de testes, sem atestado de execução. [Regras](REGRAS.md) · [Módulo](README.md)

LP75 · Em lp57.postgres.test.js, comparar os estados persistidos antes e após retificação, inclusive no erro. Exercitar saldo parcial, encargos cruzados, código excedente e reprocessamento de guia cuja composição armazenada diverge do PDF. Não contar casos sem execução como passes.

Focal99 · PG99-01 a PG99-04 · Ver [44.4](../../../../REGRAS_OPERACIONAIS.md), PagamentoEmpresarial90.postgres.test.js, recalculoEstadoParcela96.test.js e pagtoWebNegativa.test.js. Conferir revogação, concorrência, versão, estorno, saldo parcial e preservação da R25.

PG112-02 e 03 · Conferir valor principal, composição e parcial em SerproParcelaPagamentoService, circularBuscaPagamentoValor e acompanhamentoParcelamentos.

01/01/2027 · PR335 · Focal120 · Oficial025 · §§44.3–44.5. PG120-03 · Conferir lançamento pelo extrato com e sem referência, retificação pendente, troca de arquivo, empresa ou guia, fechamento, repetição e falha transacional.

02/01/2027 · Focal128 · §§44.3–44.5 · PG128-02 · Recusa financeira mantém provisão e estado anterior. Confirmar somente com a guia na mesma transação. PATCH de acréscimos preservado. Ver sincronizacaoFinanceiraDas.http.

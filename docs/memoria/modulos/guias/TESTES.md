# Guias e comunicação · cenários

| Caso sintético | Resultado esperado |
|---|---|
| Excluir DAS e recuperar novamente | Criar outra referência sem repetir o envio antigo |
| Cancelar só a entrega | Preservar a conferência válida e impedir a execução da fila cancelada |
| LP com cabeçalhos divergentes em CNPJ, período, recibo, transmissão, retificada ou regimes informados | Recusar integralmente antes de agregar débitos |
| LP com cabeçalho coincidente ou continuação de página | Preservar todos os débitos válidos |
| LP com documentos conflitantes, anexo nulo, bloco truncado ou resposta incompleta | Erro sem confundir com declaração ainda não transmitida |
| LP com envio em curso ou resultado incerto | Aguardar conclusão ou cancelamento antes da substituição |
| LP retificado com DARF enviado ou pagamento | Preservar evidência e pagamento, avisar sobre a atualização e impedir acesso ativo à versão antiga |
| Ordem declaratória ambígua | Preservar declaração e provisões, suspender entrega e reemissão até prova da sucessão |
| PDF divergente, número reciclado ou digest superado mesmo após recuperação | Manter preparação indisponível e informar o impedimento |
| Erro de gravação da Circular após emissão | Reverter a substituição, preservando o DARF e as provisões anteriores |

Para retificação pós-DARF, consultar os casos LP68 em `apps/api/src/application/fiscal/lp/__tests__/lp57.postgres.test.js`.

Em LP71, rejeitar regime explícito incompatível ou misto antes da agregação, mesmo em página única. Exigir número no PDF do DARF e correspondência com o retorno. Verificar aviso após entrega externa e êxito anterior seguido de falha para o mesmo documento.

Cenários LP65 verificados com PDFs sintéticos e transporte simulado em `apps/api/src/application/fiscal/lp/__tests__/provaLp57.test.js`. A prova local não cobre leiautes externos inéditos.

Exemplos para orientar a seleção de testes, sem atestado de execução. [Regras](REGRAS.md) · [Módulo](README.md)

LP75 · Em parseDctfwebDeclaracao.test.js, provaLp57.test.js e arrecadacaoLp75.test.js, confrontar todos os códigos reconhecidos com a descrição. Exercitar conflito na segunda linha, página duplicada, guia sem identidade, valores fora da seção, total incompatível e acréscimo sem coluna comprovada.

AE82-02/03 · OperationsAcessoEmpresarial80.postgres.test.js cobre documento, troca de empresa, revogação durante consulta e recusa de confirmação por ID. Conferir também exclusão e substituição sob troca de vínculo.

AE86-01/02 e AE82 · Conferir leitura por mestre sem atribuição e revogação do assistente antes de pagamento ou download.

PG92-01 a 03 · PagamentoEmpresarial90.postgres.test.js usa conexões independentes e transporte simulado. lp57.postgres.test.js confere histórico e documento substituto. pagamentoAutomatico.test.js cobre agenda e recusas isoladas. valorDaParcelaNaLista.test.js exige versão compatível para exibir comprovantes do WhatsApp.

- PG92-01 · Revogar acesso entre consulta e gravação e comprovar ausência de confirmação. No lote preservar empresas autorizadas.
- PG92-02 · Substituir ou excluir o documento em outra conexão, inclusive trocando o PDF no mesmo ID. Preservar o histórico, sem atribuir pagamento à nova versão.
- PG92-03 · Disputar a confirmação, repetir a solicitação e simular falha antes do commit. Conferir rollback, recuperação e isolamento.

Focal99 · PG99-01 a PG99-04 · Ver [44.4](../../../../REGRAS_OPERACIONAIS.md), PagamentoEmpresarial90.postgres.test.js, recalculoEstadoParcela96.test.js e pagtoWebNegativa.test.js. Conferir revogação, concorrência, versão, estorno, saldo parcial e preservação da R25.

PG99-02 · pagtoWebNegativa.test.js cobre mesmo total com códigos previdenciários distintos e troca de encargos, além de documento mensal do Simples com código e denominação coerentes ou conflitantes. A prova sintética não homologa o formato real.

PG112-01, 02 e 04 · Exercitar parcelaPagamento, pagtoWebNegativa, dasPagamentoIndice, pagamentoEnvelope112 e PagamentoEmpresarial90.postgres. Conferir acesso e retenção separadamente do rollback.

01/01/2027 · PR335 · Focal120 · Oficial025 · §§44.3–44.5. PG120-01 · Usar pedido direto e serializado, ausente, incompleto, com duplicidade ou divergência, em confirmação e negativa. Conferir persistência, isolamento, concorrência e rollback.

02/01/2027 · Focal128 · §§44.3–44.5 · PG128-01 · Revogar acesso ou trocar a guia antes do commit, provocar rollback e repetir. Não confirmar a Circular isoladamente nem apagar pagamentos. Ver lote17Residual006Sync.postgres e extratoContabilizacaoPendente.

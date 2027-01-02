# Guias e comunicação · contexto

Antes de implementar a interface, consulte apenas a tela afetada em [Guias na tabela de Operações](../../../design/referencias-20261229/contador/docs/telas/01-operacoes.md). Confira o estado de aprovação. Propostas e capturas históricas não autorizam mudanças.

Recuperação, identificação, armazenamento e entrega. Diferencie documento, tentativa de envio e pagamento.

Entrada para localizar o fluxo na candidata — `apps/api/src/application/guides`. Confirme a implementação e os consumidores no SHA de trabalho.

Na consulta da declaração completa do Lucro Presumido, `apps/api/src/application/fiscal/serpro/SerproDctfwebService.js` distingue ausência explícita de transmissão de resposta incompleta e exige um PDF inequívoco. `fiscal/lp/provaDeclaracaoLp.js` confere integridade, identidade de todos os cabeçalhos e estrutura dos débitos antes de agregar. A captura, a provisão e a conferência anterior ao DARF compartilham essa prova. A declaração não comprova guia ou pagamento.

Escopo verificado em texto extraível do relatório DCTFWeb, com campos e valores em linhas distintas, inclusive continuação de página. A forma de tributação, quando informada, deve identificar inequivocamente o Presumido. Uma página ilegível ou identidade ambígua impede a atualização.

A retificação comprovada no Lucro Presumido aguarda o envio em curso, invalida internamente o DARF anterior e preserva a guia como vínculo dos pagamentos. O histórico privado registra a substituição na mesma transação da provisão. O aviso de DARF já enviado acompanha a consulta. Um novo PDF precisa corresponder à empresa e ao período, sem reutilizar digest ou número superado, inclusive após exclusão e recuperação. A leitura do arquivo ativo confere a versão atual e seu digest.

A ordem declaratória sem prova mantém a última declaração válida, suspende a entrega e informa “Não foi possível identificar a declaração vigente.”. A ação de consultar continua disponível. A data de importação não ordena declarações.

Para vigência consulte apuracao. Para provisão consulte contabilidade. Para documentos do cliente consulte portal.

[Regras](REGRAS.md) · [Módulo](README.md)

No fluxo LP, parseDctfwebDeclaracao confronta nome e código antes de somar. parseArrecadacaoComposicao com estritoLp confere as colunas da guia. Não reutilizar a heurística de leitura de outros documentos para atribuir encargos.

Focal92 · SerproPaymentConfirmationService carrega a versão antes da consulta. GuidePaymentStatusService revalida o documento sob trava. autorizarPagamentoEmpresa reaplica o acesso ou a rotina na transação. A tela do escritório envia updatedAt e hash na confirmação manual. No LP, revisaoDeclaracaoLp guarda a confirmação anterior em histórico privado ao trocar o DARF. Recaptura genérica sem identidade equivalente recusa substituir guia paga.

Focal99 · SerproPaymentConfirmationService transmite a competência às parcelas. SerproPagtoWebService exige correspondência com a guia em conferirComprovante. protegerRecalculo confere autorização e versão também após a emissão. O estorno manual utiliza EstornoBaixaService.

PAGTOWEB confronta composicao e composicaoTotais do INSS, darfComposicao da LP e a classificação TRIBUTOS_PGDAS exposta por publicPgdas.js no DAS mensal. Para o DAS a quitação depende do índice oficial, independentemente da recuperação opcional do comprovante.

Focal112 · validacaoPagamento e conferirComprovante conferem campos e valores de acordo com a fonte. SerproParcelaPagamentoService protege a reserva e a versão na gravação. GuideStorageService grava fora da transação. Revalidar vínculos históricos, recuperabilidade e privacidade antes de qualquer limpeza autorizada.

01/01/2027 · PR335 · Focal120 · Oficial025 · §§44.3–44.5. parcelaPagamento confere contrato, PA, prestação, CNPJ e documento no detalhe e no pedido devolvido. SerproParcelaPagamentoService grava a tentativa e o diagnóstico sob verificação de versão.

02/01/2027 · Focal128 · §§44.3–44.5 · A sincronização publica a situação financeira do DAS na transação da guia. Revalida empresa, autorização, versão, custódia e situação de pagamento. Uma negativa não estorna a baixa existente.

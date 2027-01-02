# Operações · contexto

Antes de implementar a interface, consulte apenas a tela afetada em [Operações e tabela](../../../design/referencias-20261229/contador/docs/telas/01-operacoes.md) · [Visão geral](../../../design/referencias-20261229/contador/docs/telas/02-visao-geral.md). Confira o estado de aprovação. Propostas e capturas históricas não autorizam mudanças.

Agrega os estados por empresa e competência. Confira as fontes de cada ação, filtro e contador.

Entrada para localizar o fluxo na candidata — `apps/web`. Confirme a implementação e os consumidores no SHA de trabalho.

Na captura de Lucro Presumido, `useManageCompaniesWorkspace` e `OperationsGuideActions` apresentam os avisos do servidor. `features/guides/lib/avisosDeclaracaoLp.js` verifica a empresa e o período da diferença de pagamento. Fechamentos podem abranger mais de uma competência da mesma empresa.

O reenvio manual usa o autor autenticado e a autorização empresarial vigente de escrita, inclusive ao executar pendências ou agendamentos pela rota manual. Aplicar a carteira do escritório único conforme 44.3, limitada às atribuições ativas para assistentes. A liberação ao cliente confere a revisão selecionada e revalida o vínculo antes de gravar. O transporte revalida a autorização, o documento e a elegibilidade. O agendamento automático conserva o contrato próprio.

Para documento consulte guias. Para efeito no cálculo consulte apuracao. Para pendências de escrituração consulte contabilidade.

[Regras](REGRAS.md) · [Módulo](README.md)

Focal92 · A consulta empresarial e o lote revalidam a autorização na gravação. SerproPaymentConfirmationService distingue recusa por empresa de falha isolada do lote. A agenda depende também da autorização vigente da rotina.

Focal112 · ConsultaPagamentoAutomaticaService verifica a janela D+2 da rotina legada e revalida antes do transporte. O resumo de pagamento e consultaResultado distinguem divergência, erro, negativa e truncamento.

01/01/2027 · PR335 · Focal120 · Oficial025 · §§44.3–44.5. Acompanhamento, Circular, Consultas e Rotinas exibem a tentativa anterior. Os status gerais restringem detalhes agregados da carteira a mestre e contador ativos do escritório. O log original permanece intacto.

02/01/2027 · Focal128 · §§44.3–44.5 · Preservar a recusa atual nas respostas, inclusive após transmissão, sem expor dados nem retransmitir. A recusa anterior é uma pendência compartilhada e não retira o acesso de outro operador autorizado.

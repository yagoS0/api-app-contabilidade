# Contabilidade e Circular · contexto

Antes de implementar a interface, consulte apenas a tela afetada em [A lançar](../../../design/referencias-20261229/contador/docs/telas/03-a-lancar.md). Confira o estado de aprovação. Propostas e capturas históricas não autorizam mudanças.

Provisão, baixa, conciliação e fechamento. Separe documento, obrigação e pagamento.

No Lucro Presumido, `fiscal/lp/LucroPresumidoProvisaoService.js` coordena a prova, o histórico da versão substituída e a preparação documental. `accounting/GuideToProvisionService.js` reconcilia provisões com o principal por tributo e chama `fiscal/lp/circularDeclaracaoLp.js` na mesma transação. A origem é `apps/api/src/application`.

`GuiasPendentesContabilizacaoService.js` permite contabilizar a declaração comprovada depois de reabertura expressa, mesmo sem DARF. A autorização, o regime e a identidade são revalidados. Pagamento, baixa, exportação e entrega documental continuam independentes. A exclusão do DARF conserva a guia cancelada e vincula as provisões à preparação da mesma declaração.

Em competência aberta, somente o rascunho automático com vínculo e partidas comprovados é reconciliado. A referência interna em AppSetting relaciona empresa, competência, guia, recibo, resumo do PDF, principais e assinaturas das partidas emitidas na mesma transação. A troca da guia transfere o vínculo sem recertificar edições. Preserve e sinalize lançamentos manuais, alterados, sem prova (inclusive legados), exportados e pagamentos ou baixas, inclusive parciais.

A leitura anual por `diagnosticarCircularesLp` projeta os principais comprovados da declaração e avisos, inclusive quando o mês fechado impede alterar lançamentos. Ordem incerta conserva o último estado válido e bloqueia nova contabilização. Falha de integridade impede a projeção declaratória.

A rota anual de Circular limita a consulta ao cliente e às competências pedidas e expõe apenas o comprovante da origem LP no campo extraído, sem o conteúdo da declaração. Na divergência, a tela diferencia principal declarado, lançamento protegido e pagamento.

Para origem ou substituição documental consulte guias. Para projeções consulte operacoes.

[Regras](REGRAS.md) · [Módulo](README.md)

Na LP, circularDeclaracaoLp confere composição, PDF e vínculo de cada item antes de lançar acréscimos. O DARF pode representar saldo parcial. A declaração continua sendo a prova do principal.

Focal92 · A baixa de INSS e a marcação da guia compartilham a transação. A baixa de provisão preserva o lançamento quando a atualização posterior da guia é recusada. EstornoBaixaService confere a versão sob trava antes de desfazer a baixa. O histórico do pagamento de DARF substituído permanece separado da confirmação do PDF vigente.

Focal99 · EstornoBaixaService distingue marca manual, baixa contábil e evidência oficial. guides/lib/confirmacaoManual registra eventos em AppSetting e verifica pagamentos vinculados, inclusive DAS por competência. ParcelamentoV2Service trava a guia e a parcela ao atualizar o estado.

Focal112 · Pagamento parcial comprovado continua protegendo a guia contra recálculo. Não promover indício a quitação nem substituir histórico por resposta inconclusiva. Circular e acompanhamento consomem o resultado por competência.

01/01/2027 · PR335 · Focal120 · Oficial025 · §§44.3–44.5. SerproPgdasDeclaracaoService confronta o índice com a guia custodiada da mesma revisão. Falta de prova preserva o financeiro e sinaliza conferência. Não substituir o principal do extrato pelo total da guia com encargos.

02/01/2027 · Focal128 · §§44.3–44.5 · A provisão do extrato válido independe da quitação. A edição manual de valores da Circular não pode gravar baixa, trocar a referência PGDAS ou apagar a pendência.

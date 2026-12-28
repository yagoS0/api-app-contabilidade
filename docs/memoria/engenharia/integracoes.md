# Integrações · SERPRO, documentos e mensagens

[Índice](../README.md) · [Erros](erros.md) · [Guias](../modulos/guias/README.md)

## Contrato de cada operação

Localize o consumidor, o serviço que decide se a operação é permitida, o adaptador de transporte e quem persiste o resultado. Em `apps/api/src/application/fiscal/serpro/SerproHttpClient.js`, leia `request` e `post`. Confira timeout, validação da resposta, persistência e finalização da reserva. Use o adaptador do domínio. Não copie a lógica fiscal para a rota.

Registre o que identifica a tentativa, custo por chamada, efeito externo, condição de repetição segura e forma de consultar um resultado incerto. Use uma referência opaca nos logs. Nunca envie credenciais ou documentos reais a mocks ou relatórios.

## Exemplo de recuperação mensal

1. Verifique vínculo, rotina habilitada, janela, PJ, competência, estado fiscal e documento existente. Guia mensal existente impede nova obtenção. Histórico de exclusão sozinho não impede nova recuperação autorizada.
2. Diferencie resposta local já recebida de chamada externa nova. Se houver resposta recuperável, conclua localmente antes de considerar nova consulta.
3. Reserve a tentativa pelo mecanismo existente e revalide elegibilidade antes do efeito. Diferencie execução automática comprovada de ação humana. Não invente usuário para preencher auditoria.
4. Use timeout explícito. Preserve a resposta para reconciliação conforme o contrato de armazenamento. Revalide empresa, versão, autorização e integridade antes da gravação definitiva. Registre o resultado uma única vez.
5. Valide o significado fiscal da resposta e o arquivo antes de liberar a guia. Sucesso HTTP sozinho não comprova declaração, validade de PDF, pagamento ou entrega.

| Resultado observado | Próxima ação |
|---|---|
| Resposta incompleta | Informar falha, manter os dados confirmados e as pendências |
| Timeout após envio da requisição | Tratar como incerto até conferir a tentativa. Evitar repetição paga |
| Resposta recebida, gravação interrompida | Recuperar a prova local e reconciliar a reserva |
| Revogação durante o processamento | Impedir novos efeitos indevidos e registrar o ocorrido sem expor a resposta |
| Confirmação de entrega seguida de falha local | Reconciliar o comprovante antes de novo envio |

## Mensagens e lotes

Revalidar autorização, destinatário, documento e versão imediatamente antes do efeito externo. Cancelar um envio não cancela a guia. Não reutilizar uma autorização de mensagem para conteúdo diferente. Em lote, preservar resultados individuais e impedir que a retomada repita entregas confirmadas.

Teste com transporte simulado, conte chamadas, confira os registros após falhas em cada etapa e confirme ausência de repetição. Não faça consultas pagas, transmissões ou envios reais com base neste guia.

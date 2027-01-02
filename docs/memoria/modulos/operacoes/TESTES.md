# Operações · cenários

| Caso sintético | Resultado esperado |
|---|---|
| Sem valor disponível e zero comprovado | Exibir estados distintos |
| Usuário sem vínculo tenta alterar VAZIO | Recusar sem gravar |

## Evidência focal de Operações e carteira

No PostgreSQL descartável do piloto, com `ALTAN_TESTE_POSTGRES=1`, verificar os seguintes casos.

- [Carteira comercial](../../../../apps/api/src/routes/firm/__tests__/isolamentoCarteira66.postgres.test.js) · A busca de duas fichas com CNPJ idêntico separa criador e histórico. A consulta por ID de outro criador equivale à ficha inexistente para o perfil restrito. O contador enxerga ambas.
- [Reenvio INSS SERPRO](../../../../apps/api/src/application/operacoes/__tests__/OperationsInssReenvio66.postgres.test.js) · Conferir destinatário e hash do anexo. Recusar documento incompatível, replay e acesso revogado. Preservar histórico e pagamento. A reserva de Operações rejeita todo o lote misto antes do despacho. No worker de seleção direta, a falha de uma guia permite processar a outra.

O ensaio inicial de 29/12/2026 passou nos oito casos. PDF, validação e persistência são reais em ambiente sintético. O transporte e o bloqueio global do worker são simulados. O aceite simulado não demonstra entrega externa. A prova cobre o escopo comercial por criador e a autorização da reserva em Operações. Não atesta segregação de todos os consumidores organizacionais.

O complemento de reenvio testa as rotas HTTP diretas com sessão sintética, inclusive revogação antes do transporte, CNPJ ou competência divergentes e lote misto. Em `guiaEmailDestinatariosExecucao.test.js`, conferir o escopo de pendentes e da execução manual de agendamentos, inclusive a prévia. Em `OperationsInssReenvio66.postgres.test.js`, verificar também a recusa de liberação após substituição de empresa ou hash e revogação individual ou em lote. Preservar o último envio sem repetir a tentativa recusada.

## Avisos da declaração LP

Em `guiaAvisoFechamento017.test.jsx` e `OperationsGuideActions.test.jsx`, verificar consulta individual e lote. Uma diferença de pagamento exige conferência mesmo com o cálculo reconciliado. Não exibir aviso de outra empresa ou diferença de outro período. Preservar cada competência fechada relacionada.

[Regras](REGRAS.md) · [Módulo](README.md)

Focal75 · Em OperationsInssReenvio66.postgres.test.js, comparar ERROR, elegibilidade, destinatário revogado e identidade divergente na rota individual, no lote, na agenda e no worker. Em isolamentoCarteira66.postgres.test.js, distinguir autoria comercial do acesso global FIRM. Em coerenciaComercialP0.test.js, medir consultas separadamente. Os seis casos SIMPLES em 54661 dependem do perfil próprio.

AE82-04/05 · OperationsInssReenvio66.postgres.test.js e OperationsGuideResend.postgres.test.js. Conferir 403, lote misto, reserva, revogação antes do transporte, agenda, dados ocultados e preservação da guia.

AE86-01/02 e AE82 · Revalidar papel do contador e atribuição do assistente antes do transporte, inclusive em lote e agenda.

PG112-03 · Em agendaPagamentoLegado106 e consultasDesign, verificar recálculo, feriado e intervalo misto por competência. Conservar o limite de consultas e o estado parcial.

01/01/2027 · PR335 · Focal120 · Oficial025 · §§44.3–44.5. PG120-02 · Repetir em 16 minutos, antes e no fim de 24 horas, inclusive após limite de lote. Verificar divergência, inconclusão, negativa, data de Brasília, disputa e ausência de transporte. Testar status de cliente, assistente, mestre e contador.

02/01/2027 · Focal128 · §§44.3–44.5 · PG128-03 · Verificar 403 e conflito de versão em tarefa, cache, agenda, extrato e lote por competência. Ver apuracaoTarefas, serproPgdasdAgenda, consultasContratos e consultasDesign.

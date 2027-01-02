# Apuração do Simples · cenários

| Caso sintético | Resultado esperado |
|---|---|
| Matriz com filial sem movimento | Preservar a filial e consolidar uma vez por PJ |
| Retificação com envio ativo | Impedir reabertura até conclusão ou cancelamento confirmado |

Exemplos para orientar a seleção de testes, sem atestado de execução. [Regras](REGRAS.md) · [Módulo](README.md)

FS12 · Em scripts/fs12-runtime/runtime.postgres.test.mjs da API, comprovar o modo original na preparação sintética antes de calcular seu hash. Sem modo nem prova estruturada, preservar a resposta sem promover o cálculo. Exercitar concorrência, replay e rollback com os processos de teste independentes. Sem alteração operacional.

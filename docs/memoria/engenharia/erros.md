# Tratamento de erros · API, tarefas e interface

[Índice](../README.md) · [Rotas](rotas.md) · [Frontend](../frontend/README.md)

## Do serviço ao usuário

Antes de editar, encontre o erro equivalente no módulo e no consumidor. Preserve código de negócio, status HTTP, formato e política de exposição. A tabela orienta a análise e não institui um novo contrato HTTP.

| Situação | Serviço e API | Interface ou rotina |
|---|---|---|
| Entrada inválida | Recusar antes de efeitos. Usar o contrato de validação da rota | Destacar o campo e preservar o restante |
| Sessão vencida | Interromper acesso protegido | Reautenticar sem repetir transmissão |
| Acesso negado ou recurso de outra empresa | Respeitar a convenção de 403/404 sem revelar o recurso | Não apresentar dados nem ações da empresa anterior |
| Conflito de versão | Abortar a alteração desatualizada | Pedir atualização da página |
| Provedor inconclusivo | Preservar última confirmação e sinalizar a pendência | Evitar mensagem de sucesso ou zero presumido |
| Guia salva em mês fechado | Preservar o fechamento e informar a ausência de provisão | Exibir aviso legível, mantendo o documento válido |
| Falha inesperada | Devolver mensagem segura e registrar contexto mínimo | Não mostrar pilha, HTML técnico ou credenciais |

## Diagnóstico seguro

Use o mecanismo de log do módulo. Em `apps/api/src/lib/safeLogError.js`, a assinatura observada é `safeLogError(logger, ctx, err, message, level)`. Verifique o que a função efetivamente filtra. Passe somente contexto permitido, como operação e correlação opaca. Não envie corpo de requisição, headers, token, certificado, CPF, PDF ou resposta bruta.

Preserve a causa para diagnóstico interno sem expô-la ao cliente. Não transforme erro de gravação após resposta em nova falha de rede. Não capture uma exceção apenas para retornar sucesso. Ao tratar um lote, mantenha motivo por item e o resultado das etapas já concluídas.

## Cenário de aceite

Simule HTTP bem-sucedido com `ok: false` quando esse formato existir. A tela não deve anunciar guia disponível. Em seguida, simule armazenamento confirmado e provisão bloqueada pelo fechamento. A tela informa o que foi salvo e o que ficou pendente. Confira os logs também nos dois caminhos.

Aviso aprovado para o segundo cenário:

> Competência contábil encerrada. A guia foi salva, mas a provisão contábil não foi gerada. Para contabilizá-la, será necessário reabrir a competência.

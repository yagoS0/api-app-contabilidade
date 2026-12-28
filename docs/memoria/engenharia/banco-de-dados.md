# Banco de dados · PostgreSQL e Prisma

[Índice](../README.md) · [Migrations](migrations.md) · [Segurança de acesso](../seguranca/login.md)

## Onde começar

Em `apps/api`, confira `prisma/schema.prisma`, a sequência em `prisma/migrations` e o cliente compartilhado de `src/infrastructure/db/prisma.js`. Localize também funções, triggers e consultas SQL que usam a mesma tabela. A leitura do modelo Prisma sozinha não revela todos os controles do banco.

## Antes de escrever

1. Defina a unidade do registro. Para DAS mensal, considere a PJ responsável, a competência e a situação da guia. Parcela, tributo e documento têm identidades diferentes. Consulte as seções 43.2, 43.7 e 43.10 da [referência](../../../REGRAS_OPERACIONAIS.md).
2. Mapeie os caminhos de leitura e gravação. Inclua API, importação, tarefas agendadas, lote e operações manuais. Identifique as chaves únicas, vínculos de acesso, histórico e consumidores contábeis.
3. Selecione só os campos necessários. Um ID encontrado não comprova acesso. Vincule o recurso à empresa autorizada e valide o papel do executor. Use parâmetros nas consultas SQL.
4. Reutilize os tipos e a política de arredondamento do domínio. Conserve a precisão monetária. Diferencie ausência, valor zero e erro de consulta. Trate competência como período fiscal, verificando a virada de mês no fuso aplicável.

## Gravação concorrente

No serviço, agrupe as gravações dependentes na mesma transação. Passe o cliente transacional a todos os repositórios envolvidos. Evite voltar ao cliente global dentro da operação. Para mudança condicional, inclua identidade, escopo, estado e versão aplicáveis na condição de escrita. Se a escrita esperada não afetar exatamente um registro, interrompa e reconcilie. Não grave histórico de sucesso nesse caso.

Exemplo de desenho para exclusão de uma parcela, em pseudocódigo:

```text
iniciar transação
  conferir o vínculo e o direito de excluir
  localizar a parcela pelo documento, empresa e vínculo da parcela
  aplicar a transição permitida somente se identidade e versão ainda coincidirem
  exigir uma única alteração
  registrar a decisão de auditoria na mesma transação
confirmar transação
```

Aplique o mecanismo de concorrência já adotado pelo domínio. Releitura isolada não exclui disputa entre leitura e gravação. Para um efeito externo, siga o fluxo de [reserva e recuperação](integracoes.md). Um rollback SQL não recolhe um e-mail entregue nem apaga automaticamente um arquivo externo.

## Evidência mínima do cenário

- Duas conexões disputam o mesmo registro. Confira o estado final, as linhas relacionadas, o histórico e a repetição da solicitação.
- Em conflito de unicidade ou de escrita, identifique a restrição e confirme a causa antes de tratar o erro. Não aceite qualquer P2002 ou P2034 como sucesso.
- Excluir a parcela preserva o DAS e as outras parcelas. Trocar empresa, revogar vínculo ou alterar versão impede a escrita indevida.
- Falha entre gravações desfaz efeitos transacionais. Falhas após o envio externo seguem reconciliação. Use dados sintéticos em PostgreSQL isolado.

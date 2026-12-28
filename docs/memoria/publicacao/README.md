# Publicação e reversão

[Índice](../README.md) · [Retomada](../RETOMADA.md) · [Migrations](../engenharia/migrations.md)

Roteiro para preparar e verificar uma entrega. Não concede autorização para push, merge, migração, deploy, mensagens ou atos fiscais. Use o plano e a política vigentes da frente. A configuração efetiva do serviço determina a sequência final.

## 1. Fixar a candidata

- Registre repositório, PR, base, SHA, árvore, componentes afetados e candidato anterior recuperável. Identifique mudanças locais fora do escopo.
- Confira a CI na revisão correta, inclusive tentativas, falhas, testes ignorados e vínculo dos artefatos. Relacione cada evidência ao componente que ela cobre. Uma execução verde não substitui homologação ou parecer independente.
- Para um SHA diferente após integração, confira as exigências de nova validação. Não transporte aprovação por semelhança de nome.
- Confira mudanças de configuração, origem das variáveis, serviços, tarefas agendadas, compatibilidade de banco e artefato de reversão. Registre os nomes das variáveis, jamais os valores secretos.

## 2. Conferir o caminho até produção

Inspecione os workflows da candidata e a configuração atual do ambiente escolhido. Arquivos históricos de outros provedores não comprovam o destino atual. No Railway, confira projeto, ambiente, serviços, branch, deploy automático, comando de início e etapa de pré-deploy antes do merge.

**Atenção ao banco.** Em `apps/api/package.json` da base documental `e24cd4bc`, `start:prod` chama geração do Prisma e `prisma:migrate:deploy` antes do servidor. Se o serviço usar esse comando, iniciar ou reiniciar a API pode aplicar migrations pendentes. Verifique a versão exata e a autorização da migração antes da ação. Não programe aplicação redundante do mesmo conjunto.

## 3. Planejar a sequência

| Dependência | Verificação antes de avançar |
|---|---|
| Banco | Backup e restauração verificáveis, compatibilidade entre versões e plano para bloqueios |
| API e workers | Ordem compatível com schema e clientes, proteção de filas, reservas e tentativas incertas |
| Escritório e Portal | Contrato disponível, autenticação e versão dos arquivos entregues |
| Monitoramento | Indicadores anteriores, responsável, janela de observação e critério de interrupção |

Exemplo para uma expansão compatível: disponibilizar a estrutura aditiva autorizada, verificar a API que atende os dois formatos, ativar clientes compatíveis e só depois considerar remoção do formato antigo em outro incremento. Não aplique essa sequência se os contratos exigirem outra ordem.

## 4. Verificar e decidir

Compare a versão ativa com o SHA esperado. Confira saúde, erros, acesso por perfil, leitura de documentos e funcionamento dos consumidores no escopo autorizado. Evite atos reais em testes. Não declare sucesso com base apenas em build ou em ausência de logs.

Interrompa o avanço diante de acesso indevido, perda de integridade, duplicidade ou incompatibilidade relevante. Siga a autorização e o plano de contenção. Preserve evidências e tentativas pendentes. Não repita envio ou transmissão para testar.

## 5. Reverter e registrar

Identifique o último artefato seguro compatível com o banco atual. Confira se a reversão reintroduziria falha de segurança. Se o schema impedir o retorno, avalie a correção progressiva ou a restauração prevista, com reconciliação dos dados posteriores. O coordenador registra no STATUS.md local, conforme o [guia de coordenação](../../coordination/README.md), a versão efetivamente ativa, horário, verificações, exceções e próxima ação.

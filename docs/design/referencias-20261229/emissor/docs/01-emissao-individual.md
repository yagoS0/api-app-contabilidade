# Emissão individual
**A/E:** padrão compacto elogiado; última captura parcial V4. Não existe aceite individual de todos os estados.

## Anatomia comprovada em V4
- Prestador: empresa emitente não editável (campo cinza), perfil de emissão obrigatório; texto indicando configuração pelo contador e ajustes operacionais por nota.
- Tomador: busca única por nome, CPF ou CNPJ; ação Consultar; resultado compacto com identificação, município/UF e e-mail; ações Ver dados e Editar cadastro.
- Prestação: competência, município, país e descrição; obrigatoriedade visível. Checkboxes de vínculo a evento, intermediário, órgão público. Botão “Informações complementares” e checkbox de recorrência.
- Dados de exemplo: Acme Serviços Ltda., Horizonte Design Ltda., documento teste 00.000.000/0001-01, e-mail .example. Não utilizar para transmissão.

## Decisões de produto (A)
- O cliente leigo preenche o fato da operação; o contador define regras fiscais e padrões. O município de prestação deve poder ser alterado por nota. Isso não muda automaticamente a configuração padrão.
- Não transformar retenções em obstáculo genérico; diferenciar necessidade real de tratar a retenção de mera opção não aplicável. Não exigir o preenchimento fiscal manual indiscriminado.
- Evitar vários acordeões com setas; a apresentação V3 foi rejeitada. Priorizar campos essenciais visíveis e ações claras para complementos.
- Separar dados operacionais de parâmetros fiscais protegidos.

## Comportamentos previstos (P, verificar com original)
1. Selecionar empresa autorizada e perfil correto; recuperar tomador ou cadastrar/editar em contexto.
2. Informar serviço, data, município/país, descrição e valor bruto; complementos condicionais somente quando pertinentes.
3. Validar condições do perfil após alteração da operação; distinguir local da prestação de município de incidência. Valores/retidos e tributos calculados conforme regras válidas, não por percentuais fictícios das imagens.
4. Conferir resumo, salvar rascunho ou revisar e emitir; resumo e ações estavam em V1, mas posição e aparência final não recuperadas.
5. Após transmissão autorizada, mostrar resultado e ações de consulta/recuperação. Se incerto, conciliar antes de novo envio.
- Descontos, deduções/reduções, retenções, informações fiscais e complementares: sua configuração visual final não foi localizada. Os exemplos V1 a V3 não são autoridade fiscal.
- Casos especiais (evento, intermediário, órgão público; outros campos especializados se exigidos pela operação): critérios e formulários específicos pendentes de validação do coordenador. Não presumir que o recorte V4 é suficiente para todos os cenários.
